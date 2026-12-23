// Aerie end-to-end verification harness.
//
// The dashboard is OAuth-gated and reads live Google APIs, so plain page loads
// can't exercise it. This script drives the real app in headless Chromium with
// every external API mocked via Playwright route interception: Firebase / GA4 /
// Identity Toolkit (JSON), plus the AI-analyst providers (Anthropic SSE,
// OpenAI-compatible SSE, Gemini ListModels + SSE). It injects a fake OAuth
// token + analyst key into localStorage, opens a project modal, and asserts
// every feature renders (breakdowns, realtime pill, events, signups toggle,
// analyst streaming). Screenshots land in the working directory.
//
// Usage (from scripts/):
//   npm install                       # once — pulls playwright-core
//   node verify-live.mjs              # against the live site
//   TARGET_URL=http://localhost:4174 node verify-live.mjs   # against a local build
//                                     # (serve one with: cd ../web && npx serve out -l 4174)
//
// Chromium: set CHROME_PATH to a Chrome/Chromium executable, or let the script
// auto-detect /opt/pw-browsers/chromium or a Playwright-managed install under
// ~/AppData/Local/ms-playwright.
import { chromium } from "playwright-core";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  if (fs.existsSync("/opt/pw-browsers/chromium")) return "/opt/pw-browsers/chromium";
  const root = path.join(os.homedir(), "AppData", "Local", "ms-playwright");
  try {
    for (const dir of fs.readdirSync(root).sort().reverse()) {
      if (!dir.startsWith("chromium-")) continue;
      const exe = path.join(root, dir, "chrome-win", "chrome.exe");
      if (fs.existsSync(exe)) return exe;
    }
  } catch {}
  throw new Error(
    "No Chromium found — set CHROME_PATH or install one via `npx playwright install chromium`."
  );
}
const EXE = findChrome();

function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gen(seed, base, len, growth) {
  const r = rng(seed);
  const wk = [0.72, 1, 1.03, 1.05, 1.04, 0.96, 0.7];
  const out = [];
  for (let i = 0; i < len; i++) {
    const t = i / (len - 1);
    out.push(Math.max(1, Math.round(base * (1 + (growth - 1) * t) * wk[i % 7] * (0.82 + r() * 0.36))));
  }
  return out;
}
const LEN = 180;
const ymd = (d) =>
  `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
const dates = [];
for (let i = LEN - 1; i >= 0; i--) dates.push(ymd(new Date(Date.now() - i * 86400000)));

const d = {
  id: "sample-tools-prod", name: "SampleTools", number: "100001", prop: "300001",
  users: 830, docs: 12400, platforms: ["web"], fns: 6, buckets: 1, sites: 1, rtdb: 0,
  series: { active: gen(11, 14, LEN, 1.7), nw: gen(18, 4, LEN, 1.9), ev: gen(24, 90, LEN, 1.6) },
};

// ranked breakdown rows per dimension, mirroring the Vercel panels
const BD = {
  pagePath: [["/reddit/ai-proposal-generator-for-construction", 30], ["/app/estimate", 19], ["/", 16], ["/app/history", 14], ["/app/build-template", 11], ["/tools/profit-margin-calculator", 11]],
  sessionSource: [["google", 45], ["(direct)", 21], ["checkout.stripe.com", 2], ["bing", 1], ["chatgpt.com", 1]],
  country: [["United States", 34], ["China", 13], ["Singapore", 9], ["United Kingdom", 3], ["Australia", 1]],
  deviceCategory: [["desktop", 42], ["mobile", 21]],
  operatingSystem: [["Linux", 21], ["Windows", 19], ["Android", 14], ["iOS", 6], ["Macintosh", 2]],
};

// ── insight mocks ───────────────────────────────────────────────────────────
// Each project describes its week as { dimension: { label: [thisWeek,
// normalWeek] } }; "source" also sets the totals. `funnel` is { visit, events:
// { name: [last28, previous28] } }.
d.brief = {
  source: { google: [210, 205], "reddit.com": [260, 40], "(direct)": [90, 95] },
  page: { "/": [180, 170], "/reddit/ai-proposal-generator-for-construction": [270, 60], "/app/estimate": [110, 110] },
  country: { "United States": [360, 220], "United Kingdom": [130, 70], Australia: [70, 50] },
  device: { desktop: [330, 200], mobile: [230, 140] },
  funnel: { visit: [1310, 1190], events: { sign_up: [64, 58], workspace_ready: [31, 25], purchase: [6, 5] } },
};
// Everything the app loads. The estate scenario near the end swaps this list.
let PROJECTS = [d];
// Properties whose funnel batch answers 500, and ones whose breakdowns do.
const failBriefs = new Set();
const failAuth = new Set();
const failBreakdowns = new Set();
let hostingReleases = [];

const row = (dimensions, metrics) => ({
  dimensionValues: dimensions.map((value) => ({ value })),
  metricValues: metrics.map((v) => ({ value: String(Math.round(v)) })),
});
const DIM_KEY = { sessionSource: "source", landingPage: "page", country: "country", deviceCategory: "device" };
function insightReport(b, r) {
  const dims = (r.dimensions || []).map((x) => x.name);
  const events = r.dimensionFilter?.filter.inListFilter.values || [];
  const wanted = Object.entries(b.funnel.events).filter(([n]) => events.includes(n));
  const sum = (i) => Object.values(b.source).reduce((s, v) => s + v[i], 0);
  const metadata = { timeZone: "America/Los_Angeles" };
  if (dims[0] === "date") {
    // 56 days ending on the property's yesterday, a gently uneven week.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: metadata.timeZone }).format(new Date());
    const wave = [0.9, 1.05, 1.1, 1, 1.05, 0.95, 0.95];
    const rows = [];
    for (let i = 56; i >= 1; i--) {
      const n = (sum(i <= 7 ? 0 : 1) / 7) * wave[i % 7];
      rows.push(row([ymd(new Date(Date.parse(today) - i * 86400000))], [n, n * 0.6, n * 40]));
    }
    return { metadata, rows };
  }
  if (dims[1] === "city" && events.length) return { metadata, rows: [] };
  if (dims[1] === "city") {
    // Everyone from one city, engaged; b.auto adds [source, city, month, month before, week, normal week].
    const month = dims[0] === "firstUserSource";
    const groups = Object.entries(b.source).map(([s, [w, n]]) => [s, "Lisbon", w * 4, n * 4, w, n, 0.6, 60]);
    if (b.auto) groups.push([...b.auto, 0.01, 1]);
    const cells = (n, e, sec) => [n, n * e, n * sec, n];
    return {
      metadata,
      rows: groups.flatMap(([s, c, m, p, w, n, e, sec]) => month
        ? [row([s, c, "cur"], cells(m, e, sec)), row([s, c, "base"], cells(p, e, sec))]
        : [row([s, c, "cur"], cells(w, e, sec)), ...["week1", "week2", "week3", "week4"].filter((w) => r.dateRanges.some((x) => x.name === w)).map((w) => row([s, c, w], cells(n, e, sec)))]),
    };
  }
  if (dims.join() === "eventName,date") return { metadata, rows: [] };
  if (DIM_KEY[dims[0]])
    return {
      metadata,
      // GA4 adds the date range's name as the last dimension.
      rows: Object.entries(b[DIM_KEY[dims[0]]]).flatMap(([label, [cur, normal]]) => [
        row([label, "cur"], [cur, cur * 0.6]),
        row([label, "weeks12"], [normal * 2, normal * 1.2]),
        row([label, "week3"], [normal, normal * 0.6]),
        row([label, "week4"], [normal, normal * 0.6]),
      ]),
    };
  if (!dims.length)
    return { rows: [row(["cur"], [b.funnel.visit[0]]), row(["base"], [b.funnel.visit[1]])] };
  if (dims.join() === "eventName")
    return { rows: wanted.flatMap(([n, [cur, prev]]) => [row([n, "cur"], [cur]), row([n, "base"], [prev])]) };
  const share = Object.entries(b.source).map(([s, v]) => [s, v[0] / sum(0)]);
  if (dims.join() === "firstUserSource")
    return { rows: share.map(([s, x]) => row([s], [b.funnel.visit[0] * x])) };
  if (dims.join() === "firstUserSource,eventName")
    return { rows: share.flatMap(([s, x]) => wanted.map(([n, v]) => row([s, n], [v[0] * x]))) };
  if (dims[0] === "hostName") return { rows: [row(["app.example.com"], [900])] };
  throw new Error(`no mock for insight report ${JSON.stringify(r)}`);
}

const TARGET = process.env.TARGET_URL || "https://aerie-dashboard-app.web.app";
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "authorization,content-type,x-goog-user-project",
};
const j = (route, obj) =>
  route.fulfill({ status: 200, contentType: "application/json", headers: CORS, body: JSON.stringify(obj) });

const fail = (route, status, message) =>
  route.fulfill({ status, contentType: "application/json", headers: CORS, body: JSON.stringify({ error: { message } }) });

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1.5 });
const page = await ctx.newPage();

// Google sign-in. localStorage "mock_gis" picks how it answers a request for the
// identity-only token: "ok" (default) | "click" (its window only opens after a
// click) | "wide" (carries every permission) | "other" (another account) |
// "hang" (never answers) | "off" (the script is blocked).
let gisBlocked = false;
await ctx.route(/accounts\.google\.com\/gsi\/client/, (route) =>
  gisBlocked ? route.abort() : route.fulfill({
    contentType: "text/javascript",
    body: `window.google = { accounts: { oauth2: {
      revoke() {},
      initTokenClient: (c) => ({ requestAccessToken() {
        const mode = localStorage.getItem("mock_gis") || "ok";
        (window.gisAsked = window.gisAsked || []).push({ scope: c.scope, granted: c.include_granted_scopes, hint: c.login_hint, prompt: c.prompt });
        // The sign-in that reads projects; "mock_who" picks the account.
        if (!/^openid email profile$/.test(c.scope))
          return setTimeout(() => c.callback({ access_token: "full-" + (localStorage.getItem("mock_who") || "a") + Date.now(), expires_in: 3599, scope: c.scope }), Number(localStorage.getItem("mock_wait")) || 0);
        const b = c.login_hint === "b@other.dev";
        if (mode === "hang") return;
        const wait = mode === "slow" ? 3000 : 0;
        if (mode === "click" && c.prompt === "none") return setTimeout(() => c.error_callback({ type: "popup_failed_to_open" }));
        const narrow = "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile";
        setTimeout(() => c.callback({
          access_token: mode === "wide" ? "id-wide" : mode === "other" ? "id-other" : b ? "id-b" : "id-only", expires_in: 3599,
          scope: mode === "wide" ? narrow + " https://www.googleapis.com/auth/cloud-platform" : narrow }), wait);
      } }),
    } } };`,
  })
);
// Every Google token that reaches Aerie's own backend.
let noUserInfo = false; // Google's user-info call fails
let backendPosts = 0;
const sentToBackend = new Set();
ctx.on("request", (r) => {
  if (/cloudfunctions\.net\/(tier|checkout|analyst)/.test(r.url()) && r.method() === "POST" && ++backendPosts)
    sentToBackend.add(JSON.parse(r.postData() || "{}").googleToken);
});

await ctx.route(/googleapis\.com/, async (route) => {
  const req = route.request();
  if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS, body: "" });
  const url = req.url();
  let m;

  if (url.includes("/oauth2/v3/userinfo") && noUserInfo) return route.fulfill({ status: 500, headers: CORS, body: "{}" });
  if (url.includes("/oauth2/v3/userinfo"))
    return j(route, { email: /id-other/.test(req.headers().authorization) ? "someone@else.dev" : /id-b$|full-b/.test(req.headers().authorization) ? "b@other.dev" : "russ@aerie.dev", name: "Russ" });

  if (url.startsWith("https://firebase.googleapis.com/v1beta1/projects?"))
    return j(route, { results: PROJECTS.map((p) => ({ projectId: p.id, projectNumber: p.number, displayName: p.name, state: "ACTIVE" })) });

  if (url.includes(":searchApps"))
    return j(route, { apps: d.platforms.map((p) => ({ appId: `1:${d.number}:${p}:abc`, displayName: `${d.name} ${p}`, platform: p.toUpperCase() })) });

  if (url.includes("/analyticsDetails")) {
    const p = PROJECTS.find((x) => url.includes(`/projects/${x.id}/`)) || d;
    if (!p.prop) return fail(route, 404, "no Analytics linked");
    return j(route, { analyticsProperty: { id: p.prop } });
  }

  if (url.includes("identitytoolkit")) {
    const body = JSON.parse(req.postData() || "{}");
    if ([...failAuth].some((id) => url.includes(id))) return fail(route, 500, "mock outage");
    if (!body.returnUserInfo) return j(route, { recordsCount: String(d.users) });
    const users = Array.from({ length: 120 }, (_, i) => ({
      localId: `u${i}`,
      createdAt: String(Date.now() - (i % 300) * 86400000),
      emailVerified: i % 2 === 0,
      providerUserInfo: [{ providerId: i % 3 === 0 ? "password" : "google.com" }],
    }));
    // Like the real API: with returnUserInfo this counts the returned accounts.
    return j(route, { recordsCount: String(users.length), userInfo: users });
  }

  if (url.endsWith(":listCollectionIds")) return j(route, { collectionIds: ["users", "estimates", "templates"] });
  if (url.endsWith(":runAggregationQuery")) {
    const body = JSON.parse(req.postData() || "{}");
    const cid = body?.structuredAggregationQuery?.structuredQuery?.from?.[0]?.collectionId;
    const n = { users: 830, estimates: 9800, templates: 1770 }[cid] || 0;
    return j(route, [{ result: { aggregateFields: { c: { integerValue: String(n) } } } }]);
  }

  if (url.includes(":batchRunReports")) {
    const body = JSON.parse(req.postData() || "{}");
    const prop = url.match(/properties\/(\d+)/)?.[1];
    const isBrief = body.requests?.[0]?.metrics?.[0]?.name !== "activeUsers";
    if (isBrief) {
      // Only the funnel half fails: the visits half alone must not be enough.
      if (failBriefs.has(prop) && !body.requests[0].dimensions) return fail(route, 500, "mock outage");
      const p = PROJECTS.find((x) => x.prop === prop) || d;
      return j(route, { reports: body.requests.map((r) => insightReport(p.brief, r)) });
    }
    if (failBreakdowns.has(prop)) return fail(route, 500, "mock outage");
    const reports = (body.requests || []).map((r) => {
      const dim = r.dimensions?.[0]?.name;
      const rows = (BD[dim] || []).map(([label, v]) => ({
        dimensionValues: [{ value: label }],
        metricValues: [{ value: String(v) }],
      }));
      return { rows };
    });
    return j(route, { reports });
  }

  if (url.includes(":runRealtimeReport"))
    return j(route, {
      rows: [{ metricValues: [{ value: "7" }] }],
    });

  if (url.includes(":runReport")) {
    const body = JSON.parse(req.postData() || "{}");
    if (body.dimensions?.[0]?.name === "eventName") {
      if (failBreakdowns.has(url.match(/properties\/(\d+)/)?.[1])) return fail(route, 500, "mock outage");
      const events = [["page_view", 526], ["session_start", 180], ["first_visit", 51], ["estimate_created", 34], ["sign_up", 12], ["purchase", 3]];
      return j(route, {
        rows: events.map(([label, v]) => ({
          dimensionValues: [{ value: label }],
          metricValues: [{ value: String(v) }],
        })),
      });
    }
    // No dimensions = unique people over the window, far below the daily sum.
    if (!body.dimensions?.length)
      return j(route, { rows: [{ metricValues: [{ value: "217" }] }] });
    return j(route, {
      metadata: { timeZone: "America/Los_Angeles" },
      rows: dates.map((date, i) => ({
        dimensionValues: [{ value: date }],
        metricValues: [
          { value: String(d.series.active[i]) },
          { value: String(d.series.nw[i]) },
          { value: String(d.series.ev[i]) },
          { value: String(Math.round(d.series.ev[i] * 0.6)) },
        ],
      })),
    });
  }

  // Billing Watchdog mocks. The Monitoring URL embeds metric types like
  // "storage.googleapis.com/…" in its filter param, so this branch must run
  // BEFORE the service-list branches below or they'd swallow the request.
  if (url.includes("monitoring.googleapis.com")) {
    const filter = decodeURIComponent(url);
    const mkPoints = (fn) =>
      Array.from({ length: 28 }, (_, i) => ({
        interval: { endTime: new Date(Date.now() - (27 - i) * 86400000).toISOString() },
        value: { int64Value: String(fn(i)) },
      }));
    let pts = [];
    // Firestore reads spike ~6.7x in the last 7 days — must trip the watchdog
    if (filter.includes("document/read_count")) pts = mkPoints((i) => (i >= 21 ? 400000 : 60000));
    else if (filter.includes("document/write_count")) pts = mkPoints(() => 9000);
    else if (filter.includes("function/execution_count")) pts = mkPoints(() => 20000);
    else if (filter.includes("sent_bytes_count")) pts = mkPoints(() => 40 * 1024 * 1024);
    else if (filter.includes("storage/total_bytes")) pts = mkPoints(() => 2 * 1024 ** 3);
    return j(route, { timeSeries: pts.length ? [{ points: pts }] : [] });
  }
  if (url.includes("cloudbilling.googleapis.com"))
    return j(route, { billingEnabled: true, billingAccountName: "billingAccounts/ABC-123" });

  if (url.includes("cloudfunctions")) return j(route, { functions: Array.from({ length: d.fns }, (_, i) => ({ name: `p/f/fn-${i}` })) });
  if (url.includes("storage.googleapis.com")) return j(route, { items: [{ name: `${d.id}-uploads` }] });
  if (url.includes("firebasehosting") && url.includes("/releases")) return j(route, { releases: hostingReleases });
  if (url.includes("firebasehosting")) return j(route, { sites: [{ siteId: d.id }] });
  if (url.includes("firebasedatabase")) return j(route, { instances: [] });

  return j(route, {});
});

page.on("console", (msg) => { if (msg.type() === "error") console.log("PAGE ERROR:", msg.text()); });

// Mocked Anthropic API for the BYOK analyst (SSE stream)
const sseEvent = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const INSIGHT_TEXT =
  "Insights\n- Your /reddit landing page drove 30 of 79 visitors (38%)  -- the Reddit-intercept strategy is your best channel.\n- China + Singapore account for 22 visitors with zero signups  -- likely crawler noise, ignore it.\n- Email/password users produce 2x more estimate_created events than Google users.\n\nActions\n- Publish 3 more reddit-targeted landing pages this week.\n- Promote email signup on the landing page.";
const SSE =
  sseEvent("message_start", {
    type: "message_start",
    message: {
      id: "msg_1", type: "message", role: "assistant", model: "claude-opus-4-8",
      content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 900, output_tokens: 1 },
    },
  }) +
  sseEvent("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) +
  sseEvent("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: INSIGHT_TEXT } }) +
  sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }) +
  sseEvent("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 120 } }) +
  sseEvent("message_stop", { type: "message_stop" });

const ANTHROPIC_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST,OPTIONS",
  "access-control-allow-headers": "*",
};
await ctx.route(/https:\/\/api\.anthropic\.com\/.*/, async (route) => {
  if (route.request().method() === "OPTIONS")
    return route.fulfill({ status: 204, headers: ANTHROPIC_CORS, body: "" });
  return route.fulfill({
    status: 200,
    headers: ANTHROPIC_CORS,
    contentType: "text/event-stream",
    body: SSE,
  });
});

// OpenAI-compatible mock (chat/completions SSE) — exercises the multi-provider path
const OPENAI_SSE =
  `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant" } }] })}\n\n` +
  `data: ${JSON.stringify({ choices: [{ delta: { content: INSIGHT_TEXT } }] })}\n\n` +
  `data: [DONE]\n\n`;
await ctx.route(/https:\/\/api\.openai\.com\/.*/, async (route) => {
  if (route.request().method() === "OPTIONS")
    return route.fulfill({ status: 204, headers: ANTHROPIC_CORS, body: "" });
  return route.fulfill({
    status: 200,
    headers: ANTHROPIC_CORS,
    contentType: "text/event-stream",
    body: OPENAI_SSE,
  });
});

// Gemini mock (streamGenerateContent SSE) — registered after the googleapis
// catch-all so it takes precedence (Playwright matches newest-first)
const GEMINI_SSE = `data: ${JSON.stringify({
  candidates: [{ content: { parts: [{ text: INSIGHT_TEXT }], role: "model" } }],
})}\n\n`;
await ctx.route(/https:\/\/generativelanguage\.googleapis\.com\/.*/, async (route) => {
  const req = route.request();
  if (req.method() === "OPTIONS")
    return route.fulfill({ status: 204, headers: ANTHROPIC_CORS, body: "" });
  // ListModels — the app resolves the usable model from this at runtime
  if (req.method() === "GET")
    return route.fulfill({
      status: 200,
      headers: ANTHROPIC_CORS,
      contentType: "application/json",
      body: JSON.stringify({
        models: [
          { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] },
          { name: "models/gemini-3-flash", supportedGenerationMethods: ["generateContent"] },
          { name: "models/gemini-3-pro", supportedGenerationMethods: ["generateContent"] },
        ],
      }),
    });
  if (!req.url().includes("gemini-3-flash"))
    return route.fulfill({
      status: 404,
      headers: ANTHROPIC_CORS,
      contentType: "application/json",
      body: JSON.stringify({ error: { message: "model not available (mock expected gemini-3-flash)" } }),
    });
  return route.fulfill({
    status: 200,
    headers: ANTHROPIC_CORS,
    contentType: "text/event-stream",
    body: GEMINI_SSE,
  });
});

// Stub the hand-off page so the suite never needs to reach Stripe itself.
await ctx.route(/https:\/\/checkout\.stripe\.com\/.*/, (route) =>
  route.fulfill({ status: 200, contentType: "text/html", body: "<title>mock checkout</title>" })
);

// Billing backend (Cloud Functions). Entitlement is server-side now, so the
// suite drives it here rather than by clicking a free unlock that no longer
// exists: flip MOCK_TIER and reload to move between Free and Pro.
let MOCK_TIER = "free";
// Set to reject checkout the way the real backend does when the cached Google
// token has aged out — the one path a mocked-success-only suite never saw.
let MOCK_CHECKOUT_FAILS = false;
await ctx.route(/cloudfunctions\.net\/(tier|checkout)/, async (route) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
  if (route.request().method() === "OPTIONS")
    return route.fulfill({ status: 204, headers: cors });
  const isTier = route.request().url().includes("/tier");
  if (!isTier && MOCK_CHECKOUT_FAILS)
    return route.fulfill({
      status: 400,
      headers: cors,
      contentType: "application/json",
      body: JSON.stringify({ error: "invalid token" }),
    });
  const body = isTier
    ? /"id-b"/.test(route.request().postData() || "") ? { tier: "free", status: null } : { tier: MOCK_TIER, status: MOCK_TIER === "pro" ? "trialing" : null }
    : { url: "https://checkout.stripe.com/c/pay/mock-session" };
  return route.fulfill({
    status: 200,
    headers: cors,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
});

// Stub the hand-off page so the suite never needs to reach Stripe itself.
await ctx.route(/https:\/\/checkout\.stripe\.com\/.*/, (route) =>
  route.fulfill({ status: 200, contentType: "text/html", body: "<title>mock checkout</title>" })
);

// Analyst proxy. MOCK_ANALYST controls the outcome so the suite can exercise
// the included stream and the quota wall without a real Gemini call.
let MOCK_ANALYST = "ok"; // "ok" | "quota" | "empty"
let analystProxyHits = 0;
await ctx.route(/cloudfunctions\.net\/analyst/, async (route) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
  if (route.request().method() === "OPTIONS")
    return route.fulfill({ status: 204, headers: cors });
  analystProxyHits++;
  if (MOCK_ANALYST === "quota") {
    return route.fulfill({
      status: 429,
      headers: cors,
      contentType: "application/json",
      body: JSON.stringify({ error: "monthly analyst limit reached" }),
    });
  }
  if (MOCK_ANALYST === "empty") {
    return route.fulfill({
      status: 200,
      headers: { ...cors, "Cache-Control": "no-cache" },
      contentType: "text/event-stream",
      body: "data: [DONE]\n\n",
    });
  }
  return route.fulfill({
    status: 200,
    headers: { ...cors, "Cache-Control": "no-cache" },
    contentType: "text/event-stream",
    body:
      'data: {"text":"Insights\\n- Mocked proxy insight."}\n\n' +
      "data: [DONE]\n\n",
  });
});

// The project's card in the grid. Its name also appears in the brief above.
const projectCard = (p, name = "SampleTools") =>
  p.locator('div[role="button"]').filter({ hasText: name }).first();
const check = (ok, name) => console.log(ok ? `OK  ${name}` : `MISSING ${name}`);

// logged-out pass: the landing page (hero, pricing, GitHub CTAs)
await page.goto(TARGET);
// Headline and CTA text below track the landing rebuild that moved the
// branded page to the site root — updated here so the suite fails on real
// regressions rather than on copy this repo deliberately changed.
await page.waitForSelector("text=What happened in your Firebase projects, and what to do first.", { timeout: 20000 });
for (const needle of [
  "Deploy from GitHub ↗",
  "Read the source ↗",
  "Free forever if you self-host",
  "Free for three projects",
  "billed yearly",
  "7-day free trial",
  "$19 month-to-month",
  "Start free trial",
  "Up to 3 projects",
  "AGPL-3.0",
]) {
  const n = await page.getByText(needle).count();
  console.log(`${n > 0 ? "OK " : "MISSING"} landing: ${needle}`);
}
await page.screenshot({ path: "landing.png", fullPage: true });

await page.evaluate(() => {
  localStorage.setItem("aerie_token_v3", JSON.stringify({ token: "mock", exp: Date.now() + 3600000 }));
});
await page.reload();
await page.waitForSelector("text=SampleTools", { timeout: 20000 });

// free-tier gating (cloud builds only: NEXT_PUBLIC_AERIE_CLOUD=1) — fresh
// accounts land on Free; a locked range opens the upgrade modal; unlocking
// flips to Pro and the rest of the suite runs ungated.
console.log(
  (await page.getByText("Free plan · Upgrade").count()) > 0
    ? "OK  free-plan pill shown"
    : "MISSING free-plan pill"
);
// the watchdog is Pro-only on cloud: on Free it must offer the upgrade
// instead of the scan, and must not name/price any project.
console.log(
  (await page.getByText("Scan estate").count()) === 0 &&
    (await page.getByText("Unlock with Pro").count()) > 0
    ? "OK  watchdog locked on free tier"
    : "MISSING watchdog free-tier lock"
);
// the analyst is also Pro-only: on Free, opening a project's detail modal
// shows the upgrade pitch instead of a BYOK key field — no key input
// reachable without upgrading first.
await projectCard(page).click();
await page.waitForSelector("text=Breakdowns", { timeout: 20000 });
console.log(
  (await page.getByText("included with").count()) > 0 &&
    (await page.getByRole("button", { name: "Upgrade to Pro" }).count()) > 0
    ? "OK  analyst locked on free tier"
    : "MISSING analyst free-tier lock"
);
await page.locator("div.overlay-in").click({ position: { x: 5, y: 5 } });
await page.waitForSelector("div.overlay-in", { state: "detached", timeout: 10000 });
// project sort is Pro-only: the free tier's unlocked projects are pinned by
// the default "Users" ranking, so any other ordering must offer the upgrade
// rather than reshuffle which projects the free slots show.
await page.getByText("A–Z", { exact: true }).first().click();
await page.waitForSelector("text=Cloud Pro", { timeout: 10000 });
console.log("OK  locked sort opens upgrade modal");
// the modal closes on a backdrop click (no Escape handler) — hit a corner so
// the click lands on the overlay, not the panel that stops propagation.
await page.locator("div.overlay-in").click({ position: { x: 5, y: 5 } });
await page.waitForSelector("div.overlay-in", { state: "detached", timeout: 10000 });

await page.getByRole("button", { name: /^90d/ }).first().click();
await page.waitForSelector("text=Cloud Pro", { timeout: 10000 });
console.log("OK  locked range opens upgrade modal");

// the modal hands off to Stripe now — both advertised plans must be offered
for (const needle of ["Start 7-day trial", "Or $19 month-to-month"]) {
  const n = await page.getByText(needle).count();
  console.log(`${n > 0 ? "OK " : "MISSING"} checkout option: ${needle}`);
}

// a refused checkout must SAY so and hand the button back — a stuck
// "Opening checkout…" with no message is what shipped before.
MOCK_CHECKOUT_FAILS = true;
await page.getByText("Start 7-day trial").click();
await page.waitForSelector("text=confirmation had expired", { timeout: 10000 });
console.log("OK  refused checkout surfaces an error");
console.log(
  (await page.getByText("Opening checkout").count()) === 0
    ? "OK  checkout button recovers after failure"
    : "MISSING button stuck on 'Opening checkout…'"
);
MOCK_CHECKOUT_FAILS = false;
await page.getByRole("button", { name: /Start 7-day trial/ }).click();
await page.waitForURL(/checkout\.stripe\.com/, { timeout: 10000 });
console.log("OK  retry after failure reaches Stripe");
// Fresh navigation rather than goBack() + reload(). Coming back from the real
// checkout.stripe.com and then reloading restores this page from the
// back-forward cache, and against the live origin that intermittently crashes
// the renderer ("page.reload: Page crashed") several assertions later — the
// failure looked like a bug in whatever ran next. A clean goto costs one page
// load and removes the flake.
MOCK_TIER = "pro";
await page.goto(TARGET);
await page.waitForSelector("text=SampleTools", { timeout: 20000 });
// Entitlement arrives asynchronously (mint an identity token, then call
// /tier), so wait for the free pill to clear rather than sampling the instant
// the projects render — that only ever passed because the mock replied
// instantly.
await page
  .getByText("Free plan · Upgrade")
  .waitFor({ state: "detached", timeout: 15000 })
  .catch(() => {});
console.log(
  (await page.getByText("Free plan · Upgrade").count()) === 0
    ? "OK  pro granted by backend, pill gone"
    : "MISSING backend pro grant"
);

// billing watchdog: on-demand estate scan (plan + meters + spike flags)
await page.getByText("Scan estate").click();
await page.waitForSelector("text=est. usage cost across the estate", { timeout: 15000 });
for (const needle of ["Billing watchdog", "Blaze · pay-as-you-go", "1 spike", "Firestore reads ×"]) {
  const n = await page.getByText(needle).count();
  console.log(`${n > 0 ? "OK " : "MISSING"} watchdog: ${needle}`);
}
await page.screenshot({ path: "watchdog.png", fullPage: true });

await projectCard(page).click();
await page.waitForSelector("text=Breakdowns", { timeout: 20000 });

// AI analyst: Pro tier + no stored BYOK key (Step 2 dropped the localStorage
// injection) -> the included analyst calls the proxy. MOCK_ANALYST controls
// the mocked SSE outcome (route registered above).
MOCK_ANALYST = "ok";
const beforeHits = analystProxyHits;
await page.getByRole("button", { name: /Analyze this project/ }).click();
await page.waitForSelector("text=Mocked proxy insight", { timeout: 10000 });
console.log(
  analystProxyHits > beforeHits
    ? "OK  Pro analyst streams via the proxy"
    : "MISSING proxy stream"
);
await page.waitForTimeout(400);
const aiPanel = page
  .locator("div.modal-in > div")
  .filter({ has: page.getByText("AI analyst") })
  .last();
await aiPanel.screenshot({ path: "analyst-panel.png" });
// "Actions", "crawler noise" and "via Google Gemini" are dropped here on
// purpose, not to force green: they asserted on the fixed BYOK-Gemini fixture
// (INSIGHT_TEXT's Actions section, its crawler-noise bullet) and on the
// provider-attribution badge that only renders when aiKey is set. With Step 2
// removing the stored key, this path now runs the Pro-proxy stream (a single
// "Insights" line, no Actions section, no key -> no attribution badge), so
// none of those three can ever match here again. The rest of the pre-existing
// checks are provider-agnostic and still hold against the proxy response.
for (const needle of ["AI analyst", "Insights", "Analyze again"]) {
  const n = await page.getByText(needle).count();
  console.log(`${n > 0 ? "OK " : "MISSING"} ${needle}`);
}
const errCount = await page.getByText("stream ended without").count();
console.log(errCount === 0 ? "OK  no analyst error shown" : "MISSING clean finalMessage (error visible)");
await page.waitForTimeout(900);
await page.screenshot({ path: "live-modal.png", fullPage: true });

// quota overflow: the proxy's 429 reveals the BYOK key field
MOCK_ANALYST = "quota";
await page.getByRole("button", { name: /Analyze again/ }).click();
await page.waitForSelector("text=100 included analyses", { timeout: 10000 });
console.log(
  (await page.getByRole("button", { name: "Use my key" }).count()) > 0
    ? "OK  quota wall reveals BYOK overflow"
    : "MISSING quota overflow key field"
);

// empty-stream guard: a 200 with no text frames (just [DONE]) must surface a
// visible error, not a silently blank panel.
{
  const prevMockAnalyst = MOCK_ANALYST;
  MOCK_ANALYST = "empty";
  // aiText was cleared when the prior (quota) analyze() call started, so the
  // button reads "Analyze this project" again here, not "Analyze again".
  await page.getByRole("button", { name: /^Analyze/ }).click();
  await page.waitForSelector(
    "text=The analyst returned nothing — try again shortly.",
    { timeout: 10000 }
  );
  console.log(
    (await page
      .getByText("The analyst returned nothing — try again shortly.")
      .count()) > 0
      ? "OK  empty analyst stream surfaces an error"
      : "MISSING empty analyst stream error"
  );
  MOCK_ANALYST = prevMockAnalyst;
}

// stored BYOK key must take priority over the cloud proxy. With the quota
// wall still up (MOCK_ANALYST stays "quota"), save a Gemini-format key into
// the revealed overflow field and re-run: analyze() must now take the
// runAnalyst() (BYOK) branch, not runAnalystViaCloud(). If that priority were
// ever inverted or dropped, this re-run would still hit the proxy, get the
// same mocked 429, and analystProxyHits would climb -- exactly the bug where
// a Pro user's own key silently gets bypassed and OUR Gemini key gets billed
// (and their included quota consumed) instead.
const hitsBeforeByok = analystProxyHits;
await page.locator('input[type="password"]').fill("AQ.Ab8-mock-key");
await page.getByRole("button", { name: "Use my key" }).click();
await page.getByRole("button", { name: /^Analyze/ }).click();
let byokRendered = true;
try {
  await page.waitForSelector("text=Reddit-intercept strategy", { timeout: 10000 });
} catch {
  byokRendered = false;
}
console.log(
  byokRendered && analystProxyHits === hitsBeforeByok
    ? "OK  stored key bypasses the analyst proxy"
    : "MISSING stored key bypassed the analyst proxy (proxy call detected)"
);

// sanity: assert every panel title + a known row is present
// Unique 28-day people (mock: 217), never the sum of daily active users.
console.log(
  (await page.getByRole("dialog").getByText("217", { exact: true }).count()) > 0
    ? "OK  Active · 28d shows unique users"
    : "MISSING unique 28-day active users"
);

for (const needle of ["Pages", "Sources", "Countries", "Devices", "Operating systems", "/app/estimate", "google", "United States", "desktop", "Linux", "7 online", "Events", "page_view", "estimate_created", "Count"]) {
  const n = await page.getByText(needle).count();
  console.log(`${n > 0 ? "OK " : "MISSING"} ${needle}`);
}

// per-project billing panel inside the modal
for (const needle of ["Billing watchdog · 28d", "Function invocations", "est. usage cost · list prices"]) {
  const n = await page.getByText(needle).count();
  console.log(`${n > 0 ? "OK " : "MISSING"} modal billing: ${needle}`);
}

// scroll the fixed overlay so the Traffic sources grid is in view
await page.getByText("Breakdowns").first().scrollIntoViewIfNeeded();
await page.waitForTimeout(400);
await page.screenshot({ path: "live-sources.png" });

// also flip the range to 7d and confirm it refetches without error
await page.locator("div.modal-in").getByText("7d", { exact: true }).first().click();
await page.waitForTimeout(1200);
await page.getByText("Breakdowns").first().scrollIntoViewIfNeeded();
await page.screenshot({ path: "live-sources-7d.png" });
const label = await page.getByText("Breakdowns · 7d").count();
console.log(label > 0 ? "OK  range label switched to 7d" : "MISSING 7d range label");

// chart metric toggle: Traffic <-> Signups on the same date axis
const modal = page.locator("div.modal-in");
console.log(
  (await modal.getByText("Traffic · active users").count()) > 0
    ? "OK  chart defaults to traffic"
    : "MISSING traffic chart default"
);
await modal.getByRole("button", { name: "Signups", exact: true }).click();
await page.waitForTimeout(400);
console.log(
  (await modal.getByText("Signups · new accounts").count()) > 0
    ? "OK  signups toggle switches chart"
    : "MISSING signups chart label"
);
console.log(
  (await modal.getByText("Sign-in methods · all time").count()) > 0
    ? "OK  sign-in methods tile in breakdowns grid"
    : "MISSING sign-in methods tile"
);
await modal.getByText("Signups · new accounts").scrollIntoViewIfNeeded();
await page.waitForTimeout(300);
await page.screenshot({ path: "signups-toggle.png" });

// element screenshot of the sources section itself (scroll can't clip it)
const section = page
  .locator("div.modal-in > div")
  .filter({ has: page.getByText("Breakdowns") })
  .last();
await section.screenshot({ path: "live-sources-panels.png" });
// "+N new users since you last checked" badge on the project cards.
//
// Storage is localStorage (deliberately — a server-side baseline would break
// the "stores nothing but your email and plan" promise), so the harness seeds
// the baseline directly rather than waiting a day.
//
// This runs on a throwaway page that is closed afterwards. The checks need
// repeated reloads to prove the badge survives one, and against the live
// origin — which loads Google Identity Services and Stripe.js on every load,
// unlike a local static build — that much reloading destabilises the renderer
// and crashes it several steps later, in the checkout section. Isolating the
// reloads keeps the cost contained instead of leaving a delayed landmine for
// whoever next touches this file.
{
  const dp = await ctx.newPage();
  await dp.goto(TARGET);
  await dp.waitForSelector("text=SampleTools", { timeout: 20000 });

  // The main page's load already banked a baseline for this origin, so clear
  // it to get a genuine never-seen-before state.
  await dp.evaluate(() => localStorage.removeItem("aerie_user_baselines_v1"));
  await dp.reload();
  await dp.waitForSelector("text=SampleTools", { timeout: 20000 });
  console.log(
    (await dp.getByTitle(/new since you last checked/).count()) === 0
      ? "OK  no delta badge on a first-ever sighting"
      : "MISSING first sight must be silent (badge shown with no baseline)"
  );

  // Pretend yesterday's visit saw 828 of the fixture's 830 users.
  await dp.evaluate(() => {
    const d = new Date(Date.now() - 86400000);
    const p = (n) => String(n).padStart(2, "0");
    localStorage.setItem(
      "aerie_user_baselines_v1",
      JSON.stringify({
        "sample-tools-prod": {
          baseline: 828,
          lastSeenCount: 828,
          lastSeenDay: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`,
        },
      })
    );
  });
  await dp.reload();
  await dp.waitForSelector("text=SampleTools", { timeout: 20000 });
  console.log(
    (await dp.getByTitle("2 new since you last checked").count()) > 0
      ? "OK  delta badge shows +2 against yesterday's baseline"
      : "MISSING +2 delta badge"
  );
  await dp
    .locator('div[role="button"]')
    .filter({ hasText: "SampleTools" })
    .first()
    .screenshot({ path: "delta-badge.png" });

  // The regression the two-field storage model exists to prevent: refreshing
  // on the same day must not consume the badge.
  await dp.reload();
  await dp.waitForSelector("text=SampleTools", { timeout: 20000 });
  console.log(
    (await dp.getByTitle("2 new since you last checked").count()) > 0
      ? "OK  same-day reload keeps the delta badge"
      : "MISSING badge survived reload (baseline advanced too early)"
  );

  // localStorage is shared across pages on this origin — leave it clean.
  await dp.evaluate(() => localStorage.removeItem("aerie_user_baselines_v1"));
  await dp.close();
}

// ── weekly brief and funnel ─────────────────────────────────────────────────
// Its own page and project list: one of each kind, so every state shows.
{
  const flat = (n) => ({
    source: { google: [n, n], "(direct)": [n / 2, n / 2] },
    page: { "/": [n, n] }, country: { Canada: [n, n] }, device: { mobile: [n, n] },
  });
  const many = (a, b, extra) => ({
    source: { bing: [a, b], google: [120, 118] },
    page: { "/guides/how-to-fold-a-paper-kite-that-really-flies": [a, b], "/": [120, 118] },
    country: { Germany: [a * 0.6, b * 0.6], France: [a * 0.4, b * 0.4] },
    device: { mobile: [a, b], desktop: [120, 118] },
    ...extra,
  });
  PROJECTS = [
    d,
    { id: "paper-kites-demo", name: "Paper Kites", number: "2", prop: "300002", brief: many(60, 300, { funnel: { visit: [1500, 1600], events: { sign_up: [90, 96], activate: [40, 44], purchase: [9, 8] } } }) },
    { id: "north-ledger-demo", name: "North Ledger", number: "3", prop: "300003", brief: { ...flat(200), funnel: { visit: [900, 880], events: {} } } },
    { id: "tiny-tides-demo", name: "Tiny Tides", number: "4", prop: "300004", brief: { ...flat(6), funnel: { visit: [22, 20], events: {} } } },
    { id: "blue-lantern-demo", name: "Blue Lantern", number: "5", prop: "300005", brief: { ...flat(320), auto: ["(direct)", "Farville", 420, 0, 0, 0], funnel: { visit: [1200, 1180], events: { sign_up: [150, 149], activate: [70, 71], purchase: [20, 19] } } } },
    { id: "old-orchard-demo", name: "Old Orchard", number: "6", prop: "300006", brief: { source: {}, page: {}, country: {}, device: {}, funnel: { visit: [0, 0], events: {} } } },
    { id: "quiet-otter-demo", name: "Quiet Otter", number: "7", prop: "300007", brief: { ...flat(150), funnel: { visit: [600, 590], events: {} } } },
    { id: "plain-harbor-demo", name: "Plain Harbor", number: "8", prop: null },
  ];
  hostingReleases = [
    { type: "DEPLOY", releaseTime: new Date(Date.now() - 5 * 86400000).toISOString() },
    { type: "ROLLBACK", releaseTime: new Date(Date.now() - 4 * 86400000).toISOString() },
  ];
  failBriefs.add("300007");
  failBreakdowns.add("300007");
  failAuth.add("north-ledger-demo");
  const bp = await ctx.newPage();
  bp.on("pageerror", (e) => console.log("MISSING no page crash:", e.message));
  const shot = async (name) => {
    for (const width of [390, 1440]) {
      await bp.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      await bp.waitForTimeout(250);
      await bp.screenshot({ path: `${name}-${width}.png` });
    }
  };
  // Nothing may push the page (or the open project window) sideways.
  const fits = async (name) => {
    for (const width of [360, 390, 1440]) {
      await bp.setViewportSize({ width, height: 900 });
      await bp.waitForTimeout(300); // charts re-measure after a resize
      const over = await bp.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll('[role="dialog"]')]
          .some((e) => e.scrollWidth > e.clientWidth));
      check(!over, `${name}: no sideways scroll at ${width}px`);
    }
  };
  await bp.goto(TARGET);
  const estate = bp.getByRole("region", { name: "What happened and what to do" });
  // All six: the plan (Pro) loads after the first three free projects show.
  await estate.getByRole("button", { name: /^Show all 6/ }).waitFor({ timeout: 30000 });
  check((await estate.getByText(/Paper Kites is down.*SampleTools is up/).count()) === 1, "estate brief: headline names what moved");
  check((await estate.locator("li").count()) === 5, "estate brief: five rows at first");
  await shot("brief-estate");
  await estate.getByRole("button", { name: /^Show all 6/ }).click();
  check((await estate.locator("li").count()) === 6, "estate brief: show all");
  for (const t of ["Steady", "Too few", "No visits"])
    check((await estate.getByText(t, { exact: true }).count()) > 0, `estate brief: "${t}" mark`);
  check((await estate.locator("li").filter({ hasText: "Quiet Otter" }).count()) === 0 &&
    (await estate.getByText(/Couldn.t read 1 project/).count()) === 1, "failed batch is an error, not a row");
  check((await estate.getByText(/1 project without Google Analytics/).count()) === 1, "projects without Analytics are counted");
  // The last row, pinned, comes first and stays there without "Show all".
  const last = estate.locator("li").last();
  const pinName = await last.getByRole("button", { name: /at the top$/ }).getAttribute("aria-label");
  const pin = estate.getByRole("button", { name: pinName, exact: true });
  const first = () => estate.locator("li").first().getByRole("button", { name: pinName, exact: true }).count();
  await pin.click();
  check((await first()) === 1 && (await pin.getAttribute("aria-pressed")) === "true", "a pinned project moves to the top");
  await bp.reload();
  await estate.getByRole("button", { name: /^Show all 6/ }).waitFor({ timeout: 30000 });
  check((await first()) === 1 && (await estate.locator("li").count()) === 5, "and is still there after a reload");
  await fits("estate");
  await pin.click();
  check((await first()) === 0, "unpinning puts it back");
  await estate.getByRole("button", { name: /^Show all 6/ }).click();

  await bp.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(TARGET).origin });
  await estate.getByRole("button", { name: "Ask Claude" }).click();
  await estate.getByText("Copied. Paste it into Claude").waitFor({ timeout: 5000 });
  const clip = await bp.evaluate(() => navigator.clipboard.readText());
  check(clip.includes("Paper Kites") && clip.includes("growth analyst"), "Ask Claude copies the briefs");
  await bp.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error("blocked")); });
  await estate.getByRole("button", { name: "Ask Claude" }).click();
  await estate.locator("textarea").waitFor({ timeout: 5000 });
  check((await estate.locator("textarea").inputValue()).includes("Paper Kites"), "blocked clipboard shows the text instead");

  // A failing project says so in its own window too, then recovers.
  const dialog = bp.getByRole("dialog");
  const closeDialog = async () => {
    await bp.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
  };
  await projectCard(bp, "Quiet Otter").click();
  await dialog.getByText(/Couldn.t load this summary/).waitFor({ timeout: 15000 });
  check((await dialog.getByText(/No visits/).count()) === 0, "failed batch never says no visits");
  await dialog.getByText(/Couldn.t load pages, sources and events/).waitFor({ timeout: 15000 });
  check(true, "failed breakdowns show an error line");
  await shot("brief-failed");
  await closeDialog();
  failBriefs.clear();
  failBreakdowns.clear();
  await estate.getByRole("button", { name: "Try again" }).click();
  await estate.getByRole("button", { name: /^Show (all 7|fewer)/ }).waitFor({ timeout: 15000 });
  check((await estate.getByText(/Couldn.t read/).count()) === 0, "retry recovers the failed project");

  // Visits that look automated are shown and left out of the rates.
  await projectCard(bp, "Blue Lantern").click();
  await dialog.getByText(/visitors in the last 28 days look automated/).waitFor({ timeout: 15000 });
  check((await dialog.getByText("about 420 look automated").count()) >= 1, "automated visitors shown beside the total");
  check((await dialog.getByText(/leaving out about 420/).count()) === 1, "drop-off leaves automated visitors out");
  await shot("brief-automated");
  await fits("automated visitors");
  await closeDialog();

  // A failed account count is unknown, and the card's retry corrects the brief.
  const signups = dialog.getByRole("region", { name: "From visit to paid" }).locator("li").filter({ hasText: "Signed up" });
  await projectCard(bp, "North Ledger").click();
  await signups.getByText("unknown").waitFor({ timeout: 15000 });
  check((await dialog.getByText(/“sign_up” when/).count()) === 0, "failed account count is unknown, not untracked");
  await closeDialog();
  failAuth.clear();
  await projectCard(bp, "North Ledger").getByText(/failed . retry/).click();
  await projectCard(bp, "North Ledger").getByText(/failed . retry/).waitFor({ state: "detached", timeout: 15000 });
  await projectCard(bp, "North Ledger").click();
  await signups.getByText("from Firebase Auth").waitFor({ timeout: 15000 });
  check(true, "retry corrects the signup number in the brief");
  await closeDialog();

  // Project window: brief, evidence, funnel.
  await estate.locator("li").filter({ hasText: "Paper Kites" }).getByRole("button").first().click();
  const week = dialog.getByRole("region", { name: "This week" });
  const funnel = dialog.getByRole("region", { name: "From visit to paid" });
  await week.waitFor({ timeout: 15000 });
  for (const t of [/Visits are down/, /Biggest drop-off/, /Do this next/, /A site release went out/])
    check((await week.getByText(t).count()) > 0, `project brief: ${t.source}`);
  await dialog.evaluate((e) => (e.scrollTop = 0));
  await shot("brief-project");
  await week.getByRole("button", { name: "See the numbers" }).click();
  check((await week.locator("table").count()) === 5 &&
    (await week.getByText("(behind the advice)").count()) === 1, "project brief: evidence tables");
  await bp.waitForTimeout(700);
  await shot("brief-evidence");
  await funnel.scrollIntoViewIfNeeded();
  await funnel.screenshot({ path: "brief-funnel-1440.png" });
  await fits("project window");
  await bp.setViewportSize({ width: 360, height: 800 });
  await funnel.screenshot({ path: "brief-funnel-360.png" });
  await closeDialog();
  await bp.setViewportSize({ width: 390, height: 844 });

  await projectCard(bp, "North Ledger").click();
  await funnel.waitFor({ timeout: 15000 });
  check((await funnel.getByText("from Firebase Auth").count()) === 1, "funnel: signups from Firebase Auth");
  check((await funnel.locator("ol").getByText("not tracked", { exact: true }).count()) === 2, "funnel: not tracked, never 0");
  await closeDialog();

  // Own event names: saved per account and project, and read again at once.
  await projectCard(bp).click();
  await funnel.waitFor({ timeout: 15000 });
  check((await funnel.locator("li").filter({ hasText: "Activated" }).getByText("not tracked").count()) === 1, "funnel: activation starts not tracked");
  await funnel.getByRole("button", { name: "Event names" }).click();
  await funnel.getByLabel("Activated", { exact: true }).fill("not a name");
  await funnel.getByRole("button", { name: "Save" }).click();
  check((await funnel.getByText(/Check the name for/).count()) === 1, "event names: a bad name is refused");
  await funnel.getByLabel("Activated", { exact: true }).fill("workspace_ready");
  await funnel.getByRole("button", { name: "Save" }).click();
  await funnel.locator("li").filter({ hasText: "Activated" }).getByText("31", { exact: true }).waitFor({ timeout: 15000 });
  check(true, "event names: saved name is used");
  await funnel.getByRole("button", { name: "Save" }).scrollIntoViewIfNeeded();
  await shot("brief-event-names");
  await fits("event names");
  // A step counted wrongly until last week: its number stays, nothing uses it.
  const from = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
  await funnel.getByLabel("Correct from (optional)").first().fill(from);
  await funnel.getByRole("button", { name: "Save" }).click();
  await funnel.locator("li").filter({ hasText: "Signed up" }).getByText(/^correct from /).waitFor({ timeout: 15000 });
  check((await bp.getByText(/You marked “.+” as correct from/).count()) >= 1, "correct from: the brief says what is left out");
  await shot("brief-correct-from");
  await fits("correct from");
  await bp.evaluate(() =>
    Object.keys(localStorage).filter((k) => k.startsWith("aerie_event_names")).forEach((k) => localStorage.removeItem(k)));
  await bp.close();
}

// Aerie's backend only ever gets the identity-only token. When there is none,
// the last confirmed plan stays and the page says it could not confirm it.
{
  PROJECTS = [d];
  const tp = await ctx.newPage();
  const say = (ok, what) => console.log(`${ok ? "OK " : "MISSING"} ${what}`);
  const open = async (mode, { plan, ageDays = 0, width = 1440 } = {}) => {
    await tp.setViewportSize({ width, height: 900 });
    // A page without Aerie on it, so a check still running cannot save over this.
    await tp.goto(new URL("/robots.txt", TARGET).href);
    await tp.evaluate(([m, p, at]) => {
      localStorage.setItem("aerie_token_v3", JSON.stringify({ token: "mock", exp: Date.now() + 3600000 }));
      localStorage.setItem("aerie_id_token_v1", JSON.stringify({ token: "old-wide", exp: Date.now() + 3600000 }));
      localStorage.removeItem("aerie_id_token_v2");
      localStorage.removeItem("aerie_plan_v1");
      if (p) localStorage.setItem("aerie_plan_v1", JSON.stringify({ email: "russ@aerie.dev", tier: p, at }));
      localStorage.setItem("mock_gis", m);
    }, [mode, plan, Date.now() - ageDays * 86400000]);
    await tp.goto(TARGET);
    await projectCard(tp).waitFor({ timeout: 20000 });
  };
  const note = tp.getByText("Couldn't confirm your plan");
  const free = tp.getByText("Free plan · Upgrade");
  const ask = tp.getByText("Already on Pro?");
  const upgrade = tp.getByRole("button", { name: "Upgrade", exact: true });
  MOCK_TIER = "pro";

  // Confirmed days ago: nothing to ask, although Google won't answer.
  await open("click", { plan: "pro", ageDays: 4 });
  await tp.waitForFunction(() => window.gisAsked?.length > 0);
  await tp.waitForTimeout(1500);
  say((await note.count()) + (await ask.count()) + (await free.count()) + (await upgrade.count()) === 0, "a Pro plan confirmed days ago is not asked about again");
  // Confirmed in another tab while this one shows Free: Refresh shows Pro.
  await open("click", { plan: "free" });
  await ask.waitFor({ timeout: 15000 });
  await tp.evaluate(() => localStorage.setItem("aerie_plan_v1", JSON.stringify({ email: "russ@aerie.dev", tier: "pro", at: Date.now() })));
  await tp.getByRole("button", { name: "Refresh" }).click();
  await upgrade.waitFor({ state: "detached", timeout: 15000 });
  say((await free.count()) + (await ask.count()) + (await note.count()) === 0, "a plan confirmed in another tab shows as Pro, never as Free");
  await open("click", { plan: "free" });
  await ask.waitFor({ timeout: 15000 });
  say(true, "someone last seen on Free can still say they are on Pro");

  await open("click", { plan: "pro", ageDays: 6 });
  await note.waitFor({ timeout: 15000 });
  say((await free.count()) === 0, "blocked window: the last known Pro plan stays");
  const asked = await tp.evaluate(() => window.gisAsked);
  say(asked.length > 0 && asked.every((a) => a.granted === false && a.scope === "openid email profile" && a.hint === "russ@aerie.dev"), "asks Google for identity only, for this account");
  for (const w of [360, 390, 1440]) {
    await tp.setViewportSize({ width: w, height: 900 });
    await tp.waitForTimeout(300); // charts re-measure after a resize
    say(await tp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `plan note: no sideways scroll at ${w}px`);
    if (w !== 360) await tp.screenshot({ path: `plan-note-${w}.png` });
  }
  await tp.getByRole("button", { name: "Confirm with Google" }).click();
  await note.waitFor({ state: "detached", timeout: 15000 });
  say((await free.count()) === 0, "a click confirms the plan");

  await open("click", { plan: "pro", ageDays: 8 });
  await ask.waitFor({ timeout: 15000 });
  say((await upgrade.count()) === 1 && (await free.count()) === 0, "a plan confirmed over a week ago is not trusted");

  for (const mode of ["wide", "other", "hang"]) {
    await open(mode, { plan: "pro", ageDays: 6 });
    await note.waitFor({ timeout: 15000 });
    say((await free.count()) === 0, `Google answers "${mode}": nothing sent, plan unconfirmed`);
  }
  // Google does not say who is signed in: unknown, and one click settles it.
  noUserInfo = true;
  await open("click");
  await ask.waitFor({ timeout: 15000 });
  say((await free.count()) === 0, "unknown person is not called free");
  await upgrade.click();
  for (const again of ["", " twice"]) {
    await tp.getByRole("button", { name: /Start 7-day trial/ }).click();
    await tp.getByText(/didn't say who is signed in/).waitFor({ timeout: 15000 });
    await tp.getByRole("button", { name: /Start 7-day trial/ }).waitFor({ timeout: 5000 });
    say(true, `checkout without a person fails and can be retried${again}`);
  }
  await tp.getByRole("button", { name: "Close" }).click();
  noUserInfo = false;
  await tp.getByRole("button", { name: "Confirm with Google" }).click();
  await ask.waitFor({ state: "detached", timeout: 15000 });
  await tp.waitForTimeout(500);
  say((await free.count()) === 0 && (await upgrade.count()) === 0, "one click confirms Pro");
  // A reload keeps knowing who it is.
  noUserInfo = true;
  await tp.evaluate(() => { localStorage.removeItem("aerie_id_token_v2"); });
  await tp.reload();
  await projectCard(tp).waitFor({ timeout: 20000 });
  await tp.waitForTimeout(3000);
  say((await upgrade.count()) + (await free.count()) + (await ask.count()) + (await note.count()) === 0, "user info failing after a reload keeps the known Pro plan");
  noUserInfo = false;

  // Signing out while Google is still answering sends and saves nothing.
  const posts = () => backendPosts;
  await open("slow", { plan: "pro" });
  const before = posts();
  await tp.getByRole("button", { name: "Disconnect" }).click();
  await tp.waitForTimeout(3500);
  say(posts() === before && (await tp.evaluate(() => localStorage.getItem("aerie_id_token_v2"))) === null, "sign-out drops a late answer");

  // A click for one account is still open when another account signs in.
  const expire = () => tp.evaluate(() => {
    const t = JSON.parse(localStorage.getItem("aerie_token_v3"));
    localStorage.setItem("aerie_token_v3", JSON.stringify({ ...t, exp: 1 }));
  });
  const refresh = tp.getByRole("button", { name: "Refresh" });
  await open("click", { plan: "pro", ageDays: 6 });
  await note.waitFor({ timeout: 15000 });
  await tp.evaluate(() => { localStorage.setItem("mock_gis", "slow"); localStorage.setItem("mock_who", "b"); });
  await tp.getByRole("button", { name: "Confirm with Google" }).click();
  await expire();
  await refresh.click();
  await free.waitFor({ timeout: 15000 });
  await tp.waitForTimeout(3500);
  say((await free.count()) === 1 && (await tp.getByText("b@other.dev").count()) > 0, "another account never gets the first one's plan");
  // The hourly renewal, and Google does not say whose it is.
  await tp.evaluate(() => { localStorage.setItem("mock_gis", "ok"); localStorage.removeItem("mock_who"); });
  await open("ok");
  await tp.waitForTimeout(800);
  noUserInfo = true;
  await expire();
  await refresh.click();
  await ask.waitFor({ timeout: 15000 });
  say((await free.count()) === 0 && (await tp.getByText("Checking your plan").count()) === 0, "a failed renewal ends in unknown, not in checking");
  noUserInfo = false;
  await tp.getByRole("button", { name: "Confirm with Google" }).click();
  await ask.waitFor({ state: "detached", timeout: 15000 });
  await upgrade.waitFor({ state: "detached", timeout: 15000 }); // "Checking…" comes first
  say((await upgrade.count()) === 0 && (await free.count()) === 0, "and one click brings Pro back");
  // Signing out with Google's sign-in window still open.
  await tp.evaluate(() => localStorage.setItem("mock_wait", "2000"));
  await expire();
  await refresh.click();
  await tp.getByRole("button", { name: "Disconnect" }).click();
  await tp.waitForTimeout(2800);
  say((await tp.evaluate(() => localStorage.getItem("aerie_token_v3"))) === null, "signing out drops a sign-in that was still open");
  await tp.evaluate(() => localStorage.removeItem("mock_wait"));

  gisBlocked = true;
  await open("off");
  await ask.waitFor({ timeout: 15000 });
  await upgrade.click();
  await tp.getByRole("button", { name: /Start 7-day trial/ }).click();
  await tp.getByText(/Google didn't confirm who you are/).waitFor({ timeout: 15000 });
  say(true, "checkout without an identity token says so");
  gisBlocked = false;
  await tp.evaluate(() => localStorage.setItem("mock_gis", "click"));
  MOCK_TIER = "free";
  await tp.getByRole("button", { name: /Start 7-day trial/ }).click();
  await tp.waitForURL(/checkout\.stripe\.com/, { timeout: 15000 });
  say(true, "checkout works once Google confirms");
  say(sentToBackend.has("id-only") && [...sentToBackend].every((t) => t === "id-only" || t === "id-b"), `backend only ever got the identity-only token (${[...sentToBackend].join(", ")})`);
  await tp.close();
}

console.log("DONE");
await browser.close();
