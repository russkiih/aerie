"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  clean,
  compact,
  computeYScale,
  xLabels,
  yPixel,
} from "@/lib/chart-scale";

// ── shared helpers ──────────────────────────────────────────────────────────

const ACCENT = "#d97757";
const LINE = "#2c2721";
const FAINT = "#6b635a";
const COMPARE = "#8a8177"; // muted line for the previous-period overlay
const AXIS_FONT = "var(--font-mono), ui-monospace, monospace";

// Signed percentage change, formatted for a delta chip. Returns null when there
// is no meaningful baseline to compare against.
function pct(curr: number, prev: number): string | null {
  if (prev <= 0) return curr > 0 ? "New" : null;
  const d = ((curr - prev) / prev) * 100;
  if (!isFinite(d)) return null;
  const r = Math.round(d);
  return `${r > 0 ? "+" : ""}${r}%`;
}

// Short axis/marker label (950, 1.2k, 3.4M). Re-exported from the pure scale
// module so the axis and its unit tests agree on labels.
export { compact };

// Aerie stores dates as YYYYMMDD (GA4 daily) or YYYY-MM (signups by month).
function defaultFmt(d: string) {
  if (/^\d{8}$/.test(d))
    return new Date(
      Number(d.slice(0, 4)),
      Number(d.slice(4, 6)) - 1,
      Number(d.slice(6, 8))
    ).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  if (/^\d{4}-\d{2}$/.test(d)) {
    const [y, m] = d.split("-");
    return new Date(Number(y), Number(m) - 1, 1).toLocaleDateString("en-US", {
      month: "short",
    });
  }
  return d;
}

// Measure the rendered width so the SVG uses real pixels — crisp text, no
// stretched strokes.
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) =>
      setW(entries[0].contentRect.width)
    );
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

// Tooltip number: the real value (never the clipped one); NaN/Infinity -> 0.
function shown(v: number) {
  return (Number.isFinite(v) ? v : 0).toLocaleString();
}

function smoothPath(pts: [number, number][]) {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M${pts[0][0]},${pts[0][1]}`;
  return pts.reduce(
    (d, [x, y], i) => (i === 0 ? `M${x},${y}` : `${d} L${x},${y}`),
    ""
  );
}

// ── TimeSeriesChart — area + line, gridlines, y-axis, hover crosshair ─────────

export function TimeSeriesChart({
  data,
  compare,
  compareLabel = "Prev 28d",
  height = 176,
  format = defaultFmt,
  legend = true,
}: {
  data: { date: string; value: number }[];
  // Optional previous-period series, aligned to `data` by index. Drawn as a
  // faint dashed line behind the main series (GA-style comparison).
  compare?: { date: string; value: number }[];
  compareLabel?: string;
  height?: number;
  format?: (d: string) => string;
  // Hide the built-in overlay legend when the caller renders its own.
  legend?: boolean;
}) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const gid = useId().replace(/[:]/g, "");

  const n = data.length;
  // Only the part of `compare` that lines up with `data` is drawn or scaled.
  const cmp = (compare ?? []).slice(0, n);
  const hasCompare = cmp.some((d) => clean(d.value) > 0);

  // Scale from the current series; the compare line only widens it when it is
  // not a spike, otherwise its spike is clipped and labelled (see
  // lib/chart-scale.ts for the thresholds).
  const scale = computeYScale(
    data.map((d) => d.value),
    hasCompare ? cmp.map((d) => d.value) : undefined
  );
  const max = scale.max;
  const ticks = scale.ticks;
  const showLegend = legend && hasCompare;

  const padL = 36;
  const padR = 12;
  // Clip labels ("↑1.1k") sit in the top padding, above the plot, so they
  // never cover a peak clamped to the top edge; with the legend (top right,
  // ~15px tall) the band moves down below it.
  const padT = scale.clipped.length ? (showLegend ? 28 : 20) : 10;
  const padB = 22;
  const iw = Math.max(1, w - padL - padR);
  const ih = Math.max(1, height - padT - padB);

  const px = (i: number) =>
    padL + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
  const py = (v: number) => yPixel(v, max, padT, ih);

  const pts: [number, number][] = data.map((d, i) => [px(i), py(d.value)]);
  const line = smoothPath(pts);
  const area =
    pts.length > 1
      ? `${line} L${pts[pts.length - 1][0]},${padT + ih} L${pts[0][0]},${
          padT + ih
        } Z`
      : "";

  const comparePts: [number, number][] = hasCompare
    ? cmp.map((d, i) => [px(i), py(d.value)])
    : [];
  const compareLine = smoothPath(comparePts);

  // Fewer x labels on narrow screens so dates never overlap; 7-day ranges get
  // one per day (or every other day) so the spacing is even.
  const labelIdx = new Set(xLabels(iw, n));

  // Pointer events cover mouse, pen and touch. On touch, a tap or a sideways
  // drag scrubs the chart (touch-action: pan-y keeps vertical page scroll),
  // and the tooltip stays until the next tap outside the chart.
  function hoverAt(clientX: number) {
    if (!ref.current || n === 0) return;
    const rect = ref.current.getBoundingClientRect();
    const relX = clientX - rect.left - padL;
    const i =
      n === 1
        ? 0
        : Math.max(0, Math.min(n - 1, Math.round((relX / iw) * (n - 1))));
    setHover(i);
  }

  useEffect(() => {
    if (hover === null) return;
    function onDown(e: PointerEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setHover(null);
    }
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [hover, ref]);

  // Data can shrink (range toggle) while a tooltip is open.
  const hv = hover !== null && hover < n ? hover : null;
  const hoverCmp = hv !== null && hasCompare ? cmp[hv] : undefined;

  // Tooltip placement: anchored left/centre/right by position so it never
  // runs off a 360px screen; above the higher dot, or below it near the top.
  const tipH = hoverCmp ? 56 : 40;
  let tipStyle: React.CSSProperties = {};
  if (hv !== null) {
    const x = px(hv);
    const yTop = Math.min(
      py(data[hv].value),
      hoverCmp ? py(hoverCmp.value) : Infinity
    );
    const top = yTop - tipH - 10 >= 0 ? yTop - tipH - 10 : yTop + 12;
    tipStyle =
      x < w * 0.3
        ? { left: Math.max(0, x - 12), top }
        : x > w * 0.7
        ? { right: Math.max(0, w - x - 12), top }
        : { left: x, top, transform: "translateX(-50%)" };
  }

  return (
    <div ref={ref} className="relative w-full" style={{ height }}>
      {w > 0 && (
        <svg
          width={w}
          height={height}
          onPointerMove={(e) => hoverAt(e.clientX)}
          onPointerDown={(e) => hoverAt(e.clientX)}
          onPointerLeave={(e) => {
            if (e.pointerType === "mouse") setHover(null);
          }}
          className="block select-none"
          style={{ touchAction: "pan-y" }}
        >
          <defs>
            <linearGradient id={`g-${gid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={ACCENT} stopOpacity={0.32} />
              <stop offset="100%" stopColor={ACCENT} stopOpacity={0} />
            </linearGradient>
          </defs>

          {/* gridlines + y labels */}
          {ticks.map((t, i) => {
            const y = padT + ih - (t / max) * ih;
            return (
              <g key={i}>
                <line
                  x1={padL}
                  x2={w - padR}
                  y1={y}
                  y2={y}
                  stroke={LINE}
                  strokeWidth={1}
                  strokeDasharray={i === 0 ? "" : "3 3"}
                />
                <text
                  x={padL - 6}
                  y={y}
                  textAnchor="end"
                  dominantBaseline="middle"
                  fontSize={10}
                  fontFamily={AXIS_FONT}
                  fill={FAINT}
                >
                  {compact(t)}
                </text>
              </g>
            );
          })}

          {area && <path d={area} fill={`url(#g-${gid})`} />}
          {compareLine && (
            <path
              d={compareLine}
              fill="none"
              stroke={COMPARE}
              strokeWidth={1.5}
              strokeDasharray="4 3"
              strokeLinejoin="round"
              strokeLinecap="round"
              opacity={0.9}
            />
          )}
          {line && (
            <path
              d={line}
              fill="none"
              stroke={ACCENT}
              strokeWidth={2.2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}

          {/* points above the axis top: drawn at the edge, labelled with the
              real value so nothing is hidden silently */}
          {scale.clipped.map((c) => {
            const label = `↑${compact(c.value)}`;
            // ~0.6em per mono glyph at 9.5px: keep the whole label inside
            // the SVG (and clear of the y-axis labels) on a 360px screen.
            const half = (label.length * 9.5 * 0.6) / 2 + 1;
            const x = Math.min(
              Math.max(px(c.index), padL + half),
              Math.max(padL + half, w - 2 - half)
            );
            const color = c.series === "current" ? ACCENT : COMPARE;
            // baseline just above the plot top (see padT)
            const y = padT - 4;
            return (
              <text
                key={`${c.series}-${c.index}`}
                x={x}
                y={y}
                textAnchor="middle"
                fontSize={9.5}
                fontFamily={AXIS_FONT}
                fill={color}
                stroke="#1c1916"
                strokeWidth={3}
                paintOrder="stroke"
                pointerEvents="none"
              >
                {label}
              </text>
            );
          })}

          {/* last-point marker when not hovering (also the only mark for n=1) */}
          {hv === null && n > 0 && (
            <circle
              cx={px(n - 1)}
              cy={py(data[n - 1].value)}
              r={3.6}
              fill={ACCENT}
              stroke="#1c1916"
              strokeWidth={2.5}
            />
          )}

          {/* x labels */}
          {data.map((d, i) =>
            labelIdx.has(i) ? (
              <text
                key={i}
                x={px(i)}
                y={height - 6}
                textAnchor={
                  n === 1 ? "middle" : i === 0 ? "start" : i === n - 1 ? "end" : "middle"
                }
                fontSize={10.5}
                fontFamily={AXIS_FONT}
                fill={FAINT}
              >
                {format(d.date)}
              </text>
            ) : null
          )}

          {/* hover crosshair + dot */}
          {hv !== null && (
            <g>
              <line
                x1={px(hv)}
                x2={px(hv)}
                y1={padT}
                y2={padT + ih}
                stroke={ACCENT}
                strokeWidth={1}
                strokeOpacity={0.5}
              />
              {hoverCmp && (
                <circle
                  cx={px(hv)}
                  cy={py(hoverCmp.value)}
                  r={3}
                  fill={COMPARE}
                  stroke="#1c1916"
                  strokeWidth={2}
                />
              )}
              <circle
                cx={px(hv)}
                cy={py(data[hv].value)}
                r={4}
                fill={ACCENT}
                stroke="#1c1916"
                strokeWidth={2}
              />
            </g>
          )}
        </svg>
      )}

      {/* legend — only when a comparison line is present */}
      {showLegend && w > 0 && (
        <div className="pointer-events-none absolute right-0 top-0 flex items-center gap-3 text-[10px] text-faint">
          <span className="flex items-center gap-1.5">
            <span className="h-[2px] w-3 rounded-full bg-accent" />
            Current
          </span>
          <span className="flex items-center gap-1.5">
            <span
              className="h-0 w-3 border-t border-dashed"
              style={{ borderColor: COMPARE }}
            />
            {compareLabel}
          </span>
        </div>
      )}

      {/* tooltip — always the real values, even for clipped points */}
      {hv !== null && w > 0 && (
        <div
          className="pointer-events-none absolute z-10 max-w-[calc(100%-8px)] whitespace-nowrap rounded-md border border-line bg-panel2 px-2 py-1 text-[11px] shadow-lg"
          style={tipStyle}
        >
          <div className="font-medium text-ink">{format(data[hv].date)}</div>
          <div className="text-accent">
            {shown(data[hv].value)}
          </div>
          {hoverCmp && (
            <div className="mt-0.5 flex items-center gap-1.5 text-faint">
              <span style={{ color: COMPARE }}>
                {shown(hoverCmp.value)}
              </span>
              {(() => {
                const p = pct(clean(data[hv].value), clean(hoverCmp.value));
                return p ? <DeltaTag text={p} /> : null;
              })()}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// A small +/- delta pill. Green for up, red for down, neutral for "New".
function DeltaTag({ text }: { text: string }) {
  const up = text.startsWith("+");
  const down = text.startsWith("-");
  const cls = up ? "text-ok" : down ? "text-warn" : "text-faint";
  return <span className={`font-medium ${cls}`}>{text}</span>;
}

// ── SeriesSummary — GA-style Total / Peak / Avg chips for a time series ───────

export function SeriesSummary({
  data,
  compare,
  format = defaultFmt,
  additive = true,
}: {
  // False for daily active users: the same person counts on every active day,
  // so a "Total" would overstate people. The delta moves to the average.
  additive?: boolean;
  data: { date: string; value: number }[];
  // Optional previous-period series — adds a "vs prev" delta to the Total chip.
  compare?: { date: string; value: number }[];
  format?: (d: string) => string;
}) {
  if (data.length === 0) return null;
  const total = data.reduce((s, d) => s + clean(d.value), 0);
  const peak = data.reduce(
    (m, d) => (clean(d.value) > clean(m.value) ? d : m),
    data[0]
  );
  const avg = Math.round(total / data.length);
  const prevTotal = compare?.reduce((s, d) => s + clean(d.value), 0);
  const delta =
    prevTotal !== undefined ? pct(total, prevTotal) : null;
  return (
    <div className="mt-4 flex flex-wrap gap-x-8 gap-y-2 border-t border-line pt-3">
      {additive && (
        <Chip
          label="Total"
          value={total.toLocaleString()}
          delta={delta || undefined}
          deltaSub={delta ? "vs prev" : undefined}
        />
      )}
      <Chip
        label="Peak / day"
        value={clean(peak.value).toLocaleString()}
        sub={format(peak.date)}
      />
      <Chip
        label="Avg / day"
        value={avg.toLocaleString()}
        delta={(!additive && delta) || undefined}
        deltaSub={!additive && delta ? "vs prev" : undefined}
      />
    </div>
  );
}

// A row of labelled metric chips — reused across the traffic summary and the
// project detail modal so numbers read consistently.
export function Chips({
  items,
  className = "",
}: {
  items: { label: string; value: string; sub?: string }[];
  className?: string;
}) {
  return (
    <div className={`flex flex-wrap gap-x-8 gap-y-2 ${className}`}>
      {items.map((it) => (
        <Chip key={it.label} {...it} />
      ))}
    </div>
  );
}

export function Chip({
  label,
  value,
  sub,
  delta,
  deltaSub,
}: {
  label: string;
  value: string;
  sub?: string;
  delta?: string;
  deltaSub?: string;
}) {
  return (
    <div>
      <div className="text-[10px] font-medium uppercase tracking-wider text-faint">
        {label}
      </div>
      <div className="mt-0.5 text-[16px] font-semibold tracking-tight text-ink">
        {value}
        {sub && (
          <span className="ml-1.5 text-[11px] font-normal text-faint">
            {sub}
          </span>
        )}
      </div>
      {delta && (
        <div className="mt-0.5 flex items-center gap-1 text-[11px]">
          <DeltaTag text={delta} />
          {deltaSub && <span className="text-faint">{deltaSub}</span>}
        </div>
      )}
    </div>
  );
}

// ── Sparkline — mini area+line for cards (no axes, no hover) ──────────────────

export function Sparkline({
  data,
  height = 34,
}: {
  data: number[];
  height?: number;
}) {
  const gid = useId().replace(/[:]/g, "");
  const W = 100;
  const n = data.length;
  // Same robust top as the big chart (a single launch-day spike no longer
  // flattens the other 27 days; it just reaches the top edge), no headroom
  // games for tiny projects: max 1-5 stays exact so 0/1/2 days show shape,
  // and any nonzero day sits at least 1.5 units off the floor.
  const max = computeYScale(data).max;
  // A single point is drawn as a flat segment so it is still visible.
  const pts: [number, number][] =
    n === 1
      ? [
          [0, yPixel(data[0], max, 2, height - 4)],
          [W, yPixel(data[0], max, 2, height - 4)],
        ]
      : data.map((v, i) => [(i / (n - 1)) * W, yPixel(v, max, 2, height - 4)]);
  const line = smoothPath(pts);
  const area =
    pts.length > 0
      ? `${line} L${pts[pts.length - 1][0]},${height} L${pts[0][0]},${height} Z`
      : "";
  return (
    <svg
      viewBox={`0 0 ${W} ${height}`}
      preserveAspectRatio="none"
      width="100%"
      height={height}
      className="block"
    >
      <defs>
        <linearGradient id={`s-${gid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={ACCENT} stopOpacity={0.28} />
          <stop offset="100%" stopColor={ACCENT} stopOpacity={0} />
        </linearGradient>
      </defs>
      {area && <path d={area} fill={`url(#s-${gid})`} />}
      {line && (
        <path
          d={line}
          fill="none"
          stroke={ACCENT}
          strokeWidth={1.6}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      )}
    </svg>
  );
}
