// Data-accuracy tests for the live reader. Run: node --test web/lib/live.test.mts
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";

const live = await import("./live.ts");

type Reply = { status?: number; body: any };
let calls: { url: string; body: any; quota: boolean }[] = [];
function mock(handler: (c: (typeof calls)[number]) => Reply) {
  (globalThis as any).fetch = async (url: string, init: any) => {
    const c = {
      url,
      body: init?.body ? JSON.parse(init.body) : null,
      quota: "X-Goog-User-Project" in init.headers,
    };
    calls.push(c);
    const { status = 200, body } = handler(c);
    return new Response(JSON.stringify(body), { status });
  };
}
const fail = (status: number, message: string): Reply => ({
  status,
  body: { error: { message } },
});
beforeEach(() => {
  calls = [];
  live.resetLiveErrors();
});

const DAY = 86_400_000;
const daily: Reply = {
  body: {
    metadata: { timeZone: "Asia/Tokyo" },
    rows: Array.from({ length: 28 }, (_, i) => ({
      dimensionValues: [{ value: live.ymd(new Date(Date.now() - (28 - i) * DAY)) }],
      metricValues: ["10", "1", "5", "3"].map((value) => ({ value })),
    })),
  },
};
const isDaily = (c: any) => c.body.dimensions?.[0]?.name === "date";

test("28-day active users is GA4's unique count, not the sum of days", async () => {
  mock((c) =>
    isDaily(c) ? daily : { body: { rows: [{ metricValues: [{ value: "12" }] }] } }
  );
  const t = await live.fetchTraffic("t", "1", "p");
  assert.equal(t!.totals.activeUsers, 12);
  assert.equal(t!.totals.newUsers, 28);
  assert.equal(t!.timeZone, "Asia/Tokyo");
});

test("a failed total is null and keeps the daily series", async () => {
  mock((c) => (isDaily(c) ? daily : fail(403, "denied")));
  const t = await live.fetchTraffic("t", "1", "p");
  assert.equal(t!.totals.activeUsers, null);
  assert.equal(t!.series.length, live.TRAFFIC_DAYS);
  assert.equal(live.liveErrors[0].api, "traffic-total");
});

test("estate active users: sums known projects and reports missing ones", () => {
  const p = (n: number | null) =>
    ({ traffic: { totals: { activeUsers: n } } }) as any;
  const active = (ps: any[]) => live.estateTotals(ps).active28d;
  assert.deepEqual(active([p(3), p(null), { traffic: null }]), { value: 3, missing: 1 });
  assert.equal(active([p(null)]).value, null);
  assert.equal(active([]).value, 0);
  // Linked but failed is missing; not linked is not.
  const failed = { traffic: null, firestore: null, unread: { users: true, documents: true, traffic: true } };
  assert.deepEqual(active([p(40), failed]), { value: 40, missing: 1 });
  const all = live.estateTotals([failed] as any[]);
  for (const t of Object.values(all)) assert.deepEqual(t, { value: null, missing: 1 });
});

test("days follow the property's timezone, with UTC fallback", () => {
  const ms = Date.UTC(2026, 2, 10, 3); // still Mar 9 in Los Angeles
  assert.equal(live.dayKeyer("America/Los_Angeles")(ms), "20260309");
  assert.equal(live.dayKeyer("Asia/Tokyo")(ms), "20260310");
  assert.equal(live.dayKeyer("Not/AZone")(ms), "20260310");
  assert.equal(live.dayKeyer()(ms), "20260310");
});

test("yesterday is right late on a 25-hour DST day", () => {
  // Nov 1 2026 23:30 PST; 24 hours earlier is still Nov 1 (00:30 PDT).
  const now = Date.UTC(2026, 10, 2, 7, 30);
  assert.equal(live.yesterdayIn("America/Los_Angeles", now), "20261031");
});

test("anonymous accounts are counted apart from signups", () => {
  const createdAt = String(Date.UTC(2026, 2, 10, 3));
  const b = live.summarizeAccounts(
    [
      { createdAt },
      { createdAt, email: "x" },
      { createdAt, phoneNumber: "1" },
      { createdAt, customAuth: true },
      { createdAt, providerUserInfo: [{ providerId: "google.com" }] },
    ],
    5,
    "America/Los_Angeles"
  );
  assert.equal(b.anonymous, 1);
  assert.deepEqual(b.signupsByDay, [{ date: "20260309", count: 4 }]);
  assert.deepEqual(b.signupsByMonth, [{ month: "2026-03", count: 4 }]);
  assert.equal(b.knownAfter, null);
});

// `n` accounts, newest first, one every `gap` ms, served by offset/limit the
// way the API does (recordsCount = accounts in this response only).
function accounts(n: number, gap: number, extra: (i: number) => any = () => ({ email: "x" })) {
  const now = Date.now();
  const all = Array.from({ length: n }, (_, i) => ({
    localId: `u${i}`,
    createdAt: String(now - i * gap),
    ...extra(i),
  }));
  return (c: any): Reply => {
    const userInfo = all.slice(+c.body.offset, +c.body.offset + +c.body.limit);
    return { body: { recordsCount: String(userInfo.length), userInfo } };
  };
}

test("signups page past the newest 500 until everything is read", async () => {
  mock(accounts(1200, 60_000));
  const b = await live.fetchAuthBreakdown("t", "p", { userCount: 1200 });
  assert.equal(calls.length, 3);
  assert.equal(b!.capped, false);
  assert.equal(b!.signupsByDay.reduce((s, d) => s + d.count, 0), 1200);
});

test("paging stops at the cap, or once the chart's days are covered", async () => {
  mock(accounts(9000, 1000));
  const busy = await live.fetchAuthBreakdown("t", "p", { userCount: 9000 });
  assert.equal(calls.length, 10);
  assert.deepEqual([busy!.capped, busy!.read, busy!.total], [true, 5000, 9000]);
  assert.ok(busy!.knownAfter);
  calls = [];
  mock(accounts(9000, DAY / 2)); // 500 accounts = 250 days
  const slow = await live.fetchAuthBreakdown("t", "p", { userCount: 9000 });
  assert.equal(calls.length, 1);
  assert.equal(slow!.capped, true);
});

test("knownAfter is the oldest account read, anonymous or not", () => {
  const at = (d: number) => String(Date.UTC(2026, 2, d));
  const b = live.summarizeAccounts([{ createdAt: at(9), email: "x" }, { createdAt: at(2) }], 9);
  assert.equal(b.knownAfter, "20260302");
});

test("a later page failing keeps what was read, marked capped", async () => {
  const ok = accounts(1200, 60_000);
  mock((c) => (c.body.offset === "0" ? ok(c) : fail(500, "boom")));
  const b = await live.fetchAuthBreakdown("t", "p", { userCount: 1200 });
  assert.deepEqual([b!.read, b!.capped], [500, true]);
});

test("a signup landing between pages isn't double counted", async () => {
  const ok = accounts(700, 60_000);
  mock((c) =>
    c.body.offset === "0" ? ok(c) : ok({ body: { offset: 499, limit: 500 } })
  );
  const b = await live.fetchAuthBreakdown("t", "p", { userCount: 700 });
  assert.equal(b!.read, 700);
});

test("a failed collection count makes the document total unknown", async () => {
  mock((c) => {
    if (c.url.endsWith(":listCollectionIds"))
      return { body: { collectionIds: ["a", "big"] } };
    const id = c.body.structuredAggregationQuery.structuredQuery.from[0].collectionId;
    return id === "big"
      ? fail(504, "deadline")
      : { body: [{ result: { aggregateFields: { c: { integerValue: "5" } } } }] };
  });
  const f = await live.fetchFirestore("t", "p");
  assert.equal(f!.totalDocuments, null);
  assert.equal(f!.collections[0].count, 5);
});

test("a transient 429 is retried", async () => {
  mock(() =>
    calls.length === 1 ? fail(429, "quota") : { body: { recordsCount: "7" } }
  );
  assert.equal(await live.fetchUserCount("t", "p"), 7);
});

test("the no-quota-header fallback doesn't hide a rate limit", async () => {
  mock((c) => (c.quota ? fail(429, "exhausted") : fail(403, "SERVICE_DISABLED")));
  assert.equal(await live.fetchRealtimeUsers("t", "1", "p"), null);
  assert.match(live.liveErrors[0].detail, /^429/);
});

test("service lists read every page", async () => {
  mock((c) => ({
    body: c.url.includes("/functions?")
      ? c.url.includes("pageToken=n")
        ? { functions: [{ name: "x/b" }] }
        : { functions: [{ name: "x/a" }], nextPageToken: "n" }
      : {},
  }));
  const s = await live.fetchProjectServices("t", "p");
  assert.deepEqual(s.functions!.names, ["a", "b"]);
});

test("totals Google withheld are unknown, not zero", async () => {
  const metadata = { subjectToThresholding: true };
  mock((c) => (isDaily(c) ? daily : { body: { metadata } }));
  const some = await live.fetchTraffic("t", "1", "p");
  assert.equal(some!.totals.activeUsers, null);
  mock(() => ({ body: { metadata } }));
  const none = await live.fetchTraffic("t", "1", "p");
  assert.deepEqual(none!.totals, { activeUsers: null, newUsers: null, events: null, views: null });
  const all = live.estateTotals([{ userCount: 1, firestore: null, traffic: none } as any]);
  assert.deepEqual([all.active28d, all.events28d], [{ value: null, missing: 1 }, { value: null, missing: 1 }]);
  mock(() => ({ body: {} }));
  const quiet = await live.fetchTraffic("t", "1", "p");
  assert.deepEqual(quiet!.totals, { activeUsers: 0, newUsers: 0, events: 0, views: 0 });
});
