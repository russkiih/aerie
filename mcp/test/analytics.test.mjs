// Run from mcp/: npm test. No network: fetch is injected.
import test from "node:test";
import assert from "node:assert/strict";
import { createAnalytics, signInError } from "../../core/analytics.mjs";

const TOKEN = "ya29.SECRET-TOKEN-VALUE";
const kind = "analyticsData#runReport";
const row = (d, m) => ({ dimensionValues: d.map((value) => ({ value })), metricValues: m.map((v) => ({ value: String(v) })) });
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const emptyBatch = (body) => ({ reports: body.requests.map(() => ({ kind })) });

function setup({ ga = (_, body) => reply(emptyBatch(body)), projects = ["demo-one"], details, getAuth, quotaProject } = {}) {
  const calls = [];
  const analytics = createAnalytics({
    getAuth: getAuth || (async () => ({ token: TOKEN, quotaProject })),
    now: () => Date.parse("2026-06-15T12:00:00Z"),
    fetch: async (url, init) => {
      const body = init.body && JSON.parse(init.body);
      calls.push({ url, init, body });
      if (url.startsWith("https://analyticsdata.googleapis.com/")) return ga(url, body);
      if (url.includes("/analyticsDetails")) return details ? details(url) : reply({ analyticsProperty: { id: "987654321" } });
      return reply({ results: projects.map((projectId) => ({ projectId, displayName: projectId, state: "ACTIVE" })) });
    },
  });
  return { analytics, calls, gaCalls: () => calls.filter((c) => c.url.includes("analyticsdata")) };
}
async function failure(promise) {
  try { await promise; } catch (e) { return e; }
  assert.fail("expected an error");
}

test("a project the identity cannot see is refused before Analytics is called", async () => {
  for (const id of ["other-project", "987654321", "properties/987654321", "https://example.com/x", "../demo-one"]) {
    const { analytics, gaCalls, calls } = setup();
    for (const run of [() => analytics.brief(id), () => analytics.compare(id, 7), () => analytics.funnel(id), () => analytics.top(id, "page", 7, 10), () => analytics.recentEvents(id)])
      assert.equal((await failure(run())).code, "UNKNOWN_PROJECT");
    assert.equal(gaCalls().length, 0);
    assert.ok(!calls.some((c) => c.url.includes("analyticsDetails")));
  }
});

test("the project list is read across pages", async () => {
  let page = 0;
  const analytics = createAnalytics({
    getAuth: async () => ({ token: TOKEN }),
    fetch: async (url) => {
      if (url.includes("runRealtimeReport")) return reply({ kind });
      if (url.includes("analyticsDetails")) return reply({ analyticsProperty: { id: "1" } });
      return reply(page++ ? { results: [{ projectId: "demo-two" }] } : { results: [{ projectId: "demo-one" }], nextPageToken: "n" });
    },
  });
  assert.equal((await analytics.recentEvents("demo-two")).project.id, "demo-two");
});

test("token and Google's own error text never reach output or errors", async () => {
  const leak = { error: { status: "PERMISSION_DENIED", message: `bad ${TOKEN} for properties/987654321`, details: [{ reason: "OTHER" }] } };
  for (const status of [400, 401, 403, 429, 500]) {
    const e = await failure(setup({ ga: () => reply(leak, status) }).analytics.compare("demo-one", 7));
    assert.doesNotMatch(`${e.message}${e.stack}${JSON.stringify(e)}`, /SECRET|987654321/);
  }
  const net = await failure(setup({ ga: () => { throw new Error(TOKEN); } }).analytics.compare("demo-one", 7));
  assert.equal(net.code, "NETWORK");
  assert.doesNotMatch(`${net.message}${net.stack}`, /SECRET/);
  const login = await failure(setup({ getAuth: async () => { throw new Error(TOKEN); } }).analytics.compare("demo-one", 7));
  assert.equal(login.code, "AUTH");
  assert.doesNotMatch(`${login.message}${login.stack}`, /SECRET/);

  const { analytics, calls } = setup();
  const out = JSON.stringify([await analytics.brief("demo-one"), await analytics.estateBrief(), await analytics.funnel("demo-one")]);
  assert.doesNotMatch(out, /SECRET|987654321/);
  for (const c of calls) {
    assert.equal(c.init.headers.authorization, `Bearer ${TOKEN}`);
    assert.doesNotMatch(c.url, /SECRET/);
    assert.match(c.url, /^https:\/\/(firebase|analyticsdata)\.googleapis\.com\//);
    assert.doesNotMatch(JSON.stringify(c.body || ""), /userId|user_id|userPseudo/i);
  }
});

test("missing sign-in, scope and API each say what to run", async () => {
  const denied = (reason) => setup({ ga: () => reply({ error: { details: [{ reason }] } }, 403) }).analytics.compare("demo-one", 7);
  assert.match((await failure(denied("ACCESS_TOKEN_SCOPE_INSUFFICIENT"))).message, /gcloud auth application-default login --client-id-file/);
  assert.match((await failure(denied("SERVICE_DISABLED"))).message, /gcloud services enable analyticsdata\.googleapis\.com/);
  assert.match(signInError().message, /GOOGLE_APPLICATION_CREDENTIALS/);
});

test("the quota project is sent only when set", async () => {
  const withQuota = setup({ quotaProject: "my-quota" });
  await withQuota.analytics.brief("demo-one");
  assert.ok(withQuota.calls.every((c) => c.init.headers["x-goog-user-project"] === "my-quota"));
  const without = setup();
  await without.analytics.brief("demo-one");
  assert.ok(without.calls.every((c) => !("x-goog-user-project" in c.init.headers)));
});

test("emails in page paths are masked and colliding rows are merged", async () => {
  const { analytics } = setup({ ga: () => reply({ kind, rowCount: 3, rows: [
    row(["/u/jane@example.com"], [5, 2]), row(["/pricing"], [7, 6]), row(["/u/joe@example.com"], [4, 1]),
  ] }) });
  const out = await analytics.top("demo-one", "page", 7, 10);
  assert.doesNotMatch(JSON.stringify(out), /example\.com/);
  assert.deepEqual(out.rows, [{ label: "/u/[email]", views: 9, users: null }, { label: "/pricing", views: 7, users: 6 }]);
});

test("if either brief batch fails or is incomplete there is an error, not 'no visits'", async () => {
  for (const bad of [0, 1])
    for (const answer of [() => reply({}, 500), () => reply({}), (body) => reply({ reports: emptyBatch(body).reports.slice(1) })]) {
      const ga = (_, body) => {
        const which = body.requests[0].dimensions ? 0 : 1;
        return which === bad ? answer(body) : reply(emptyBatch(body));
      };
      const e = await failure(setup({ ga }).analytics.brief("demo-one"));
      assert.doesNotMatch(e.message, /no visits/i);
      await failure(setup({ ga }).analytics.estateBrief());
    }
});

test("an account brief says when a project could not be read", async () => {
  const details = (url) => url.includes("demo-two") ? reply({}, 500) : url.includes("demo-three") ? reply({}, 404) : reply({ analyticsProperty: { id: "1" } });
  const out = await setup({ projects: ["demo-one", "demo-two", "demo-three"], details }).analytics.estateBrief();
  assert.equal(out.complete, false);
  assert.match(out.headline, /^1 of 3 projects could not be read/);
  assert.deepEqual(out.failed.map((f) => f.id), ["demo-two"]);
  assert.deepEqual(out.notLinked, ["demo-three"]);
  assert.deepEqual(out.projects.map((p) => p.id), ["demo-one"]);
});

test("compare uses whole-period uniques, adjacent ranges and correct maths", async () => {
  const { analytics, gaCalls } = setup({ ga: () => reply({ kind, rows: [row(["previous"], [100, 0, 200, 300, 400]), row(["current"], [150, 5, 100, 300, 401])] }) });
  const { metrics } = await analytics.compare("demo-one", 28);
  const { body } = gaCalls()[0];
  assert.equal(body.dimensions, undefined);
  assert.deepEqual(body.dateRanges.map((r) => [r.startDate, r.endDate]), [["28daysAgo", "yesterday"], ["56daysAgo", "29daysAgo"]]);
  assert.deepEqual(metrics.users, { current: 150, previous: 100, change: 50, changePercent: 50 });
  assert.deepEqual(metrics.newUsers, { current: 5, previous: 0, change: 5, changePercent: null });
  assert.equal(metrics.sessions.changePercent, -50);
  assert.equal(metrics.views.changePercent, 0);
  assert.equal(metrics.events.changePercent, 0.3);
});

test("a project's own event names reach the request and the funnel", async () => {
  const ga = (_, body) => {
    const r = emptyBatch(body);
    r.reports[0].rows = [row(["cur"], [100]), row(["base"], [90])];
    r.reports[1].rows = [row(["workspace_created", "cur"], [20]), row(["workspace_created", "base"], [15])];
    return reply(r);
  };
  const { analytics, gaCalls } = setup({ ga });
  const out = await analytics.funnel("demo-one", { signup: "workspace_created" });
  assert.match(JSON.stringify(gaCalls()[0].body), /workspace_created/);
  assert.deepEqual(out.steps.map((s) => s.users), [100, 20, null, null]);
  await analytics.brief("demo-one", { signup: "workspace_created" });
  assert.equal(gaCalls().filter((c) => JSON.stringify(c.body).includes("workspace_created")).length, 2);
  // A name the engine would mask must be refused, not reported as untracked.
  assert.equal((await failure(analytics.funnel("demo-one", { signup: "user_completed_signup_step2" }))).code, "INPUT");
});

test("realtime returns names and counts only", async () => {
  const { analytics, gaCalls } = setup({ ga: () => reply({ kind, rows: [row(["sign_up"], [3])] }) });
  assert.deepEqual((await analytics.recentEvents("demo-one")).events, [{ event: "sign_up", count: 3 }]);
  assert.deepEqual(gaCalls()[0].body.dimensions, [{ name: "eventName" }]);
});

test("no more than six requests run at once", async () => {
  let active = 0, peak = 0;
  const { analytics } = setup({ ga: async (_, body) => {
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return reply(emptyBatch(body));
  } });
  await Promise.all(Array.from({ length: 10 }, () => analytics.brief("demo-one")));
  assert.ok(peak > 1 && peak <= 6, `peak ${peak}`);
});
