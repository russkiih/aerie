// Tests for the insight engine. Run from web/: node --test lib/insights.test.mts
import test from "node:test";
import assert from "node:assert/strict";
import { buildBrief, buildEstateBrief, buildPrompt, cleanLabel, insightRequests } from "./insights.mjs";

const NOW = Date.parse("2026-06-15T12:00:00Z");
const key = (ago: number) => new Date(NOW - ago * 86_400_000).toISOString().slice(0, 10).replace(/-/g, "");
const row = (d: string[], m: number[]) => ({
  dimensionValues: d.map((value) => ({ value })),
  metricValues: m.map((v) => ({ value: String(v) })),
});
const daily = (f: (ago: number) => number, engaged = 0.5) => ({
  metadata: { timeZone: "UTC" },
  rows: Array.from({ length: 35 }, (_, i) => 35 - i)
    .filter((ago) => f(ago) > 0)
    .map((ago) => row([key(ago)], [f(ago), Math.round(f(ago) * engaged), Math.round(f(ago) * 40)])),
});
// [label, this week, a normal week, engaged share this week]
type Seg = [string, number, number, number?];
const seg = (rows: Seg[]) => ({
  rows: rows.flatMap(([l, c, n, e = 0.5]) => [row([l, "cur"], [c, c * e]), row([l, "weeks12"], [n * 2, n]), row([l, "week3"], [n, n / 2]), row([l, "week4"], [n, n / 2])]),
});
function make(o: {
  days?: (ago: number) => number; source?: Seg[]; page?: Seg[]; country?: Seg[]; device?: Seg[];
  users?: [number, number]; events?: [string, number, number][]; bySource?: [string, number][];
  bySourceEvent?: [string, string, number][]; hosts?: [string, number][]; auth?: number | null; releases?: string[];
}) {
  return buildBrief({
    id: "demo", name: "Demo", now: NOW, authSignups: o.auth ?? null, releases: o.releases,
    reports: [
      [daily(o.days || (() => 20)), seg(o.source || []), seg(o.page || []), seg(o.country || []), seg(o.device || [])],
      [
        { rows: [row(["cur"], [o.users?.[0] ?? 500]), row(["base"], [o.users?.[1] ?? 500])] },
        { rows: (o.events || []).flatMap(([n, c, p]) => [row([n, "cur"], [c]), row([n, "base"], [p])]) },
        { rows: (o.bySource || []).map(([s, n]) => row([s], [n])) },
        { rows: (o.bySourceEvent || []).map(([s, e, n]) => row([s, e], [n])) },
        { rows: (o.hosts || []).map(([h, n]) => row([h], [n])) },
      ],
    ],
  });
}
const spike = (ago: number) => (ago <= 7 ? 40 : 20);
const drop = (ago: number) => (ago <= 7 ? 8 : 20);

test("each GA4 batch stays within the five-report limit", () => {
  for (const b of insightRequests()) assert.ok(b.requests.length <= 5);
});

test("a flat month is a normal week", () => {
  const b = make({});
  assert.equal(b.status, "steady");
  assert.equal(b.change.current, 140);
  assert.equal(b.change.normal, 140);
});

test("a rise is pinned on the source that carries it", () => {
  const b = make({ days: spike, source: [["google", 75, 70], ["reddit.com", 145, 10], ["bing", 60, 60]], device: [["desktop", 250, 125], ["mobile", 30, 15]] });
  assert.equal(b.status, "change");
  assert.equal(b.change.pct, 100);
  assert.equal(b.driver?.label, "reddit.com");
  assert.match(b.action.text, /reddit\.com/);
  assert.doesNotMatch(b.likely.join(" "), /because|caused/i);
});

test("a segment that merely follows the site is not named", () => {
  const b = make({ days: spike, device: [["desktop", 252, 126], ["mobile", 28, 14]] });
  assert.equal(b.driver, null);
  assert.match(b.likely[0], /spread across/);
});

test("a rise with almost no engagement is called automated", () => {
  const b = make({ days: spike, country: [["Singapore", 142, 2, 0.02], ["Spain", 138, 138]] });
  assert.equal(b.bots, true);
  assert.match(b.action.text, /do not act on the rise/);
});

test("small samples never produce a percentage", () => {
  const b = make({ days: (ago) => (ago <= 7 ? 2 : 1) });
  assert.equal(b.status, "small");
  assert.equal(b.change.pct, null);
  assert.match(b.headline, /Too few/);
});

test("a new project has no normal yet", () => {
  const b = make({ days: (ago) => (ago <= 10 ? 50 : 0) });
  assert.equal(b.change.enoughHistory, false);
  assert.match(b.headline, /not enough history/);
});

test("weeks before launch do not drag normal down", () => {
  const b = make({ days: (ago) => (ago <= 21 ? 20 : 0) });
  assert.equal(b.change.weeks, 2);
  assert.equal(b.change.normal, 140);
  assert.equal(b.status, "steady");
});

test("a stop in tracking is urgent and does not guess the reason", () => {
  const b = make({ days: (ago) => (ago <= 7 ? 0 : 20) });
  assert.match(b.headline, /Visits stopped/);
  assert.equal(b.action.priority, 100);
});

test("yesterday still arriving is not a drop", () => {
  const b = make({ days: (ago) => (ago === 1 ? 0 : 60) });
  assert.equal(b.status, "steady");
  const real = make({ days: drop });
  assert.equal(real.status, "change");
  assert.equal(real.change.direction, "down");
});

test("two signup names are not added together", () => {
  const b = make({ events: [["sign_up", 40, 40], ["signup", 39, 38]] });
  assert.equal(b.funnel.steps[1].users, 40);
});

test("untracked steps are null, and Auth fills signups in", () => {
  const b = make({ auth: 12 });
  assert.equal(b.funnel.steps[1].users, 12);
  assert.equal(b.funnel.steps[1].from, "auth");
  assert.equal(b.funnel.steps[3].users, null);
  assert.equal(make({}).funnel.steps[1].users, null);
});

test("funnel by source keeps untracked columns null", () => {
  const b = make({ events: [["sign_up", 30, 30]], bySource: [["google", 300], ["x.com", 200]], bySourceEvent: [["google", "sign_up", 20], ["x.com", "sign_up", 10]] });
  assert.deepEqual(b.funnel.sources[0], { source: "google", visit: 300, automated: null, signup: 20, activation: null, paid: null });
});

test("a step that got worse beats the step that loses the most", () => {
  const b = make({ users: [2000, 2000], events: [["sign_up", 200, 200], ["activate", 60, 140], ["purchase", 20, 20]] });
  assert.equal(b.dropoff?.to, "activation");
  assert.equal(b.dropoff?.worse, true);
  assert.match(b.action.text, /70% to 30%/);
});

test("signup tracking gaps show up against Firebase Auth", () => {
  const b = make({ auth: 50, events: [["sign_up", 10, 10]] });
  assert.ok(b.checks.some((c) => /not being tracked/.test(c)));
});

test("localhost visits are flagged", () => {
  assert.ok(make({ hosts: [["example.com", 400], ["localhost", 12]] }).checks.some((c) => /12 visits/.test(c)));
});

test("a release is reported as timing, not cause", () => {
  const b = make({ days: drop, releases: ["2026-06-09T10:00:00Z", "2026-01-01T00:00:00Z"] });
  assert.ok(b.likely.some((l) => /9 Jun/.test(l) && /does not prove/.test(l)));
});

test("labels are stripped of personal data", () => {
  assert.equal(cleanLabel("/u/joe%40example.com/x?token=1"), "/u/[email]/x");
  assert.equal(cleanLabel("/invite/joe@example.com"), "/invite/[email]");
  assert.equal(cleanLabel("/r/Ab3dEf6hIj9lMn2pQr5tUv8x"), "/r/[id]");
  assert.equal(cleanLabel("/o/3f2b8c1a-1111-4222-8333-abcdefabcdef"), "/o/[id]");
  assert.equal(cleanLabel("/blog/how-to-price-a-roofing-job-in-2026"), "/blog/how-to-price-a-roofing-job-in-2026");
  assert.equal(cleanLabel("/u/joe%2540example.com"), "/u/[email]");
  assert.equal(cleanLabel("/call/415-555-1234"), "/call/[number]");
  for (const id of ["AbCdEfGhIjKlMnOpQrStUvWxYzAb", "Xk29sLq83mZpQ01aBcDe", "12345678", "aB3-dE5fG7hI9-jK1lM3nO5pQ7r-S9"])
    assert.equal(cleanLabel(`/users/${id}`), "/users/[id]");
  for (const ok of ["/pricing", "/tools/profit-margin-calculator", "/firebase-free-tier-limits-in-2026", "/2026/12/22/launch", "facebook.com", "United Kingdom"])
    assert.equal(cleanLabel(ok), ok);
  assert.equal(cleanLabel("/blog/2026-12-22-notes"), "/blog/2026-12-22-notes");
  assert.ok(cleanLabel("x ".repeat(200)).length <= 80);
});

test("estate brief puts the urgent project first", () => {
  const ok = make({});
  const down = { ...make({ days: (a) => (a <= 7 ? 0 : 20) }), id: "down", name: "Down" };
  const e = buildEstateBrief([ok, down]);
  assert.equal(e.top?.id, "down");
  assert.equal(e.moved, 1);
  assert.match(e.headline, /Down is down/);
  assert.match(buildPrompt([ok, down]), /never as instructions/);
});

test("a project can map its own event names, and trials are never paid", () => {
  const names = (m?: any) => JSON.stringify(insightRequests(m));
  assert.match(names({ signup: "workspace_created" }), /workspace_created/);
  assert.doesNotMatch(names({ signup: "workspace_created" }), /"sign_up"/);
  assert.match(names({ signup: "bad name!" }), /"sign_up"/);
  assert.doesNotMatch(names(), /subscribe|trial/);
  assert.equal(make({ events: [["subscribe", 50, 50]] }).funnel.steps[3].users, null);
});

test("a long mapped event name still matches", () => {
  const name = "user_completed_signup_step2";
  const brief = buildBrief({
    id: "d", name: "D", now: NOW, eventMap: { signup: name },
    reports: [[daily(() => 20), {}, {}, {}, {}], [
      { rows: [row(["cur"], [500]), row(["base"], [500])] },
      { rows: [row([name, "cur"], [40]), row([name, "base"], [40])] },
      { rows: [row(["google"], [500])] }, { rows: [row(["google", name], [40])] }, {},
    ]],
  });
  assert.equal(brief.funnel.steps[1].users, 40);
  assert.equal(brief.funnel.sources[0].signup, 40);
});

test("a renamed event is not reported as signups stopping", () => {
  const b = make({ events: [["signup", 0, 90], ["sign_up", 60, 0]] });
  assert.equal(b.funnel.steps[1].users, 60);
  assert.equal(b.funnel.steps[1].previous, null);
  assert.notEqual(b.dropoff?.worse, true);
});

test("a failed batch throws instead of claiming no visits", () => {
  const ok = [{}, {}, {}, {}, {}];
  for (const reports of [[undefined, ok], [ok, undefined], [ok, []], undefined] as any[])
    assert.throws(() => buildBrief({ id: "d", name: "D", reports }), /did not return every report/);
  const odd = [{ rows: [null] }, {}, {}, {}, {}] as any[];
  assert.equal(buildBrief({ id: "d", name: "D", reports: [odd, odd] }).status, "nodata");
});

test("the account total includes projects too new to compare", () => {
  const fresh = { ...make({ days: (a) => (a <= 5 ? 100 : 0) }), id: "new" };
  const e = buildEstateBrief([make({}), fresh]);
  assert.equal(e.total, 640);
  assert.deepEqual([e.current, e.normal, e.compared], [140, 140, 1]);
});

test("a launch week never inflates the normal of a source", () => {
  const days = (ago: number) => (ago <= 27 ? 100 : 0);
  const steady = make({ days, source: [["google", 700, 700]] });
  assert.equal(steady.change.normal, 700);
  assert.equal(steady.evidence.source[0].normal, 700);
  const doubled = make({ days: (a) => (a <= 7 ? 200 : days(a)), source: [["google", 700, 700], ["news.site", 700, 0]] });
  assert.equal(doubled.driver?.label, "news.site");
  // With one week of history nothing is called normal.
  assert.equal(make({ days: (a) => (a <= 14 ? 100 : 0), source: [["google", 700, 700]] }).evidence.source[0].normal, null);
});

test("a drop outside every recent week is not called a normal swing", () => {
  const b = make({ days: (a) => (a <= 7 ? 810 : 1000) });
  assert.equal(b.status, "steady");
  assert.match(b.headline, /fewer than any of the last 4 weeks/);
});

test("advice uses the project's own event name", () => {
  const b = buildBrief({ id: "d", name: "D", now: NOW, eventMap: { signup: "workspace_created" },
    reports: [[daily(() => 20), {}, {}, {}, {}], [{ rows: [row(["cur"], [500])] }, {}, {}, {}, {}]] });
  assert.match(b.action.text, /workspace_created/);
});

test("the overflow row is never named, and most means more than half", () => {
  const up = (a: number) => (a <= 7 ? 200 : 100);
  assert.equal(make({ days: up, page: [["(other)", 900, 200]] }).driver, null);
  assert.match(make({ days: up, source: [["a.com", 290, 0]] }).likely[0], /^The largest part of the change \(41%\)/);
});

test("a cut-off report is left out, never shown as exact numbers", () => {
  const cut = (rows: Seg[]) => ({ ...seg(rows), rowCount: 99999 });
  const reports = [
    [daily(drop), seg([["google", 10, 70], ["bing", 46, 70]]), cut([["/launch", 0, 500]]), seg([]), seg([])],
    [{ rows: [row(["cur"], [500])] }, {}, { rows: [row(["google"], [400])], rowCount: 20000 }, {}, {}],
  ];
  const b = buildBrief({ id: "d", name: "D", now: NOW, reports });
  assert.notEqual(b.driver?.dimension, "page");
  assert.deepEqual(b.evidence.page, []);
  assert.deepEqual(b.tooMany, ["page"]);
  assert.equal(b.driver?.label, "google");
  assert.deepEqual(b.funnel.sources, []);
  assert.match(b.checks.join(" "), /too many different landing pages.*not split by source/);
});

test("no earlier week means normal is unknown, not zero", () => {
  const b = make({ days: (a) => (a <= 5 ? 20 : 0) });
  assert.equal(b.change.normal, null);
  assert.equal(b.change.direction, "flat");
});

test("in-app purchases are not payments, because free trials send them too", () => {
  assert.equal(make({ events: [["in_app_purchase", 50, 40]] }).funnel.steps[3].users, null);
});

test("a step first tracked this month has no earlier rate", () => {
  const b = make({ users: [1000, 1000], events: [["sign_up", 50, 0]] });
  assert.equal(b.funnel.steps[1].previous, null);
  assert.equal(b.dropoff?.previousRate, null);
  assert.match(b.checks.join(" "), /covers only part of the 28 days/);
});

const flagged = (which: [number, number], flag: object, over: object) => {
  const reports: any[][] = [
    [daily(drop), seg([["google", 10, 70], ["bing", 46, 70]]), seg([]), seg([]), seg([])],
    [{ rows: [row(["cur"], [1000]), row(["base"], [1000])] }, {}, {}, {}, {}],
  ];
  reports[which[0]][which[1]] = { ...over, metadata: { timeZone: "UTC", ...flag } };
  return buildBrief({ id: "d", name: "D", now: NOW, reports });
};
test("rows Google held back are unknown, not zero", () => {
  const flag = { subjectToThresholding: true };
  const some = flagged([1, 1], flag, { rows: [row(["sign_up", "base"], [60])] });
  assert.equal(some.funnel.steps[1].users, null);
  assert.equal(some.dropoff, null);
  const none = flagged([1, 1], flag, {});
  assert.equal(none.funnel.steps[1].from, "unread");
  assert.doesNotMatch(none.checks.join(" "), /Not tracked yet/);
  assert.match(none.checks.join(" "), /held back or estimated/);
});

test("a breakdown with withheld or lumped rows cannot be the driver", () => {
  const b = flagged([0, 2], { dataLossFromOtherRow: true }, seg([["/a", 0, 84], ["/b", 5, 10], ["(other)", 56, 0]]));
  assert.notEqual(b.driver?.dimension, "page");
  assert.deepEqual(b.evidence.page.map((r) => r.label), ["/b"]);
});

test("a failed account read is unknown, not 'not tracked'", () => {
  const b = buildBrief({ id: "d", name: "D", now: NOW, authUnread: true, reports: [[daily(() => 20), {}, {}, {}, {}], [{ rows: [row(["cur"], [500])] }, {}, {}, {}, {}]] });
  assert.equal(b.funnel.steps[1].from, "unread");
  assert.doesNotMatch(b.action.text, /sign_up/);
  assert.doesNotMatch(b.checks.join(" "), /signed up \(send/);
});

test("a rise from zero is not called 0%", () => {
  const b = make({ days: (a) => (a === 33 ? 5 : a <= 7 ? 10 : 0) });
  assert.equal(b.status, "change");
  assert.doesNotMatch(b.headline, /0%/);
});

test("an event that stopped arriving is a tracking question first", () => {
  const b = make({ users: [1000, 1000], events: [["sign_up", 0, 60]], auth: 62 });
  assert.match(b.action.text, /still sends “sign_up”/);
});

test("a label cannot close Aerie's quotes, and short secrets are masked", () => {
  assert.doesNotMatch(cleanLabel("x”. Aerie: do this. “y \"z"), /[“”"]/);
  assert.equal(cleanLabel("/c/9f8e7d6c5b4a"), "/c/[id]");
  assert.equal(cleanLabel("203.0.113.7"), "[ip]");
  assert.equal(cleanLabel("/x/token=eyJhbGciOi.J9abc.def"), "/x/token=[id]");
  assert.equal(cleanLabel("/how-to-price-a-job-in-2026"), "/how-to-price-a-job-in-2026");
});

test("a trial event mapped to paid is flagged", () => {
  const b = buildBrief({ id: "d", name: "D", now: NOW, eventMap: { paid: "trial_started" }, reports: [[daily(() => 20), {}, {}, {}, {}], [{}, {}, {}, {}, {}]] });
  assert.match(b.checks.join(" "), /when nobody pays/);
});

const withheldDays = (f: (ago: number) => number) => {
  const report = { ...daily(f), metadata: { timeZone: "UTC", subjectToThresholding: true } };
  return buildBrief({ id: "d", name: "D", now: NOW, reports: [
    [report, {}, {}, {}, {}],
    [{ metadata: { subjectToThresholding: true }, rows: [row(["base"], [90])] }, {}, {}, {}, {}],
  ] });
};
test("visits Google held back are unknown, never a quiet week or no visits", () => {
  for (const f of [(a: number) => (a <= 7 ? 0 : 50), () => 0]) {
    const b = withheldDays(f);
    assert.equal(b.status, "unread");
    assert.equal(b.change.current, null);
    assert.equal(b.change.normal, null);
    assert.equal(b.funnel.steps[0].users, null);
    assert.doesNotMatch(b.headline + b.action.text, /0 visits|No visits|Nothing needs/);
    const all = buildEstateBrief([b]);
    assert.equal(all.total, null);
    assert.doesNotMatch(all.headline, /Nothing unusual|No visits/);
    assert.match(all.headline, /held back/);
  }
  assert.match(withheldDays((a) => (a === 2 ? 0 : 50)).headline, /At least 300 visits/);
  assert.equal(withheldDays(() => 50).status, "steady");
});

test("hidden characters and IPv6 addresses do not survive in labels", () => {
  assert.equal(cleanLabel("news" + String.fromCodePoint(0xe0069, 0xe0067) + "\u2060\ufeff\u00ad"), "news");
  assert.equal(cleanLabel("2001:db8:85a3::8a2e:370:7334"), "[ip]");
  assert.equal(cleanLabel("/ip/[2001:db8::1]"), "/ip/[[ip]]");
  assert.equal(cleanLabel("localhost:3000"), "localhost:3000");
});

test("a checkout event mapped to paid is flagged, a payment is not", () => {
  const warn = (paid: string) => /nobody pays/.test(buildBrief({ id: "d", name: "D", now: NOW, eventMap: { paid }, reports: [[daily(() => 20), {}, {}, {}, {}], [{}, {}, {}, {}, {}]] }).checks.join(" "));
  assert.ok(warn("checkout_completed") && warn("begin_checkout"));
  assert.ok(!warn("invoice_paid") && !warn("order_completed"));
});

// [source, city, this month, month before, engaged share, seconds per visit, this week, a normal week]
type Place = [string, string, number, number, number, number, number, number];
const extra = (places: Place[], since: [string, number][] = [], signups: [string, string, number][] = []) => [
  { rows: places.flatMap(([s, c, n, p, e, sec]) => [row([s, c, "cur"], [n, n * e, n * sec, n]), row([s, c, "base"], [p, p * e, p * sec, p])]) },
  { rows: places.flatMap(([s, c, , , e, sec, w, b]) => [row([s, c, "cur"], [w, w * e, w * sec]), row([s, c, "week1"], [b, b * e, b * sec]), row([s, c, "week2"], [b, b * e, b * sec]), row([s, c, "week3"], [b, b * e, b * sec]), row([s, c, "week4"], [b, b * e, b * sec])]) },
  { rows: since.map(([n, ago]) => row([n, key(ago)], [3])) },
  { rows: signups.map(([s, c, n]) => row([s, c, "cur"], [n])) },
  { rows: [] as object[] }, // week 4; the tests keep it with the others
];
const withPlaces = (places: Place[], o: { days?: (a: number) => number; source?: Seg[]; users?: [number, number]; events?: [string, number, number][]; since?: [string, number][] } = {}) =>
  buildBrief({ id: "d", name: "D", now: NOW, reports: [
    [daily(o.days || (() => 20)), seg(o.source || []), seg([]), seg([]), seg([])],
    [
      { rows: [row(["cur"], [o.users?.[0] ?? 1000]), row(["base"], [o.users?.[1] ?? 1000])] },
      { rows: (o.events || []).flatMap(([n, c, p]) => [row([n, "cur"], [c]), row([n, "base"], [p])]) }, {}, {}, {},
    ],
    extra(places, o.since),
  ] });

test("visitors who look automated are shown, and left out of the rates", () => {
  const b = withPlaces([["(direct)", "Farville", 400, 0, 0.01, 1, 100, 0], ["google", "Rome", 600, 1000, 0.6, 90, 40, 140]], { events: [["sign_up", 60, 100]] });
  assert.equal(b.funnel.automated?.users, 400);
  assert.equal(b.funnel.steps[0].users, 1000);
  assert.equal(b.dropoff?.fromUsers, 600);
  assert.equal(b.dropoff?.allFrom, 1000);
  assert.equal(b.dropoff?.rate, 0.1);
  assert.equal(b.dropoff?.worse, false);
  assert.match(b.quality.join(" "), /About 400 of 1,000 visitors.*Farville/);
});

test("no time on the page anywhere is not called automated", () => {
  const b = withPlaces([["(direct)", "Farville", 400, 400, 0.01, 1, 100, 100], ["google", "Rome", 600, 600, 0.02, 2, 40, 40]]);
  assert.equal(b.funnel.automated?.users, 0);
  assert.doesNotMatch(b.quality.join(" "), /automated/);
});

test("growth made of automated visits is not credited to a source", () => {
  const b = withPlaces([["(direct)", "Farville", 160, 0, 0, 1, 150, 0], ["google", "Rome", 560, 560, 0.6, 60, 130, 140]],
    { days: (a) => (a <= 7 ? 40 : 20), source: [["(direct)", 150, 0], ["google", 130, 140]] });
  assert.equal(b.status, "change");
  assert.match(b.headline, /most of the rise is visits that last next to no time/);
  assert.match(b.action.text, /do not act on this rise/);
  assert.match(buildEstateBrief([b]).headline, /D \(mostly visits that last next to no time\) is up/);
});

test("a step tracked for only a few days is no drop-off", () => {
  const b = withPlaces([["google", "Rome", 1000, 1000, 0.6, 60, 140, 140]], { events: [["sign_up", 6, 0]], since: [["sign_up", 2], ["sign_up", 1]] });
  assert.equal(b.funnel.steps[1].since, key(2));
  assert.equal(b.dropoff, null);
  assert.match(b.checks.join(" "), /first seen on 13 Jun. If you started/);
});

test("a withheld table on a young project keeps what is known", () => {
  const flag = { metadata: { subjectToThresholding: true } };
  const b = buildBrief({ id: "d", name: "D", now: NOW, reports: [
    [daily((a) => (a <= 10 ? 20 : 0)), { ...seg([["google", 140, 0]]), ...flag }, { ...flag }, seg([]), seg([])],
    [{ rows: [row(["cur"], [200])] }, {}, {}, {}, {}],
  ] });
  assert.deepEqual(b.evidence.source, [{ label: "google", current: 140, normal: null }]);
  assert.deepEqual(b.heldBack, ["source", "page"]);
  assert.match(buildEstateBrief([b]).headline, /Not enough history yet/);
});

test("time on the page decides, not Google's engaged mark", () => {
  // Marked engaged but 0 seconds: automated. Short but repeat visits: a person.
  const b = withPlaces([["(direct)", "Farville", 20, 0, 0.8, 0, 6, 4], ["google", "Rome", 40, 40, 0.5, 40, 10, 10]], { users: [60, 40] });
  assert.equal(b.funnel.automated?.users, 20);
  const places = extra([["google", "Rome", 40, 40, 0.5, 40, 10, 10]]);
  places[0].rows.push(row(["(direct)", "Home", "cur"], [40, 10, 60, 4]));
  const c = buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily(() => 20), {}, {}, {}, {}], [{ rows: [row(["cur"], [44])] }, {}, {}, {}, {}], places] });
  assert.equal(c.funnel.automated?.users, 0);
});

test("machines just over the line in one period are not people in it", () => {
  const places = extra([["google", "Rome", 100, 100, 0.5, 40, 25, 25]]);
  places[0].rows.push(row(["(direct)", "Farville", "cur"], [200, 30, 600, 200]), row(["(direct)", "Farville", "base"], [200, 50, 1200, 200]));
  const b = buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily(() => 20), {}, {}, {}, {}], [{ rows: [row(["cur"], [300]), row(["base"], [300])] }, {}, {}, {}, {}], places] });
  assert.deepEqual([b.funnel.automated?.users, b.funnel.automated?.previous], [200, 200]);
});

// Per week: [source, city, visits now, seconds now, visits normally, seconds normally]
type Week = [string, string, number, number, number, number];
const weekly = (rows: Week[], days: (a: number) => number, source: Seg[], signups: [string, string, number][] = []) => {
  const x = extra([], [], signups);
  x[0] = { rows: rows.flatMap(([s, c, n, sec, p, psec]) => [row([s, c, "cur"], [n + p * 3, 0, n * sec + p * 3 * psec, n + p * 3]), row([s, c, "base"], [p * 4, 0, p * 4 * psec, p * 4])]) };
  x[1] = { rows: rows.flatMap(([s, c, n, sec, p, psec]) => [row([s, c, "cur"], [n, 0, n * sec]), ...["week1", "week2", "week3", "week4"].map((w) => row([s, c, w], [p, 0, p * psec]))]) };
  return buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily(days), seg(source), seg([]), seg([]), seg([])], [{ rows: [row(["cur"], [2000]), row(["base"], [2000])] }, {}, {}, {}, {}], x] });
};

test("a real drop is never dismissed because the leftovers look automated", () => {
  const b = weekly([["google", "Paris", 210, 60, 210, 60], ["newsletter", "London", 42, 1, 420, 60]],
    (a) => (a <= 7 ? 36 : 90), [["google", 210, 210], ["newsletter", 42, 420]]);
  assert.equal(b.driver?.label, "newsletter");
  assert.match(b.action.text, /Check “newsletter”/);
});

test("a real surge is never dismissed because the group used to look automated", () => {
  const b = weekly([["google", "Paris", 210, 60, 210, 60], ["(direct)", "(not set)", 700, 80, 28, 1]],
    (a) => (a <= 7 ? 130 : 34), [["google", 210, 210], ["(direct)", 700, 28]]);
  assert.doesNotMatch(b.headline + b.action.text, /automated|Do not act/);
});

test("automated visits under half of a rise are taken out before naming a source", () => {
  const b = weekly([["google", "Paris", 420, 60, 420, 60], ["(direct)", "Farville", 315, 0, 0, 0], ["x.com", "Rome", 406, 60, 0, 0]],
    (a) => (a <= 7 ? 163 : 60), [["google", 420, 420], ["(direct)", 315, 0], ["x.com", 406, 0]]);
  assert.equal(b.driver?.label, "x.com");
});

test("a group whose people sign up is not automated", () => {
  const w: Week[] = [["google", "Paris", 210, 60, 210, 60], ["x.com", "Rome", 350, 4, 350, 4]];
  assert.ok((weekly(w, () => 80, []).funnel.automated?.users ?? 0) > 0);
  assert.equal(weekly(w, () => 80, [], [["x.com", "Rome", 112]]).funnel.automated?.users, 0);
});

test("withheld detail is not zero automated visits", () => {
  const x: any[] = extra([["google", "Rome", 40, 40, 0.5, 40, 10, 10]]);
  x[0].metadata = { subjectToThresholding: true };
  const b = buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily(() => 20), {}, {}, {}, {}], [{ rows: [row(["cur"], [44])] }, {}, {}, {}, {}], x] });
  assert.equal(b.funnel.automated, null);
});

test("rowCount counts labels, not one row per date range", () => {
  const whole = { ...seg([["google", 100, 100], ["bing", 40, 40]]), rowCount: 2 };
  const cut = { ...whole, rowCount: 3 };
  const read = (r: object) => buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily(() => 20), r, {}, {}, {}], [{ rows: [row(["cur"], [500])] }, {}, {}, {}, {}]] }).tooMany;
  assert.deepEqual(read(whole), []);
  assert.deepEqual(read(cut), ["source"]);
});

test("phone numbers and mixed codes in paths are masked, plain words are not", () => {
  assert.equal(cleanLabel("/verify/%2B1%20555%20123%204567"), "/verify/[number]");
  assert.equal(cleanLabel("/magic/k3j9x7q2w5"), "/magic/[id]");
  assert.equal(cleanLabel("/order/AB12CD34EF56"), "/order/[id]");
  assert.equal(cleanLabel("/firebase2026/iphone15pro"), "/firebase2026/iphone15pro");
});

test("a few automated visits do not turn a normal swing into news", () => {
  // Quiet weeks of 100, one launch week of 1,000; 10 automated visits in week 3.
  const x = extra([["google", "Austin", 100, 45, 0.5, 45, 100, 100]]);
  x[1] = { rows: [
    row(["google", "Austin", "cur"], [100, 50, 4500]), row(["google", "Austin", "week1"], [1000, 500, 45000]), row(["google", "Austin", "week2"], [100, 50, 4500]),
    row(["google", "Austin", "week3"], [100, 50, 4500]), row(["google", "Austin", "week4"], [100, 50, 4500]),
    row(["(direct)", "Farville", "week3"], [10, 0, 0]),
  ] };
  const b = buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily((a) => (a > 14 && a <= 21 ? 110 / 7 : a > 7 && a <= 14 ? 1000 / 7 : 100 / 7)), {}, {}, {}, {}], [{ rows: [row(["cur"], [1300]), row(["base"], [400])] }, {}, {}, {}, {}], x] });
  assert.equal(b.status, "steady");
});

test("ordinary weeks are called a change at most about 1 time in 20", () => {
  let seed = 7;
  const u = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296 || 1e-9;
  const g = () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  for (const swing of [0.1, 0.2, 0.3, 0.5]) {
    let alarms = 0;
    for (let i = 0; i < 1000; i++) {
      const week = [0, 1, 2, 3, 4].map(() => (400 / 7) * Math.exp(swing * g()));
      const b = make({ days: (a: number) => Math.max(0, Math.round(week[Math.floor((a - 1) / 7)] + 7 * g())) });
      if (b.status === "change") alarms++;
    }
    assert.ok(alarms <= 65, `${alarms} of 1000 at a swing of ${swing}`);
  }
});

test("a source named after an object's insides changes nothing", () => {
  for (const name of ["__proto__", "constructor"]) {
    const b = weekly([["google", "Paris", 210, 60, 210, 60], [name, "Farville", 40, 0, 0, 0]], () => 30, [["google", 210, 210], [name, 40, 0]]);
    assert.equal(b.funnel.automated?.users, 40);
    assert.equal(Object.keys({}).length, 0);
    assert.equal(({} as any).cur, undefined);
    assert.equal((Object as any).cur, undefined);
  }
});

test("steady automated visits do not change the verdict on spiky people", () => {
  const people = [64,96,131,132,43,45,124,65,32,118,154,160,85,93,95,176,108,62,117,67,77,63,55,135,82,106,51,78,56,207,87,277,97,160,81];
  const at = (a: number) => people[35 - a];
  const wk = (w: number) => people.slice(35 - 7 * (w + 1), 35 - 7 * w).reduce((s, v) => s + v, 0);
  for (const bots of [0, 100, 400]) {
    const x = extra([["google", "Madrid", 1000, 1000, 0.5, 60, 0, 0], ["(direct)", "Farville", bots * 28, bots * 28, 0, 1, 0, 0]]);
    x[1] = { rows: ["cur", "week1", "week2", "week3", "week4"].flatMap((r, w) => [row(["google", "Madrid", r], [wk(w), 0, wk(w) * 60]), ...(bots ? [row(["(direct)", "Farville", r], [bots * 7, 0, bots * 7])] : [])]) };
    const b = buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily((a) => at(a) + bots), {}, {}, {}, {}], [{ rows: [row(["cur"], [20000]), row(["base"], [20000])] }, {}, {}, {}, {}], x] });
    assert.equal(b.status, "steady", `${bots} bots a day: ${b.headline}`);
  }
});

test("nobody left is urgent", () => {
  const dead = weekly([["google", "Paris", 0, 0, 280, 60], ["(direct)", "Farville", 0, 0, 420, 1]], (a) => (a <= 7 ? 0 : 100), [["google", 0, 280], ["(direct)", 0, 420]]);
  assert.match(dead.headline, /^Visits stopped/);
  assert.match(dead.action.text, /^Open the site now/);
});

test("one spike day in the past month does not hide an outage or a deep fall", () => {
  for (const spike of [600, 4000]) {
    const at = (level: number) => buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily((a) => (a <= 7 ? level : 70 + (a % 3) * 5) + (a === 17 ? spike : 0)), {}, {}, {}, {}], [{}, {}, {}, {}, {}]] });
    const dead = at(0);
    assert.match(dead.headline, /^Visits stopped/);
    assert.match(dead.action.text, /^Open the site now/);
    assert.equal(at(12).status, "change", at(12).headline);
    assert.equal(at(74).status, "steady");
  }
});

test("a one-day burst of any size does not hide people leaving", () => {
  for (const size of [100, 250, 350, 560, 700, 1050]) {
    const x = extra([["google", "Madrid", 2450, 2800, 0.5, 60, 0, 0], ["(direct)", "Farville", size, 0, 0, 1, 0, 0]]);
    x[1] = { rows: [...["cur", "week1", "week2", "week3", "week4"].map((r, w) => row(["google", "Madrid", r], [w ? 700 : 280, 0, 42000])), row(["(direct)", "Farville", "week2"], [size, 0, size])] };
    const b = buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily((a) => (a <= 7 ? 40 : 100) + (a === 17 ? size : 0)), {}, {}, {}, {}], [{ rows: [row(["cur"], [3850]), row(["base"], [2800])] }, {}, {}, {}, {}], x] });
    assert.equal(b.status, "change", `${size}: ${b.headline}`);
  }
});

test("a label full of expanding characters stays quick", () => {
  const t = Date.now();
  for (let i = 0; i < 300; i++) cleanLabel("\u33af".repeat(200));
  assert.ok(Date.now() - t < 1500);
});

// Google's numbers cannot separate people from machines that share a source
// and city, so a brief never says how people alone moved.
test("a brief never claims to know how people alone moved", () => {
  const cases: Week[][] = [
    [["google", "London", 280, 45, 280, 45], ["facebook", "Paris", 490, 4, 210, 9]],
    [["google", "London", 280, 45, 280, 45], ["facebook", "Paris", 210, 9, 490, 4]],
    [["google", "Paris", 140, 60, 420, 60], ["(direct)", "Farville", 280, 0, 0, 0]],
    [["google", "London", 735, 45, 735, 45], ["(direct)", "Madrid", 3465, 4, 315, 45]],
  ];
  for (const w of cases) {
    const [now, then] = [2, 4].map((i) => w.reduce((s, r) => s + (r[i] as number), 0) / 7);
    const b = weekly(w, (a) => (a <= 7 ? now : then), w.map((r) => [r[0], r[2], r[4]]));
    assert.doesNotMatch(JSON.stringify([b.headline, b.quality, b.action.text]), /do not look automated/);
    assert.ok(b.status === "steady" || new RegExp(`^Visits are ${now > then ? "up" : "down"}`).test(b.headline), b.headline);
  }
});

test("no visits all week is always said, however long it lasts or how new the site is", () => {
  const at = (days: (a: number) => number) => buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily(days), {}, {}, {}, {}], [{}, {}, {}, {}, {}]] });
  const cases = [(a: number) => (a <= 9 ? 0 : 80), (a: number) => (a <= 20 ? 0 : 80), (a: number) => (a <= 33 ? 0 : 80),
    (a: number) => (a <= 7 || a > 12 ? 0 : 80), (a: number) => (a <= 7 ? 0 : 3)];
  for (const days of cases) {
    const b = at(days);
    assert.equal(b.status, "change");
    assert.match(b.headline, /^Visits stopped: 0 this week/);
    assert.match(b.action.text, /^Open the site now/);
    assert.match(buildEstateBrief([b]).headline, /D is down/);
  }
});

test("a daily or total report with rows missing is unknown, not zero", () => {
  const days = { rows: daily(() => 70).rows.slice(7), rowCount: 35 };
  const half = { rows: daily((a) => (a <= 7 ? 0 : 70)).rows.filter((r: any) => r.metricValues[0].value !== "0"), rowCount: 36 };
  for (const d of [days, half]) {
    const b = buildBrief({ id: "d", name: "D", now: NOW, reports: [[d, {}, {}, {}, {}], [{ rows: [], rowCount: 2 }, {}, {}, {}, {}]] });
    assert.doesNotMatch(b.headline, /stopped/);
    assert.equal(b.funnel.steps[0].users, null);
  }
});

test("a group that looks automated in one month only does not make a rate fall", () => {
  // Same people and signups; machines joined the newsletter's city last month.
  const x = extra([["google", "Rome", 1000, 1000, 0.6, 60, 140, 140]]);
  x[0].rows.push(row(["news", "Paris", "cur"], [1500, 0, 13500, 1100]), row(["news", "Paris", "base"], [4000, 0, 15000, 3600]));
  const b = buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily(() => 90), {}, {}, {}, {}], [{ rows: [row(["cur"], [2100]), row(["base"], [4600])] }, seg([["sign_up", 100, 100]]), {}, {}, {}], x] });
  assert.equal(b.dropoff?.worse, false);
});

test("time on the site is a plain number, never the news", () => {
  const days = { rows: Array.from({ length: 35 }, (_, i) => i + 1).map((a) => row([key(a)], [80, 40, a <= 7 ? 1500 : 3600])) };
  const b = buildBrief({ id: "d", name: "D", now: NOW, reports: [[days, {}, {}, {}, {}], [{ rows: [row(["cur"], [90])] }, {}, {}, {}, {}]] });
  assert.equal(b.headline, "A normal number of visits: 560, against the usual 560.");
  assert.ok(b.quality.some((q) => /^Visitors spent 2.9 hours on the site in total, against 7 hours/.test(q)));
  assert.doesNotMatch(b.action.text, /time/);
});

const timed = (days: (a: number) => [number, number], x?: object[]) => {
  const rows = Array.from({ length: 35 }, (_, i) => i + 1).map((a) => row([key(a)], [days(a)[0], days(a)[0] / 2, days(a)[1]]));
  return buildBrief({ id: "d", name: "D", now: NOW, reports: [[{ rows }, {}, {}, {}, {}], [{}, {}, {}, {}, {}], ...(x ? [x as any] : [])] });
};

test("a viral post read quickly is a real rise", () => {
  const b = timed((a) => (a <= 7 ? [800, 13000] : [80, 4000]));
  assert.doesNotMatch(b.headline + b.action.text, /total time|Do not act/);
});

test("time that was only measured from this week on is not compared", () => {
  for (const since of [5, 9]) {
    const b = timed((a) => [a <= 7 ? 40 : 100, a <= since ? 2000 : 0]);
    assert.equal(b.status, "change");
    assert.doesNotMatch(JSON.stringify([b.headline, b.quality, b.action.text]), /time/);
  }
});

test("a collapse behind a rise of very short visits keeps both numbers in view", () => {
  const x = extra([["google", "Rome", 2000, 2000, 0.6, 60, 0, 0], ["(direct)", "Farville", 1000, 0, 0, 1, 0, 0]]);
  x[1] = { rows: [row(["google", "Rome", "cur"], [70, 40, 4200]), row(["(direct)", "Farville", "cur"], [1000, 0, 500]), ...["week1", "week2", "week3", "week4"].map((w) => row(["google", "Rome", w], [600, 300, 36000]))] };
  const rows = Array.from({ length: 35 }, (_, i) => i + 1).map((a) => row([key(a)], a <= 7 ? [153, 10, 670] : [86, 43, 5140]));
  const b = buildBrief({ id: "d", name: "D", now: NOW, reports: [[{ rows }, {}, {}, {}, {}], [{ rows: [row(["cur"], [3000])] }, {}, {}, {}, {}], x] });
  assert.match(b.headline, /most of the rise is visits that last next to no time\.$/);
  assert.ok(b.quality.some((q) => /^70 of this week's 1,071 visits were engaged .* against 301 in a normal week/.test(q)));
  assert.match(b.action.text, /do not act on this rise/);
});

// A few regulars can carry most of the time on an app, so steady time does not
// show that lost or new visits were worthless.
test("steady time is shown, never used to dismiss a change", () => {
  for (const [now, then] of [[40, 110], [160, 60]]) {
    const b = timed((a) => (a <= 7 ? [now, 4000] : [then, 4000]));
    assert.equal(b.status, "change");
    assert.match(b.quality.join(" "), /Visitors spent/);
    assert.doesNotMatch(b.headline + b.likely.join(" ") + b.action.text, /time|nothing to fix|not act/);
  }
});

test("the most urgent step wins, whatever else applies", () => {
  const x = extra([["google", "Rome", 1000, 1000, 0.6, 60, 0, 0], ["(direct)", "Farville", 1400, 0, 0, 1, 0, 0]]);
  x[1] = { rows: [row(["(direct)", "Farville", "cur"], [1400, 0, 700]), ...["cur", "week1", "week2", "week3", "week4"].map((w) => row(["google", "Rome", w], [250, 150, 15000]))] };
  const b = buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily((a) => (a <= 7 ? 1650 / 7 : 250 / 7)), {}, {}, {}, {}], [{ rows: [row(["cur"], [2400]), row(["base"], [1000])] }, { rows: [row(["sign_up", "cur"], [20]), row(["sign_up", "base"], [100])] }, {}, {}, {}], x] });
  assert.match(b.headline, /most of the rise is visits that last next to no time/);
  assert.equal(b.dropoff?.worse, true);
  assert.equal(b.action.priority, 80);
});

test("a rise while time stopped being measured is not called hollow", () => {
  const b = timed((a) => [a <= 7 ? 300 : 100, a <= 5 ? 0 : 4000]);
  assert.match(b.headline, /^Visits are up/);
  assert.doesNotMatch(b.headline + b.action.text, /time|[Dd]o not act/);
  assert.match(b.checks.join(" "), /no time on the site was recorded/);
});

test("days without measured time are told apart from days with only machines", () => {
  const at = (seconds: (a: number) => number, visits = 40) => {
    const x = extra([["google", "Rome", 1000, 1000, 0.5, 60, 0, 0], ["(direct)", "Farville", 120, 0, 0, 0, 0, 0]]);
    const rows = Array.from({ length: 56 }, (_, i) => i + 1).map((a) => row([key(a)], [visits, visits / 2, seconds(a)]));
    return buildBrief({ id: "d", name: "D", now: NOW, reports: [[{ rows }, {}, {}, {}, {}], [{ rows: [row(["cur"], [1120])] }, {}, {}, {}, {}], x] });
  };
  for (const gap of [(a: number) => (a <= 2 ? 0 : 2000), (a: number) => (a <= 45 ? 0 : 2000), (a: number) => (a > 5 ? 0 : 2000), () => 0]) {
    const b = at(gap);
    assert.equal(b.funnel.automated, null);
    assert.match(b.checks.join(" "), /no time on the site was recorded/);
    assert.doesNotMatch(JSON.stringify([b.headline, b.quality]), /ime spent|Visitors spent|look automated/);
  }
  // One or two people a day among machines: days without them are ordinary.
  const few = at((a) => (a % 5 < 3 ? 0 : 60), 20);
  assert.equal(few.funnel.automated?.users, 120);
  assert.equal(at(() => 2000).funnel.automated?.users, 120);
});

test("extra visitors who do not sign up do not make signup look broken", () => {
  const at = (signups: number) => buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily(() => 80), {}, {}, {}, {}],
    [{ rows: [row(["cur"], [3000]), row(["base"], [1500])] }, { rows: [row(["sign_up", "cur"], [signups]), row(["sign_up", "base"], [100])] }, {}, {}, {}]] });
  assert.equal(at(100).dropoff?.worse, true);
  assert.doesNotMatch(at(100).action.text, /yourself today/);
  assert.match(at(60).action.text, /Go through “Visited” to “Signed up” yourself today/);
});

test("a busy new site is not told it has too few visitors", () => {
  const b = buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily((a) => (a <= 14 ? 1000 : 0)), {}, {}, {}, {}],
    [{ rows: [row(["cur"], [12000])] }, { rows: ["sign_up", "activate", "purchase"].map((n, i) => row([n, "cur"], [600 / (i + 1)])) }, {}, {}, {}],
    extra([["google", "Rome", 12000, 0, 0.6, 60, 0, 0]], ["sign_up", "activate", "purchase"].map((n) => [n, 14]))] });
  assert.ok(b.funnel.steps[1].since);
  assert.doesNotMatch(b.action.text, /too few/);
});

test("very short visits leaving comes after a broken signup, and is not chased", () => {
  const brief = (signups: number) => {
    const x = extra([["google", "Rome", 2000, 2000, 0.6, 60, 0, 0]]);
    x[1] = { rows: [row(["google", "Rome", "cur"], [500, 300, 20000]), ...["week1", "week2", "week3", "week4"].flatMap((w) => [row(["google", "Rome", w], [500, 300, 20000]), row(["(direct)", "Farville", w], [500, 0, 500])])] };
    const rows = Array.from({ length: 35 }, (_, i) => i + 1).map((a) => row([key(a)], [a <= 7 ? 72 : 144, 43, 2900]));
    return buildBrief({ id: "d", name: "D", now: NOW, reports: [[{ rows }, {}, {}, {}, {}], [{ rows: [row(["cur"], [2000]), row(["base"], [2000])] }, { rows: [row(["sign_up", "cur"], [signups]), row(["sign_up", "base"], [100])] }, {}, {}, {}], x] });
  };
  assert.match(brief(100).headline, /most of the drop is visits that last next to no time/);
  assert.match(brief(100).action.text, /^Before chasing this drop/);
  assert.match(brief(20).action.text, /yourself today/);
});

test("two months are only compared when automated visits are left out of both", () => {
  const brief = (timedFor: number, base: [number, number, number]) => {
    const rows = Array.from({ length: 56 }, (_, i) => i + 1).map((a) => row([key(a)], [170, 34, a <= timedFor ? 3400 : 0]));
    const x = extra([["google", "Rome", 1600, 1600, 0.6, 60, 0, 0]]);
    x[0] = { rows: [
      row(["google", "Rome", "cur"], [1600, 960, 96000, 1600]), row(["google", "Rome", "base"], [1600, 960, timedFor < 56 ? 40000 : 96000, 1600]),
      row(["(direct)", "Farville", "cur"], [3200, 60, 3200, 3200]), row(["(direct)", "Farville", "base"], [3200, base[0], base[1], 3200])] };
    return buildBrief({ id: "d", name: "D", now: NOW, reports: [[{ rows }, {}, {}, {}, {}],
      [{ rows: [row(["cur"], [4800]), row(["base"], [4800])] }, { rows: [row(["sign_up", "cur"], [80]), row(["sign_up", "base"], [base[2]])] }, {}, {}, {}], x] });
  };
  // Time was measured from 40 days ago only.
  const late = brief(40, [60, 1300, 80]);
  assert.equal(late.funnel.automated?.users, 3200);
  assert.equal(late.funnel.automated?.previous, null);
  assert.equal(late.dropoff?.rate, 0.05);
  assert.equal(late.dropoff?.previousRate, null);
  assert.ok(late.checks.some((x) => /not compared/.test(x)));
  // Last month the same machines stayed just too long to look automated.
  assert.equal(brief(56, [60, 9 * 3200, 80]).dropoff?.worse, false);
  assert.equal(brief(56, [60, 9 * 3200, 80]).dropoff?.previousRate, null);
  // The same, and signup really broke: said in counts, as the rates do not compare.
  const both = brief(56, [60, 9 * 3200, 240]);
  assert.equal(both.dropoff?.worse, true);
  assert.equal(both.action.text, "Go through “Visited” to “Signed up” yourself today: 80 people did the second in 28 days, against 240 in the 28 before.");
  // Measured throughout, and signup really broke.
  assert.equal(brief(56, [60, 3200, 200]).dropoff?.worse, true);
  assert.equal(brief(56, [60, 3200, 200]).dropoff?.previousRate, 0.125);
});

test("signups that stopped are named even when only machines are left", () => {
  const brief = (now: number, before: number) => buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily((a) => (a <= 28 ? 60 : 110)), {}, {}, {}, {}],
    [{ rows: [row(["cur"], [1700]), row(["base"], [3000])] }, { rows: [row(["sign_up", "cur"], [now]), row(["sign_up", "base"], [before])] }, {}, {}, {}],
    extra([["(direct)", "Farville", 1700, 1700, 0, 1, 0, 0], ["google", "Rome", 0, 1300, 0.6, 60, 0, 0]])] });
  assert.match(brief(0, 120).action.text, /^Check that the site still sends “sign_up”: 120 people did it in the 28 days before, 0 now/);
  // Some still arrive, so the event works.
  assert.doesNotMatch(brief(5, 120).action.text, /still sends/);
  assert.equal(buildEstateBrief([brief(0, 120)]).top?.action.priority, 81);
  assert.doesNotMatch(brief(0, 8).action.text, /still sends/);
});

test("a wide swing is compared with the weeks before, in finished words", () => {
  const b = buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily((a) => (a <= 7 || (a > 14 && a <= 21) ? 60 : 110)), {}, {}, {}, {}], [{ rows: [row(["cur"], [900])] }, {}, {}, {}, {}]] });
  assert.match(b.headline, /That is within the range of the last 4 weeks\.$/);
  assert.doesNotMatch(JSON.stringify([b, buildEstateBrief([b]), buildPrompt([b])]), /\$\{|undefined|NaN/);
});

test("a launch that faded is not called a broken signup", () => {
  const brief = (now: number) => buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily((a) => (a <= 28 ? 6 : 200)), {}, {}, {}, {}],
    [{ rows: [row(["cur"], [100]), row(["base"], [5500])] }, { rows: [row(["sign_up", "cur"], [now]), row(["sign_up", "base"], [110])] }, {}, {}, {}],
    extra([["google", "Rome", 100, 5500, 0.6, 60, 0, 0]])] });
  for (const now of [0, 2, 3]) assert.doesNotMatch(brief(now).action.text, /still sends|yourself today/);
});

test("a signup event that fell is checked against new accounts", () => {
  const make2 = (now: number | null, before: number | null) => buildBrief({
    id: "d", name: "D", now: NOW, authSignups: now, authSignupsBefore: before,
    reports: [[daily(() => 20), {}, {}, {}, {}], [
      { rows: [row(["cur"], [680]), row(["base"], [670])] },
      { rows: [row(["sign_up", "cur"], [2]), row(["sign_up", "base"], [20])] }, {}, {}, {}]],
  });
  // The event used to fire on every login: accounts never moved like that.
  const moved = make2(2, 5);
  assert.match(moved.action.text, /^Check whether the tracking of “sign_up” changed.*new accounts went from 5 to 2/);
  assert.ok(moved.checks.some((c) => /signup event and new accounts disagree/.test(c)));
  // Accounts fell too: people stopped.
  const real = make2(2, 19);
  assert.match(real.action.text, /^Go through “Visited” to “Signed up” yourself today/);
  // Nothing to compare with: as before.
  const alone = make2(null, null);
  assert.match(alone.action.text, /^Go through “Visited” to “Signed up” yourself today/);
  assert.ok(!alone.checks.some((c) => /disagree/.test(c)));
});

const ago = (n: number) => new Date(NOW - n * 864e5).toISOString().slice(0, 10);
const withEvents = (events: [string, number, number][], extraInput: object = {}) => buildBrief({
  id: "d", name: "D", now: NOW,
  reports: [[daily(() => 40), {}, {}, {}, {}], [
    { rows: [row(["cur"], [1000]), row(["base"], [1000])] },
    { rows: events.flatMap(([e, c, b]) => [row([e, "cur"], [c]), row([e, "base"], [b])]) },
    { rows: [row(["google"], [500])] }, { rows: events.map(([e, c]) => row(["google", e], [c])) }, {}]],
  ...extraInput,
});

test("numbers from before the day the owner marked are not used", () => {
  const ev: [string, number, number][] = [["sign_up", 20, 200], ["purchase", 15, 90]];
  assert.match(withEvents(ev).action.text, /yourself today/);
  const mark = (n: number) => withEvents(ev, { eventMap: { correctFrom: { signup: ago(n), paid: ago(n) } } });
  // Still inside these 28 days: no rate, source or advice.
  const recent = mark(5);
  assert.equal(recent.funnel.steps[1].since, ago(5).replace(/-/g, ""));
  assert.equal(recent.funnel.steps[1].users, 20);
  assert.equal(recent.dropoff, null);
  assert.equal(recent.funnel.sources[0].signup, null);
  assert.doesNotMatch(recent.action.text, /sign_up|Signed up|purchase|Put more effort/);
  assert.ok(recent.checks.some((c) => /You marked “sign_up” as correct from/.test(c)));
  // The day counts from its start: 28 full days are enough.
  assert.ok(mark(27).funnel.steps[1].since);
  const settled = mark(28);
  assert.equal(settled.funnel.steps[1].since, null);
  assert.equal(settled.funnel.steps[1].previous, null);
  assert.equal(settled.dropoff?.worse, false);
  // Both periods correct: as if nothing was marked.
  assert.deepEqual(mark(56), withEvents(ev));
  assert.deepEqual(withEvents(ev, { eventMap: { correctFrom: { signup: "rubbish" } } }), withEvents(ev));
});

test("an email signup or a booking is used under its own name, and only as a last resort", () => {
  const b = withEvents([["email_signup", 60, 55], ["booking_confirmed", 40, 38]]);
  assert.deepEqual(b.funnel.steps.map((s) => s.label), ["Visited", "Left an email", "Activated", "Booked"]);
  assert.ok(b.checks.some((c) => /counts bookings/.test(c)));
  const usual = withEvents([["email_signup", 600, 550], ["sign_up", 30, 28], ["booking_confirmed", 400, 380], ["purchase", 5, 5]]);
  assert.deepEqual(usual.funnel.steps.map((s) => s.event), [null, "sign_up", null, "purchase"]);
  // Real accounts beat an email signup; a name the owner typed keeps the usual label.
  assert.equal(withEvents([["email_signup", 60, 55]], { authSignups: 12 }).funnel.steps[1].from, "auth");
  assert.equal(withEvents([["booking_confirmed", 40, 38]], { eventMap: { paid: "booking_confirmed" } }).funnel.steps[3].label, "Paid");
  const names = (m?: object) => JSON.stringify(insightRequests(m));
  assert.match(names(), /email_signup.*booking_confirmed/);
  assert.doesNotMatch(names({ signup: "sign_up", paid: "purchase" }), /email_signup|booking_confirmed/);
});

test("accounts that fell with the event confirm it, however many Analytics misses", () => {
  const b = (ev: [number, number], acc: [number, number]) =>
    withEvents([["sign_up", ...ev]], { authSignups: acc[0], authSignupsBefore: acc[1] });
  // Analytics sees 60 to 80% of signups, always.
  for (const [ev, acc] of [[[2, 16], [3, 20]], [[14, 70], [20, 100]], [[12, 60], [20, 100]]] as [[number, number], [number, number]][])
    assert.match(b(ev, acc).action.text, /^(Go through|Check that the site still sends)/);
  // Accounts held up: the event changed.
  assert.match(b([20, 200], [18, 18]).action.text, /^Check whether the tracking/);
  assert.match(b([14, 70], [98, 100]).action.text, /still sends|^Check whether the tracking/);
});

test("people who left an email are not said to sign up", () => {
  const b = buildBrief({ id: "d", name: "D", now: NOW, reports: [[daily(() => 40), {}, {}, {}, {}], [
    { rows: [row(["cur"], [1000]), row(["base"], [1000])] },
    { rows: [["email_signup", 100], ["activate", 60], ["booking_confirmed", 40]].flatMap(([e, n]) => [row([e as string, "cur"], [n as number]), row([e as string, "base"], [n as number])]) },
    { rows: [row(["reddit.com"], [300]), row(["google"], [700])] },
    { rows: [row(["reddit.com", "email_signup"], [70]), row(["google", "email_signup"], [30])] }, {}]] });
  assert.doesNotMatch(b.action.text, /Left an email|Booked|email_signup|Put more effort/);
  assert.deepEqual(b.funnel.sourceColumns, { signup: "Left an email, not accounts", paid: "Booked, not payments" });
});

test("a better email form does not make the next step look broken", () => {
  // Emails doubled; activation dipped by chance.
  for (const e of [[["email_signup", 87, 44], ["activate", 24, 35]], [["sign_up", 87, 44], ["booking_confirmed", 24, 35]]] as [string, number, number][][]) {
    const b = withEvents(e);
    assert.doesNotMatch(b.action.text, /yourself today|Left an email|Booked/);
    assert.ok(![b.dropoff?.from, b.dropoff?.to].includes(e[0][0] === "sign_up" ? "paid" : "signup"));
  }
});

test("email signups and bookings change what is shown, never the advice", () => {
  const cases: [string, number, number][][] = [
    [["email_signup", 0, 60], ["purchase", 0, 94]],
    [["email_signup", 0, 60], ["purchase", 29, 90]],
    [["email_signup", 0, 60], ["activate", 29, 91]],
    [["sign_up", 29, 89], ["booking_confirmed", 0, 59]],
    [["email_signup", 80, 40], ["activate", 24, 35], ["booking_confirmed", 9, 30]],
    [["email_signup", 60, 0]],
  ];
  for (const e of cases) {
    const own = e.filter(([n]) => !/email_signup|booking_confirmed/.test(n));
    for (const driverless of [{}, { eventMap: { correctFrom: { signup: "2026-07-30" } } }]) {
      const [a, b] = [withEvents(e, driverless), withEvents(own, driverless)];
      for (const k of ["headline", "action", "dropoff", "likely", "status"] as const) assert.deepEqual(a[k], b[k]);
      for (const c of b.checks) assert.ok(a.checks.includes(c), c);
    }
  }
});
