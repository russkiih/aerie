"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Card, SectionLabel } from "@/components/ui";
import { type LiveProject } from "@/lib/live";
import { fetchBrief } from "@/lib/insights-live";
import {
  eventNamesVersion,
  isEventName,
  onEventNames,
  readEventNames,
  saveEventNames,
  EVENT_STEPS,
} from "@/lib/event-names";
import { pinnedFirst, readPinned, savePinned } from "@/lib/pinned-projects";
import {
  buildEstateBrief,
  buildPrompt,
  FUNNEL_EVENTS,
  MIN_STEP,
  type Brief,
  type DimensionKey,
  type EventMap,
  type EvidenceRow,
  type Funnel,
  type FunnelStep,
} from "@/lib/insights.mjs";

const ROWS_SHOWN = 5;

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60";
const btn = `min-h-[40px] rounded-[10px] border border-line3 bg-panel px-[13px] text-xs font-medium text-muted transition-colors hover:border-[#4a4239] hover:bg-[#282420] hover:text-ink ${focusRing}`;
const panel = "rounded-[13px] border border-line bg-tile p-3.5 sm:p-4";

const count = (n: number) => Math.round(n).toLocaleString("en-US");
const rate = (r: number) => {
  const v = r * 100;
  return `${v > 0 && v < 10 ? v.toFixed(1).replace(/\.0$/, "") : Math.round(v)}%`;
};
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// ── loading ─────────────────────────────────────────────────────────────────

type Entry = { brief: Brief } | { error: string };

/** Loads a brief per project. A project with no entry yet is still loading. */
function useBriefs(token: string | null, projects: LiveProject[], email: string | null) {
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const run = useRef(0);
  // Re-render when event names are saved anywhere, so both views refetch.
  useSyncExternalStore(onEventNames, eventNamesVersion, () => 0);
  // No guessing before Google says who this is: another account may have used
  // this browser. The default names apply until then.
  const jobs = projects.flatMap((p) =>
    p.traffic
      ? [{
          project: {
            id: p.id,
            name: p.name,
            propertyId: p.traffic.propertyId,
            timeZone: p.traffic.timeZone,
            userCount: p.userCount,
            unread: { users: !!p.unread?.users },
          },
          names: readEventNames(email, p.id),
        }]
      : []
  );
  const latest = useRef(jobs);
  latest.current = jobs;
  const key = JSON.stringify(jobs.map((j) => [j.project, j.names]));

  const load = useCallback(
    (ids?: string[]) => {
      if (!token) return;
      const mine = run.current;
      for (const { project, names } of latest.current) {
        if (ids && !ids.includes(project.id)) continue;
        const done = (e: Entry) => {
          if (mine === run.current) setEntries((s) => ({ ...s, [project.id]: e }));
        };
        fetchBrief(token, project, names).then(
          (brief) => done({ brief }),
          (e) => done({ error: String(e?.message || e) })
        );
      }
    },
    [token]
  );

  useEffect(() => {
    load();
    return () => {
      run.current++;
    };
  }, [load, key]);

  function retry(ids: string[]) {
    setEntries((s) => {
      const next = { ...s };
      ids.forEach((id) => delete next[id]);
      return next;
    });
    load(ids);
  }
  return { entries, retry };
}

const analyticsFailed = (p: LiveProject) => !!p.unread?.traffic;

function failReason(detail: string) {
  if (detail.startsWith("401"))
    return "Your Google session has ended. Disconnect, then connect again.";
  if (detail.startsWith("403"))
    return "Google refused access to this project's Analytics.";
  if (detail.startsWith("429"))
    return "Google's limit for this property is used up for now. Try again later.";
  return "Google Analytics did not answer properly.";
}

// ── shared bits ─────────────────────────────────────────────────────────────

function Mark({ brief }: { brief: Brief }) {
  const { current, low, high, late, pct } = brief.change;
  const up = brief.change.direction === "up";
  // The headline then says the week is outside every earlier one, but not by
  // enough to be sure. "Steady" next to that reads as a contradiction.
  const maybe =
    brief.status === "steady" && !late && Math.abs(pct ?? 0) >= 15 &&
    (current! > high! || current! < low!);
  const [text, cls] =
    brief.status === "change"
      ? up
        ? ["Up", "bg-ok/15 text-ok"]
        : ["Down", "bg-[#e5534b]/15 text-[#f0716a]"]
      : maybe
      ? [up ? "Up, not sure yet" : "Down, not sure yet", "max-w-[82px] bg-panel2 text-center text-muted sm:max-w-none"]
      : [
          { steady: "Steady", small: "Too few", nodata: "No visits", unread: "Incomplete" }[brief.status],
          "bg-panel2 text-muted",
        ];
  return (
    <span
      className={`shrink-0 rounded-[11px] px-[9px] py-[3px] text-[11px] font-semibold ${
        maybe ? "leading-tight sm:whitespace-nowrap" : "whitespace-nowrap"
      } ${cls}`}
    >
      {brief.status === "change" && (
        <span aria-hidden="true">{up ? "▲ " : "▼ "}</span>
      )}
      {text}
    </span>
  );
}

function AskClaude({ briefs }: { briefs: Brief[] }) {
  const [copied, setCopied] = useState(false);
  const [byHand, setByHand] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  // Built ahead of the tap: Safari only allows the copy when it is asked for
  // directly inside the tap, with nothing slow or async in front of it.
  const text = useMemo(() => buildPrompt(briefs), [briefs]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 4000);
    return () => clearTimeout(t);
  }, [copied]);
  useEffect(() => {
    if (byHand) area.current?.select();
  }, [byHand]);

  function copy() {
    const blocked = () => {
      setCopied(false);
      setByHand(true);
    };
    // Missing on pages without https.
    if (!navigator.clipboard) return blocked();
    navigator.clipboard.writeText(text).then(() => {
      setByHand(false);
      setCopied(true);
    }, blocked);
  }

  return (
    <div className="mt-4 border-t border-line2 pt-3.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <button type="button" onClick={copy} className={btn}>
          Ask Claude
        </button>
        <span
          role="status"
          className="min-w-0 flex-1 basis-[180px] text-[11.5px] leading-snug text-faint"
        >
          {copied ? (
            <span className="font-medium text-ok">Copied. Paste it into Claude</span>
          ) : (
            "Copies these numbers, pages and sources. They go wherever you paste them."
          )}
        </span>
      </div>
      {byHand && (
        <label className="mt-3 block text-[11.5px] text-muted">
          Your browser blocked copying. Select the text and copy it yourself.
          <textarea
            ref={area}
            readOnly
            value={text}
            onFocus={(e) => e.currentTarget.select()}
            rows={5}
            className={`mt-2 w-full rounded-[10px] border border-line bg-inset p-3 font-mono text-[16px] text-muted sm:text-[11px] ${focusRing}`}
          />
        </label>
      )}
    </div>
  );
}

// ── estate ──────────────────────────────────────────────────────────────────

export function EstateBrief({
  projects,
  token,
  email,
  onOpen,
  onReload,
}: {
  /** Only the projects this person may see: not hidden, not locked. */
  projects: LiveProject[];
  token: string;
  email: string | null;
  onOpen: (id: string) => void;
  /** Re-reads a project whose Analytics link itself failed to load. */
  onReload: (id: string) => void;
}) {
  const withGa = projects.filter((p) => p.traffic);
  const { entries, retry } = useBriefs(token, withGa, email);
  const [all, setAll] = useState(false);
  const [pins, setPins] = useState<string[]>([]);
  const more = useRef<HTMLButtonElement>(null);
  useEffect(() => setPins(readPinned(email)), [email]);

  const unlinkedFailed = projects.filter(analyticsFailed);
  const noGa = projects.length - withGa.length - unlinkedFailed.length;
  const done = withGa.filter((p) => entries[p.id]);
  const loading = done.length < withGa.length;
  const shownKey = withGa.map((p) => p.id).join("|");
  const { estate, ordered } = useMemo(() => {
    const briefs = shownKey
      .split("|")
      .map((id) => entries[id])
      .flatMap((e) => (e && "brief" in e ? [e.brief] : []));
    const byId = new Map(briefs.map((b) => [b.id, b]));
    const estate = briefs.length ? buildEstateBrief(briefs) : null;
    return { estate, ordered: (estate?.order || []).map((id) => byId.get(id)!) };
  }, [entries, shownKey]);
  if (!projects.length) return null;

  const failed = [
    ...unlinkedFailed,
    ...done.filter((p) => "error" in entries[p.id]),
  ];
  // "No visits on any project" would be a claim about the ones we could not read.
  const headline =
    estate && !estate.projects && failed.length
      ? `No visits recorded in the last five weeks on the ${plural(ordered.length, "project")} Aerie could read.`
      : estate?.headline;

  const rows = pinnedFirst(ordered, pins);
  // A pinned project never ends up behind "Show all".
  const shown = Math.max(ROWS_SHOWN, rows.filter((b) => pins.includes(b.id)).length);
  function togglePin(id: string, button: HTMLElement) {
    if (!email) return;
    const change = (list: string[]) =>
      pins.includes(id) ? list.filter((x) => x !== id) : [...list, id];
    // From storage, so a pin made in another tab isn't lost. If it can't be
    // saved, the pins on screen are the only ones there are.
    const next = change(readPinned(email));
    setPins(savePinned(email, next) ? next : change(pins));
    // The row moves, or goes behind "Show all": keep the keyboard's place.
    requestAnimationFrame(() => (button.isConnected ? button : more.current)?.focus());
  }

  return (
    <section aria-label="What happened and what to do" className="mb-[14px]">
      <Card className="rounded-[20px] p-4 sm:p-6">
        <SectionLabel>What happened and what to do</SectionLabel>
        {loading ? (
          <div role="status">
            <p className="text-[12.5px] text-faint">
              Reading Google Analytics: {done.length} of {plural(withGa.length, "project")}
            </p>
            <div className="skeleton mt-3 h-24 rounded-[13px]" />
          </div>
        ) : (
          <>
            {estate && (
              <>
                <p className="text-[17px] font-semibold leading-snug tracking-[-.015em] text-ink [overflow-wrap:anywhere] sm:text-[19px]">
                  {headline}
                </p>
                {estate.top && (
                  <button
                    type="button"
                    onClick={() => onOpen(estate.top!.id)}
                    className={`mt-3.5 block min-h-[40px] w-full rounded-[13px] border border-accent/35 bg-accent/10 px-3.5 py-3 text-left transition-colors hover:bg-accent/[.16] ${focusRing}`}
                  >
                    <span className="block text-[11.5px] font-semibold text-accent [overflow-wrap:anywhere]">
                      Do this first: {estate.top.name}
                    </span>
                    <span className="mt-1 block text-[13.5px] leading-relaxed text-ink [overflow-wrap:anywhere]">
                      {estate.top.action.text}
                    </span>
                  </button>
                )}
                <ul className="mt-3">
                  {(all ? rows : rows.slice(0, shown)).map((b) => (
                    <li key={b.id} className="flex items-start gap-1 border-b border-line2 last:border-b-0">
                      <button
                        type="button"
                        onClick={() => onOpen(b.id)}
                        className={`-ml-2 flex min-h-[48px] min-w-0 flex-1 items-start justify-between gap-3 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-panel2/60 ${focusRing}`}
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-[13px] font-semibold text-ink">
                            {b.name}
                          </span>
                          <span className="mt-0.5 block text-[12.5px] leading-snug text-muted">
                            {b.headline}
                          </span>
                        </span>
                        <Mark brief={b} />
                      </button>
                      {email && (
                        <button
                          type="button"
                          aria-pressed={pins.includes(b.id)}
                          aria-label={`Keep ${b.name} at the top`}
                          title={pins.includes(b.id) ? "Pinned to the top" : "Keep at the top"}
                          onClick={(e) => togglePin(b.id, e.currentTarget)}
                          className={`-mr-2 grid h-11 w-10 shrink-0 place-items-center rounded-lg transition-colors hover:text-ink ${
                            pins.includes(b.id) ? "text-accent" : "text-faint"
                          } ${focusRing}`}
                        >
                          <svg width="15" height="15" viewBox="0 0 16 16" fill={pins.includes(b.id) ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
                            <path d="M5.5 1.8h5l-.7 4.4 2.4 2.6H3.8l2.4-2.6zM8 8.8v5.4" />
                          </svg>
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
                {rows.length > shown && (
                  <button
                    ref={more}
                    type="button"
                    aria-expanded={all}
                    onClick={() => setAll(!all)}
                    className={`${btn} mt-2 w-full sm:w-auto`}
                  >
                    {all ? "Show fewer" : `Show all ${ordered.length} projects`}
                  </button>
                )}
              </>
            )}
            {failed.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-[13px] border border-warn/30 bg-warn/5 px-3.5 py-2.5">
                <p className="min-w-0 flex-1 basis-[200px] text-[12.5px] leading-snug text-muted [overflow-wrap:anywhere]">
                  <span className="font-semibold text-warn">
                    Couldn&apos;t read {plural(failed.length, "project")}:
                  </span>{" "}
                  {failed.slice(0, 3).map((p) => p.name).join(", ")}
                  {failed.length > 3 && ` and ${failed.length - 3} more`}. Not
                  counted here.
                </p>
                <button
                  type="button"
                  className={btn}
                  onClick={() => {
                    unlinkedFailed.forEach((p) => onReload(p.id));
                    retry(failed.filter((p) => p.traffic).map((p) => p.id));
                  }}
                >
                  Try again
                </button>
              </div>
            )}
            {noGa > 0 && (
              <p className="mt-3 text-[11.5px] text-faint">
                {plural(noGa, "project")} without Google Analytics, so no visits
                to read there.
              </p>
            )}
            {ordered.length > 0 && <AskClaude briefs={ordered} />}
          </>
        )}
      </Card>
    </section>
  );
}

// ── one project ─────────────────────────────────────────────────────────────

const TABLES: [DimensionKey, string][] = [
  ["source", "Sources"],
  ["page", "Landing pages"],
  ["country", "Countries"],
  ["device", "Devices"],
];

export function ProjectBrief({
  project,
  token,
  email,
}: {
  project: LiveProject;
  token: string | null;
  email: string | null;
}) {
  const { entries, retry } = useBriefs(token, [project], email);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const entry = entries[project.id];
  const brief = entry && "brief" in entry ? entry.brief : null;
  const forClaude = useMemo(() => (brief ? [brief] : []), [brief]);
  if (!token) return null;

  if (!project.traffic)
    return (
      <p className={`mt-4 text-[12.5px] leading-relaxed text-muted ${panel}`}>
        {analyticsFailed(project)
          ? "Couldn't read this project's Google Analytics, so there is no summary. Press Refresh on the dashboard to try again."
          : "No Google Analytics linked, so there are no visits to read."}
      </p>
    );
  if (!entry)
    return (
      <div role="status" className="mt-4">
        <span className="sr-only">Reading Google Analytics</span>
        <div className="skeleton h-40 rounded-[13px]" />
      </div>
    );
  if (!brief)
    return (
      <div
        role="alert"
        className="mt-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-[13px] border border-warn/30 bg-warn/5 p-3.5"
      >
        <p className="min-w-0 flex-1 basis-[200px] text-[12.5px] leading-relaxed text-muted">
          <span className="font-semibold text-warn">Couldn&apos;t load this summary.</span>{" "}
          {"error" in entry && failReason(entry.error)}
        </p>
        <button type="button" className={btn} onClick={() => retry([project.id])}>
          Try again
        </button>
      </div>
    );

  const { change, dropoff, action } = brief;

  function toggle() {
    setOpen(!open);
    if (open) return;
    // Once the tables are on the page, bring the one behind the advice into view.
    setTimeout(
      () =>
        root.current
          ?.querySelector(`[data-evidence="${action.evidence}"]`)
          ?.scrollIntoView({ block: "center", behavior: "smooth" }),
      50
    );
  }

  return (
    <div ref={root} className="mt-4">
      <section aria-label="This week" className={panel}>
        <div className="flex items-center justify-between gap-3">
          <SectionLabel flush>This week</SectionLabel>
          <Mark brief={brief} />
        </div>
        <p className="mt-2 text-[15px] font-semibold leading-snug text-ink">
          {brief.headline}
        </p>
        {[...brief.quality, ...brief.likely].map((line) => (
          <p
            key={line}
            className="mt-1.5 text-[12.5px] leading-relaxed text-muted [overflow-wrap:anywhere]"
          >
            {line}
          </p>
        ))}
        {brief.status !== "nodata" && (
          <p className="mt-2.5 text-[12.5px] leading-relaxed text-muted">
            <span className="font-semibold text-ink">Biggest drop-off: </span>
            {dropoff ? (
              <>
                {dropoff.fromLabel} to {dropoff.toLabel.toLowerCase()},{" "}
                {brief.funnel.steps.some((s) => s.key === dropoff.to && s.from === "auth")
                  ? `${count(dropoff.toUsers)} new accounts against ${count(dropoff.fromUsers)} visitors`
                  : `${count(dropoff.toUsers)} of ${count(dropoff.fromUsers)} people`}
                {dropoff.allFrom > dropoff.fromUsers &&
                  `, leaving out about ${count(dropoff.allFrom - dropoff.fromUsers)} who look automated`}{" "}
                ({rate(dropoff.rate)}) in 28 days.
                {dropoff.previousRate != null &&
                  ` It was ${rate(dropoff.previousRate)} in the 28 days before.`}
              </>
            ) : (
              "not clear from these numbers yet."
            )}
          </p>
        )}
        <div className="mt-3 rounded-[11px] border border-accent/35 bg-accent/10 px-3 py-2.5">
          <div className="text-[11.5px] font-semibold text-accent">Do this next</div>
          <p className="mt-1 text-[13px] leading-relaxed text-ink [overflow-wrap:anywhere]">
            {action.text}
          </p>
        </div>
        <button
          type="button"
          aria-expanded={open}
          onClick={toggle}
          className={`${btn} mt-3 w-full sm:w-auto`}
        >
          {open ? "Hide the numbers" : "See the numbers"}
        </button>
        {open && (
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 sm:col-span-2">
              <EvidenceTable
                id="visits"
                title="All visits"
                used={action.evidence === "visits"}
                rows={[
                  {
                    label: brief.status === "unread" ? "Total (at least)" : "Total",
                    current: change.current,
                    normal: change.weeks ? change.normal : null,
                  },
                  ...(change.engaged
                    ? [{ label: "Engaged", current: change.engaged.current, normal: change.engaged.normal }]
                    : []),
                ]}
                note={
                  change.weeks > 1
                    ? `Normal is the average of the ${change.weeks} weeks before, which ran from ${count(change.low ?? 0)} to ${count(change.high ?? 0)}.`
                    : brief.status === "unread"
                      ? "Google Analytics held back some days, so this is a minimum."
                      : "Not enough earlier weeks to say what is normal."
                }
              />
            </div>
            {TABLES.map(([key, title]) => (
              <EvidenceTable
                key={key}
                id={key}
                title={title}
                used={action.evidence === key}
                rows={brief.evidence[key]}
                empty={
                  brief.tooMany.includes(key)
                    ? "too many to compare exactly."
                    : brief.heldBack.includes(key)
                      ? "Google Analytics held these numbers back."
                      : undefined
                }
              />
            ))}
          </div>
        )}
        {brief.checks.length > 0 && (
          <div className="mt-3.5 border-t border-line2 pt-3">
            <h3 className="text-[11.5px] font-semibold text-muted">Data checks</h3>
            <ul className="mt-1 list-disc space-y-1 pl-4 text-[12px] leading-relaxed text-faint [overflow-wrap:anywhere]">
              {brief.checks.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
        )}
        <AskClaude briefs={forClaude} />
      </section>
      <FunnelPanel
        funnel={brief.funnel}
        used={open && action.evidence === "funnel"}
        projectId={project.id}
        email={email}
      />
    </div>
  );
}

const usedBorder = (used: boolean) => (used ? "border-accent/50" : "border-line");

function EvidenceTable({
  id,
  title,
  rows,
  used,
  empty = "nothing recorded.",
  note,
}: {
  id: string;
  title: string;
  rows: (Omit<EvidenceRow, "current"> & { current: number | null })[];
  /** This is the table the advice is based on. */
  used: boolean;
  /** What to say when there are no rows. */
  empty?: string;
  note?: string;
}) {
  return (
    <div
      data-evidence={id}
      className={`min-w-0 rounded-[11px] border bg-inset px-3 py-2.5 ${usedBorder(used)}`}
    >
      {rows.length ? (
        <table className="w-full table-fixed text-[12px]">
          <caption className="pb-1.5 text-left text-[12px] font-semibold text-ink">
            {title}
            {used && <span className="font-medium text-accent"> (behind the advice)</span>}
          </caption>
          <thead>
            <tr className="text-[10.5px] text-faint">
              <th scope="col" className="text-left font-medium">
                <span className="sr-only">Name</span>
              </th>
              <th scope="col" className="w-[58px] text-right font-medium">
                This week
              </th>
              <th scope="col" className="w-[74px] text-right font-medium">
                Normal week
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label} className="border-t border-line2 align-top">
                <th
                  scope="row"
                  className="py-1.5 pr-2 text-left font-medium text-muted [overflow-wrap:anywhere]"
                >
                  {r.label}
                </th>
                <td className="py-1.5 text-right tabular-nums text-ink">
                  {r.current == null ? "unknown" : count(r.current)}
                </td>
                <td className="py-1.5 text-right tabular-nums text-muted">
                  {r.normal == null ? "unknown" : count(r.normal)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-[12px] text-faint">{title}: {empty}</p>
      )}
      {note && <p className="mt-1.5 text-[11.5px] leading-snug text-faint">{note}</p>}
    </div>
  );
}

// ── funnel ──────────────────────────────────────────────────────────────────

const shortDay = (d: string) =>
  new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T00:00:00Z`)
    .toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** What share of the nearest tracked step before it reached this one. */
function stepRate({ steps, automated }: Funnel, i: number): string {
  const s = steps[i];
  if (s.key === "visit" && automated?.users)
    return `about ${count(automated.users)} look automated`;
  if (s.correctFrom && s.since) return `correct from ${shortDay(s.correctFrom)} ${s.correctFrom.slice(0, 4)}`;
  if (s.since) return `first seen ${shortDay(s.since)}`;
  // A step tracked for part of the window is no base for a rate, and visitors
  // who look automated are left out.
  // An email left or a booking is only compared with visitors.
  const last = steps.slice(0, s.near ? 1 : i).filter((x) => x.users != null && !x.since && !x.near).pop();
  const before = last && last.key === "visit"
    ? { ...last, users: (last.users || 0) - (automated?.users || 0) }
    : last;
  if (!before || s.users == null || before.users == null) return "";
  if (before.users < MIN_STEP) return "too few for a rate";
  // Not a strict sequence, so a later step can be bigger. No rate then.
  if (s.users > before.users) return `more than ${before.label.toLowerCase()}`;
  return `${rate(s.users / before.users)} of ${before.label.toLowerCase()}`;
}

function FunnelPanel({
  funnel,
  used,
  projectId,
  email,
}: {
  funnel: Funnel;
  used: boolean;
  projectId: string;
  email: string | null;
}) {
  const max = Math.max(1, ...funnel.steps.map((s) => s.users || 0));
  const cell = (n: number | null) =>
    n == null ? (
      <>
        <span aria-hidden="true" className="text-faint">-</span>
        <span className="sr-only">not known</span>
      </>
    ) : (
      count(n)
    );
  const gaps = funnel.sources.some(
    (r) => r.signup == null || r.activation == null || r.paid == null
  );
  const num = "py-1.5 text-right text-ink";
  return (
    <section
      aria-label="From visit to paid"
      data-evidence="funnel"
      className={`mt-3 rounded-[13px] border bg-tile p-3.5 sm:p-4 ${usedBorder(used)}`}
    >
      <SectionLabel>From visit to paid · last {funnel.days} days</SectionLabel>
      <ol className="space-y-2.5">
        {funnel.steps.map((s, i) => (
          <li key={s.key}>
            <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
              <span className="min-w-0 font-medium text-ink">
                {s.label}
                {s.from === "auth" && (
                  <span className="font-normal text-faint"> from Firebase Auth</span>
                )}
              </span>
              <span className="shrink-0 text-right">
                {s.users == null ? (
                  <span className="text-faint">{s.from === "missing" ? "not tracked" : "unknown"}</span>
                ) : (
                  <>
                    <span className="text-[11.5px] text-faint">{stepRate(funnel, i)}</span>
                    <span className="ml-2.5 font-semibold tabular-nums text-ink">
                      {count(s.users)}
                    </span>
                  </>
                )}
              </span>
            </div>
            <div
              aria-hidden="true"
              className={`mt-1.5 h-2 overflow-hidden rounded-full ${
                s.users == null ? "border border-dashed border-line3" : "bg-panel2"
              }`}
            >
              {!!s.users && (
                <div
                  className="h-full min-w-[3px] rounded-full bg-accent"
                  style={{ width: `${(s.users / max) * 100}%` }}
                />
              )}
            </div>
          </li>
        ))}
      </ol>
      <p className="mt-3 text-[11.5px] leading-snug text-faint">
        Each step counts the people who did it in these {funnel.days} days. They
        may have started earlier, so it is not a strict sequence.
      </p>

      {funnel.sources.length > 0 && (
        <div className="mt-3.5 border-t border-line2 pt-3">
          <table className="w-full table-fixed text-[12px]">
            <caption className="pb-1.5 text-left text-[12px] font-semibold text-ink">
              By first source
            </caption>
            <thead>
              <tr className="align-bottom text-[10.5px] leading-tight text-faint">
                <th scope="col" className="pb-1 text-left font-medium">
                  Source
                </th>
                <th scope="col" className="w-[46px] pb-1 text-right font-medium sm:w-[80px]">
                  Visited
                </th>
                <th scope="col" className="w-[46px] pb-1 text-right font-medium sm:w-[80px]">
                  {funnel.steps[1].label}
                </th>
                <th scope="col" className="w-[58px] pb-1 text-right font-medium sm:w-[80px]">
                  Activated
                </th>
                <th scope="col" className="w-[36px] pb-1 text-right font-medium sm:w-[64px]">
                  {funnel.steps[3].label}
                </th>
              </tr>
            </thead>
            <tbody>
              {funnel.sources.map((r) => (
                <tr key={r.source} className="border-t border-line2 align-top tabular-nums">
                  <th
                    scope="row"
                    className="py-1.5 pr-1 text-left font-medium text-muted [overflow-wrap:anywhere]"
                  >
                    {r.source}
                    {!!r.automated && (
                      <span className="block text-[11px] font-normal text-faint">
                        about {count(r.automated)} look automated
                      </span>
                    )}
                  </th>
                  <td className={num}>{cell(r.visit)}</td>
                  <td className={num}>{cell(r.signup)}</td>
                  <td className={num}>{cell(r.activation)}</td>
                  <td className={num}>{cell(r.paid)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {gaps && (
            <p className="mt-1.5 text-[11.5px] leading-snug text-faint">
              A dash means that number is not known for that source.
            </p>
          )}
        </div>
      )}
      <EventNames key={email} projectId={projectId} email={email} />
    </section>
  );
}

const STEP_NAMES = { signup: "Signed up", activation: "Activated", paid: "Paid" };
const field = (names: EventMap) => ({
  signup: names.signup || "",
  activation: names.activation || "",
  paid: names.paid || "",
  correctFrom: { ...names.correctFrom } as Partial<Record<(typeof EVENT_STEPS)[number], string>>,
});

/** Lets a project use its own Analytics event for each funnel step. */
function EventNames({ projectId, email }: { projectId: string; email: string | null }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(field({}));
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  function save(e: React.FormEvent) {
    e.preventDefault();
    const bad = EVENT_STEPS.find((s) => draft[s].trim() && !isEventName(draft[s].trim()));
    if (bad)
      return setNote({
        ok: false,
        text: `Check the name for “${STEP_NAMES[bad]}”. Event names start with a letter and use only letters, numbers and _, up to 40.`,
      });
    if (!email)
      return setNote({
        ok: false,
        text: "Google hasn't said which account this is yet, so it can't be saved. Try again in a moment.",
      });
    setNote(
      saveEventNames(email, projectId, draft)
        ? { ok: true, text: "Saved in this browser. The numbers above update by themselves." }
        : { ok: false, text: "Your browser blocked saving." }
    );
  }

  return (
    <div className="mt-3.5 border-t border-line2 pt-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setDraft(field(readEventNames(email, projectId)));
          setNote(null);
          setOpen(!open);
        }}
        className={btn}
      >
        Event names
      </button>
      {open && (
        <form onSubmit={save} className="mt-3">
          <p className="text-[12px] leading-relaxed text-muted">
            If your app sends its own Google Analytics events, type their names
            here. Leave a box empty to use the usual names. If a step was counted
            wrongly for a while, pick the first day its numbers are right, and
            Aerie leaves out what came before.
          </p>
          <div className="mt-2.5 grid gap-3 sm:grid-cols-3">
            {EVENT_STEPS.map((s) => (
              <div key={s} className="min-w-0">
              <label className="block text-[11.5px] font-medium text-muted">
                {STEP_NAMES[s]}
                <input
                  value={draft[s]}
                  onChange={(e) => {
                    setDraft({ ...draft, [s]: e.target.value });
                    setNote(null);
                  }}
                  placeholder={FUNNEL_EVENTS[s][0]}
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="off"
                  spellCheck={false}
                  // 16px on phones, or iOS zooms the page into the box.
                  className="mt-1 min-h-[40px] w-full rounded-[10px] border border-line bg-inset px-3 font-mono text-[16px] text-ink placeholder:text-faint focus:border-accent focus:outline-none sm:text-[12px]"
                />
                {s === "paid" && (
                  <span className="mt-1 block text-[11px] font-normal leading-snug text-faint">
                    Only an event that means a real payment, not a trial.
                  </span>
                )}
              </label>
              <label className="mt-2 block text-[11.5px] font-medium text-muted">
                Correct from (optional)
                <span className="sr-only"> for {STEP_NAMES[s]}</span>
                <input
                  type="date"
                  value={draft.correctFrom[s] || ""}
                  onChange={(e) => {
                    setDraft({ ...draft, correctFrom: { ...draft.correctFrom, [s]: e.target.value } });
                    setNote(null);
                  }}
                  className="mt-1 min-h-[40px] w-full min-w-0 appearance-none rounded-[10px] border border-line bg-inset px-3 text-[16px] text-ink [color-scheme:dark] focus:border-accent focus:outline-none sm:text-[12px]"
                />
              </label>
              </div>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <button type="submit" className={btn}>
              Save
            </button>
            <span
              role="status"
              className={`min-w-0 flex-1 basis-[180px] text-[11.5px] leading-snug ${note && !note.ok ? "text-warn" : "text-ok"}`}
            >
              {note?.text}
            </span>
          </div>
        </form>
      )}
    </div>
  );
}
