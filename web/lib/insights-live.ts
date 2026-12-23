// Fetches what the insight engine (lib/insights.mjs) needs for one project,
// straight from Google with the signed-in user's token. Results stay in memory
// for 30 minutes and are dropped on disconnect; nothing is written anywhere.
import {
  fetchAuthBreakdown,
  gaPost,
  gfetch,
  nDatesEndingAt,
  yesterdayIn,
} from "@/lib/live";
import {
  buildBrief,
  insightRequests,
  FUNNEL_DAYS,
  type Brief,
  type EventMap,
} from "@/lib/insights.mjs";

export interface BriefProject {
  id: string;
  name: string;
  propertyId: string;
  /** The Analytics property's zone, so signups use the same calendar days. */
  timeZone?: string;
  userCount: number | null;
  /** Which totals failed to load, so unknown never reads as none. */
  unread: { users: boolean };
}

const TTL_MS = 30 * 60_000;
// A brief with a part that could not be read is worth trying again soon.
const PARTLY_UNREAD_TTL_MS = 60_000;
const MAX_IN_FLIGHT = 3;

const cache = new Map<string, { until: number; brief: Brief }>();
const inFlight = new Map<string, Promise<Brief>>();
const waiting: (() => void)[] = [];
let running = 0;
// Bumped by clearBriefs so a slow request from before a disconnect can neither
// start more reads nor put its result back into the cache.
let generation = 0;

/** Forget every brief. Called on disconnect. */
export function clearBriefs() {
  generation++;
  cache.clear();
  inFlight.clear();
}

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  // A finished job hands its slot straight to the next waiter, so `running`
  // only drops when nobody is waiting.
  if (running >= MAX_IN_FLIGHT)
    await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

/**
 * One project's brief. Rejects when either analytics batch fails or comes back
 * incomplete: a brief built from missing reports would claim "no visits".
 */
export function fetchBrief(
  token: string,
  project: BriefProject,
  eventMap: EventMap = {}
): Promise<Brief> {
  // The whole project is the key: two projects can share one Analytics
  // property, and a retry that loads the account total must not get the brief
  // made without it.
  const key = JSON.stringify([token, project, eventMap]);
  const hit = cache.get(key);
  if (hit && Date.now() < hit.until) return Promise.resolve(hit.brief);
  const pending = inFlight.get(key);
  if (pending) return pending;

  const started = generation;
  const job: Promise<Brief> = withSlot(async () => {
    if (started !== generation) throw new Error("Disconnected");
    const brief = await readBrief(token, project, eventMap);
    const partly = brief.funnel.steps.some((s) => s.from === "unread");
    if (started === generation)
      cache.set(key, { until: Date.now() + (partly ? PARTLY_UNREAD_TTL_MS : TTL_MS), brief });
    return brief;
  }).finally(() => {
    if (inFlight.get(key) === job) inFlight.delete(key);
  });
  inFlight.set(key, job);
  return job;
}

async function readBrief(token: string, p: BriefProject, eventMap: EventMap): Promise<Brief> {
  const [reports, accounts, releases] = await Promise.all([
    Promise.all(insightRequests(eventMap).map((b) => runBatch(token, p.propertyId, b))),
    (p.userCount || 0) > 0 ? newAccounts(token, p) : null,
    releaseTimes(token, p.id),
  ]);
  const authSignups = accounts?.now ?? null;
  const authUnread = !!p.unread.users || ((p.userCount || 0) > 0 && authSignups === null);
  return buildBrief({ id: p.id, name: p.name, reports, authSignups, authSignupsBefore: accounts?.before ?? null, authUnread, releases, eventMap });
}

async function runBatch(
  token: string,
  propertyId: string,
  batch: { requests: object[] }
): Promise<any[]> {
  const data = await gaPost<{ reports?: any[] }>(
    token,
    `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:batchRunReports`,
    JSON.stringify(batch)
  );
  if (data.reports?.length !== batch.requests.length)
    throw new Error("Google Analytics sent an incomplete answer");
  return data.reports;
}

/** New Firebase Auth accounts in the last 28 complete days and the 28 before; null if unknown. */
async function newAccounts(token: string, p: BriefProject): Promise<{ now: number | null; before: number | null }> {
  const auth = await fetchAuthBreakdown(token, p.id, {
    userCount: p.userCount,
    timeZone: p.timeZone,
    days: FUNNEL_DAYS * 2,
  });
  if (!auth) return { now: null, before: null };
  const dates = nDatesEndingAt(yesterdayIn(p.timeZone), FUNNEL_DAYS * 2);
  const count = (first: string, last: string) =>
    // `knownAfter` itself is an incomplete day, so the window must start later.
    // An early stop with no known day says nothing about the window either.
    auth.capped && (!auth.knownAfter || first <= auth.knownAfter)
      ? null
      : auth.signupsByDay
          .filter((d) => d.date >= first && d.date <= last)
          .reduce((sum, d) => sum + d.count, 0);
  return {
    now: count(dates[FUNNEL_DAYS], dates[FUNNEL_DAYS * 2 - 1]),
    before: count(dates[0], dates[FUNNEL_DAYS - 1]),
  };
}

/** Recent deploys of the default Hosting site. Optional, so failures are quiet. */
async function releaseTimes(token: string, projectId: string): Promise<string[]> {
  try {
    const data = await gfetch<{ releases?: { type?: string; releaseTime?: string }[] }>(
      `https://firebasehosting.googleapis.com/v1beta1/sites/${projectId}/releases?pageSize=25`,
      token,
      { quota: true }
    );
    return (data.releases || [])
      .filter((r) => r.type === "DEPLOY" && r.releaseTime)
      .map((r) => r.releaseTime as string);
  } catch {
    return [];
  }
}
