// Live reader — calls Google's REST APIs directly from the browser using the
// signed-in user's OAuth access token. Nothing is proxied through a server and
// nothing is stored: the token lives only in memory for the session.
//
// Data-plane APIs (Firestore, Identity Toolkit, Analytics) are called with a
// quota project header (X-Goog-User-Project) pointing at the app's own project,
// which has those APIs enabled — required for user-credential browser calls.
//
// Every failure is recorded in `liveErrors` (with status + message) so the UI
// can surface exactly what went wrong instead of silently showing "—".

export const QUOTA_PROJECT = "aerie-dashboard-app";

export interface LiveError {
  api: string;
  project: string;
  detail: string;
}
export const liveErrors: LiveError[] = [];
export function resetLiveErrors() {
  liveErrors.length = 0;
}
// Drop a single project's recorded errors (its own id or "id/collection"
// sub-keys) so a per-project retry starts from a clean slate.
export function clearProjectErrors(projectId: string) {
  for (let i = liveErrors.length - 1; i >= 0; i--) {
    const p = liveErrors[i].project;
    if (p === projectId || p.startsWith(`${projectId}/`)) liveErrors.splice(i, 1);
  }
}
function record(api: string, project: string, e: any) {
  liveErrors.push({ api, project, detail: String(e?.message || e).slice(0, 300) });
}
// Shared with other readers (lib/billing.ts) so every failure lands in the
// same diagnostics stream.
export const recordLiveError = record;

export interface LiveApp {
  id: string;
  name: string;
  platform: "web" | "ios" | "android";
  namespace: string | null;
}

export interface TrafficPoint {
  date: string;
  activeUsers: number;
  newUsers: number;
  events: number;
  views: number;
}

export interface TrafficTotals {
  // UNIQUE people active in the window, as GA4 counts them. null = that report
  // failed. Never derive it by adding up daily active users: someone active on
  // 10 days would count 10 times.
  activeUsers: number | null;
  // null = Google withheld the number.
  newUsers: number | null;
  events: number | null;
  views: number | null;
}

// How many days of daily traffic we pull per property. One continuous,
// zero-filled series of COMPLETE days ending yesterday (property timezone);
// the UI slices it to the selected range (e.g. last 28) and derives the
// previous-period comparison by slicing the window immediately before it.
// 180 days covers a 90-day view plus its 90-day comparison.
//
// Today is deliberately excluded (GA4's own "Last 28 days" does the same).
// Today is a partial day: including it made the newest point of every chart
// plunge toward zero and dragged the window total/average and the "vs
// previous period" trend down (one partial day in the current window vs only
// full days in the previous one — about -3.5% on a 28-day view at mid-day).
// "Online now" (realtime) covers the live signal.
export const TRAFFIC_DAYS = 180;

export interface LiveTraffic {
  propertyId: string;
  // The property's reporting timezone (IANA name) — the calendar `series` is
  // on. Absent when GA4 didn't return one.
  timeZone?: string;
  // Totals over the last 28 days — used by the account overview stat cards.
  totals: TrafficTotals;
  // Exactly TRAFFIC_DAYS daily points (or none), oldest→newest, ending at the
  // property's yesterday (or the latest day GA4 returned, if later than the
  // timezone-safe floor — see fetchTraffic), zero-filled for days with no
  // data. Never includes today's partial day.
  series: TrafficPoint[];
}

// YYYYMMDD in UTC — matches GA4's `date` dimension format.
export function ymd(d: Date) {
  return (
    `${d.getUTCFullYear()}` +
    `${String(d.getUTCMonth() + 1).padStart(2, "0")}` +
    `${String(d.getUTCDate()).padStart(2, "0")}`
  );
}

// Timestamp (ms) → YYYYMMDD on `timeZone`'s calendar. Missing or invalid zones
// fall back to UTC.
export function dayKeyer(timeZone?: string): (ms: number) => string {
  let fmt: Intl.DateTimeFormat | null = null;
  if (timeZone) {
    try {
      fmt = new Intl.DateTimeFormat("en-US", {
        timeZone,
        calendar: "gregory",
        numberingSystem: "latn",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      });
    } catch {}
  }
  if (!fmt) return (ms) => ymd(new Date(ms));
  const f = fmt;
  return (ms) => {
    const parts: Record<string, string> = {};
    for (const p of f.formatToParts(new Date(ms))) parts[p.type] = p.value;
    return `${parts.year}${parts.month}${parts.day}`;
  };
}

// The last complete calendar day in `timeZone`. Steps back one calendar date
// rather than 24 hours, which on a 25-hour DST day can still land on today.
export function yesterdayIn(timeZone?: string, now: number = Date.now()): string {
  return nDatesEndingAt(dayKeyer(timeZone)(now), 2)[0];
}

// Parse a YYYYMMDD key into a UTC Date.
function parseYmd(s: string): Date {
  return new Date(
    Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)))
  );
}

// The `n` calendar dates ending at `anchor` (a YYYYMMDD key), oldest first.
// Anchoring to GA4's own latest returned date — rather than the browser's
// UTC "today" — avoids a timezone mismatch that would otherwise render the
// newest day as a phantom zero at the right edge of the chart.
export function nDatesEndingAt(anchor: string, n: number): string[] {
  const end = parseYmd(anchor);
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    out.push(
      ymd(
        new Date(
          Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - i)
        )
      )
    );
  }
  return out;
}

const ZERO_POINT = (date: string): TrafficPoint => ({
  date,
  activeUsers: 0,
  newUsers: 0,
  events: 0,
  views: 0,
});

// Only additive metrics: active users can't be summed across days.
function sumTotals(series: TrafficPoint[]) {
  return series.reduce(
    (t, p) => ({
      newUsers: t.newUsers + p.newUsers,
      events: t.events + p.events,
      views: t.views + p.views,
    }),
    { newUsers: 0, events: 0, views: 0 }
  );
}

// "Service not enabled / not configured" is the normal state for projects that
// don't use Firestore or Auth, not a failed read.
export function isExpectedError(e: LiveError) {
  const d = e.detail || "";
  return (
    // API disabled / never used
    /has not been used in project|service_disabled|it is disabled|api is not enabled/i.test(d) ||
    // Auth not set up on the project
    /configuration_not_found/i.test(d) ||
    // Firestore enabled but no database created yet
    /database \(default\) does not exist|add a cloud datastore or cloud firestore database/i.test(d)
  );
}

// Which of a project's numbers failed to load, as opposed to not being used by
// the project. Without this, a failed read looks like a zero in the totals.
export interface Unread {
  users: boolean;
  documents: boolean;
  traffic: boolean;
}

// A sum over projects that admits what it doesn't know. `missing` = projects
// whose number failed to load. `value` is null when nothing at all is known.
export function sumKnown<T>(
  projects: T[],
  pick: (p: T) => number | null | undefined,
  failed: (p: T) => boolean | undefined
): { value: number | null; missing: number } {
  let value: number | null = null;
  let missing = 0;
  for (const p of projects) {
    const n = pick(p);
    if (n !== null && n !== undefined) value = (value ?? 0) + n;
    else if (failed(p)) missing++;
  }
  // Nobody using the service is a genuine zero; "unknown" needs a failed read.
  return { value: value ?? (missing ? null : 0), missing };
}

// The dashboard's and the export's estate totals, from one place.
// 28-day active users is the sum of each project's unique count: a person
// using two projects counts in both, because GA4 can't dedupe across them.
export function estateTotals(
  projects: Pick<LiveProject, "userCount" | "firestore" | "traffic" | "unread">[]
) {
  return {
    users: sumKnown(projects, (p) => p.userCount, (p) => p.unread?.users),
    documents: sumKnown(
      projects,
      (p) => p.firestore?.totalDocuments,
      (p) => p.firestore != null || p.unread?.documents
    ),
    active28d: sumKnown(
      projects,
      (p) => p.traffic?.totals.activeUsers,
      (p) => p.traffic != null || p.unread?.traffic
    ),
    events28d: sumKnown(
      projects,
      (p) => p.traffic?.totals.events,
      (p) => p.traffic != null || p.unread?.traffic
    ),
  };
}

export interface LiveProject {
  id: string;
  number: string;
  name: string;
  state: string;
  apps: LiveApp[];
  platforms: { web: number; ios: number; android: number };
  userCount: number | null;
  firestore: {
    configured: boolean;
    // null when any collection's count failed: a partial sum would pass off an
    // undercount (or 0) as the real total.
    totalDocuments: number | null;
    collections: { name: string; count: number | null }[];
  } | null;
  traffic: LiveTraffic | null;
  unread?: Unread;
}

const MAX_RETRIES = 2;

export async function gfetch<T>(
  url: string,
  token: string,
  init?: RequestInit & { quota?: boolean }
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    ...((init?.headers as Record<string, string>) || {}),
  };
  if (init?.quota) headers["X-Goog-User-Project"] = QUOTA_PROJECT;
  let res: Response;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(url, { ...init, headers });
    } catch (e: any) {
      // fetch() only throws on network/CORS failures — no HTTP status available
      throw new Error(`network/CORS blocked: ${e?.message || e}`);
    }
    // The whole estate loads at once, so per-minute quotas do trip. Back off
    // briefly and retry rather than turning a real count into "—".
    if ((res.status !== 429 && res.status !== 503) || attempt >= MAX_RETRIES) break;
    await new Promise((r) =>
      setTimeout(r, 500 * 2 ** attempt * (1 + Math.random()))
    );
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let msg = body;
    try {
      msg = JSON.parse(body)?.error?.message || body;
    } catch {}
    throw new Error(`${res.status} ${msg}`.slice(0, 300));
  }
  return res.json() as Promise<T>;
}

const platformOf = (p: string): LiveApp["platform"] =>
  (({ WEB: "web", IOS: "ios", ANDROID: "android" } as const)[p] || "web");

// Follow nextPageToken: an account with more than one page of projects would
// otherwise silently lose every project past the first 100. Capped so a
// misbehaving token can never loop forever.
const MAX_PROJECT_PAGES = 10;

export async function fetchProjects(token: string) {
  const all: any[] = [];
  let pageToken = "";
  for (let page = 0; page < MAX_PROJECT_PAGES; page++) {
    const data = await gfetch<{ results?: any[]; nextPageToken?: string }>(
      "https://firebase.googleapis.com/v1beta1/projects?pageSize=100" +
        (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""),
      token
    );
    all.push(...(data.results || []));
    pageToken = data.nextPageToken || "";
    if (!pageToken) break;
  }
  return all.filter((p) => p.state === "ACTIVE" && p.projectId !== QUOTA_PROJECT);
}

// Read every page of a list endpoint (capped like fetchProjects).
async function fetchAllPages(
  token: string,
  url: string,
  pick: (data: any) => any[] | undefined,
  init?: { quota?: boolean }
): Promise<any[]> {
  const items: any[] = [];
  let pageToken = "";
  for (let page = 0; page < MAX_PROJECT_PAGES; page++) {
    const sep = url.includes("?") ? "&" : "?";
    const data = await gfetch<any>(
      pageToken ? `${url}${sep}pageToken=${encodeURIComponent(pageToken)}` : url,
      token,
      init
    );
    items.push(...(pick(data) || []));
    pageToken = data.nextPageToken || "";
    if (!pageToken) break;
  }
  return items;
}

export async function fetchApps(token: string, projectId: string) {
  try {
    const items = await fetchAllPages(
      token,
      `https://firebase.googleapis.com/v1beta1/projects/${projectId}:searchApps?pageSize=100`,
      (d) => d.apps
    );
    return items.map((a) => ({
      id: a.appId,
      name: a.displayName || a.appId,
      platform: platformOf(a.platform),
      namespace: a.namespace || null,
    })) as LiveApp[];
  } catch (e) {
    record("apps", projectId, e);
    return [];
  }
}

// User count only — returnUserInfo:false returns just a number, no PII.
export async function fetchUserCount(token: string, projectId: string) {
  try {
    const data = await gfetch<{ recordsCount?: string }>(
      `https://identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:query`,
      token,
      { method: "POST", body: JSON.stringify({ returnUserInfo: false }), quota: true }
    );
    return Number(data.recordsCount ?? 0);
  } catch (e) {
    record("auth", projectId, e);
    return null;
  }
}

// Lazy, on-demand breakdown for a single project's detail view. Pulls user
// records to compute signups-by-month + sign-in-method mix, aggregates them in
// memory, and returns ONLY the aggregates — nothing is stored.
// Reads newest-first (the API's default order is by user id, effectively
// random) a page at a time, until every account is read, the chart's
// TRAFFIC_DAYS are covered, or AUTH_MAX_PAGES. When it stops early, `capped`
// is true and days up to `knownAfter` are incomplete.
export interface AuthBreakdown {
  total: number;
  // Accounts actually read (newest first); fewer than `total` when capped.
  read: number;
  capped: boolean;
  // When capped: the day (YYYYMMDD) of the oldest account read. That day and
  // everything before it is incomplete. null = every day is known.
  knownAfter: string | null;
  verified: number;
  // Anonymous sessions among the accounts read. Not people signing up, so
  // they're excluded from signupsByMonth / signupsByDay.
  anonymous: number;
  providers: Record<string, number>;
  signupsByMonth: { month: string; count: number }[];
  // Daily signup counts keyed as YYYYMMDD on the caller's timezone — pass the
  // GA4 property's so signups and traffic share one calendar.
  signupsByDay: { date: string; count: number }[];
}

const AUTH_PAGE = 500; // the API maximum
const AUTH_MAX_PAGES = 10;

// signInAnonymously() accounts carry no identity at all. Custom-token accounts
// can look the same but are flagged, and are real signups.
export function isAnonymousAccount(u: any): boolean {
  return (
    !u.providerUserInfo?.length &&
    !u.email &&
    !u.phoneNumber &&
    !u.passwordHash &&
    !u.customAuth
  );
}

// Pure aggregation of the accounts read.
export function summarizeAccounts(
  users: any[],
  total: number,
  timeZone?: string
): AuthBreakdown {
  const dayOf = dayKeyer(timeZone);
  const providers: Record<string, number> = {};
  const byMonth: Record<string, number> = {};
  const byDay: Record<string, number> = {};
  let verified = 0;
  let anonymous = 0;
  let oldest = "";
  for (const u of users) {
    const created = Number(u.createdAt);
    const day = Number.isFinite(created) ? dayOf(created) : "";
    if (day && (!oldest || day < oldest)) oldest = day;
    if (isAnonymousAccount(u)) {
      anonymous++;
      continue;
    }
    const provs = new Set<string>(
      (u.providerUserInfo || []).map((p: any) => p.providerId).filter(Boolean)
    );
    if (provs.size === 0 && u.passwordHash) provs.add("password");
    provs.forEach((p) => (providers[p] = (providers[p] || 0) + 1));
    if (u.emailVerified) verified++;
    if (day) {
      const m = `${day.slice(0, 4)}-${day.slice(4, 6)}`;
      byMonth[m] = (byMonth[m] || 0) + 1;
      byDay[day] = (byDay[day] || 0) + 1;
    }
  }
  const capped = total > users.length;
  return {
    total,
    read: users.length,
    capped,
    knownAfter: capped ? oldest || null : null,
    verified,
    anonymous,
    providers,
    signupsByMonth: Object.keys(byMonth)
      .sort()
      .map((month) => ({ month, count: byMonth[month] })),
    signupsByDay: Object.keys(byDay)
      .sort()
      .map((date) => ({ date, count: byDay[date] })),
  };
}

// `userCount` is the project's real account total (fetchUserCount). It has to
// come from the caller: with returnUserInfo:true the API's recordsCount is only
// the number of accounts in THIS response, so on its own it can never reveal
// that there are more.
export async function fetchAuthBreakdown(
  token: string,
  projectId: string,
  opts: { userCount?: number | null; timeZone?: string; days?: number } = {}
): Promise<AuthBreakdown | null> {
  // Keyed by id: a signup arriving between pages shifts the offsets and would
  // otherwise count the account on the page boundary twice.
  const users = new Map<string, any>();
  const since = Date.now() - ((opts.days ?? TRAFFIC_DAYS) + 2) * 86_400_000;
  let complete = false;
  try {
    for (let page = 0; page < AUTH_MAX_PAGES; page++) {
      const data = await gfetch<{ userInfo?: any[] }>(
        `https://identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:query`,
        token,
        {
          method: "POST",
          quota: true,
          body: JSON.stringify({
            returnUserInfo: true,
            limit: String(AUTH_PAGE),
            offset: String(page * AUTH_PAGE),
            sortBy: "CREATED_AT",
            order: "DESC",
          }),
        }
      );
      const batch = data.userInfo || [];
      batch.forEach((u, i) =>
        users.set(u.localId || `${page * AUTH_PAGE + i}`, u)
      );
      // A short page is the last one, whatever the (slightly older) count says.
      if (batch.length < AUTH_PAGE || users.size === opts.userCount) {
        complete = true;
        break;
      }
      if (Number(batch[batch.length - 1].createdAt) < since) break;
    }
  } catch (e) {
    record("auth-breakdown", projectId, e);
    // A later page failing still leaves the newest accounts usable.
    if (users.size === 0) return null;
  }
  const total = complete
    ? users.size
    : Math.max(users.size + 1, opts.userCount ?? 0);
  return summarizeAccounts(Array.from(users.values()), total, opts.timeZone);
}

// Run `fn` over `items` with at most `limit` calls in flight.
async function mapPool<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  );
}

export async function fetchFirestore(token: string, projectId: string) {
  const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
  let collectionIds: string[] = [];
  let listed = false; // every collection seen, not just the first pages
  try {
    // Follow nextPageToken (capped) — more than 100 top-level collections
    // would otherwise silently drop out of the document total.
    let pageToken = "";
    for (let page = 0; page < 5; page++) {
      const data = await gfetch<{ collectionIds?: string[]; nextPageToken?: string }>(
        `${base}:listCollectionIds`,
        token,
        {
          method: "POST",
          body: JSON.stringify(
            pageToken ? { pageSize: 100, pageToken } : { pageSize: 100 }
          ),
          quota: true,
        }
      );
      collectionIds.push(...(data.collectionIds || []));
      pageToken = data.nextPageToken || "";
      if (!pageToken) {
        listed = true;
        break;
      }
    }
  } catch (e) {
    record("firestore", projectId, e);
    return null;
  }

  const collections: { name: string; count: number | null }[] = [];
  let total = 0;
  // Bounded concurrency: one aggregation per collection, at most 8 in flight,
  // so a project with hundreds of collections doesn't fire them all at once
  // and trip Firestore's per-user rate limit (which would turn real counts
  // into nulls).
  await mapPool(collectionIds, 8, async (cid) => {
    try {
      const res = await gfetch<any[]>(`${base}:runAggregationQuery`, token, {
        method: "POST",
        quota: true,
        body: JSON.stringify({
          structuredAggregationQuery: {
            aggregations: [{ count: {}, alias: "c" }],
            structuredQuery: { from: [{ collectionId: cid }] },
          },
        }),
      });
      const n = Number(res?.[0]?.result?.aggregateFields?.c?.integerValue ?? 0);
      collections.push({ name: cid, count: n });
      total += n;
    } catch (e) {
      record("firestore", `${projectId}/${cid}`, e);
      collections.push({ name: cid, count: null });
    }
  });
  collections.sort((a, b) => (b.count || 0) - (a.count || 0));
  const complete = listed && collections.every((c) => c.count !== null);
  return { configured: true, totalDocuments: complete ? total : null, collections };
}

export async function fetchAnalyticsProperty(token: string, projectId: string) {
  try {
    const data = await gfetch<{ analyticsProperty?: { id?: string } }>(
      `https://firebase.googleapis.com/v1beta1/projects/${projectId}/analyticsDetails`,
      token
    );
    return data.analyticsProperty?.id || null;
  } catch (e: any) {
    // 404 just means this project has no Analytics linked — not an error.
    if (!String(e?.message || "").startsWith("404")) {
      record("analytics-link", projectId, e);
    }
    return null;
  }
}

interface GaReport {
  rows?: any[];
  metadata?: {
    subjectToThresholding?: boolean;
    dataLossFromOtherRow?: boolean;
    samplingMetadatas?: unknown[];
  };
}
// Google says rows were withheld or lumped together, so an absent row is
// unknown rather than zero.
const isWithheld = (r: GaReport) =>
  !!(r.metadata?.subjectToThresholding || r.metadata?.dataLossFromOtherRow || r.metadata?.samplingMetadatas?.length);

export async function fetchTraffic(
  token: string,
  propertyId: string,
  projectId: string
): Promise<LiveTraffic | null> {
  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`;
  // Pull TRAFFIC_DAYS of daily data in one report. GA4 omits days with no data,
  // so we re-index the rows onto a complete daily calendar below (missing days
  // → zeros). The UI slices this single series to the selected range and
  // derives the previous-period comparison from the window just before it.
  const dailyBody = JSON.stringify({
    dateRanges: [{ startDate: `${TRAFFIC_DAYS}daysAgo`, endDate: "yesterday" }],
    dimensions: [{ name: "date" }],
    metrics: [
      { name: "activeUsers" },
      { name: "newUsers" },
      { name: "eventCount" },
      { name: "screenPageViews" },
    ],
    orderBys: [{ dimension: { dimensionName: "date" } }],
    limit: TRAFFIC_DAYS + 10,
  });
  // No date dimension → GA4 dedupes people across the whole 28 days.
  const uniqueBody = JSON.stringify({
    dateRanges: [{ startDate: "28daysAgo", endDate: "yesterday" }],
    metrics: [
      { name: "activeUsers" },
      { name: "newUsers" },
      { name: "eventCount" },
      { name: "screenPageViews" },
    ],
  });
  try {
    // Separate requests (not a batch) so losing the total keeps the chart.
    let uniqueError: unknown = null;
    const [report, unique] = await Promise.all([
      gaPost<GaReport & { metadata?: { timeZone?: string } }>(
        token,
        url,
        dailyBody
      ),
      gaPost<GaReport>(token, url, uniqueBody).catch((e) => {
        uniqueError = e;
        return null;
      }),
    ]);
    if (uniqueError) record("traffic-total", projectId, uniqueError);
    // GA4 omits the row entirely when nobody was active, and also when it
    // withholds the numbers. Only the first of those is a zero.
    const total = (i: number): number | null | undefined => {
      if (!unique) return undefined;
      const row = unique.rows?.[0];
      if (!row) return isWithheld(unique) ? null : 0;
      const v = row.metricValues?.[i]?.value;
      return v === undefined ? undefined : Number(v);
    };
    // People can't be added up from days; the other totals can, unless days
    // may be missing.
    const totals = (days: TrafficPoint[]): TrafficTotals => {
      const daily = sumTotals(days);
      const known = !isWithheld(report);
      const pick = (i: number, fromDays: number) => {
        const v = total(i);
        return v !== undefined ? v : known ? fromDays : null;
      };
      return {
        activeUsers: total(0) ?? null,
        newUsers: pick(1, daily.newUsers),
        events: pick(2, daily.events),
        views: pick(3, daily.views),
      };
    };
    const timeZone = report.metadata?.timeZone || undefined;
    const byDate = new Map<string, TrafficPoint>();
    for (const r of report.rows || []) {
      const date = r.dimensionValues?.[0]?.value || "";
      if (!date) continue;
      byDate.set(date, {
        date,
        activeUsers: Number(r.metricValues?.[0]?.value || 0),
        newUsers: Number(r.metricValues?.[1]?.value || 0),
        events: Number(r.metricValues?.[2]?.value || 0),
        views: Number(r.metricValues?.[3]?.value || 0),
      });
    }
    // Build one continuous daily calendar, anchored to the latest date GA
    // actually returned (property timezone, so never a phantom future day).
    // A property that has gone quiet would otherwise anchor weeks in the past
    // and present stale traffic as "the last 28 days", so the anchor is never
    // earlier than UTC-today minus 2 days — a date that is <= the property's
    // yesterday in every timezone (UTC-12 … UTC+14), so it can't add a
    // not-yet-finished day either.
    const latestReturned = Array.from(byDate.keys()).sort().pop();
    const floor = ymd(new Date(Date.now() - 2 * 86_400_000));
    if (!latestReturned) {
      // Analytics linked but no traffic in the window. Return an EMPTY series —
      // never placeholder date keys, which would pollute the account-wide
      // aggregation (they'd sort past real YYYYMMDD dates and hijack the
      // "last N days" slice, showing a flat zero chart).
      return {
        propertyId,
        timeZone,
        totals: totals([]),
        series: [],
      };
    }
    const latest = latestReturned > floor ? latestReturned : floor;
    const series = nDatesEndingAt(latest, TRAFFIC_DAYS).map(
      (d) => byDate.get(d) || ZERO_POINT(d)
    );
    return {
      propertyId,
      timeZone,
      totals: totals(series.slice(-28)),
      series,
    };
  } catch (e) {
    record("traffic", projectId, e);
    return null;
  }
}

// Vercel-style traffic source breakdowns for the detail modal — top pages,
// session sources, countries, device categories and operating systems, each
// ranked by active users over the selected window. One batchRunReports call
// (GA4 allows up to 5 reports per batch) so the modal costs a single request.
export interface DimRow {
  label: string;
  value: number;
}
export interface TrafficBreakdown {
  pages: DimRow[];
  sources: DimRow[];
  countries: DimRow[];
  devices: DimRow[];
  os: DimRow[];
  // Top GA4 events by eventCount — fetched as a separate report since the
  // batch is already at the 5-reports-per-call API maximum.
  events: DimRow[];
}

const BREAKDOWN_DIMS = [
  "pagePath",
  "sessionSource",
  "country",
  "deviceCategory",
  "operatingSystem",
] as const;

// POST an Analytics Data API request with the standard quota-project →
// property's-own-project fallback used by every GA4 read in this file.
export async function gaPost<T>(token: string, url: string, body: string): Promise<T> {
  try {
    return await gfetch<T>(url, token, { method: "POST", quota: true, body });
  } catch (first: any) {
    // The fallback is for a refused quota project. A rate limit or outage would
    // only be hammered harder, and hidden behind the fallback's own error.
    if (/^(429|5\d\d) /.test(String(first?.message))) throw first;
    return await gfetch<T>(url, token, { method: "POST", quota: false, body });
  }
}

function reportRows(report: any): DimRow[] {
  return (report?.rows || [])
    .map((r: any) => ({
      label: r.dimensionValues?.[0]?.value || "(not set)",
      value: Number(r.metricValues?.[0]?.value || 0),
    }))
    .filter((d: DimRow) => d.value > 0);
}

export async function fetchTrafficBreakdown(
  token: string,
  propertyId: string,
  projectId: string,
  days: number
): Promise<TrafficBreakdown | null> {
  const base = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}`;
  // Same complete-days window as the traffic chart (ends yesterday), so the
  // breakdown totals line up with the chart above them.
  const dateRanges = [{ startDate: `${days}daysAgo`, endDate: "yesterday" }];
  const batchBody = JSON.stringify({
    requests: BREAKDOWN_DIMS.map((dim) => ({
      dateRanges,
      dimensions: [{ name: dim }],
      metrics: [{ name: "activeUsers" }],
      orderBys: [{ metric: { metricName: "activeUsers" }, desc: true }],
      limit: 8,
    })),
  });
  const eventsBody = JSON.stringify({
    dateRanges,
    dimensions: [{ name: "eventName" }],
    metrics: [{ name: "eventCount" }],
    orderBys: [{ metric: { metricName: "eventCount" }, desc: true }],
    limit: 8,
  });
  // The dimension batch and the events report fail independently — losing one
  // shouldn't blank the other.
  const [batch, events] = await Promise.all([
    gaPost<{ reports?: any[] }>(token, `${base}:batchRunReports`, batchBody).catch(
      (e) => {
        record("traffic-breakdown", projectId, e);
        return null;
      }
    ),
    gaPost<any>(token, `${base}:runReport`, eventsBody).catch((e) => {
      record("traffic-events", projectId, e);
      return null;
    }),
  ]);
  if (!batch && !events) return null;
  return {
    pages: reportRows(batch?.reports?.[0]),
    sources: reportRows(batch?.reports?.[1]),
    countries: reportRows(batch?.reports?.[2]),
    devices: reportRows(batch?.reports?.[3]),
    os: reportRows(batch?.reports?.[4]),
    events: reportRows(events),
  };
}

// Users active right now (GA4 realtime — active in the last 30 minutes).
// Returns null when the property has no realtime access / errors.
export async function fetchRealtimeUsers(
  token: string,
  propertyId: string,
  projectId: string
): Promise<number | null> {
  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runRealtimeReport`;
  const body = JSON.stringify({ metrics: [{ name: "activeUsers" }] });
  try {
    const data = await gaPost<{ rows?: any[] }>(token, url, body);
    // No dimensions → at most one row; no rows at all means zero users online.
    return Number(data.rows?.[0]?.metricValues?.[0]?.value || 0);
  } catch (e) {
    record("realtime", projectId, e);
    return null;
  }
}

// Additional per-project services, fetched lazily on the detail view so the
// overview stays fast. Each entry is null when the API is disabled / errored
// (recorded in liveErrors, demoted by the UI's quiet-diagnostics filter) and
// a { count, names } object when the read succeeds — including count 0.
export interface ServiceList {
  count: number;
  names: string[];
}
export interface ProjectServices {
  functions: ServiceList | null;
  buckets: ServiceList | null;
  hosting: ServiceList | null;
  rtdb: ServiceList | null;
}

const shortName = (n: string) => (n || "").split("/").pop() || n;

// Generic "list resources → names" reader for the estate-coverage endpoints.
async function fetchNames(
  token: string,
  api: string,
  projectId: string,
  url: string,
  pick: (data: any) => any[],
  nameOf: (item: any) => string
): Promise<ServiceList | null> {
  try {
    const items = await fetchAllPages(token, url, pick, { quota: true });
    const names = items.map(nameOf).filter(Boolean);
    return { count: names.length, names };
  } catch (e) {
    record(api, projectId, e);
    return null;
  }
}

export async function fetchProjectServices(
  token: string,
  projectId: string
): Promise<ProjectServices> {
  const [functions, buckets, hosting, rtdb] = await Promise.all([
    fetchNames(
      token,
      "functions",
      projectId,
      `https://cloudfunctions.googleapis.com/v2/projects/${projectId}/locations/-/functions?pageSize=100`,
      (d) => d.functions,
      (f) => shortName(f.name)
    ),
    fetchNames(
      token,
      "storage",
      projectId,
      `https://storage.googleapis.com/storage/v1/b?project=${projectId}&maxResults=100`,
      (d) => d.items,
      (b) => b.name
    ),
    fetchNames(
      token,
      "hosting",
      projectId,
      `https://firebasehosting.googleapis.com/v1beta1/projects/${projectId}/sites`,
      (d) => d.sites,
      (s) => s.siteId || shortName(s.name)
    ),
    fetchNames(
      token,
      "rtdb",
      projectId,
      `https://firebasedatabase.googleapis.com/v1beta/projects/${projectId}/locations/-/instances`,
      (d) => d.instances,
      (i) => shortName(i.name)
    ),
  ]);
  return { functions, buckets, hosting, rtdb };
}

export async function loadProject(token: string, p: any): Promise<LiveProject> {
  const [apps, userCount, firestore, propertyId] = await Promise.all([
    fetchApps(token, p.projectId),
    fetchUserCount(token, p.projectId),
    fetchFirestore(token, p.projectId),
    fetchAnalyticsProperty(token, p.projectId),
  ]);
  const traffic = propertyId
    ? await fetchTraffic(token, propertyId, p.projectId)
    : null;
  const failed = (api: string) =>
    liveErrors.some(
      (e) => e.api === api && e.project === p.projectId && !isExpectedError(e)
    );
  return {
    unread: {
      users: userCount === null && failed("auth"),
      documents: firestore === null && failed("firestore"),
      traffic: traffic === null && (!!propertyId || failed("analytics-link")),
    },
    id: p.projectId,
    number: p.projectNumber,
    name: p.displayName || p.projectId,
    state: p.state,
    apps,
    platforms: {
      web: apps.filter((a) => a.platform === "web").length,
      ios: apps.filter((a) => a.platform === "ios").length,
      android: apps.filter((a) => a.platform === "android").length,
    },
    userCount,
    firestore,
    traffic,
  };
}
