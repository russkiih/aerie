// Run from mcp/: npm test. No network: fetch is injected.
import test from "node:test";
import assert from "node:assert/strict";
import { createAnalytics, signInError } from "../../core/analytics.mjs";

const TOKEN = "ya29.SECRET-TOKEN-VALUE";
const kind = "analyticsData#runReport";
const row = (d, m) => ({ dimensionValues: d.map((value) => ({ value })), metricValues: m.map((v) => ({ value: String(v) })) });
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const emptyBatch = (body) => (body.requests ? { reports: body.requests.map(() => ({ kind })) } : { kind });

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
    if (body.requests.length < 2) return reply(r); // the daily numbers alone
    r.reports[0].rows = [row(["cur"], [100]), row(["base"], [90])];
    r.reports[1].rows = [row(["workspace_created", "cur"], [20]), row(["workspace_created", "base"], [15])];
    return reply(r);
  };
  const { analytics, gaCalls } = setup({ ga });
  const out = await analytics.funnel("demo-one", { signup: "workspace_created" });
  assert.match(JSON.stringify(gaCalls().map((c) => c.body)), /workspace_created/);
  assert.deepEqual(out.steps.map((s) => s.users), [100, 20, null, null]);
  await analytics.brief("demo-one", { signup: "workspace_created" });
  assert.equal(gaCalls().filter((c) => JSON.stringify(c.body).includes("workspace_created")).length, 4);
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

test("a long event name with digits is counted, not refused", async () => {
  const name = "userCompletedSignupStep2OfCheckout";
  const ga = (_, body) => {
    const r = emptyBatch(body);
    if (body.requests.length < 2) return reply(r); // the daily numbers alone
    r.reports[0].rows = [row(["cur"], [100]), row(["base"], [90])];
    r.reports[1].rows = [row([name, "cur"], [20]), row([name, "base"], [15])];
    return reply(r);
  };
  const out = await setup({ ga }).analytics.funnel("demo-one", { signup: name });
  assert.equal(out.steps[1].users, 20);
});

const key = (ago) => new Date(Date.parse("2026-06-15T12:00:00Z") - ago * 86_400_000).toISOString().slice(0, 10).replace(/-/g, "");
test("the account total covers every project; like for like is separate", async () => {
  const details = (url) => reply({ analyticsProperty: { id: url.includes("demo-new") ? "2" : "1" } });
  const ga = (url, body) => {
    const r = emptyBatch(body);
    const days = url.includes("properties/2:") ? 7 : 35; // demo-new has no normal week yet
    if (body.requests[0].dimensions) r.reports[0].rows = Array.from({ length: days }, (_, i) => row([key(i + 1)], [10, 5]));
    return reply(r);
  };
  const out = await setup({ projects: ["demo-old", "demo-new"], details, ga }).analytics.estateBrief();
  assert.equal(out.visitsThisWeek, 140);
  const { note, ...pair } = out.likeForLike;
  assert.deepEqual(pair, { projects: 1, visitsThisWeek: 70, visitsNormalWeek: 70 });
});

test("top reads every page before merging masked rows", async () => {
  const ga = (total) => (_, body) => reply({ kind, rowCount: total, rows:
    Array.from({ length: Math.max(0, Math.min(body.limit, total - body.offset)) }, (_, i) => row([`/u/p${body.offset + i}@example.com`], [1, 1])) });
  const small = await setup({ ga: ga(3000) }).analytics.top("demo-one", "page", 7, 10);
  assert.deepEqual(small.rows, [{ label: "/u/[email]", views: 3000, users: null }]);
  const paged = setup({ ga: ga(25_000) });
  const mid = await paged.analytics.top("demo-one", "page", 7, 10);
  assert.equal(mid.rows[0].views, 25_000);
  assert.equal(mid.complete, true);
  assert.deepEqual(paged.gaCalls().map((c) => c.body.offset), [0, 10_000, 20_000]);
  const big = await setup({ ga: ga(80_000) }).analytics.top("demo-one", "page", 7, 10);
  assert.equal(big.complete, false);
  assert.deepEqual(big.rows, [{ label: "/u/[email]", views: 50_000, users: null, atLeast: true }]);
  assert.match(big.notes.join(" "), /minimum/);
});

test("brief and funnel pass on Google's notes and say when sources were cut", async () => {
  const ga = (_, body) => {
    const r = emptyBatch(body);
    if (body.requests.length < 2) return reply(r); // the daily numbers alone
    if (body.requests[0].dimensions) r.reports[1].metadata = { dataLossFromOtherRow: true };
    else {
      r.reports[1].metadata = { subjectToThresholding: true };
      r.reports[2].rows = Array.from({ length: 12 }, (_, i) => row([`site${i}`], [20 - i]));
    }
    return reply(r);
  };
  const { analytics } = setup({ ga });
  const brief = (await analytics.brief("demo-one")).notes.join(" ");
  assert.match(brief, /protect visitors' privacy/);
  assert.match(brief, /\(other\)/);
  assert.match(brief, /8 largest sources are listed, out of 12/);
  const funnel = await analytics.funnel("demo-one");
  assert.equal(funnel.sources.length, 8);
  assert.match(funnel.notes.join(" "), /protect visitors' privacy/);
  assert.match(funnel.notes.join(" "), /8 largest sources are listed, out of 12/);
  assert.match(JSON.stringify((await analytics.estateBrief()).projects[0].notes), /privacy/);
  assert.doesNotMatch((await setup().analytics.funnel("demo-one")).notes.join(" "), /largest sources/);
});

test("every answer carries the untrusted-label note", async () => {
  const { analytics: a } = setup();
  for (const out of [await a.brief("demo-one"), await a.estateBrief(), await a.compare("demo-one", 7), await a.funnel("demo-one"), await a.top("demo-one", "page", 7, 5), await a.recentEvents("demo-one")])
    assert.match(out.labelNote, /untrusted data.*best-effort/);
});

test("projects with unusual ids are read or reported, never dropped", async () => {
  const { analytics, calls } = setup({ projects: ["example.com:my-app", "odd/../id"] });
  assert.equal((await analytics.compare("example.com:my-app", 7)).project.id, "example.com:my-app");
  const out = await analytics.estateBrief();
  assert.deepEqual(out.projects.map((p) => p.id), ["example.com:my-app"]);
  assert.deepEqual(out.failed.map((p) => p.id), ["odd/../id"]);
  assert.ok(!calls.some((c) => c.url.includes("odd")));
});

test("a sign-in that changes mid-answer never mixes two accounts", async () => {
  for (const switchAfter of [1, 2, 3]) { // the last one is after the final read
    let n = 0;
    const getAuth = async () => ({ token: TOKEN, identity: n++ < switchAfter ? "a" : "b" });
    assert.equal((await failure(setup({ getAuth }).analytics.compare("demo-one", 7))).code, "SIGN_IN_CHANGED");
  }
});

test("401, missing scope and forbidden drop the cached sign-in", async () => {
  for (const [status, reason, resets] of [[401, "", 1], [403, "ACCESS_TOKEN_SCOPE_INSUFFICIENT", 1], [403, "", 1], [500, "", 0]]) {
    let n = 0;
    const getAuth = Object.assign(async () => ({ token: TOKEN }), { reset: () => n++ });
    await failure(setup({ getAuth, ga: () => reply({ error: { details: [{ reason }] } }, status) }).analytics.compare("demo-one", 7));
    assert.equal(n, resets, `${status} ${reason}`);
  }
});

test("different event names are never masked into one", async () => {
  const { analytics } = setup({ ga: () => reply({ kind, rowCount: 2, rows: [row(["checkoutStep1Completed"], [9, 3]), row(["onboardingStep2Completed"], [7, 2])] }) });
  assert.deepEqual((await analytics.recentEvents("demo-one")).events.map((e) => e.event), ["checkoutStep1Completed", "onboardingStep2Completed"]);
  assert.deepEqual((await analytics.top("demo-one", "event", 7, 10)).rows.map((r) => r.users), [3, 2]);
});

test("when every project fails, the error still names the projects", async () => {
  const e = await failure(setup({ projects: ["demo-one"], details: () => reply({}, 500) }).analytics.estateBrief());
  assert.match(e.message, /demo-one/);
});

test("compare never turns a withheld period into 0 or -100%", async () => {
  const { analytics } = setup({ ga: () => reply({ kind, metadata: { subjectToThresholding: true }, rows: [row(["previous"], [100, 1, 2, 3, 4])] }) });
  const { metrics } = await analytics.compare("demo-one", 7);
  assert.deepEqual(metrics.users, { current: null, previous: 100, change: null, changePercent: null });
});

test("a funnel on a site that stopped measuring time calls nobody automated", async () => {
  const ga = (_, body) => {
    const r = emptyBatch(body);
    body.requests.forEach((q, i) => {
      const names = (q.dimensions || []).map((d) => d.name).join();
      if (names === "date") r.reports[i].rows = Array.from({ length: 56 }, (_, n) => row([key(n + 1)], [40, 20, n < 40 ? 0 : 2000]));
      else if (names === "firstUserSource,city" || names === "sessionSource,city")
        r.reports[i].rows = [row(["google", "Rome", "cur"], [1100, 500, 0, 1000]), row(["google", "Rome", "base"], [1100, 500, 24000, 1000])];
      else if (!names) r.reports[i].rows = [row(["cur"], [1000]), row(["base"], [1000])];
    });
    return reply(r);
  };
  const out = await setup({ ga }).analytics.funnel("demo-one");
  assert.equal(out.automated, null);
  assert.match(out.checks.join(" "), /no time on the site was recorded/);
});
