// Pure y-axis scale math for the charts in components/charts.tsx.
//
// Why this exists: the Overview chart used to take its y max from BOTH the
// current series and the previous-period (compare) series, then round up with
// 1/2/5 steps only. One 510 spike in the previous period turned an axis that
// should read 0..150 into 0..1000 and squashed the current line flat on the
// floor. The rules below are deterministic and documented next to each
// threshold.
//
// Kept free of React/DOM so it can be unit-tested with plain `node --test`.

// Mantissas for "nice" axis maxima: finer than 1/2/5 so 120 -> 150 (not 200)
// and 510 -> 600 (not 1000). 7 is used from 70 up (63k -> 70k, ticks
// 0/35k/70k); a bare 7 axis has no clean 2..5 split, so 6.x still -> 8.
export const NICE_STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 10];

// Headroom above the highest plotted value so the line does not touch the top.
export const HEADROOM = 1.05;

// Current-series outlier: a point is an outlier when it is more than
// OUTLIER_FACTOR x the 90th percentile of the current series. Only applied
// with at least OUTLIER_MIN_POINTS points (the p90 of fewer points is just the
// max) and when the p90 is at least OUTLIER_MIN_P90 (all-zero-but-one series
// have nothing else to read, so capping would only hide the one real event).
export const OUTLIER_FACTOR = 4;
export const OUTLIER_MIN_POINTS = 10;
export const OUTLIER_MIN_P90 = 2;

// Compare (previous-period) series: it may widen the axis up to
// COMPARE_FACTOR x the current top. Points above that are clipped at the top
// of the plot and labelled, however many days a spike or campaign lasted
// (a 6-day run at 500 over a 40-120 month must not flatten the current line).
// The one exception is a real level change: when the previous period's
// typical day (its median) is at least LEVEL_SHIFT x the current median, the
// traffic really dropped, so the limit becomes COMPARE_FACTOR x the previous
// median and the previous line is shown at its true height.
export const COMPARE_FACTOR = 2;
export const LEVEL_SHIFT = 1.5;

// At most this many clip labels per series (the highest runs win).
export const MAX_CLIP_LABELS = 3;

/** Finite, non-negative number; anything else (NaN, Infinity, < 0) -> 0. */
export function clean(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * Round v up to a nice axis bound: NICE_STEPS x 10^n. For v >= 1 only integer
 * results are used (counts never need a 1.2 or 2.5 axis), so 1.1 -> 2, 7 -> 8.
 */
export function niceCeil(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 1;
  let pow = Math.pow(10, Math.floor(Math.log10(v)));
  // Guard float error in log10 (e.g. 1000 -> 2.9999...).
  if (v / pow >= 10 - 1e-9) pow *= 10;
  for (const s of NICE_STEPS) {
    const c = round(s * pow);
    if (c >= 1 && !Number.isInteger(c)) continue;
    if (s === 7 && c < 70) continue;
    if (c >= v - 1e-9) return c;
  }
  return round(10 * pow);
}

function round(x: number) {
  return Math.round(x * 1e9) / 1e9;
}

/** Short axis label: 950, 1.2k, 3.4M. Mirrors charts.tsx `compact`. */
export function compact(n: number) {
  const neg = n < 0;
  // round first so 999.6 reads "1k" and 999_960 reads "1M", not "1000" / "1000k"
  let a = Math.abs(n);
  if (a < 1000) a = Math.round(a);
  else if (a < 1_000_000 && Math.round(a / 100) >= 10_000) a = 1_000_000;
  let s: string;
  if (a >= 1_000_000) s = (a / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  else if (a >= 1000) s = (a / 1000).toFixed(1).replace(/\.0$/, "") + "k";
  else s = String(Math.round(a));
  return neg && s !== "0" ? "-" + s : s;
}

// True when compact(t) shows t exactly (no rounding hidden in the label).
function exactLabel(t: number) {
  if (!Number.isInteger(t)) return false;
  if (t < 1000) return true;
  if (t < 1_000_000) return Number.isInteger(t / 100);
  return Number.isInteger(t / 100_000);
}

/**
 * Gridline values for an axis 0..max. Picks the fewest intervals (2..5) whose
 * labels are all exact and distinct: 150 -> 0/75/150, 15 -> 0/5/10/15,
 * 2.5k -> 0/500/.../2.5k, 3 -> 0/1/2/3, 1 -> 0/1.
 */
export function axisTicks(max: number): number[] {
  if (!(max > 0)) return [0, 1];
  for (let k = 2; k <= 5; k++) {
    const step = max / k;
    const ticks = Array.from({ length: k + 1 }, (_, i) => round(step * i));
    if (!ticks.every(exactLabel)) continue;
    const labels = ticks.map(compact);
    if (new Set(labels).size === labels.length) return ticks;
  }
  return [0, max];
}

/** Nearest-rank percentile (p in 0..1) of a non-empty array. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const rank = Math.min(s.length, Math.max(1, Math.ceil(p * s.length)));
  return s[rank - 1];
}

export type ClipMark = {
  series: "current" | "compare";
  index: number;
  value: number;
};

export type YScale = {
  /** Axis top (the value drawn at the top of the plot). */
  max: number;
  /** Gridline values, ascending, starting at 0. */
  ticks: number[];
  /** Points above `max` that are drawn at the top edge, one label per run. */
  clipped: ClipMark[];
};

/**
 * Y scale for a current series plus an optional compare series (aligned by
 * index; only its first current.length points are considered, since only
 * those are drawn).
 */
export function computeYScale(
  currentIn: number[],
  compareIn?: number[]
): YScale {
  const cur = currentIn.map(clean);
  const n = cur.length;
  const cmp = (compareIn ?? []).slice(0, n).map(clean);

  const curMax = cur.length ? Math.max(...cur) : 0;

  // 1. Robust top of the current series.
  let target = curMax;
  if (n >= OUTLIER_MIN_POINTS) {
    const p90 = percentile(cur, 0.9);
    if (p90 >= OUTLIER_MIN_P90) {
      const limit = OUTLIER_FACTOR * p90;
      const inliers = cur.filter((v) => v <= limit);
      if (inliers.length < n) target = Math.max(...inliers);
    }
  }

  // 2. Compare series may widen the axis up to a limit; above it, clip.
  if (cmp.length) {
    let limit = COMPARE_FACTOR * Math.max(target, 1);
    const curMed = percentile(cur, 0.5);
    const cmpMed = percentile(cmp, 0.5);
    if (cmpMed >= LEVEL_SHIFT * Math.max(curMed, 1))
      limit = Math.max(limit, COMPARE_FACTOR * cmpMed);
    const inliers = cmp.filter((v) => v <= limit);
    if (inliers.length) target = Math.max(target, ...inliers);
  }

  // 3. Nice axis top. Tiny integer maxima stay exact (max 1 signup/day -> 1,
  // 3 -> 3) so the line uses the full height; larger ones get headroom.
  const max =
    target <= 5 ? Math.max(1, Math.ceil(target)) : niceCeil(target * HEADROOM);

  return {
    max,
    ticks: axisTicks(max),
    clipped: [
      ...clipRuns(cur, max, "current"),
      ...clipRuns(cmp, max, "compare"),
    ],
  };
}

// One mark per contiguous run of points above max (at the run's peak), the
// highest MAX_CLIP_LABELS runs, returned in index order.
function clipRuns(
  values: number[],
  max: number,
  series: ClipMark["series"]
): ClipMark[] {
  const marks: ClipMark[] = [];
  let best: ClipMark | null = null;
  values.forEach((v, i) => {
    if (v > max) {
      if (!best || v > best.value) best = { series, index: i, value: v };
    } else if (best) {
      marks.push(best);
      best = null;
    }
  });
  if (best) marks.push(best);
  return marks
    .sort((a, b) => b.value - a.value)
    .slice(0, MAX_CLIP_LABELS)
    .sort((a, b) => a.index - b.index);
}

/**
 * Map a value to a y pixel inside [top, top + height] (top = max, bottom = 0).
 * Values above max are clamped to the top edge; nonzero values are lifted at
 * least MIN_LIFT px off the baseline so a small-but-nonzero day never looks
 * like zero.
 */
export const MIN_LIFT = 1.5;
export function yPixel(v: number, max: number, top: number, height: number) {
  const c = clean(v);
  const frac = Math.min(1, c / (max > 0 ? max : 1));
  const y = top + height - frac * height;
  return c > 0 ? Math.min(y, top + height - MIN_LIFT) : y;
}

/**
 * How many evenly spaced x labels fit in `plotWidth` px (each date label is
 * about 40px at 10.5px mono; keep ~80px per label so they never touch).
 */
export function xLabelCount(plotWidth: number, n: number) {
  if (n <= 0) return 0;
  const fit = Math.floor(plotWidth / 80) + 1;
  return Math.max(1, Math.min(5, n, Math.max(2, fit)));
}

/**
 * Gap (px) needed between neighbouring x label centres: a "Dec 11" label is
 * about 38px at 10.5px mono, plus a few px of air.
 */
export const X_LABEL_GAP = 42;
export const X_LABEL_EDGE = 19;

/**
 * Which x labels to draw for n points over plotWidth px. Short ranges
 * (n <= 7) get one label per day when they fit, else every other day counted
 * back from the latest day, so the step is always even (never 11/13/14/16/17).
 * Longer ranges use xLabelCount/xLabelIndices.
 */
export function xLabels(plotWidth: number, n: number): number[] {
  if (n <= 0) return [];
  if (n === 1) return [0];
  if (n <= 7) {
    // the first label is left-aligned and the last right-aligned, so the edge
    // pairs need ~19px more than centred labels: require X_LABEL_GAP + 19
    const gap = (plotWidth / (n - 1)) - X_LABEL_EDGE;
    if (gap >= X_LABEL_GAP) return Array.from({ length: n }, (_, i) => i);
    if (2 * (gap + X_LABEL_EDGE) - X_LABEL_EDGE >= X_LABEL_GAP) {
      const out: number[] = [];
      for (let i = n - 1; i >= 0; i -= 2) out.unshift(i);
      return out;
    }
  }
  return xLabelIndices(n, xLabelCount(plotWidth, n));
}

/**
 * Drop days whose value is not actually known. Signups come from the newest
 * 500 accounts only (when capped), so every day up to and including the
 * oldest returned account's day is unknown or partial: zero-filling it would
 * show fake zeros and a fake drop in the previous period. Keeps current days
 * after `knownAfter` (YYYYMMDD) and drops the compare window entirely unless
 * it starts after `knownAfter` (a partial previous total would make the %
 * change meaningless). `knownAfter` null/empty = everything is known.
 */
export function trimToKnown<T extends { date: string }>(
  current: T[],
  compare: T[],
  knownAfter: string | null | undefined
): { current: T[]; compare: T[] | undefined } {
  if (!knownAfter) return { current, compare };
  return {
    current: current.filter((d) => d.date > knownAfter),
    compare:
      compare.length > 0 && compare[0].date > knownAfter ? compare : undefined,
  };
}

/**
 * Up to `count` label indices over n points, always the same number of days
 * apart. Includes both ends when the span divides evenly; otherwise counts
 * back from the latest day, so rounding never makes gaps like 7/7/6/7.
 */
export function xLabelIndices(n: number, count: number): number[] {
  if (n <= 0 || count <= 0) return [];
  if (n === 1 || count === 1) return [n - 1];
  const step = Math.ceil((n - 1) / (Math.min(count, n) - 1));
  const out: number[] = [];
  for (let i = n - 1; i >= 0; i -= step) out.unshift(i);
  return out;
}
