// Unit tests for the chart y-axis scale (lib/chart-scale.ts).
// Run: cd web && node --test --experimental-strip-types lib/charts-scale.test.mts
import { test } from "node:test";
import assert from "node:assert/strict";

const {
  niceCeil,
  axisTicks,
  computeYScale,
  compact,
  yPixel,
  xLabelCount,
  xLabelIndices,
  percentile,
  xLabels,
  trimToKnown,
} = await import("./chart-scale.ts");

// The owner's phone screenshot: Overview "Active users · 28d". Current ~40-120
// a day, previous period has one 510 spike.
const current = [
  40, 55, 62, 48, 70, 85, 90, 66, 58, 72, 95, 110, 120, 88, 76, 64, 59, 81, 99,
  104, 87, 73, 68, 90, 115, 102, 94, 80,
];
const prev = [
  50, 60, 45, 70, 65, 510, 80, 72, 60, 55, 66, 90, 85, 70, 62, 58, 75, 82, 88,
  79, 70, 66, 74, 80, 92, 85, 77, 69,
];

test("screenshot case: compare spike no longer sets the scale", () => {
  const s = computeYScale(current, prev);
  assert.equal(s.max, 150); // was 1000 (rawMax 510 -> niceCeil 1/2/5/10)
  assert.deepEqual(s.ticks, [0, 75, 150]);
  assert.deepEqual(s.clipped, [{ series: "compare", index: 5, value: 510 }]);
  assert.equal(compact(s.clipped[0].value), "510");
});

test("compare at a similar level still widens the axis", () => {
  const s = computeYScale([10, 20, 30, 40], [50, 60, 70, 55]);
  assert.equal(s.max, 80); // 70 * 1.05 -> 80
  assert.deepEqual(s.clipped, []);
});

test("previous period higher across the board is a level change, not clipped", () => {
  const cur = Array(28).fill(20);
  const cmp = Array(28).fill(200);
  const s = computeYScale(cur, cmp);
  assert.equal(s.max, 250);
  assert.deepEqual(s.clipped, []);
});

test("compare longer than data is cut to data length; shorter is fine", () => {
  const long = computeYScale([10, 12, 14], [10, 12, 14, 9999]);
  assert.equal(long.max, 15);
  assert.deepEqual(long.clipped, []);
  const short = computeYScale([10, 12, 14, 16], [11]);
  assert.equal(short.max, 20);
});

test("all-zero data", () => {
  const s = computeYScale(Array(28).fill(0));
  assert.equal(s.max, 1);
  assert.deepEqual(s.ticks, [0, 1]);
  assert.deepEqual(s.clipped, []);
  assert.equal(computeYScale([]).max, 1);
  // all-zero current, real previous period: previous sets the scale
  assert.equal(computeYScale([0, 0, 0], [30, 40, 50]).max, 60);
});

test("single huge current spike is capped and labelled", () => {
  const cur = [...current];
  cur[20] = 2400;
  const s = computeYScale(cur);
  assert.equal(s.max, 150);
  assert.deepEqual(s.clipped, [{ series: "current", index: 20, value: 2400 }]);
  assert.equal(compact(2400), "2.4k");
});

test("spike in a series of zeros is not capped (nothing else to read)", () => {
  const cur = Array(28).fill(0);
  cur[3] = 50;
  const s = computeYScale(cur);
  assert.equal(s.max, 60);
  assert.deepEqual(s.clipped, []);
});

test("short series never treats its max as an outlier", () => {
  const s = computeYScale([1, 2, 3, 100]);
  assert.equal(s.max, 120);
  assert.deepEqual(s.clipped, []);
});

test("tiny maxima keep exact, de-duplicated ticks", () => {
  const one = computeYScale([0, 1, 0, 0, 1]);
  assert.equal(one.max, 1);
  assert.deepEqual(one.ticks, [0, 1]);
  const two = computeYScale([0, 2, 1]);
  assert.equal(two.max, 2);
  assert.deepEqual(two.ticks, [0, 1, 2]);
  const three = computeYScale([3, 1, 0]);
  assert.equal(three.max, 3);
  assert.deepEqual(three.ticks, [0, 1, 2, 3]);
  for (const t of [one, two, three]) {
    const labels = t.ticks.map(compact);
    assert.equal(new Set(labels).size, labels.length);
  }
});

test("large values: 2k and 60k", () => {
  const twoK = computeYScale([1500, 1800, 2000, 1900]);
  assert.equal(twoK.max, 2500);
  assert.deepEqual(twoK.ticks.map(compact), ["0", "500", "1k", "1.5k", "2k", "2.5k"]);
  const sixtyK = computeYScale([42000, 51000, 60000, 58000]);
  assert.equal(sixtyK.max, 70000); // 63k -> 70k (7 is a nice step from 70 up)
  assert.deepEqual(sixtyK.ticks.map(compact), ["0", "35k", "70k"]);
});

test("niceCeil uses fine steps", () => {
  assert.equal(niceCeil(120), 120);
  assert.equal(niceCeil(126), 150);
  assert.equal(niceCeil(510), 600);
  assert.equal(niceCeil(1000), 1000);
  assert.equal(niceCeil(1001), 1200);
  assert.equal(niceCeil(7), 8); // bare 7 has no clean ticks
  assert.equal(niceCeil(63), 70);
  assert.equal(niceCeil(650), 700);
  assert.equal(niceCeil(1.1), 2); // counts never get a 1.2 axis
  assert.equal(niceCeil(0), 1);
  assert.equal(niceCeil(NaN), 1);
});

test("every nice max gets clean, distinct, exact labels", () => {
  for (let p = 1; p <= 1e6; p *= 10) {
    for (const s of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 10]) {
      const max = Math.round(s * p);
      if (s === 7 && max < 70) continue; // never produced by niceCeil
      const ticks = axisTicks(max);
      assert.equal(ticks[0], 0);
      assert.equal(ticks[ticks.length - 1], max);
      const labels = ticks.map(compact);
      assert.equal(new Set(labels).size, labels.length, `max ${max}`);
    }
  }
});

test("NaN, Infinity and negatives are treated as 0", () => {
  const s = computeYScale([NaN, -5, 10, Infinity, 8], [NaN, -1, 4]);
  assert.equal(s.max, 12); // 10 * 1.05 -> 12
  assert.ok(s.ticks.every(Number.isFinite));
});

test("yPixel: clamps to the top, lifts small nonzero values off zero", () => {
  // plot from y=10 to y=110
  assert.equal(yPixel(0, 1000, 10, 100), 110);
  assert.equal(yPixel(1000, 1000, 10, 100), 10);
  assert.equal(yPixel(5000, 1000, 10, 100), 10); // clipped at top edge
  assert.ok(yPixel(1, 100000, 10, 100) <= 108.5); // never flat on zero
  assert.equal(yPixel(NaN, 100, 10, 100), 110);
});

test("x labels thin out on narrow screens", () => {
  assert.equal(xLabelCount(282, 28), 4); // ~360px phone
  assert.equal(xLabelCount(900, 28), 5);
  assert.equal(xLabelCount(120, 28), 2);
  assert.equal(xLabelCount(500, 1), 1);
  assert.deepEqual(xLabelIndices(28, 4), [0, 9, 18, 27]);
  assert.deepEqual(xLabelIndices(28, 5), [6, 13, 20, 27]); // every 7 days
  assert.deepEqual(xLabelIndices(90, 5), [20, 43, 66, 89]);
  assert.deepEqual(xLabelIndices(1, 4), [0]);
  assert.deepEqual(xLabelIndices(0, 4), []);
  assert.deepEqual(xLabelIndices(3, 5), [0, 1, 2]);
});

test("percentile is nearest-rank", () => {
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9);
  assert.equal(percentile([], 0.9), 0);
});

test("multi-day campaign in the previous period is clipped, not scaled to", () => {
  const cmp = [...current];
  for (let i = 8; i < 14; i++) cmp[i] = 500; // 6-day run (21% of 28 days)
  const s = computeYScale(current, cmp);
  assert.equal(s.max, 150);
  // one label per run, at the run's first peak
  assert.deepEqual(s.clipped, [{ series: "compare", index: 8, value: 500 }]);
});

test("previous period clearly higher (median 400 vs 80) sets the scale", () => {
  const cmp = current.map((v, i) => 350 + ((i * 37) % 200)); // 350..549
  const s = computeYScale(current, cmp);
  assert.ok(s.max >= 549 && s.max <= 700, `max ${s.max}`);
  assert.equal(s.max, 600);
  assert.deepEqual(s.clipped, []);
});

test("at most 3 clip labels per line, one per run", () => {
  const cmp = Array(28).fill(80);
  for (const i of [2, 3, 7, 12, 13, 14, 20, 25]) cmp[i] = 400 + i;
  const s = computeYScale(Array(28).fill(80), cmp);
  assert.equal(s.max, 100);
  assert.equal(s.clipped.length, 3);
  assert.deepEqual(
    s.clipped.map((c) => c.index),
    [14, 20, 25] // highest three runs (each at its peak), in index order
  );
});

test("7-day x labels: every day when they fit, else every other day", () => {
  assert.deepEqual(xLabels(400, 7), [0, 1, 2, 3, 4, 5, 6]); // 67px apart
  assert.deepEqual(xLabels(282, 7), [0, 2, 4, 6]); // 47px: edge pair would overlap (390px phone)
  assert.deepEqual(xLabels(200, 7), [0, 2, 4, 6]); // 33px -> every other
  assert.deepEqual(xLabels(170, 6), [1, 3, 5]); // ends on the latest day
  assert.deepEqual(xLabels(282, 1), [0]);
  assert.deepEqual(xLabels(282, 0), []);
  assert.deepEqual(xLabels(282, 28), [0, 9, 18, 27]); // long ranges unchanged
});

test("trimToKnown: capped signups drop unknown days and the compare", () => {
  const day = (d: string, v = 1) => ({ date: d, value: v });
  const cur = ["20261212", "20261213", "20261214", "20261215"].map((d) => day(d));
  const prev = ["20261208", "20261209", "20261210", "20261211"].map((d) => day(d));
  // not capped: unchanged
  assert.deepEqual(trimToKnown(cur, prev, null), { current: cur, compare: prev });
  // oldest returned account on 12/09: previous window starts before it
  const a = trimToKnown(cur, prev, "20261209");
  assert.deepEqual(a.current, cur);
  assert.equal(a.compare, undefined);
  // oldest returned on 12/13: current window trimmed too
  const b = trimToKnown(cur, prev, "20261213");
  assert.deepEqual(b.current.map((d) => d.date), ["20261214", "20261215"]);
  assert.equal(b.compare, undefined);
  // oldest returned before both windows: keep everything
  const c = trimToKnown(cur, prev, "20261201");
  assert.deepEqual(c, { current: cur, compare: prev });
});
