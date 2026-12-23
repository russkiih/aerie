"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Clip from "@/components/Clip";
import { SiteFooter } from "@/components/SiteFooter";
import { EstateBrief, ProjectBrief } from "@/components/Brief";
import { clearBriefs } from "@/lib/insights-live";
import { recordUserCounts } from "@/lib/user-deltas";
import { lastEmail, readHidden, rememberEmail, setProjectHidden, showAllHidden, splitHidden } from "@/lib/hidden-projects";
import {
  requestToken,
  isConfigured,
  getStoredToken,
  clearToken,
  getSignedInUser,
  signInId,
  type UserInfo,
} from "@/lib/oauth";
import {
  fetchProjects,
  loadProject,
  fetchAuthBreakdown,
  estateTotals,
  isExpectedError,
  yesterdayIn,
  fetchProjectServices,
  fetchTrafficBreakdown,
  fetchRealtimeUsers,
  nDatesEndingAt,
  liveErrors,
  resetLiveErrors,
  clearProjectErrors,
  type LiveError,
  type LiveProject,
  type AuthBreakdown,
  type ProjectServices,
  type TrafficBreakdown,
  type DimRow,
} from "@/lib/live";
import {
  Logo,
  Card,
  Stat,
  TileStat,
  SectionLabel,
  PlatformBadge,
} from "@/components/ui";
import {
  TimeSeriesChart,
  Sparkline,
  SeriesSummary,
  Chips,
  compact,
} from "@/components/charts";
import { buildSnapshot, buildCsv, downloadFile } from "@/lib/export";
import { trimToKnown } from "@/lib/chart-scale";
import {
  fetchProjectBilling,
  fmtBytes,
  fmtUsd,
  spikeRatio,
  type ProjectBilling,
  type CostDriver,
} from "@/lib/billing";
import {
  getAnalystKey,
  setAnalystKey,
  clearAnalystKey,
  runAnalyst,
  runAnalystViaCloud,
  QuotaExhaustedError,
  analystErrorMessage,
  detectProvider,
  providerLabel,
} from "@/lib/analyst";
import {
  IS_CLOUD,
  FREE_PROJECT_LIMIT,
  FREE_SORT,
  FREE_RANGE,
  initialTier,
  fetchTier,
  lastKnownTier,
  recentlyPro,
  startCheckout,
  type Tier,
  type Plan,
} from "@/lib/tier";

type Phase = "landing" | "loading" | "ready" | "error";

const consoleUrl = (projectId: string) =>
  `https://console.firebase.google.com/project/${projectId}/overview`;

// Shared control styles from the redesign — a recessed segmented rail with a
// raised active tab, and quiet bordered header buttons.
const tabRail =
  "flex items-center gap-[3px] rounded-[11px] border border-line bg-inset p-[3px]";
// Touch screens (phones, tablets) get taller hit areas; mouse users keep the
// compact desktop rail. `pointer:coarse` rather than a width breakpoint so an
// iPad in landscape still gets finger-sized targets.
const coarse = "[@media(pointer:coarse)]:min-h-[38px]";
const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60";
const tabBtn = (active: boolean) =>
  `whitespace-nowrap rounded-lg px-3 py-1.5 text-center text-[11.5px] font-medium transition-all ${coarse} ${focusRing} ${
    active ? "bg-[#332d26] text-ink shadow-tab" : "text-faint hover:text-muted"
  }`;
// Full-width on phones (buttons share the width evenly, so stacked rails line
// up edge to edge), natural width from `sm` up.
const tabRailFluid = `${tabRail} w-full sm:w-auto`;
const tabBtnFluid = (active: boolean) =>
  `${tabBtn(active)} flex-1 sm:flex-none`;
const headerBtn = `rounded-[10px] border border-line bg-panel px-[13px] py-2 text-xs font-medium text-muted transition-colors hover:border-[#4a4239] hover:bg-[#282420] hover:text-ink disabled:opacity-40 [@media(pointer:coarse)]:min-h-[40px] ${focusRing}`;

// Trend chip for "this window vs the previous one". Green up, red down, and a
// neutral chip when the change rounds to nothing (so a flat week doesn't show
// a green "▲ 0.0%" or a red "▼ 0.0%").
function TrendChip({ pct }: { pct: number | null }) {
  if (pct === null || !Number.isFinite(pct) || Math.abs(pct) < 0.05)
    return (
      <span
        className="inline-flex items-center rounded-full bg-panel2 px-[9px] py-[3px] text-xs font-semibold tabular-nums text-[#8a8177]"
        title={pct === null ? "No data in the previous window" : "No change"}
      >
        {pct === null ? "—" : "0%"}
      </span>
    );
  const up = pct > 0;
  const abs = Math.abs(pct);
  const txt = abs >= 1000 ? `${compact(abs)}%` : `${abs.toFixed(abs >= 100 ? 0 : 1)}%`;
  return (
    <span
      className={`inline-flex items-center rounded-full px-[9px] py-[3px] text-xs font-semibold tabular-nums ${
        up ? "bg-ok/15 text-ok" : "bg-[#e5534b]/15 text-[#f0716a]"
      }`}
    >
      <span aria-hidden="true">{up ? "▲ " : "▼ "}</span>
      <span className="sr-only">{up ? "up " : "down "}</span>
      {txt}
    </span>
  );
}

// Close an overlay on Escape and stop the page behind it from scrolling
// (iOS Safari otherwise scrolls the dashboard under the modal).
// The lock is counted, not saved/restored, because the upgrade prompt can open
// on top of the detail modal and they can unmount in either order.
// Escape closes only the topmost overlay (the last one opened).
const modalStack: { current: () => void }[] = [];
function onModalKey(e: KeyboardEvent) {
  if (e.key === "Escape" && modalStack.length > 0) {
    modalStack[modalStack.length - 1].current();
  }
}
function useModalBehaviour(onClose: () => void) {
  const ref = useRef(onClose);
  ref.current = onClose;
  useEffect(() => {
    modalStack.push(ref);
    if (modalStack.length === 1) {
      window.addEventListener("keydown", onModalKey);
      document.body.style.overflow = "hidden";
    }
    return () => {
      const i = modalStack.indexOf(ref);
      if (i >= 0) modalStack.splice(i, 1);
      if (modalStack.length === 0) {
        window.removeEventListener("keydown", onModalKey);
        document.body.style.overflow = "";
      }
    };
  }, []);
}

// Overlay padding that clears the notch / home indicator when the page runs
// edge-to-edge (viewport-fit=cover); falls back to 18px otherwise.
const overlayPad =
  "pl-[max(18px,env(safe-area-inset-left))] pr-[max(18px,env(safe-area-inset-right))] pb-[max(18px,env(safe-area-inset-bottom))] pt-[max(18px,env(safe-area-inset-top))]";

// Traffic date-range window (days). The chart shows the last `range` days and
// compares against the `range` days immediately before them.
type TrafficRange = 7 | 28 | 90;
const RANGES: TrafficRange[] = [7, 28, 90];

// Slice a continuous daily series into the current window and the preceding
// window of equal length (for the comparison line). Slicing by count is robust
// to any gaps in the aggregated series.
const knownCompact = (v: number | null) => (v === null ? "—" : compact(v));

function sliceRange<T>(series: T[], range: number) {
  return {
    current: series.slice(-range),
    compare: series.slice(-2 * range, -range),
  };
}

// Export the loaded estate as JSON or CSV — a small click-away dropdown.
function ExportMenu({ projects }: { projects: LiveProject[] }) {
  const [open, setOpen] = useState(false);
  const disabled = projects.length === 0;

  function run(kind: "json" | "csv") {
    const now = new Date();
    const date = now.toISOString().slice(0, 10);
    if (kind === "json") {
      downloadFile(
        `aerie-estate-${date}.json`,
        "application/json",
        JSON.stringify(buildSnapshot(projects, now.toISOString()), null, 2)
      );
    } else {
      downloadFile(`aerie-estate-${date}.csv`, "text/csv", buildCsv(projects));
    }
    setOpen(false);
  }

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        className={headerBtn}
      >
        Export
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-20 mt-1 w-28 overflow-hidden rounded-[10px] border border-line bg-panel2 shadow-lg">
            {(["json", "csv"] as const).map((k) => (
              <button
                key={k}
                onClick={() => run(k)}
                className="block w-full px-3 py-1.5 text-left text-[11px] font-medium text-muted hover:bg-[#332d26] hover:text-ink [@media(pointer:coarse)]:py-3 [@media(pointer:coarse)]:text-[13px]"
              >
                {k.toUpperCase()}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// Copy-to-clipboard affordance with a brief "Copied" confirmation.
function CopyButton({
  text,
  label = "Copy ID",
  className = "",
}: {
  text: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        });
      }}
      // -my/py widens the tap area without moving the label.
      className={`-my-2 py-2 font-mono text-[11px] font-medium text-faint hover:text-ink ${focusRing} ${className}`}
    >
      {copied ? "Copied ✓" : label}
    </button>
  );
}

// Placeholder project grid shown during the initial load, before any project
// has finished streaming in.
function SkeletonGrid() {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: 6 }).map((_, i) => (
        <Card key={i} className="h-full p-4">
          <div className="skeleton h-4 w-2/3 rounded" />
          <div className="skeleton mt-2 h-3 w-1/2 rounded" />
          <div className="mt-4 grid grid-cols-3 gap-2 border-t border-line pt-3">
            <div className="skeleton h-8 rounded" />
            <div className="skeleton h-8 rounded" />
            <div className="skeleton h-8 rounded" />
          </div>
          <div className="skeleton mt-3 h-8 rounded" />
        </Card>
      ))}
    </div>
  );
}

// Segmented control shared by the range toggles (account chart + detail modal).
// On the free cloud tier only the 28d window is live; the others open the
// upgrade prompt instead of switching.
function RangeToggle({
  value,
  onChange,
  pro = true,
  onLocked,
  fluid = false,
}: {
  value: TrafficRange;
  onChange: (r: TrafficRange) => void;
  pro?: boolean;
  onLocked?: () => void;
  /** Full-width with evenly shared buttons on phones. */
  fluid?: boolean;
}) {
  return (
    <div className={fluid ? tabRailFluid : tabRail} role="group" aria-label="Date range">
      {RANGES.map((r) => {
        const locked = !pro && r !== FREE_RANGE;
        return (
          <button
            key={r}
            onClick={() => (locked ? onLocked?.() : onChange(r))}
            title={locked ? "Cloud Pro" : undefined}
            aria-pressed={value === r}
            className={`${fluid ? tabBtnFluid(value === r) : tabBtn(value === r)}${locked ? " opacity-50" : ""}`}
          >
            {r}d
            {locked && <span className="sr-only"> (Cloud Pro)</span>}
          </button>
        );
      })}
    </div>
  );
}

// Upgrade prompt: recaps Pro and hands off to Stripe Checkout. Both plans get
// the 7-day trial the landing page advertises — annual only, applied
// server-side in the checkout session and never trusted from here.
function UpgradeModal({
  onClose,
  onCheckout,
  error,
}: {
  onClose: () => void;
  onCheckout: (plan: Plan) => Promise<boolean>;
  error?: string;
}) {
  const [busy, setBusy] = useState<Plan | null>(null);
  // Hand the buttons back after a failure, so the user can try again. After a
  // success they stay off: Stripe's page can take a while to open.
  const go = async (plan: Plan) => {
    setBusy(plan);
    if (!(await onCheckout(plan))) setBusy(null);
  };
  useModalBehaviour(onClose);
  return (
    // overflow-y-auto + m-auto on the panel: centred when it fits, scrollable
    // (instead of clipped top and bottom) on a short phone or in landscape.
    <div
      className={`overlay-in fixed inset-0 z-[60] flex overflow-y-auto overscroll-contain bg-[rgba(12,10,9,.66)] backdrop-blur-[6px] ${overlayPad}`}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Upgrade to Cloud Pro"
    >
      <div
        className="modal-in relative m-auto w-full max-w-md rounded-[20px] border border-line3 p-5 shadow-pop sm:p-7"
        style={{ background: "linear-gradient(180deg,#232019,#1c1916)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <span className="text-[13px] font-semibold uppercase tracking-[.08em] text-muted">
            Cloud Pro
          </span>
          <span className="flex items-center gap-2">
            <span className="rounded-full bg-ok/15 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[.06em] text-ok">
              7-day trial on annual
            </span>
            {/* Explicit close: tapping the dim backdrop isn't discoverable on a phone. */}
            <button
              onClick={onClose}
              aria-label="Close"
              className={`-mr-2 grid h-9 w-9 place-items-center rounded-lg text-[18px] leading-none text-faint hover:text-ink ${focusRing}`}
            >
              ×
            </button>
          </span>
        </div>
        <div className="mt-4 flex items-baseline gap-2">
          <span className="text-4xl font-semibold tracking-[-.03em] text-ink">
            $9
          </span>
          <span className="text-[12px] font-medium text-faint">
            /mo billed yearly, after a 7-day free trial · or $19 monthly,
            billed today
          </span>
        </div>
        <ul className="mt-5 space-y-2.5 text-[13px] text-muted">
          {[
            "Unlimited projects",
            "7 / 28 / 90-day traffic windows",
            "Billing watchdog — cost estimates & spike alerts",
            "AI analyst included when billing launches",
            "Alerts & weekly digest (coming)",
          ].map((it) => (
            <li key={it} className="flex items-start gap-2.5">
              <span className="mt-[6px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
              {it}
            </li>
          ))}
        </ul>
        <div className="mt-6 flex flex-col gap-2.5">
          <button
            onClick={() => go("annual")}
            disabled={busy !== null}
            className="w-full rounded-xl bg-accent px-4 py-2.5 text-[13.5px] font-semibold text-paper transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            {busy === "annual"
              ? "Opening checkout…"
              : "Start 7-day trial — $9/mo billed yearly"}
          </button>
          <button
            onClick={() => go("monthly")}
            disabled={busy !== null}
            className="w-full rounded-xl border border-line3 px-4 py-2.5 text-[13px] font-semibold text-muted transition-colors hover:text-ink disabled:opacity-60"
          >
            {busy === "monthly"
              ? "Opening checkout…"
              : "Or $19 month-to-month — billed today"}
          </button>
        </div>
        {error && (
          <p className="mt-3 text-center text-[11.5px] text-warn">{error}</p>
        )}
        <p className="mt-3 text-center text-[11px] text-fainter">
          Prefer full control?{" "}
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="text-faint hover:text-ink"
          >
            Self-host free forever ↗
          </a>
        </p>
      </div>
    </div>
  );
}

export default function LiveApp() {
  const [phase, setPhase] = useState<Phase>("landing");
  const [projects, setProjects] = useState<LiveProject[]>([]);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState<string>("");
  const [selected, setSelected] = useState<string | null>(null);
  const [diag, setDiag] = useState<LiveError[]>([]);
  const [token, setToken] = useState<string | null>(null);
  const [metric, setMetric] = useState<"activeUsers" | "newUsers" | "events">(
    "activeUsers"
  );
  const [range, setRange] = useState<TrafficRange>(28);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"users" | "docs" | "traffic" | "name">(
    "users"
  );
  const [user, setUser] = useState<UserInfo | null>(null);
  const [retrying, setRetrying] = useState<Set<string>>(new Set());
  const [tier, setTier] = useState<Tier>(initialTier());
  const [plan, setPlan] = useState<"ok" | "checking" | "unknown">("ok");
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [upgradeError, setUpgradeError] = useState("");
  const [userDeltas, setUserDeltas] = useState<Record<string, number>>({});
  // Projects hidden from the dashboard (ids, per Google account, localStorage).
  // Hiding never touches Firebase; it only drops the project from every
  // estate summary here. Loading is unchanged: hidden projects still load, so
  // "Show" brings them back instantly.
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const [hideToast, setHideToast] = useState<{ id: string; name: string } | null>(
    null
  );
  const pro = tier === "pro";
  const userEmail = user?.email || null;

  // Hides made before the email loaded (slow Google lookup): id -> hidden.
  const pendingHides = useRef(new Map<string, boolean>());
  useEffect(() => {
    if (!userEmail) {
      // Not known yet: use the last signed-in account's list as a hint so
      // hidden projects don't flash on reload. Replaced once the email loads.
      setHiddenIds(readHidden(lastEmail()));
      return;
    }
    // Save the hides made while we didn't know whose list it was, then load.
    pendingHides.current.forEach((hide, id) =>
      setProjectHidden(userEmail, id, hide)
    );
    pendingHides.current.clear();
    rememberEmail(userEmail);
    setHiddenIds(readHidden(userEmail));
  }, [userEmail]);

  // "Hid X · Undo" note, gone after ~6s.
  useEffect(() => {
    if (!hideToast) return;
    const t = setTimeout(() => setHideToast(null), 6000);
    return () => clearTimeout(t);
  }, [hideToast]);

  function setHidden(id: string, hide: boolean) {
    // In-memory first; saved now if we know whose list it is, else queued in
    // pendingHides and saved as soon as the email loads.
    setHiddenIds((prev) => {
      const rest = prev.filter((x) => x !== id);
      return hide ? [...rest, id] : rest;
    });
    if (userEmail) setProjectHidden(userEmail, id, hide);
    else pendingHides.current.set(id, hide);
  }

  function hideProject(p: LiveProject) {
    setHidden(p.id, true);
    // The open modal's project just left the dashboard; close it.
    setSelected((s) => (s === p.id ? null : s));
    setHideToast({ id: p.id, name: p.name });
  }

  function showProject(id: string) {
    setHidden(id, false);
    setHideToast((t) => (t && t.id === id ? null : t));
  }

  function showAllProjects() {
    if (!userEmail) hiddenIds.forEach((id) => pendingHides.current.set(id, false));
    setHiddenIds(showAllHidden(userEmail));
    setHideToast(null);
  }

  // "+N since you last looked" badges. This runs once per completed load, not
  // during render, because it writes the new baselines to localStorage —
  // doing it in render would advance the baseline on every re-render and the
  // badge would flicker away as soon as you sorted or typed in the filter.
  //
  // It deliberately waits for "ready" rather than reacting to `projects` as it
  // streams in: a half-loaded list would bank a baseline for the projects that
  // arrived first and, worse, projects still in flight look like they have no
  // user count yet.
  useEffect(() => {
    if (phase !== "ready") return;
    setUserDeltas(recordUserCounts(projects));
    // `projects` is intentionally not a dependency — a single-project retry
    // must not re-bank baselines for everything else.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // Who is signed in and what their plan is. This is the only place that
  // settles either: on every connect and Refresh (so also on the way back from
  // Stripe Checkout) and on "Confirm with Google". Only the newest run may
  // write, and it always ends in a plan or in "unknown", never in "checking".
  // Self-hosted builds short-circuit to "pro" inside fetchTier without a
  // network call.
  const email = user?.email;
  const accountRun = useRef(0);
  const settling = useRef(false);
  async function settleAccount(t: string, known: UserInfo | null, interactive: boolean) {
    const run = ++accountRun.current;
    const live = () => run === accountRun.current;
    settling.current = true;
    setPlan("checking");
    const who = known || (await getSignedInUser(t));
    if (!live()) return;
    let found: Tier | null = null;
    if (who?.email) {
      if (!known) {
        setUser(who);
        // The last confirmed plan stays on screen until the server answers.
        setTier((IS_CLOUD && lastKnownTier(who.email)) || initialTier());
      }
      found = await fetchTier(who.email, interactive);
      if (!live()) return;
      if (found) setTier(found);
    }
    settling.current = false;
    // Without a click, a recently confirmed Pro plan is enough. "Free" is not:
    // that person may have subscribed since.
    const quiet = !interactive && !!who?.email && recentlyPro(who.email);
    // It may have been confirmed since this page first looked (another tab).
    if (!found && quiet) setTier("pro");
    setPlan(found || quiet ? "ok" : "unknown");
  }
  // Nobody, or possibly somebody else: nothing about the last person stays.
  function forgetAccount() {
    accountRun.current++;
    settling.current = false;
    setUser(null);
    setTier(initialTier());
    setPlan("ok");
  }

  // true = on the way to Stripe.
  async function beginCheckout(plan: Plan): Promise<boolean> {
    setUpgradeError("");
    // A missing token used to return silently, which looked identical to a
    // hung request. Say so instead — it is a real, recoverable state (the
    // cached token expires after an hour).
    if (!token) {
      setUpgradeError("Session expired — reconnect your Google account first.");
      return false;
    }
    const started = signInId();
    try {
      const who = user || (await getSignedInUser(token));
      if (signInId() !== started) return false;
      if (!who?.email) throw new Error("Google didn't say who is signed in. Check your connection and try again.");
      setUser(who);
      return await startCheckout(who.email, plan);
    } catch (e: any) {
      if (signInId() === started) setUpgradeError(String((e && e.message) || e));
      return false;
    }
  }

  // Auto-reconnect on load if a valid token is still cached — no re-login.
  useEffect(() => {
    if (getStoredToken()) connect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Each connect() run gets an id; a run that is no longer the latest (the
  // user hit Disconnect, or a second run started) must not write its results
  // into state — otherwise a slow load resurrects the dashboard after
  // Disconnect, or two interleaved runs fight over the project list.
  const runRef = useRef(0);

  function disconnect() {
    runRef.current++;
    clearToken(token || undefined);
    clearBriefs();
    setToken(null);
    forgetAccount();
    setProjects([]);
    setDiag([]);
    setSelected(null);
    setShowUpgrade(false);
    setUserDeltas({});
    setHideToast(null);
    setPhase("landing");
  }

  async function connect() {
    const run = ++runRef.current;
    const live = () => run === runRef.current;
    const byUsers = (a: LiveProject, b: LiveProject) =>
      (b.userCount || 0) - (a.userCount || 0);
    try {
      setError("");
      setDiag([]);
      resetLiveErrors();
      clearBriefs();
      setPhase("loading");
      const next = await requestToken();
      if (!live()) return;
      // Another token can be another person.
      const same = next === token;
      if (!same) forgetAccount();
      setToken(next);
      // Don't replace a check that is still running for the same sign-in: it
      // may be the answer to a click.
      if (!same || !settling.current) settleAccount(next, same ? user : null, false);
      const raw = await fetchProjects(next);
      if (!live()) return;
      setProgress({ done: 0, total: raw.length });
      const loaded: LiveProject[] = [];
      await Promise.all(
        raw.map(async (p) => {
          const lp = await loadProject(next, p);
          if (!live()) return;
          loaded.push(lp);
          setProgress((s) => ({ ...s, done: s.done + 1 }));
          // On Refresh, keep the cards already on screen and swap each one in
          // place as it reloads. Replacing the list with `loaded` collapsed the
          // grid (and the estate totals) to one project and re-grew it.
          setProjects((prev) => {
            const map = new Map(prev.map((x) => [x.id, x]));
            map.set(lp.id, lp);
            return Array.from(map.values()).sort(byUsers);
          });
        })
      );
      if (!live()) return;
      // Final list = exactly what this run loaded (drops projects you lost
      // access to since the last load).
      setProjects([...loaded].sort(byUsers));
      setDiag([...liveErrors]);
      setPhase("ready");
    } catch (e: any) {
      if (!live()) return;
      setError(e?.message || "Something went wrong");
      setPhase("error");
    }
  }

  // Re-fetch a single project (after a transient failure) without reloading the
  // whole estate. Clears that project's prior errors first so the diagnostics
  // reflect only what's still failing.
  async function reloadProject(id: string) {
    const lp = projects.find((p) => p.id === id);
    if (!token || !lp || retrying.has(id)) return;
    setRetrying((s) => new Set(s).add(id));
    clearProjectErrors(id);
    try {
      const updated = await loadProject(token, {
        projectId: lp.id,
        projectNumber: lp.number,
        displayName: lp.name,
        state: lp.state,
      });
      setProjects((prev) => prev.map((p) => (p.id === id ? updated : p)));
    } catch {
      // loadProject records per-API failures in liveErrors itself; anything
      // that still escapes just leaves the card as it was, with its retry
      // link — not an unhandled rejection.
    } finally {
      setDiag([...liveErrors]);
      setRetrying((s) => {
        const n = new Set(s);
        n.delete(id);
        return n;
      });
    }
  }

  // Everything that summarizes the estate reads `activeProjects` (hidden ones
  // removed); `projects` stays the full loaded list for loading, retries and
  // the user-delta baselines.
  const [activeProjects, hiddenProjects] = useMemo(
    () => splitHidden(projects, hiddenIds),
    [projects, hiddenIds]
  );

  const totals = useMemo(() => {
    const projects = activeProjects;
    const known = estateTotals(projects);
    const totalApps = projects.reduce((s, p) => s + p.apps.length, 0);
    // account-wide daily series per metric, summed across every project's GA4
    // data — one continuous series the UI slices to the selected range.
    const acc = {
      activeUsers: {} as Record<string, number>,
      newUsers: {} as Record<string, number>,
      events: {} as Record<string, number>,
    };
    for (const p of projects) {
      for (const pt of p.traffic?.series || []) {
        acc.activeUsers[pt.date] = (acc.activeUsers[pt.date] || 0) + pt.activeUsers;
        acc.newUsers[pt.date] = (acc.newUsers[pt.date] || 0) + pt.newUsers;
        acc.events[pt.date] = (acc.events[pt.date] || 0) + pt.events;
      }
    }
    // GA4 properties in different timezones end on different "yesterdays".
    // Past the earliest of those last dates only some projects contribute, so
    // the final point(s) would be a partial sum that looks like a drop. Trim
    // the estate series to the last date every traffic-bearing project has.
    // A quiet project (no users or events in its last QUIET_DAYS days) is left
    // out of the cutoff: its series is anchored at the "UTC today - 2" floor
    // in live.ts, and its missing newer days are zeros anyway, so it must not
    // hold everyone's yesterday back. A project that is active but one day
    // behind (timezone) still counts, so the last point is never partial.
    const QUIET_DAYS = 3;
    const lastDates = projects
      .map((p) => p.traffic?.series)
      .filter((s): s is NonNullable<typeof s> => !!s && s.length > 0)
      .filter((s) =>
        s.slice(-QUIET_DAYS).some((pt) => pt.activeUsers > 0 || pt.events > 0)
      )
      .map((s) => s[s.length - 1].date);
    const cutoff = lastDates.length ? lastDates.reduce((a, b) => (b < a ? b : a)) : "";
    const toSeries = (m: Record<string, number>) =>
      Object.keys(m)
        .filter((date) => !cutoff || date <= cutoff)
        .sort()
        .map((date) => ({ date, value: m[date] }));
    const trafficByMetric = {
      activeUsers: toSeries(acc.activeUsers),
      newUsers: toSeries(acc.newUsers),
      events: toSeries(acc.events),
    };
    const newUsers = projects.reduce(
      (s, p) => s + (p.traffic?.totals.newUsers || 0),
      0
    );
    return {
      totalApps,
      known,
      newUsers,
      trafficByMetric,
    };
  }, [activeProjects]);

  // On the free cloud tier the unlocked projects are pinned by the default
  // ranking (most users first) before any search or sort runs, so changing the
  // sort can't rotate a different trio through the three free slots.
  // Hidden projects are removed before the ranking, so hiding one frees its
  // slot for the next project: a free user picks which three they see.
  const [freeProjects, lockedProjects] = useMemo(() => {
    if (pro) return [activeProjects, [] as LiveProject[]];
    const ranked = [...activeProjects].sort(
      (a, b) => (b.userCount || 0) - (a.userCount || 0)
    );
    return [
      ranked.slice(0, FREE_PROJECT_LIMIT),
      ranked.slice(FREE_PROJECT_LIMIT),
    ];
  }, [activeProjects, pro]);

  const visibleProjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? freeProjects.filter(
          (p) =>
            p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)
        )
      : freeProjects;
    const scored = [...filtered];
    scored.sort((a, b) => {
      if (sort === "name") return a.name.localeCompare(b.name);
      if (sort === "docs")
        return (b.firestore?.totalDocuments || 0) - (a.firestore?.totalDocuments || 0);
      if (sort === "traffic")
        return (b.traffic?.totals.activeUsers || 0) - (a.traffic?.totals.activeUsers || 0);
      return (b.userCount || 0) - (a.userCount || 0);
    });
    return scored;
  }, [freeProjects, query, sort]);

  if (phase === "landing" || phase === "error") {
    return (
      <Landing
        onConnect={connect}
        error={phase === "error" ? error : ""}
        configured={isConfigured()}
      />
    );
  }

  // From the shown list: a project hidden while open drops out of the modal.
  const sel = activeProjects.find((p) => p.id === selected) || null;
  // Free cloud tier shows the top FREE_PROJECT_LIMIT projects; the rest are
  // summarized in a locked card that opens the upgrade prompt.
  const shownProjects = visibleProjects;
  const lockedCount = lockedProjects.length;
  const { current: activeSeries, compare: compareSeries } = sliceRange(
    totals.trafficByMetric[metric],
    range
  );
  // Headline for the traffic card: avg/day for user metrics (readable at a
  // glance), raw total for events — with a delta vs the previous window.
  const metricLabels = {
    activeUsers: "Active users",
    newUsers: "New users",
    events: "Events",
  } as const;
  const curSum = activeSeries.reduce((a, d) => a + d.value, 0);
  const prevSum = compareSeries.reduce((a, d) => a + d.value, 0);
  const perDay = metric === "events" ? "" : "/day";
  // Average over the days actually in each window, not the nominal range: the
  // estate series can be shorter than 2×range (e.g. only some projects'
  // dates), and dividing a short window by `range` understated the average.
  const headline =
    metric === "events"
      ? curSum
      : Math.round(curSum / Math.max(1, activeSeries.length));
  const prevHeadline =
    metric === "events"
      ? prevSum
      : Math.round(prevSum / Math.max(1, compareSeries.length));
  // Compare like with like: only when the previous window is complete, else a
  // half-length previous window shows as a fake "▲ 100%".
  const deltaPct =
    prevSum > 0 && compareSeries.length === activeSeries.length
      ? ((curSum - prevSum) / prevSum) * 100
      : null;
  const hasTraffic = Object.values(totals.trafficByMetric).some((s) =>
    s.some((d) => d.value > 0)
  );
  // A hidden project's load errors shouldn't nag from a dashboard it isn't on.
  const hiddenSet = new Set(hiddenIds);
  const shownDiag = hiddenSet.size
    ? diag.filter((e) => !hiddenSet.has(e.project.split("/")[0]))
    : diag;
  const trafficError =
    shownDiag.find((e) => e.api === "traffic")?.detail ||
    shownDiag.find((e) => e.api === "analytics-link")?.detail ||
    "";
  // A project that simply doesn't use Firestore/Auth returns "not enabled" /
  // CONFIGURATION_NOT_FOUND — that's expected, not a failure. Keep it out of the
  // scary diagnostics box; just tally it as a quiet footnote.
  const realDiag = shownDiag.filter((e) => !isExpectedError(e));
  const expectedCount = shownDiag.length - realDiag.length;
  // Projects with a genuine (non-expected) failure — surfaced with a per-card retry.
  const errorProjects = new Set(realDiag.map((e) => e.project.split("/")[0]));

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-6 sm:px-8 sm:py-10">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-x-3 gap-y-3 border-b border-line pb-5">
        <div className="flex min-w-0 items-center gap-[13px]">
          <Logo />
          <div className="leading-none">
            <div className="text-[17px] font-semibold tracking-[-.015em] text-ink">
              Aerie
            </div>
            <div className="mt-[3px] font-mono text-[10.5px] font-medium tracking-[.03em] text-faint">
              live · your Firebase estate
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-[9px]">
          {phase === "loading" && (
            <span className="mr-1 text-[11px] text-faint">
              loading {progress.done}/{progress.total}…
            </span>
          )}
          {user?.email && (
            <span className="hidden items-center gap-2 rounded-full border border-line bg-panel py-[5px] pl-1.5 pr-[11px] text-[11.5px] font-medium text-muted sm:inline-flex">
              {user.picture ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={user.picture}
                  alt=""
                  className="h-[22px] w-[22px] rounded-full"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <span
                  className="grid h-[22px] w-[22px] place-items-center rounded-full text-[10px] font-bold text-[#241c18]"
                  style={{
                    background: "linear-gradient(135deg,#d97757,#b45a3a)",
                  }}
                >
                  {(user.email[0] || "?").toUpperCase()}
                </span>
              )}
              {user.email}
            </span>
          )}
          {IS_CLOUD && !pro && (
            <button
              onClick={() => setShowUpgrade(true)}
              className="rounded-[10px] border border-accent/40 bg-accent/10 px-[13px] py-2 text-xs font-semibold text-accent transition-colors hover:bg-accent/20"
            >
              {plan === "ok" ? "Free plan · Upgrade" : "Upgrade"}
            </button>
          )}
          {IS_CLOUD && plan === "checking" && !pro && (
            <span role="status" className="px-1 text-xs text-faint">
              Checking your plan…
            </span>
          )}
          {IS_CLOUD && plan === "unknown" && (
            <span
              role="status"
              className="flex max-w-full flex-wrap items-center gap-x-2 rounded-[10px] border border-line3 px-[13px] py-1 text-xs text-muted"
            >
              {pro ? "Couldn't confirm your plan" : "Already on Pro?"}
              <button
                onClick={() => token && settleAccount(token, user, true)}
                className={`min-h-[28px] font-semibold text-accent hover:underline [@media(pointer:coarse)]:min-h-[40px] ${focusRing}`}
              >
                Confirm with Google
              </button>
            </span>
          )}
          <ExportMenu projects={activeProjects} />
          <button
            onClick={() => connect()}
            disabled={phase === "loading"}
            className={headerBtn}
          >
            Refresh
          </button>
          <button onClick={disconnect} className={headerBtn}>
            Disconnect
          </button>
        </div>
      </header>

      {phase === "ready" && token && (
        <EstateBrief
          projects={freeProjects}
          token={token}
          email={userEmail}
          onOpen={(id) => setSelected(id)}
          onReload={reloadProject}
        />
      )}

      <div className="grid grid-cols-2 gap-[13px] sm:grid-cols-3 lg:grid-cols-6">
        <Stat
          label="Projects"
          value={activeProjects.length}
          sub={hiddenProjects.length ? `${hiddenProjects.length} hidden` : "connected"}
          accent
        />
        <Stat
          label="Accounts"
          value={totals.known.users.value?.toLocaleString() ?? "—"}
          sub={
            totals.known.users.missing
              ? `${totals.known.users.missing} not loaded`
              : "across estate"
          }
          accent
        />
        <Stat
          label="Active"
          value={knownCompact(totals.known.active28d.value)}
          sub={
            totals.known.active28d.missing
              ? `28d · ${totals.known.active28d.missing} not loaded`
              : "28d · sum of projects"
          }
        />
        <Stat
          label="Events"
          value={knownCompact(totals.known.events28d.value)}
          sub={
            totals.known.events28d.missing
              ? `28d · ${totals.known.events28d.missing} not loaded`
              : "last 28 days"
          }
        />
        <Stat label="Apps" value={totals.totalApps} sub="web · iOS · Android" />
        <Stat
          label="Documents"
          value={knownCompact(totals.known.documents.value)}
          sub={
            totals.known.documents.missing
              ? `${totals.known.documents.missing} not loaded`
              : "Firestore"
          }
        />
      </div>

      {/* account-wide traffic */}
      <div className="mt-[14px]">
        <Card className="rounded-[20px] p-4 sm:p-6">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0">
              <div className="text-[10.5px] font-semibold uppercase tracking-[.11em] text-faint">
                {metricLabels[metric]} · {range}d
              </div>
              <div className="mt-2.5 flex flex-wrap items-baseline gap-x-[11px] gap-y-1.5">
                <div className="text-[32px] font-semibold leading-none tracking-[-.03em] tabular-nums text-ink sm:text-4xl">
                  {compact(headline)}
                  <span className="text-[0.6em] font-medium tracking-normal text-muted">
                    {perDay}
                  </span>
                </div>
                <TrendChip pct={deltaPct} />
              </div>
              <div className="mt-[7px] text-xs font-medium text-faint">
                {compareSeries.length === activeSeries.length ? (
                  <>
                    vs {compact(prevHeadline)}
                    {perDay} in the previous {range}d
                  </>
                ) : (
                  <>Not enough history to compare with the previous {range}d</>
                )}
              </div>
            </div>
            {/* One controls row: metric + range side by side on desktop; on a
                phone both rails go full width and stack, edges aligned. */}
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center lg:justify-end">
              <div className={tabRailFluid} role="group" aria-label="Metric">
                {(
                  [
                    ["activeUsers", "Active"],
                    ["newUsers", "New users"],
                    ["events", "Events"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => setMetric(key)}
                    aria-pressed={metric === key}
                    className={tabBtnFluid(metric === key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <RangeToggle
                value={range}
                onChange={setRange}
                pro={pro}
                onLocked={() => setShowUpgrade(true)}
                fluid
              />
            </div>
          </div>
          {hasTraffic ? (
            <>
              <div className="mt-5">
                <TimeSeriesChart
                  data={activeSeries}
                  compare={compareSeries}
                  compareLabel={`Prev ${range}d`}
                  height={196}
                  legend={false}
                />
              </div>
              <div className="mt-3.5 flex flex-wrap items-center gap-x-[18px] gap-y-1 text-[11px] font-medium text-faint">
                <span className="inline-flex items-center gap-[7px]">
                  <span className="h-[2.5px] w-4 rounded-sm bg-accent" />
                  Current
                </span>
                {compareSeries.some((d) => d.value > 0) && (
                  <span className="inline-flex items-center gap-[7px]">
                    <span className="h-0 w-4 border-t-2 border-dashed border-[#8a8177]" />
                    Previous {range}d
                  </span>
                )}
                <span className="ml-auto font-mono text-[10.5px] tracking-[.03em]">
                  GA4
                </span>
              </div>
            </>
          ) : phase === "loading" ? (
            <p className="py-4 text-[12.5px] text-faint">Loading traffic…</p>
          ) : trafficError ? (
            <div className="py-3">
              <p className="text-[12.5px] text-warn">Traffic couldn&apos;t load:</p>
              <p className="mt-1 break-words font-mono text-[11px] text-muted">
                {trafficError}
              </p>
            </div>
          ) : (
            <p className="py-4 text-[12.5px] text-faint">
              No GA4 traffic in the last {range} days (these projects have no
              Analytics linked, or no recent activity).
            </p>
          )}
        </Card>
      </div>

      {/* estate-wide billing watchdog — on-demand scan, nothing stored */}
      {phase === "ready" && token && (
        <WatchdogCard
          projects={activeProjects}
          token={token}
          pro={pro}
          onOpen={(id) => setSelected(id)}
          onLocked={() => setShowUpgrade(true)}
        />
      )}

      <div className="mb-4 mt-[30px] flex flex-wrap items-center gap-[11px]">
        <div className="relative min-w-0 flex-1 basis-full sm:basis-[220px]">
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            className="pointer-events-none absolute left-[13px] top-1/2 -translate-y-1/2"
          >
            <circle cx="11" cy="11" r="7" stroke="#7d7469" strokeWidth="1.8" />
            <path
              d="M20 20l-4-4"
              stroke="#7d7469"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          </svg>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search projects…"
            type="search"
            aria-label="Search projects"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            // 16px on phones: iOS Safari zooms the whole page into any input
            // with a smaller font and leaves it zoomed after you type.
            className="w-full rounded-xl border border-line bg-panel py-[11px] pl-9 pr-[13px] text-[16px] font-medium text-ink placeholder:text-faint focus:border-accent focus:outline-none sm:text-[13px]"
          />
        </div>
        <div className={tabRailFluid} role="group" aria-label="Sort projects">
          {(
            [
              ["users", "Accounts"],
              ["docs", "Docs"],
              ["traffic", "Traffic"],
              ["name", "A–Z"],
            ] as const
          ).map(([key, label]) => {
            // Free tier keeps the one ordering its three unlocked projects are
            // chosen by; the rest open the upgrade prompt, like the ranges.
            const locked = !pro && key !== FREE_SORT;
            return (
              <button
                key={key}
                onClick={() => (locked ? setShowUpgrade(true) : setSort(key))}
                title={locked ? "Cloud Pro" : undefined}
                aria-pressed={sort === key}
                className={`${tabBtnFluid(sort === key)}${locked ? " opacity-50" : ""}`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {phase === "loading" && projects.length === 0 ? (
        <SkeletonGrid />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {shownProjects.map((p) => (
              <div
                key={p.id}
                role="button"
                tabIndex={0}
                onClick={() => setSelected(p.id)}
                onKeyDown={(e) => {
                  // Only when the card itself is focused: Enter/Space on the
                  // Copy, Console or Retry controls inside it bubbled up here
                  // and opened the modal instead of doing their own thing.
                  if (e.target !== e.currentTarget) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelected(p.id);
                  }
                }}
                className="group block cursor-pointer rounded-xl2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-dim/60"
              >
                <Card className="flex h-full flex-col gap-3.5 p-[19px] transition-[transform,border-color,box-shadow] duration-[180ms] ease-[cubic-bezier(.2,.7,.3,1)] [@media(hover:hover)]:group-hover:-translate-y-[3px] [@media(hover:hover)]:group-hover:border-[#544a40] [@media(hover:hover)]:group-hover:shadow-card-hover group-focus-visible:border-accent/60">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="min-w-0">
                      <div
                        className="truncate text-[15px] font-semibold tracking-[-.01em] text-ink"
                        title={p.name}
                      >
                        {p.name}
                      </div>
                      <div
                        className="mt-1 truncate font-mono text-[11px] text-faint"
                        title={p.id}
                      >
                        {p.id}
                      </div>
                    </div>
                    <div className="flex shrink-0 gap-[5px]">
                      {p.platforms.web > 0 && <PlatformBadge platform="web" />}
                      {p.platforms.ios > 0 && <PlatformBadge platform="ios" />}
                      {p.platforms.android > 0 && (
                        <PlatformBadge platform="android" />
                      )}
                    </div>
                  </div>
                  {errorProjects.has(p.id) && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        reloadProject(p.id);
                      }}
                      disabled={retrying.has(p.id)}
                      className={`-my-1.5 inline-flex w-fit items-center gap-1.5 py-1.5 text-[11px] font-medium text-warn hover:text-ink disabled:opacity-60 ${focusRing}`}
                    >
                      {retrying.has(p.id)
                        ? "Retrying…"
                        : "⚠ Some data failed — retry"}
                    </button>
                  )}
                  <div className="grid grid-cols-3 gap-2 border-t border-line2 pt-3.5">
                    <Mini
                      label="Accounts"
                      value={p.userCount}
                      delta={userDeltas[p.id]}
                    />
                    <Mini
                      label="Docs"
                      value={p.firestore ? p.firestore.totalDocuments : null}
                    />
                    <Mini
                      label="Active"
                      value={p.traffic ? p.traffic.totals.activeUsers : null}
                      accent
                    />
                  </div>
                  {p.traffic &&
                    p.traffic.series.slice(-28).some((s) => s.activeUsers > 0) && (
                      /* last 28 days, matching the "Active" number above */
                      <Sparkline
                        height={30}
                        data={p.traffic.series
                          .slice(-28)
                          .map((s) => s.activeUsers)}
                      />
                    )}
                  <div className="mt-auto flex items-center justify-between border-t border-line2 pt-3.5">
                    <a
                      href={consoleUrl(p.id)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className={`-my-2 py-2 text-[11px] font-medium text-faint hover:text-ink ${focusRing}`}
                    >
                      Console ↗
                    </a>
                    <div className="flex items-center gap-3.5">
                      <button
                        onClick={(e) => {
                          // The card itself opens the modal on click; this
                          // must not. Keyboard is safe already: the card's
                          // onKeyDown ignores keys aimed at inner controls.
                          e.stopPropagation();
                          hideProject(p);
                        }}
                        aria-label={`Hide ${p.name} from dashboard`}
                        title="Hide from dashboard"
                        className={`-my-2 inline-flex items-center gap-1 py-2 text-[11px] font-medium text-faint hover:text-ink [@media(pointer:coarse)]:-my-3 [@media(pointer:coarse)]:py-3 ${focusRing}`}
                      >
                        <EyeOffIcon />
                        Hide
                      </button>
                      <CopyButton
                        text={p.id}
                        className="[@media(pointer:coarse)]:-my-3 [@media(pointer:coarse)]:py-3"
                      />
                    </div>
                  </div>
                </Card>
              </div>
            ))}
            {lockedCount > 0 && (
              <button
                onClick={() => setShowUpgrade(true)}
                className="flex h-full min-h-[220px] flex-col items-center justify-center gap-3 rounded-xl2 border border-dashed border-line3 bg-inset/60 p-[19px] text-center transition-colors hover:border-accent/50"
              >
                <span className="text-3xl font-semibold tracking-[-.02em] text-ink">
                  +{lockedCount}
                </span>
                <span className="text-[13px] font-medium text-muted">
                  more project{lockedCount === 1 ? "" : "s"} on your account
                </span>
                <span className="max-w-[230px] truncate text-[11px] text-fainter">
                  {lockedProjects
                    .map((p) => p.name)
                    .join(" · ")}
                </span>
                <span className="mt-1 rounded-[9px] bg-accent px-4 py-2 text-[12px] font-semibold text-paper">
                  Unlock with Pro
                </span>
              </button>
            )}
          </div>
          {visibleProjects.length === 0 &&
            (!query && activeProjects.length === 0 && hiddenProjects.length > 0 ? (
              <div className="mt-2 flex flex-col items-center gap-3 rounded-xl2 border border-dashed border-line3 bg-inset/60 px-5 py-8 text-center">
                <p className="text-[13px] font-medium text-muted">
                  All {hiddenProjects.length} project
                  {hiddenProjects.length === 1 ? " is" : "s are"} hidden from
                  the dashboard.
                </p>
                <button
                  onClick={showAllProjects}
                  className={`min-h-[40px] rounded-[10px] bg-accent px-4 py-2 text-[12.5px] font-semibold text-paper transition-opacity hover:opacity-90 ${focusRing}`}
                >
                  Show all
                </button>
              </div>
            ) : (
              <p className="mt-6 text-center text-[12px] text-faint">
                {query
                  ? `No projects match “${query}”.`
                  : "No Firebase projects found on this account."}
              </p>
            ))}
          {hiddenProjects.length > 0 && (
            <HiddenProjects
              projects={hiddenProjects}
              onShow={showProject}
              onShowAll={showAllProjects}
            />
          )}
        </>
      )}

      {realDiag.length > 0 && <Diagnostics errors={realDiag} />}
      {expectedCount > 0 && (
        <p className="mt-[26px] text-center text-[11px] font-medium text-fainter">
          {expectedCount} service{expectedCount === 1 ? "" : "s"} skipped —
          projects without Firestore or Authentication enabled.
        </p>
      )}

      {sel && (
        <DetailModal
          // Fresh state per project (range, breakdown, AI text) — without a
          // key, opening another project reused the previous one's state.
          key={sel.id}
          project={sel}
          token={token}
          email={userEmail}
          onClose={() => setSelected(null)}
          pro={pro}
          onUpgrade={() => setShowUpgrade(true)}
          onHide={() => hideProject(sel)}
        />
      )}
      {hideToast && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-4 pb-[max(16px,env(safe-area-inset-bottom))]"
        >
          <div className="pointer-events-auto flex max-w-full items-center gap-3 rounded-xl border border-line3 bg-panel2 py-1.5 pl-4 pr-1.5 text-[12.5px] text-muted shadow-pop">
            <span className="min-w-0 truncate">
              Hid <span className="font-medium text-ink">{hideToast.name}</span>
            </span>
            <button
              onClick={() => showProject(hideToast.id)}
              className={`min-h-[36px] shrink-0 rounded-lg px-3 text-[12.5px] font-semibold text-accent hover:bg-[#332d26] [@media(pointer:coarse)]:min-h-[40px] ${focusRing}`}
            >
              Undo
            </button>
          </div>
        </div>
      )}
      {showUpgrade && (
        <UpgradeModal
          onClose={() => {
            setShowUpgrade(false);
            // A failed checkout's message shouldn't greet the next open.
            setUpgradeError("");
          }}
          onCheckout={beginCheckout}
          error={upgradeError}
        />
      )}
    </div>
  );
}

function Diagnostics({ errors }: { errors: LiveError[] }) {
  // group identical messages per api so the list stays short
  const byApi: Record<string, { count: number; sample: string }> = {};
  for (const e of errors) {
    const key = e.api;
    if (!byApi[key]) byApi[key] = { count: 0, sample: e.detail };
    byApi[key].count++;
  }
  return (
    <details className="mt-10 rounded-lg border border-warn/30 bg-warn/5 p-4">
      <summary className="cursor-pointer text-[12px] font-medium text-warn">
        Diagnostics — {errors.length} API call(s) failed (tap to expand)
      </summary>
      <div className="mt-3 space-y-3">
        {Object.entries(byApi).map(([api, info]) => (
          <div key={api} className="text-[11.5px]">
            <div className="font-medium text-ink">
              {api} — {info.count} failed
            </div>
            <div className="mt-1 break-words font-mono text-[11px] text-muted">
              {info.sample}
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}

// Billing plan chip — Blaze (billing attached, can spend) vs Spark (can't).
function PlanBadge({ billing }: { billing: ProjectBilling | null }) {
  const info = billing?.info;
  if (!info)
    return (
      <span className="rounded-full border border-line bg-panel2 px-2.5 py-[3px] text-[10px] font-semibold uppercase tracking-[.06em] text-fainter">
        plan —
      </span>
    );
  return info.enabled ? (
    <span className="rounded-full bg-warn/15 px-2.5 py-[3px] text-[10px] font-semibold uppercase tracking-[.06em] text-warn">
      Blaze · pay-as-you-go
    </span>
  ) : (
    <span className="rounded-full bg-ok/15 px-2.5 py-[3px] text-[10px] font-semibold uppercase tracking-[.06em] text-ok">
      Spark · no billing
    </span>
  );
}

const fmtDriver = (d: CostDriver, n: number) =>
  d.bytes ? fmtBytes(n) : compact(Math.round(n));

// "Firestore reads ×4.2 vs prior week" — the actionable line of the watchdog.
function SpikeLine({ d }: { d: CostDriver }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-warn">
      ⚠ {d.label} ×{spikeRatio(d).toFixed(1)} vs prior week (
      {fmtDriver(d, d.last7)}
      {d.gauge ? " avg" : ""} last 7d)
    </span>
  );
}

// Estate-wide Billing Watchdog — an on-demand scan (per project: billing plan
// + the billable usage meters from Cloud Monitoring) that estimates 28-day
// cost from list prices and flags week-over-week spikes. Everything happens
// in the browser; results live in component state only.
//
// Pro-only on the hosted cloud tier: the free tier caps the project grid at
// FREE_PROJECT_LIMIT, so an ungated estate scan would name and price the very
// projects that cap is hiding. Self-hosted builds are always "pro" and get the
// full scan — see lib/tier.ts.
function WatchdogCard({
  projects,
  token,
  pro,
  onOpen,
  onLocked,
}: {
  projects: LiveProject[];
  token: string;
  pro: boolean;
  onOpen: (id: string) => void;
  onLocked: () => void;
}) {
  const [results, setResults] = useState<Record<string, ProjectBilling>>({});
  const [scan, setScan] = useState<"idle" | "scanning" | "done">("idle");
  const [done, setDone] = useState(0);

  const [failed, setFailed] = useState(0);
  async function runScan() {
    setScan("scanning");
    setResults({});
    setDone(0);
    setFailed(0);
    // One project failing (network drop, token expiry) used to reject the
    // whole Promise.all and leave the button stuck on "Scanning n/m…" forever.
    await Promise.all(
      projects.map(async (p) => {
        try {
          const b = await fetchProjectBilling(token, p.id);
          setResults((prev) => ({ ...prev, [p.id]: b }));
        } catch {
          setFailed((f) => f + 1);
        } finally {
          setDone((d) => d + 1);
        }
      })
    );
    setScan("done");
  }

  const rows = projects
    .map((p) => ({ p, b: results[p.id] }))
    .filter((r): r is { p: LiveProject; b: ProjectBilling } => Boolean(r.b))
    .sort(
      (a, b) =>
        b.b.spikes.length - a.b.spikes.length ||
        b.b.estMonthly - a.b.estMonthly ||
        b.b.drivers.length - a.b.drivers.length
    );
  const totalEst = rows.reduce((s, r) => s + r.b.estMonthly, 0);
  const spikeCount = rows.reduce((s, r) => s + r.b.spikes.length, 0);

  return (
    <div className="mt-[14px]">
      <Card className="rounded-[20px] p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="text-[10.5px] font-semibold uppercase tracking-[.11em] text-faint">
              Billing watchdog
            </div>
            {scan === "done" ? (
              <div className="mt-2.5 flex items-baseline gap-[11px]">
                <div className="text-4xl font-semibold leading-none tracking-[-.03em] tabular-nums text-ink">
                  {fmtUsd(totalEst)}
                </div>
                <span
                  className={`inline-flex items-center rounded-full px-[9px] py-[3px] text-xs font-semibold ${
                    spikeCount > 0
                      ? "bg-warn/15 text-warn"
                      : "bg-ok/15 text-ok"
                  }`}
                >
                  {spikeCount > 0
                    ? `${spikeCount} spike${spikeCount === 1 ? "" : "s"}`
                    : "no spikes"}
                </span>
              </div>
            ) : (
              <p className="mt-2 max-w-md text-[12.5px] leading-relaxed text-muted">
                Scan every project&apos;s billable meters — Firestore
                reads/writes, Function invocations, Hosting &amp; Realtime DB
                bandwidth, Storage — for estimated cost and sudden usage
                spikes. Read live in your browser, nothing stored.
                {!pro && (
                  <span className="text-faint">
                    {" "}
                    Cloud Pro covers every project on your account.
                  </span>
                )}
              </p>
            )}
            {scan === "done" && (
              <div className="mt-[7px] text-xs font-medium text-faint">
                est. usage cost across the estate · last 28d · list prices,
                free tier applied
              </div>
            )}
          </div>
          {pro ? (
            <button
              onClick={runScan}
              disabled={scan === "scanning"}
              className={headerBtn}
            >
              {scan === "scanning"
                ? `Scanning ${done}/${projects.length}…`
                : scan === "done"
                ? "Rescan"
                : "Scan estate"}
            </button>
          ) : (
            <button
              onClick={onLocked}
              className="shrink-0 rounded-[10px] bg-accent px-4 py-2 text-[12px] font-semibold text-paper transition-opacity hover:opacity-90"
            >
              Unlock with Pro
            </button>
          )}
        </div>

        {scan !== "idle" && rows.length > 0 && (
          <div className="mt-5 flex flex-col">
            {rows.map(({ p, b }) => (
              <button
                key={p.id}
                onClick={() => onOpen(p.id)}
                className="group flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line2 py-[9px] text-left last:border-b-0"
              >
                <span
                  className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink group-hover:text-accent"
                  title={p.name}
                >
                  {p.name}
                </span>
                <PlanBadge billing={b} />
                <span className="w-16 text-right font-mono text-[12.5px] font-semibold tabular-nums text-ink">
                  {fmtUsd(b.estMonthly)}
                </span>
                {b.spikes.length > 0 && (
                  <span className="flex w-full flex-col gap-0.5 pl-1 sm:w-auto sm:pl-0">
                    {b.spikes.map((d) => (
                      <SpikeLine key={d.key} d={d} />
                    ))}
                  </span>
                )}
                {b.spikes.length === 0 && b.drivers[0] && (
                  <span className="hidden text-[11px] font-medium text-faint sm:inline">
                    top: {b.drivers[0].label} ·{" "}
                    {fmtDriver(b.drivers[0], b.drivers[0].total28d)}
                    {b.drivers[0].gauge ? " avg" : " / 28d"}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
        {scan === "done" && failed > 0 && (
          <p className="mt-4 text-[12px] leading-relaxed text-warn">
            {failed} project{failed === 1 ? "" : "s"} couldn&apos;t be scanned
            — the total above leaves {failed === 1 ? "it" : "them"} out. Try
            Rescan.
          </p>
        )}
        {scan === "done" && rows.every(({ b }) => b.drivers.length === 0) && (
          <p className="mt-4 text-[12px] leading-relaxed text-faint">
            No usage data came back. Projects with no billable activity are
            normal here; if every project is blank, the Cloud Monitoring API
            may not be enabled for your quota project (check Diagnostics
            below).
          </p>
        )}
      </Card>
    </div>
  );
}

// Per-project billing panel inside the detail modal — plan, spike warnings,
// and each active meter with usage + estimated cost over the last 28 days.
function BillingSection({ billing }: { billing: ProjectBilling | null }) {
  if (billing === null)
    return <div className="skeleton mt-6 h-24 rounded-[13px]" />;
  const { drivers, spikes } = billing;
  return (
    <div className="mt-6 rounded-[13px] border border-line bg-tile p-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[10.5px] font-semibold uppercase tracking-[.11em] text-faint">
          Billing watchdog · 28d
        </span>
        <PlanBadge billing={billing} />
      </div>
      {spikes.length > 0 && (
        <div className="mt-3 flex flex-col gap-1 rounded-[9px] border border-warn/30 bg-warn/5 px-3 py-2">
          {spikes.map((d) => (
            <SpikeLine key={d.key} d={d} />
          ))}
        </div>
      )}
      {drivers.length > 0 ? (
        <>
          <div className="mt-3 flex flex-col">
            {drivers.map((d) => (
              <div
                key={d.key}
                className="flex items-center justify-between gap-3 border-b border-[#26221d] py-[7px] last:border-b-0"
              >
                <span className="text-[12px] font-medium text-muted">
                  {d.label}
                </span>
                <span className="flex items-baseline gap-3">
                  <span className="font-mono text-[12px] tabular-nums text-ink">
                    {fmtDriver(d, d.total28d)}
                    {d.gauge ? " avg" : ""}
                  </span>
                  <span className="w-14 text-right font-mono text-[12px] font-medium tabular-nums text-ink">
                    {fmtUsd(d.estCost28d)}
                  </span>
                </span>
              </div>
            ))}
          </div>
          <div className="mt-2.5 flex items-center justify-between">
            <span className="text-[11px] font-medium text-faint">
              est. usage cost · list prices, free tier applied — see console
              for exact billing
            </span>
            <span className="font-mono text-[13px] font-semibold tabular-nums text-ink">
              {fmtUsd(billing.estMonthly)}
            </span>
          </div>
        </>
      ) : (
        <p className="mt-3 text-[12px] leading-relaxed text-faint">
          No billable usage in the last 28 days
          {billing.info?.enabled === false
            ? " — and no billing account attached, so this project can't spend."
            : "."}
        </p>
      )}
    </div>
  );
}

// One breakdown tile (Pages / Sources / Countries / …): ranked rows with a
// proportional fill bar behind each label, Vercel-style, in the warm palette.
function BreakdownPanel({
  title,
  rows,
  unit = "Users",
}: {
  title: string;
  rows: DimRow[];
  unit?: string;
}) {
  if (rows.length === 0) return null;
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="rounded-[13px] border border-line bg-tile p-4">
      <div className="mb-2.5 flex items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-[.1em] text-faint">
          {title}
        </span>
        <span className="text-[9.5px] font-semibold uppercase tracking-[.08em] text-fainter">
          {unit}
        </span>
      </div>
      <div className="flex flex-col gap-[3px]">
        {rows.slice(0, 6).map((r) => (
          <div
            key={r.label}
            className="relative overflow-hidden rounded-[6px] px-2 py-[5px]"
          >
            <div
              className="absolute inset-y-0 left-0 rounded-[6px] bg-panel2"
              style={{ width: `${(r.value / max) * 100}%` }}
            />
            <div className="relative flex items-center justify-between gap-2.5">
              <span
                className="truncate text-[11.5px] font-medium text-muted"
                title={r.label}
              >
                {r.label}
              </span>
              <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums text-ink">
                {r.value.toLocaleString()}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Mini({
  label,
  value,
  accent = false,
  delta,
}: {
  label: string;
  value: number | null;
  accent?: boolean;
  /** Growth since the last day you looked. Omit or 0 to render no badge. */
  delta?: number;
}) {
  return (
    <div>
      <div className="text-[9.5px] font-semibold uppercase tracking-[.08em] text-faint">
        {label}
      </div>
      <div className="mt-[5px] flex items-baseline gap-1.5">
        <span
          className={`text-lg font-semibold tracking-[-.02em] tabular-nums ${
            accent ? "text-accent" : "text-ink"
          }`}
        >
          {value === null || value === undefined ? "—" : compact(value)}
        </span>
        {delta ? (
          // `ok` green rather than the accent: this is growth, and it is the
          // same colour the header's trend pill already uses for "up". It also
          // stops the badge competing with the terracotta Active figure two
          // columns over, which is a standing number, not news.
          //
          // Solid fill, not a tinted wash. The first version used a 10%
          // background at 10px and was genuinely easy to miss on a dark card —
          // a "this changed since you looked" marker that you have to be told
          // to look for does not do its job.
          //
          // Spelled out for screen readers — "+2" alone reads as meaningless
          // next to a number that is itself already a count.
          <span
            title={`${delta.toLocaleString()} new since you last checked`}
            className="rounded-full bg-ok px-[7px] py-[2px] text-[11px] font-bold leading-[15px] tabular-nums text-[#14201a] shadow-[0_0_0_3px_rgba(127,184,150,.15)]"
          >
            <span aria-hidden="true">+{compact(delta)}</span>
            <span className="sr-only">
              {delta.toLocaleString()} new since you last checked
            </span>
          </span>
        ) : null}
      </div>
    </div>
  );
}

const PROVIDER_LABELS: Record<string, string> = {
  password: "Email / password",
  "google.com": "Google",
  "yahoo.com": "Yahoo",
  "facebook.com": "Facebook",
  "apple.com": "Apple",
  "github.com": "GitHub",
  phone: "Phone",
  anonymous: "Anonymous",
};

// One key input, two callers: the no-key prompt and the Pro quota overflow.
function AnalystKeyInput({
  label,
  onSaved,
  onInvalid,
}: {
  label: string;
  onSaved: (key: string) => void;
  onInvalid: (msg: string) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <div className="flex gap-2">
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="sk-ant-… · sk-… · AIza… · xai-… · gsk_…"
        type="password"
        autoComplete="off"
        aria-label="AI provider API key"
        className="min-w-0 flex-1 rounded-[9px] border border-line bg-panel px-3 py-2 font-mono text-[16px] text-ink placeholder:text-faint focus:border-accent focus:outline-none sm:text-[12px]"
      />
      <button
        onClick={() => {
          const k = value.trim();
          if (!k) return;
          if (!detectProvider(k)) {
            onInvalid(
              "Unrecognized key format — expected an Anthropic (sk-ant-), OpenAI (sk-), Gemini (AIza… or AQ.…), xAI (xai-) or Groq (gsk_) key."
            );
            return;
          }
          setAnalystKey(k);
          onSaved(k);
          setValue("");
        }}
        className="shrink-0 rounded-[9px] bg-accent px-4 py-2 text-[12px] font-semibold text-paper transition-opacity hover:opacity-90"
      >
        {label}
      </button>
    </div>
  );
}

function DetailModal({
  project,
  token,
  email,
  onClose,
  pro = true,
  onUpgrade,
  onHide,
}: {
  project: LiveProject;
  token: string | null;
  /** Whose plan pays for the included analyst, and whose event names apply. */
  email: string | null;
  onClose: () => void;
  pro?: boolean;
  onUpgrade?: () => void;
  /** Hide this project from the dashboard (the parent closes the modal). */
  onHide?: () => void;
}) {
  const t = project.traffic;
  const [breakdown, setBreakdown] = useState<AuthBreakdown | null>(null);
  const [loadingBd, setLoadingBd] = useState(false);
  const [range, setRange] = useState<TrafficRange>(28);
  const [services, setServices] = useState<ProjectServices | null>(null);
  const [billing, setBilling] = useState<ProjectBilling | null>(null);
  const [sources, setSources] = useState<TrafficBreakdown | null>(null);
  const [sourcesFailed, setSourcesFailed] = useState(false);
  const [online, setOnline] = useState<number | null>(null);
  const [chartMetric, setChartMetric] = useState<"active" | "signups">(
    "active"
  );
  const [aiKey, setAiKey] = useState<string | null>(null);
  const [quotaHit, setQuotaHit] = useState(false);
  const [aiText, setAiText] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState("");

  // BYOK AI analyst — key read client-side only (localStorage).
  useEffect(() => {
    setAiKey(getAnalystKey());
  }, []);

  async function analyze() {
    if (aiBusy) return;
    if (!aiKey && !token) {
      setAiError("Session expired — reconnect your Google account and try again.");
      return;
    }
    setAiBusy(true);
    setAiError("");
    setAiText("");
    // Everything the modal has already loaded, compacted into one snapshot.
    const payload = {
      project: { name: project.name, id: project.id },
      rangeDays: range,
      users: project.userCount,
      onlineNow: online,
      firestore: project.firestore
        ? {
            totalDocuments: project.firestore.totalDocuments,
            collections: project.firestore.collections.slice(0, 10),
          }
        : null,
      traffic: t
        ? {
            // activeUsers here is unique people; the daily list below can't
            // be added up to it.
            totals28d: t.totals,
            dailyActiveUsers: t.series.slice(-range).map((p) => p.activeUsers),
            previousWindowActiveUsers: t.series
              .slice(-2 * range, -range)
              .map((p) => p.activeUsers),
          }
        : null,
      sources,
      signInMethods: breakdown?.providers ?? null,
      signupsByMonth: breakdown?.signupsByMonth?.slice(-6) ?? null,
      signupsNote: breakdown
        ? `The current month is still in progress: not comparable with full months. ${breakdown.anonymous} anonymous accounts are excluded.`
        : undefined,
      // Only the most recent accounts were read: the oldest months above
      // are partial counts, not real dips. Tell the analyst so it doesn't
      // report a "signup surge".
      signupsApproximate: breakdown?.capped
        ? `Only the most recent ${breakdown.read} accounts were read; the earliest month(s) listed may be partial undercounts.`
        : undefined,
      services: services
        ? {
            functions: services.functions?.count ?? null,
            storageBuckets: services.buckets?.count ?? null,
            hostingSites: services.hosting?.count ?? null,
            realtimeDb: services.rtdb?.count ?? null,
          }
        : null,
    };
    try {
      if (aiKey) {
        // BYOK — self-host, or a Pro user who pasted their own key.
        await runAnalyst(aiKey, payload, (d) => setAiText((s) => s + d));
      } else {
        // Cloud Pro included analyst, on our key.
        await runAnalystViaCloud(email || undefined, payload, (d) =>
          setAiText((s) => s + d)
        );
      }
    } catch (e) {
      if (e instanceof QuotaExhaustedError) {
        setQuotaHit(true);
        setAiError(
          "You've used your 100 included analyses this month. Add your own API key to keep going."
        );
      } else {
        setAiError(analystErrorMessage(e));
      }
    } finally {
      setAiBusy(false);
    }
  }

  // Vercel-style source breakdowns (pages / sources / countries / devices /
  // OS / events) — one batched GA4 report + one events report, re-fetched
  // when the range changes.
  useEffect(() => {
    let alive = true;
    setSources(null);
    setSourcesFailed(false);
    if (token && t?.propertyId) {
      fetchTrafficBreakdown(token, t.propertyId, project.id, range).then((b) => {
        if (!alive) return;
        setSources(b);
        setSourcesFailed(!b);
      });
    }
    return () => {
      alive = false;
    };
  }, [token, project.id, t?.propertyId, range]);

  // "Online now" — GA4 realtime active users (last 30 min), refreshed every
  // 60s while the modal is open.
  useEffect(() => {
    let alive = true;
    setOnline(null);
    if (!token || !t?.propertyId) return;
    const pid = t.propertyId;
    const tick = () =>
      fetchRealtimeUsers(token, pid, project.id).then((n) => {
        if (alive) setOnline(n);
      });
    tick();
    const iv = setInterval(tick, 60_000);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, [token, project.id, t?.propertyId]);

  useEffect(() => {
    let alive = true;
    if (token && (project.userCount || 0) > 0) {
      setLoadingBd(true);
      fetchAuthBreakdown(token, project.id, {
        userCount: project.userCount,
        timeZone: t?.timeZone,
      }).then((b) => {
        if (alive) {
          setBreakdown(b);
          setLoadingBd(false);
        }
      });
    }
    return () => {
      alive = false;
    };
  }, [token, project.id, project.userCount, t?.timeZone]);

  // Lazily read the rest of the estate (Functions, Storage, Hosting, RTDB) —
  // detail-only so the overview stays fast.
  useEffect(() => {
    let alive = true;
    setServices(null);
    if (token) {
      fetchProjectServices(token, project.id).then((s) => {
        if (alive) setServices(s);
      });
    }
    return () => {
      alive = false;
    };
  }, [token, project.id]);

  // Billing watchdog — plan + billable usage meters, lazy like the services.
  // Pro-only, matching the estate scan; free tier never issues the reads.
  useEffect(() => {
    let alive = true;
    setBilling(null);
    if (token && pro) {
      fetchProjectBilling(token, project.id).then((b) => {
        if (alive) setBilling(b);
      });
    }
    return () => {
      alive = false;
    };
  }, [token, project.id, pro]);

  const providers = Object.entries(breakdown?.providers || {}).sort(
    (a, b) => b[1] - a[1]
  );
  const providerRows: DimRow[] = providers.map(([id, n]) => ({
    label: PROVIDER_LABELS[id] || id,
    value: n,
  }));

  // Range-aware traffic slices for this project's chart, comparison, and chips.
  const activeAll = (t?.series || []).map((p) => ({
    date: p.date,
    value: p.activeUsers,
  }));
  // Daily Auth signups on the same YYYYMMDD calendar as traffic, zero-filled.
  let signupsAll: { date: string; value: number }[] = [];
  if (breakdown?.signupsByDay?.length) {
    const counts = new Map(breakdown.signupsByDay.map((s) => [s.date, s.count]));
    // End at the property's yesterday (today is still in progress). Not at
    // GA4's latest date: that lags on quiet sites and would hide new signups.
    const anchor = yesterdayIn(t?.timeZone);
    signupsAll = nDatesEndingAt(anchor, 180).map((d) => ({
      date: d,
      value: counts.get(d) || 0,
    }));
  }
  const hasActive = activeAll.some((p) => p.value > 0);
  const hasSignups = signupsAll.some((p) => p.value > 0);
  // Effective chart metric — fall back to whichever series actually has data.
  const metric: "active" | "signups" =
    chartMetric === "signups"
      ? hasSignups
        ? "signups"
        : "active"
      : hasActive
      ? "active"
      : hasSignups
      ? "signups"
      : "active";
  const chartAll = metric === "signups" ? signupsAll : activeAll;
  const sliced = sliceRange(chartAll, range);
  // Capped signups (only the newest accounts were read): days up to the
  // oldest returned account's day are unknown, not zero. Trim them from the
  // current window and hide the compare line + % change when the previous
  // window reaches back into them.
  const { current: chartCurrent, compare: chartCompare } =
    metric === "signups"
      ? trimToKnown(
          sliced.current,
          sliced.compare,
          breakdown?.knownAfter
        )
      : sliced;
  const winTotals = (t?.series || []).slice(-range).reduce(
    (a, p) => ({
      newUsers: a.newUsers + p.newUsers,
      views: a.views + p.views,
      events: a.events + p.events,
    }),
    { newUsers: 0, views: 0, events: 0 }
  );

  // Estate-service chips — only the ones that actually resolved (null = the API
  // is disabled/not used on this project, kept quiet).
  const svcItems: { label: string; value: string }[] = [];
  if (services?.functions)
    svcItems.push({ label: "Functions", value: services.functions.count.toLocaleString() });
  if (services?.buckets)
    svcItems.push({ label: "Storage buckets", value: services.buckets.count.toLocaleString() });
  if (services?.hosting)
    svcItems.push({ label: "Hosting sites", value: services.hosting.count.toLocaleString() });
  if (services?.rtdb)
    svcItems.push({ label: "Realtime DB", value: services.rtdb.count.toLocaleString() });

  useModalBehaviour(onClose);
  return (
    <div
      className={`overlay-in fixed inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain bg-[rgba(12,10,9,.66)] backdrop-blur-[6px] ${overlayPad} sm:py-9`}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={project.name}
    >
      <div
        className="modal-in w-full min-w-0 max-w-[680px] rounded-[20px] border border-line3 p-4 shadow-pop sm:p-[26px]"
        style={{ background: "linear-gradient(180deg,#232019,#1c1916)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3.5">
          <div className="min-w-0">
            <div
              className="truncate text-[19px] font-semibold tracking-[-.02em] text-ink sm:text-[21px]"
              title={project.name}
            >
              {project.name}
            </div>
            <div className="mt-[5px] flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <span
                className="min-w-0 max-w-full truncate font-mono text-[11.5px] text-faint"
                title={project.id}
              >
                {project.id}
              </span>
              <CopyButton text={project.id} className="shrink-0" />
              {online !== null && (
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line bg-tile px-2.5 py-[3px] text-[11px] font-medium text-muted">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      online > 0 ? "animate-pulse bg-ok" : "bg-fainter"
                    }`}
                  />
                  {online.toLocaleString()} online
                </span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <a
              href={consoleUrl(project.id)}
              target="_blank"
              rel="noopener noreferrer"
              className={`hidden rounded-[9px] border border-line3 px-[11px] py-[7px] text-xs font-medium text-muted hover:text-ink sm:inline-block ${focusRing}`}
            >
              Console ↗
            </a>
            <button
              onClick={onClose}
              className={`grid min-h-[40px] place-items-center rounded-[9px] border border-line3 px-[13px] py-[7px] text-xs font-medium text-muted hover:text-ink sm:min-h-0 [@media(pointer:coarse)]:min-h-[40px] ${focusRing}`}
            >
              Close
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-3 gap-2 sm:gap-[11px]">
          <TileStat
            label="Accounts"
            value={tileNum(project.userCount)}
            title={project.userCount?.toLocaleString()}
          />
          <TileStat
            label="Documents"
            value={tileNum(project.firestore?.totalDocuments)}
            title={project.firestore?.totalDocuments?.toLocaleString()}
          />
          <TileStat
            label="Active · 28d"
            value={tileNum(t?.totals.activeUsers)}
            title={t?.totals.activeUsers?.toLocaleString()}
            accent
          />
        </div>
        <ProjectBrief project={project} token={token} email={email} />
        {/* Console link moves here on phones so the header row has room. */}
        <a
          href={consoleUrl(project.id)}
          target="_blank"
          rel="noopener noreferrer"
          className={`mt-3 inline-block py-1.5 text-[12px] font-medium text-faint hover:text-ink sm:hidden ${focusRing}`}
        >
          Open in Firebase console ↗
        </a>

        {/* the headline chart — traffic first, signups on the same date axis */}
        {(hasActive || hasSignups) && (
          <div className="mt-6">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
              <SectionLabel flush>
                {metric === "signups"
                  ? `Signups · new accounts${
                      breakdown?.knownAfter && breakdown.knownAfter >= signupsAll[0]?.date
                        ? ` · recent ${breakdown.read.toLocaleString()}`
                        : ""
                    }${breakdown?.anonymous ? " · excl. anonymous" : ""}`
                  : "Traffic · active users"}
              </SectionLabel>
              <div className="flex flex-wrap items-center gap-2">
                {hasActive && hasSignups && (
                  <div className={tabRail}>
                    <button
                      onClick={() => setChartMetric("active")}
                      className={tabBtn(metric === "active")}
                    >
                      Traffic
                    </button>
                    <button
                      onClick={() => setChartMetric("signups")}
                      className={tabBtn(metric === "signups")}
                    >
                      Signups
                    </button>
                  </div>
                )}
                <RangeToggle
                  value={range}
                  onChange={setRange}
                  pro={pro}
                  onLocked={onUpgrade}
                />
              </div>
            </div>
            {chartCurrent.length === 0 ? (
              // Signups come so fast that even the accounts we read cover
              // less than one full day.
              <p className="py-6 text-[12.5px] text-faint">
                Too many new accounts to chart: the newest{" "}
                {(breakdown?.read ?? 0).toLocaleString()} cover less than one
                full day.
              </p>
            ) : (
              <>
                <TimeSeriesChart
                  height={150}
                  data={chartCurrent}
                  compare={chartCompare}
                  compareLabel={`Prev ${range}d`}
                />
                <SeriesSummary
                  data={chartCurrent}
                  compare={chartCompare}
                  additive={metric === "signups"}
                />
              </>
            )}
            {metric === "active" && t && (
              <Chips
                className="mt-3 border-t border-line pt-3"
                items={[
                  {
                    label: "New users",
                    value: winTotals.newUsers.toLocaleString(),
                  },
                  { label: "Views", value: winTotals.views.toLocaleString() },
                  { label: "Events", value: winTotals.events.toLocaleString() },
                ]}
              />
            )}
          </div>
        )}

        {/* AI analyst — BYOK prototype; key + metrics never touch our servers */}
        <div className="mt-6 rounded-[13px] border border-line bg-tile p-4">
          <div className="flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[.11em] text-faint">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none">
                <path
                  d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3zM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z"
                  fill="#d97757"
                />
              </svg>
              AI analyst
            </span>
            {aiKey && (
              <span className="flex items-center gap-2.5">
                {(() => {
                  const p = detectProvider(aiKey);
                  return p ? (
                    <span className="text-[10px] font-medium uppercase tracking-[.08em] text-fainter">
                      via {providerLabel(p)}
                    </span>
                  ) : null;
                })()}
                <button
                  onClick={() => {
                    clearAnalystKey();
                    setAiKey(null);
                    setAiText("");
                    setAiError("");
                  }}
                  className="text-[10.5px] font-medium text-fainter hover:text-muted"
                >
                  Change key
                </button>
              </span>
            )}
          </div>
          {/* Cloud-free: locked. No key field — the analyst is the upgrade driver. */}
          {IS_CLOUD && !pro && !aiKey ? (
            <div className="mt-3">
              <p className="text-[12px] leading-relaxed text-muted">
                The AI analyst reads this project&apos;s real numbers and returns
                concrete insights and next moves. It&apos;s included with{" "}
                <span className="text-ink">Cloud Pro</span>.
              </p>
              <button
                onClick={onUpgrade}
                className="mt-3 rounded-[9px] bg-accent px-4 py-2 text-[12px] font-semibold text-paper transition-opacity hover:opacity-90"
              >
                Upgrade to Pro
              </button>
            </div>
          ) : !aiKey && !(IS_CLOUD && pro) ? (
            /* Self-host (or any build) with no key: the existing BYOK prompt. */
            <div className="mt-3">
              <p className="text-[12px] leading-relaxed text-muted">
                Get concrete insights and next moves from this project&apos;s
                numbers. Paste an <span className="text-ink">Anthropic</span>,{" "}
                <span className="text-ink">OpenAI</span>,{" "}
                <span className="text-ink">Gemini</span>,{" "}
                <span className="text-ink">xAI</span> or{" "}
                <span className="text-ink">Groq</span> API key — the provider is
                detected automatically, the key stays in your browser, and calls
                go straight to that provider, billed to your key. Nothing
                touches Aerie&apos;s servers.
              </p>
              <div className="mt-3">
                <AnalystKeyInput
                  label="Save key"
                  onSaved={(k) => {
                    setAiError("");
                    setAiKey(k);
                  }}
                  onInvalid={(msg) => setAiError(msg)}
                />
              </div>
              {aiError && (
                <p className="mt-2 text-[12px] text-warn">{aiError}</p>
              )}
            </div>
          ) : (
            /* Cloud Pro (included, our key) OR any build with a BYOK key set. */
            <div className="mt-3">
              {aiText && (
                <p className="mb-3 whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink">
                  {aiText}
                </p>
              )}
              {aiError && (
                <p className="mb-3 text-[12px] text-warn">{aiError}</p>
              )}
              {/* Quota overflow: reveal the BYOK key field so Pro users can continue. */}
              {quotaHit && !aiKey && (
                <div className="mb-3">
                  <AnalystKeyInput
                    label="Use my key"
                    onSaved={(k) => {
                      setAiKey(k);
                      setQuotaHit(false);
                      setAiError("");
                    }}
                    onInvalid={(msg) => setAiError(msg)}
                  />
                </div>
              )}
              <button
                onClick={analyze}
                disabled={aiBusy}
                className="rounded-[9px] bg-accent px-4 py-2 text-[12px] font-semibold text-paper transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {aiBusy
                  ? "Analyzing…"
                  : aiText
                  ? "Analyze again"
                  : "Analyze this project"}
              </button>
            </div>
          )}
        </div>



        {/* Vercel-style source breakdowns — where the traffic comes from */}
        {t && sourcesFailed && (
          <p role="alert" className="mt-6 text-[12.5px] text-warn">
            Couldn&apos;t load pages, sources and events. Pick another range or
            reopen this project to try again.
          </p>
        )}
        {t && sources === null && !sourcesFailed && (
          <div className="mt-6 grid gap-[11px] sm:grid-cols-2">
            <div className="skeleton h-32 rounded-[13px]" />
            <div className="skeleton h-32 rounded-[13px]" />
          </div>
        )}
        {((sources &&
          [
            sources.pages,
            sources.sources,
            sources.countries,
            sources.devices,
            sources.os,
            sources.events,
          ].some((r) => r.length > 0)) ||
          providerRows.length > 0) && (
          <div className="mt-6">
            <SectionLabel>Breakdowns · {range}d</SectionLabel>
            <div className="grid gap-[11px] sm:grid-cols-2">
              {sources && (
                <>
                  <BreakdownPanel title="Pages" rows={sources.pages} />
                  <BreakdownPanel title="Sources" rows={sources.sources} />
                  <BreakdownPanel title="Countries" rows={sources.countries} />
                  <BreakdownPanel title="Devices" rows={sources.devices} />
                  <BreakdownPanel title="Operating systems" rows={sources.os} />
                  <BreakdownPanel
                    title="Events"
                    rows={sources.events}
                    unit="Count"
                  />
                </>
              )}
              {/* all-time Auth provider mix, alongside the other breakdowns */}
              <BreakdownPanel
                title={
                  breakdown?.capped
                    ? `Sign-in methods · recent ${breakdown.read.toLocaleString()}`
                    : "Sign-in methods · all time"
                }
                rows={providerRows}
              />
            </div>
          </div>
        )}

        {/* rest of the estate — Functions / Storage / Hosting / Realtime DB */}
        {services === null ? (
          <div className="mt-6 flex flex-wrap gap-x-8 gap-y-2">
            <div className="skeleton h-9 w-20 rounded-lg" />
            <div className="skeleton h-9 w-20 rounded-lg" />
            <div className="skeleton h-9 w-20 rounded-lg" />
          </div>
        ) : svcItems.length > 0 ? (
          <div className="mt-6">
            <SectionLabel>Services</SectionLabel>
            <div className="flex flex-wrap gap-[9px]">
              {svcItems.map((it) => (
                <span
                  key={it.label}
                  className="inline-flex items-baseline gap-[7px] rounded-[10px] border border-line bg-tile px-[13px] py-2"
                >
                  <span className="text-[11.5px] font-medium text-muted">
                    {it.label}
                  </span>
                  <span className="font-mono text-[13px] font-semibold tabular-nums text-ink">
                    {it.value}
                  </span>
                </span>
              ))}
            </div>
          </div>
        ) : null}

        {/* billing watchdog — plan, cost drivers and spike warnings (Pro) */}
        {pro && <BillingSection billing={billing} />}

        {project.firestore && project.firestore.collections.length > 0 && (
          <div className="mt-6">
            <SectionLabel>Firestore collections</SectionLabel>
            <div className="flex flex-col">
              {project.firestore.collections.slice(0, 10).map((c) => (
                <div
                  key={c.name}
                  className="flex items-center justify-between gap-3 border-b border-[#26221d] py-[9px]"
                >
                  <span
                    className="min-w-0 truncate font-mono text-[12px] text-muted"
                    title={c.name}
                  >
                    {c.name}
                  </span>
                  <span className="shrink-0 font-mono text-[12px] font-medium tabular-nums text-ink">
                    {c.count?.toLocaleString() ?? "—"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {project.apps.length > 0 && (
          <div className="mt-6">
            <SectionLabel>Apps</SectionLabel>
            <div className="flex flex-wrap gap-2">
              {project.apps.map((a) => (
                <span
                  key={a.id}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-line bg-panel2 px-2 py-1 text-[11px] text-muted"
                  title={a.name}
                >
                  <PlatformBadge platform={a.platform} />
                  <span className="min-w-0 truncate">{a.name}</span>
                </span>
              ))}
            </div>
          </div>
        )}

        {onHide && (
          <div className="mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line2 pt-4">
            <p className="text-[11.5px] text-faint">
              Hiding only removes it from this dashboard. Nothing changes in
              Firebase.
            </p>
            <button
              onClick={onHide}
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-[9px] border border-line3 px-[13px] py-[7px] text-xs font-medium text-muted hover:text-ink sm:min-h-0 [@media(pointer:coarse)]:min-h-[40px] ${focusRing}`}
            >
              <EyeOffIcon />
              Hide from dashboard
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function EyeOffIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 3l18 18" />
      <path d="M10.6 5.1A9.8 9.8 0 0 1 12 5c5.5 0 9 5.5 9 7 0 .7-.8 2.2-2.3 3.7M6.6 6.6C4.3 8 3 10.9 3 12c0 1.5 3.5 7 9 7 1.9 0 3.6-.6 5-1.6" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </svg>
  );
}

// Below the grid: the projects hidden from the dashboard, each with "Show".
function HiddenProjects({
  projects,
  onShow,
  onShowAll,
}: {
  projects: LiveProject[];
  onShow: (id: string) => void;
  onShowAll: () => void;
}) {
  const sorted = [...projects].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <details className="group/hidden mt-6 rounded-xl border border-line bg-panel">
      <summary
        className={`flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-2.5 text-[12.5px] font-medium text-muted hover:text-ink [&::-webkit-details-marker]:hidden ${focusRing}`}
      >
        <span>Hidden projects ({projects.length})</span>
        <span
          aria-hidden="true"
          className="text-[11px] text-faint transition-transform group-open/hidden:rotate-180"
        >
          ▾
        </span>
      </summary>
      <div className="border-t border-line px-4 pb-3 pt-1">
        <ul className="divide-y divide-line2">
          {sorted.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 py-1.5">
              <div className="min-w-0">
                <div className="truncate text-[13px] font-medium text-ink" title={p.name}>
                  {p.name}
                </div>
                <div className="truncate font-mono text-[10.5px] text-faint" title={p.id}>
                  {p.id}
                </div>
              </div>
              <button
                onClick={() => onShow(p.id)}
                aria-label={`Show ${p.name} on dashboard`}
                className={`min-h-[40px] shrink-0 rounded-[9px] border border-line3 px-3.5 text-xs font-medium text-muted hover:text-ink ${focusRing}`}
              >
                Show
              </button>
            </li>
          ))}
        </ul>
        {projects.length > 1 && (
          <div className="flex justify-end pt-2">
            <button
              onClick={onShowAll}
              className={`min-h-[40px] rounded-[9px] px-3 text-xs font-semibold text-accent hover:bg-[#332d26] ${focusRing}`}
            >
              Show all
            </button>
          </div>
        )}
      </div>
    </details>
  );
}

// Modal stat tiles are a third of a phone's width: exact counts up to 99,999,
// compact above that (full number in the tooltip), "—" when unknown.
function tileNum(n: number | null | undefined) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return n >= 100_000 ? compact(n) : n.toLocaleString();
}

const GITHUB_URL = "https://github.com/russkiih/aerie";

function Landing({
  onConnect,
  error,
  configured,
}: {
  onConnect: () => void;
  error: string;
  configured: boolean;
}) {
  return (
    <div className="mx-auto w-full max-w-6xl px-5 pb-20 pt-6 sm:px-8">
      {/* nav */}
      <header className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-[13px]">
          <Logo />
          <div className="min-w-0 leading-none">
            <div className="text-[17px] font-semibold tracking-[-.015em] text-ink">
              Aerie
            </div>
            {/* Hidden on phones: logo + tagline + two buttons overflowed 360px. */}
            <div className="mt-[3px] hidden truncate font-mono text-[10.5px] font-medium tracking-[.03em] text-faint min-[420px]:block">
              open source · your Firebase estate
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-[9px]">
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            className={`${headerBtn} inline-flex items-center`}
          >
            GitHub ↗
          </a>
          <button
            onClick={onConnect}
            disabled={!configured}
            className={`rounded-[10px] bg-accent px-[13px] py-2 text-xs font-semibold text-paper transition-opacity hover:opacity-90 disabled:opacity-40 [@media(pointer:coarse)]:min-h-[40px] ${focusRing}`}
          >
            Sign in
          </button>
        </div>
      </header>

      {/* hero */}
      <section className="mt-10 grid items-center gap-10 sm:mt-16 lg:grid-cols-[1.15fr_1fr] lg:gap-14">
        <div className="text-center lg:text-left">
          <h1 className="mx-auto max-w-xl text-4xl font-semibold tracking-[-.03em] text-ink sm:text-[52px] sm:leading-[1.08] lg:mx-0">
            What happened in your Firebase projects, and what to do first.
          </h1>
          <p className="mx-auto mt-5 max-w-xl text-[16px] leading-relaxed text-muted lg:mx-0">
            Aerie reads Google Analytics for your projects in one go. It tells
            you in plain words which ones changed this week and where to look
            first, with your users, traffic and data on the same page.
          </p>
          <div className="mt-8 flex flex-col items-center gap-3 lg:items-start">
            <button
              onClick={onConnect}
              disabled={!configured}
              className="inline-flex items-center gap-2.5 rounded-xl bg-accent px-7 py-3 text-[15px] font-semibold text-paper transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              <GoogleGlyph />
              Continue with Google
            </button>
            <p className="text-[12.5px] text-faint">
              Free for 3 projects. No card. Open source. Reads only.
            </p>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[13px] font-medium text-faint underline decoration-line3 underline-offset-4 hover:text-muted"
            >
              Or self-host it free forever ↗
            </a>
          </div>
          {!configured && (
            <p className="mt-3 text-[11px] text-warn">
              Sign-in isn&apos;t configured yet (awaiting OAuth Client ID).
            </p>
          )}
          {error && (
            <p className="mx-auto mt-4 max-w-sm text-[12px] text-warn lg:mx-0">{error}</p>
          )}
        </div>
        <Clip
          name="know-first-v1"
          label="Demo with invented projects. Eight separate project tabs become one board that shows which are up, down or steady. Paper Kites is down 57%, and Aerie says to check reddit.com first."
          caption="Invented projects and numbers. Yours come from Google Analytics."
        />
      </section>

      {/* ask Claude */}
      <section className="mt-24 grid items-center gap-10 sm:mt-32 lg:grid-cols-[1fr_1.15fr] lg:gap-14">
        <div className="lg:order-2">
          <h2 className="text-2xl font-semibold leading-tight tracking-[-.02em] text-ink sm:text-3xl">
            Take the numbers to Claude
          </h2>
          <p className="mt-4 text-[15.5px] leading-relaxed text-muted">
            Press <span className="text-ink">Ask Claude</span> and Aerie copies
            this week&apos;s numbers together with a ready question. Paste it
            into Claude and ask what you like. Nothing is sent until you paste.
          </p>
          <p className="mt-4 text-[15.5px] leading-relaxed text-muted">
            Use Claude on your computer? You can connect it to Aerie, so it
            reads the numbers itself when you ask. That takes some technical
            setup.{" "}
            <a
              href={`${GITHUB_URL}/blob/main/docs/connect-claude.md`}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-ink underline decoration-line3 underline-offset-4 hover:decoration-accent"
            >
              How to connect it ↗
            </a>
          </p>
        </div>
        <Clip
          name="ask-claude-v1"
          label="Demo with invented numbers. Pressing Ask Claude copies the numbers. Pasted into a Claude chat, the answer says what changed, a likely reason marked as a guess, and what to do first."
          caption="An example answer. Yours depends on your numbers."
        />
      </section>

      {/* villain */}
      <section className="mt-24 sm:mt-32">
        <div className="mx-auto max-w-2xl">
          <h2 className="text-2xl font-semibold leading-tight tracking-[-.02em] text-ink sm:text-3xl">
            The console was built for one project at a time.
          </h2>
          <div className="mt-6 space-y-5 text-[15.5px] leading-relaxed text-muted">
            <p>
              That isn&apos;t an oversight, it&apos;s the architecture.
              Everything in the Firebase console is scoped to whichever project
              you selected — which is fine when you have one, and quietly awful
              when you have six.
            </p>
            <p>
              So the questions that actually matter span projects, and the
              console can&apos;t answer any of them.{" "}
              <span className="text-ink">
                Which app is growing? What am I spending in total? Did something
                break last night?
              </span>{" "}
              Each one means opening every project in turn and holding the
              numbers in your head.
            </p>
            <p>
              Aerie asks Google the same questions the console does — all of
              them at once, from your browser — and puts the answers on one
              page.
            </p>
          </div>
        </div>
      </section>

      <div className="mt-14">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/shots/overview.png"
          alt="The Aerie dashboard: estate-wide stats, GA4 traffic chart with previous-period comparison, and per-project cards with sparklines"
          width={2880}
          height={2546}
          loading="lazy"
          className="h-auto w-full rounded-[20px] border border-line3 shadow-pop"
        />
        <p className="mt-3 text-center text-[12.5px] text-faint">
          A real six-project estate, read live. Not a mockup.
        </p>
      </div>

      {/* three verbs */}
      <section className="mt-20 grid gap-10 sm:mt-24 sm:grid-cols-3 sm:gap-8">
        <div>
          <div className="text-[13px] font-semibold uppercase tracking-[.1em] text-accent">
            Connect
          </div>
          <p className="mt-3 text-[17px] font-semibold leading-snug text-ink">
            One sign-in, every project.
          </p>
          <p className="mt-2 text-[14.5px] leading-relaxed text-muted">
            Every project you can reach is found, and the free plan opens 3 of
            them. No config file, no service account, no per-project setup.
          </p>
        </div>
        <div>
          <div className="text-[13px] font-semibold uppercase tracking-[.1em] text-accent">
            Compare
          </div>
          <p className="mt-3 text-[17px] font-semibold leading-snug text-ink">
            All of it on one page.
          </p>
          <p className="mt-2 text-[14.5px] leading-relaxed text-muted">
            Every project ranked by whatever matters — users, traffic,
            documents. The comparison the console can&apos;t make.
          </p>
        </div>
        <div>
          <div className="text-[13px] font-semibold uppercase tracking-[.1em] text-accent">
            Catch
          </div>
          <p className="mt-3 text-[17px] font-semibold leading-snug text-ink">
            See the bill coming.
          </p>
          <p className="mt-2 text-[14.5px] leading-relaxed text-muted">
            The billing watchdog scans the estate for cost drivers and usage
            spikes, so a bill surprises you before it arrives, not after.
          </p>
        </div>
      </section>

      {/* deep features */}
      <section className="mt-20 grid gap-[13px] sm:mt-24 sm:grid-cols-2">
        <Feature
          title="Your whole estate, not just the parts that fit on a card"
          body="Auth users, Firestore documents and collections, GA4 traffic, Hosting sites, Cloud Functions, Storage buckets and Realtime Database — read live, per project."
        />
        <Feature
          title="Traffic with a memory"
          body="7, 28 and 90-day windows with the previous period drawn alongside, so you can see whether this week is actually better. By page, source, country, device and OS."
        />
        <Feature
          title="Know what it costs before the invoice does"
          body="The watchdog estimates usage cost across every project, names the drivers, and flags spikes against each project's own baseline. Firebase bills after the fact; this runs before. Included with Pro."
        />
        <Feature
          title="An analyst that reads your numbers"
          body="Insights and next moves grounded in your real data — what's working, what's a problem, what's bot traffic. Included with Pro. If you self-host, you bring your own key."
        />
      </section>

      {/* detail: modal + AI */}
      <section className="mt-24 grid items-center gap-10 sm:mt-32 lg:grid-cols-2">
        <div>
          <h2 className="text-2xl font-semibold tracking-[-.02em] text-ink sm:text-3xl">
            Click into any project
          </h2>
          <p className="mt-4 text-[15px] leading-relaxed text-muted">
            The detail view is a full analytics page: traffic and signups on a
            shared axis, realtime presence, sign-in mix, collections, services
            — and an AI analyst that reads all of it and tells you what&apos;s
            working, what&apos;s bot noise, and what to do next.
          </p>
          <ul className="mt-6 space-y-3 text-[14px] text-muted">
            {[
              "Traffic ↔ Signups toggle on the same 7/28/90d window",
              "Pages, sources, countries, devices, OS and events breakdowns",
              "Insights + actions grounded in your real numbers, streamed live",
              "Your API key stays in your browser — billed to you, never to us",
            ].map((t) => (
              <li key={t} className="flex items-start gap-2.5">
                <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                {t}
              </li>
            ))}
          </ul>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/shots/modal.png"
          width={2880}
          height={1920}
          loading="lazy"
          alt="A project detail view with traffic chart, realtime presence and a streamed AI analysis"
          className="h-auto w-full rounded-[20px] border border-line3 shadow-pop"
        />
      </section>

      {/* breakdowns strip */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/shots/breakdowns.png"
        width={2880}
        height={1920}
        loading="lazy"
        alt="Per-project breakdowns: pages, sources, countries, devices, operating systems, events and sign-in methods"
        className="mt-16 h-auto w-full rounded-[20px] border border-line3 shadow-pop"
      />

      {/* trust — the section that earns the click */}
      <section className="mt-24 rounded-[20px] border border-line bg-gradient-to-b from-panel to-inset p-8 shadow-card sm:mt-32 sm:p-12">
        <div className="mx-auto max-w-2xl">
          <h2 className="text-2xl font-semibold leading-tight tracking-[-.02em] text-ink sm:text-3xl">
            You&apos;re about to give a dashboard access to your Google Cloud
            account.
          </h2>
          <p className="mt-5 text-[15.5px] leading-relaxed text-muted">
            That&apos;s a real ask, so here&apos;s exactly what happens.
          </p>
          <ul className="mt-7 space-y-5 text-[15px] leading-relaxed text-muted">
            <li>
              <span className="font-semibold text-ink">
                Aerie only ever reads.
              </span>{" "}
              It never writes, deletes, or modifies anything in your projects.
            </li>
            <li>
              <span className="font-semibold text-ink">
                Your Firebase data goes straight to your browser.
              </span>{" "}
              It talks to Google&apos;s APIs itself, with no server of ours in
              between. The Google token that can read your projects
              never goes to our servers. One exception for your numbers: when you press “Analyze
              this project” with the included AI analyst, that project&apos;s
              summary passes through our server to Google&apos;s Gemini AI.
              We do not store it.
            </li>
            <li>
              <span className="font-semibold text-ink">
                Your Google Cloud token stays in your browser.
              </span>{" "}
              The hosted version sends only a limited identity token — enough to
              check your subscription, and useless for anything else.
            </li>
            <li>
              <span className="font-semibold text-ink">What we store:</span>{" "}
              your email address, your plan (its status, renewal date and
              Stripe&apos;s reference numbers) and how many AI analyses you used
              this month. That&apos;s the entire database.
            </li>
            <li>
              <span className="font-semibold text-ink">
                You&apos;ll see a warning from Google saying this app isn&apos;t
                verified.
              </span>{" "}
              That&apos;s accurate — verification is in progress. It appears
              because Aerie requests broad Google Cloud scopes, which it needs
              because the read-only variants of those APIs reject the calls it
              makes. Click <em>Advanced → Continue</em> if you&apos;re
              comfortable; if you&apos;d rather not be, self-host it instead and
              the question disappears.
            </li>
          </ul>
          <p className="mt-7 text-[15px] leading-relaxed text-muted">
            And you don&apos;t have to take any of this on faith. Every line is
            AGPL-3.0 and public.
          </p>
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-6 inline-flex items-center gap-2 rounded-xl border border-line3 bg-panel px-5 py-2.5 text-[14px] font-semibold text-ink transition-colors hover:border-fainter"
          >
            Read the source ↗
          </a>
          <figure className="mt-12 border-l-2 border-accent pl-5">
            <blockquote className="text-[15px] leading-relaxed text-muted">
              I built Aerie because I was opening six Firebase consoles every
              morning to answer one question. Three years on Firebase, six
              projects of my own, and this is the tool I wanted to exist. Every
              dashboard screenshot on this page is my real estate.
            </blockquote>
            <figcaption className="mt-3 text-[13px] text-faint">
              — the developer who built it
            </figcaption>
          </figure>
        </div>
      </section>

      {/* pricing */}
      <section id="pricing" className="mt-24 scroll-mt-6 sm:mt-32">
        <h2 className="text-center text-2xl font-semibold tracking-[-.02em] text-ink sm:text-3xl">
          Free for three projects. Free forever if you self-host.
        </h2>
        <div className="mt-10 grid gap-[13px] lg:grid-cols-3">
          <PriceCard
            name="Self-hosted"
            price="$0"
            cadence="forever"
            items={[
              "Every feature, no caps",
              "Your own OAuth client + hosting",
              "AGPL-3.0 — modify freely",
              "AI analyst with your own key",
            ]}
            cta="Deploy from GitHub ↗"
            href={GITHUB_URL}
          />
          <PriceCard
            name="Cloud Free"
            price="$0"
            cadence="no card required"
            items={[
              "Up to 3 projects",
              "28-day traffic windows",
              "AI analyst on Pro",
              "Zero setup — sign in and go",
            ]}
            cta="Continue with Google"
            onClick={onConnect}
          />
          <PriceCard
            name="Cloud Pro"
            price="$9"
            cadence="/mo billed yearly, after a 7-day free trial"
            sub="or $19 month-to-month, billed today"
            highlight
            items={[
              "Unlimited projects",
              "7 / 28 / 90-day windows",
              "AI analyst included — no key needed",
              "Alerts & weekly digest (coming)",
            ]}
            cta="Start free trial"
            onClick={onConnect}
          />
        </div>
        <p className="mx-auto mt-8 max-w-lg text-center text-[13.5px] leading-relaxed text-faint">
          No lock-in by construction: if you ever stop wanting to pay, take the
          code and run it yourself. That&apos;s what the licence is for.
        </p>
      </section>

      {/* FAQ */}
      <section id="faq" className="mx-auto mt-24 max-w-2xl scroll-mt-6 sm:mt-32">
        <h2 className="text-2xl font-semibold tracking-[-.02em] text-ink sm:text-3xl">
          Questions worth asking
        </h2>
        <div className="mt-8 divide-y divide-line border-y border-line">
          {[
            {
              q: "Why does it need read and write access to my Google Cloud account?",
              a: "Because the read-only scope doesn't work for the calls Aerie makes — Firestore's listCollectionIds and Identity Toolkit's accounts:query both reject it. Aerie only ever issues reads, but Google's permission model doesn't offer a narrower grant that still works. You can verify that in the source.",
            },
            {
              q: "Google says this app isn't verified. Should I be worried?",
              a: "That screen appears for any app requesting sensitive scopes before Google's verification review completes. Verification is in progress. The code is public, so audit it rather than trusting the label — and if you'd rather not click through a warning, self-hosting avoids it.",
            },
            {
              q: "What do you store?",
              a: "Your email address, your plan (its status, renewal date and Stripe's reference numbers) and how many AI analyses you used this month. Nothing else. Your browser reads your project data straight from Google. Only when you run the included AI analyst does that project's summary pass through our server to Google's Gemini AI. We do not store it.",
            },
            {
              q: "Why $9 when I could self-host for free?",
              a: "You're paying to skip creating your own Google OAuth client and hosting the thing. If that's an afternoon you'd rather keep, Pro is worth it. If it isn't, self-host — the feature set is identical and that's deliberate.",
            },
            {
              q: "Does this work if I only have one Firebase project?",
              a: "It works, but it's not really for you. Aerie earns its place at three or more projects, which is why the free tier stops there.",
            },
            {
              q: "What happens to my dashboard if Aerie shuts down?",
              a: "The repository is AGPL-3.0 and public. Fork it and run it — the self-hosted build has every feature and talks to no server of ours.",
            },
          ].map(({ q, a }) => (
            <details key={q} className="group py-5">
              <summary className="flex cursor-pointer items-start justify-between gap-4 list-none text-[15.5px] font-semibold text-ink [&::-webkit-details-marker]:hidden">
                {q}
                <span className="mt-1 shrink-0 text-[18px] font-normal text-faint transition-transform group-open:rotate-45">
                  +
                </span>
              </summary>
              <p className="mt-3 text-[14.5px] leading-relaxed text-muted">{a}</p>
            </details>
          ))}
        </div>
      </section>

      {/* closing CTA */}
      <section className="mt-24 border-t border-line pt-16 text-center sm:mt-32">
        <h2 className="text-2xl font-semibold tracking-[-.02em] text-ink sm:text-3xl">
          Every project you own, on one page.
        </h2>
        <p className="mt-4 text-[15.5px] text-muted">
          Free for three. Two minutes to find out.
        </p>
        <button
          onClick={onConnect}
          disabled={!configured}
          className="mt-8 inline-flex items-center gap-2.5 rounded-xl bg-accent px-7 py-3 text-[15px] font-semibold text-paper transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          <GoogleGlyph />
          Continue with Google
        </button>
      </section>

      <SiteFooter />
    </div>
  );
}

function Feature({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-[15px] border border-line bg-gradient-to-b from-panel to-inset p-5 shadow-card">
      <div className="text-[14px] font-semibold text-ink">{title}</div>
      <div className="mt-1.5 text-[12.5px] leading-relaxed text-muted">{body}</div>
    </div>
  );
}

function PriceCard({
  name,
  price,
  cadence,
  sub,
  items,
  cta,
  href,
  onClick,
  highlight = false,
}: {
  name: string;
  price: string;
  cadence: string;
  sub?: string;
  items: string[];
  cta: string;
  href?: string;
  onClick?: () => void;
  highlight?: boolean;
}) {
  const btnCls = highlight
    ? "bg-accent text-paper hover:opacity-90"
    : "border border-line bg-panel text-muted hover:border-[#4a4239] hover:text-ink";
  return (
    <div
      className={`flex flex-col rounded-[20px] border p-6 shadow-card ${
        highlight
          ? "border-accent/50 bg-gradient-to-b from-[#2a221c] to-inset"
          : "border-line bg-gradient-to-b from-panel to-inset"
      }`}
    >
      <div className="flex items-center justify-between">
        <span className="text-[13px] font-semibold uppercase tracking-[.08em] text-muted">
          {name}
        </span>
        {highlight && (
          <span className="rounded-full bg-accent/15 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[.06em] text-accent">
            Best value
          </span>
        )}
      </div>
      <div className="mt-4 flex items-baseline gap-2">
        <span className="text-4xl font-semibold tracking-[-.03em] text-ink">
          {price}
        </span>
        <span className="text-[12px] font-medium text-faint">{cadence}</span>
      </div>
      {sub && (
        <div className="mt-1 text-[12px] font-medium text-faint">{sub}</div>
      )}
      <ul className="mt-6 flex-1 space-y-2.5 text-[13px] text-muted">
        {items.map((it) => (
          <li key={it} className="flex items-start gap-2.5">
            <span className="mt-[6px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
            {it}
          </li>
        ))}
      </ul>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className={`mt-7 rounded-xl px-4 py-2.5 text-center text-[13.5px] font-semibold transition-all ${btnCls}`}
        >
          {cta}
        </a>
      ) : (
        <button
          onClick={onClick}
          className={`mt-7 rounded-xl px-4 py-2.5 text-[13.5px] font-semibold transition-all ${btnCls}`}
        >
          {cta}
        </button>
      )}
    </div>
  );
}

function GoogleGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden>
      <path
        fill="#fff"
        d="M12 11v3.6h5c-.2 1.3-1.6 3.8-5 3.8a5.4 5.4 0 010-10.8c1.6 0 2.7.7 3.3 1.3l2.4-2.3C16.9 4.9 14.7 4 12 4a8 8 0 100 16c4.6 0 7.7-3.2 7.7-7.8 0-.5 0-.9-.1-1.2H12z"
      />
    </svg>
  );
}
