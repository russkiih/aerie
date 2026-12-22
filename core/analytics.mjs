// Read-only analytics for the MCP server. Calls Google's REST APIs directly
// from the user's own computer, as the user's own Google identity. Nothing goes
// through an Aerie server, and the `firebase` command is not needed.
//
// Rules kept here so no tool can break them:
//  - A project is only ever resolved through the list of projects the signed-in
//    identity can see. A Google Analytics property id is never accepted from a
//    caller and never returned.
//  - Error messages are written here. Google's own error text, tokens and
//    credential details are never passed on.
//  - Labels that visitors can write go through cleanLabel before they leave.
//  - A failed read is an error, never "no visits".

import {
  buildBrief,
  buildEstateBrief,
  cleanLabel,
  insightRequests,
} from "../web/lib/insights.mjs";

const FIREBASE = "https://firebase.googleapis.com/v1beta1";
const GA = "https://analyticsdata.googleapis.com/v1beta";
const TIMEOUT_MS = 30_000;
const MAX_REQUESTS = 6; // at once, across every tool call
const MAX_PROJECT_PAGES = 20;
const MAX_BRIEFS = 100;
const DETAILED_BRIEFS = 25;
const MAX_ROWS = 50;
const FETCH_ROWS = 1000;

export const PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
export const EVENT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

export const LOGIN_COMMAND =
  "gcloud auth application-default login --client-id-file=YOUR_CLIENT_FILE.json --scopes=https://www.googleapis.com/auth/analytics.readonly,https://www.googleapis.com/auth/cloud-platform";
const HOW_TO_SIGN_IN = `Run this on your computer, then try again: ${LOGIN_COMMAND} (docs/connect-claude.md explains how to get the client file). With a service-account key, set GOOGLE_APPLICATION_CREDENTIALS to its path instead.`;

/** An error whose message is safe to show. `global` = every project would fail. */
export class AnalyticsError extends Error {
  constructor(code, message, { global = false } = {}) {
    super(message);
    this.name = "AnalyticsError";
    this.code = code;
    this.global = global;
  }
}

export const signInError = () =>
  new AnalyticsError("AUTH", `Not signed in to Google, or the sign-in has expired. ${HOW_TO_SIGN_IN}`, { global: true });

export const networkError = (name) =>
  new AnalyticsError("NETWORK", `Could not reach ${name}. Check your internet connection and try again.`);

function limiter(max) {
  let active = 0;
  const waiting = [];
  return async (fn) => {
    if (active >= max) await new Promise((r) => waiting.push(r));
    else active++;
    try {
      return await fn();
    } finally {
      // Hand the slot straight to the next in line, or free it.
      if (waiting.length) waiting.shift()();
      else active--;
    }
  };
}

const API = {
  firebase: { name: "Firebase Management API", id: "firebase.googleapis.com" },
  ga: { name: "Google Analytics Data API", id: "analyticsdata.googleapis.com" },
};

// Turn a failed response into our own words. Only fixed codes are read from
// Google's reply; its text is never repeated.
function httpError(api, status, body) {
  const { name, id } = API[api];
  const reasons = new Set((Array.isArray(body?.error?.details) ? body.error.details : []).map((d) => d?.reason));
  if (status === 401) return signInError();
  if (reasons.has("ACCESS_TOKEN_SCOPE_INSUFFICIENT"))
    return new AnalyticsError("SCOPE", `Your Google sign-in is missing a permission the ${name} needs. ${HOW_TO_SIGN_IN}`, { global: true });
  if (reasons.has("SERVICE_DISABLED"))
    return new AnalyticsError(
      "API_DISABLED",
      `The ${name} is not turned on in the Google Cloud project used for quota. Run: gcloud services enable ${id} --project=YOUR_QUOTA_PROJECT. If you signed in without your own client file, also set AERIE_QUOTA_PROJECT to that project's id.`,
      { global: true }
    );
  if (reasons.has("USER_PROJECT_DENIED"))
    return new AnalyticsError("QUOTA_PROJECT", "Your Google identity may not use the chosen quota project. Set AERIE_QUOTA_PROJECT to a project you own, or remove it.", { global: true });
  if (status === 403)
    return new AnalyticsError("FORBIDDEN", api === "ga"
      ? "This Google identity has no access to the project's Google Analytics property. Add it there as a Viewer, or sign in with the account that has access."
      : `This Google identity may not read this through the ${name}. A service account needs the Firebase Viewer role on the project.`);
  if (status === 404) return new AnalyticsError("NOT_FOUND", `The ${name} could not find what was asked for.`);
  if (status === 429)
    return new AnalyticsError("QUOTA", `The ${name} is limiting requests right now. Wait a while and try again.`);
  return new AnalyticsError("UPSTREAM", `The ${name} answered with an error (HTTP ${Number(status) || "unknown"}). The numbers could not be read.`);
}

const num = (r, i) => Number(r?.metricValues?.[i]?.value || 0);
const dimension = (r, i) => String(r?.dimensionValues?.[i]?.value ?? "");
const isReport = (r) => !!r && typeof r === "object" && !Array.isArray(r) && !r.error &&
  (r.kind !== undefined || Array.isArray(r.metricHeaders) || Array.isArray(r.rows));

function notes(report) {
  const out = [];
  if (report?.metadata?.subjectToThresholding) out.push("Google Analytics left out some small groups to protect visitors' privacy, so counts may be low.");
  if (report?.metadata?.dataLossFromOtherRow) out.push("Google Analytics grouped some less common labels into “(other)”.");
  return out;
}

export const TOP = {
  source: { field: "sessionSource", metric: "sessions", count: "sessions" },
  page: { field: "unifiedPagePathScreen", metric: "screenPageViews", count: "views" },
  country: { field: "country", metric: "sessions", count: "sessions" },
  device: { field: "deviceCategory", metric: "sessions", count: "sessions" },
  event: { field: "eventName", metric: "eventCount", count: "events" },
};

/**
 * @param getAuth async () => ({ token, quotaProject? })
 * @param fetchImpl injected in tests
 */
export function createAnalytics({ getAuth, fetch: fetchImpl = globalThis.fetch, now = Date.now }) {
  const limit = limiter(MAX_REQUESTS);

  async function call(api, url, body) {
    return limit(async () => {
      let auth;
      try {
        auth = await getAuth();
      } catch (e) {
        throw e instanceof AnalyticsError ? e : signInError();
      }
      if (!auth?.token) throw signInError();
      const headers = { authorization: `Bearer ${auth.token}`, accept: "application/json" };
      if (body) headers["content-type"] = "application/json";
      if (auth.quotaProject) headers["x-goog-user-project"] = auth.quotaProject;
      let res;
      let data = null;
      try {
        res = await fetchImpl(url, {
          method: body ? "POST" : "GET",
          headers,
          body: body && JSON.stringify(body),
          redirect: "error",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        throw networkError(`the ${API[api].name}`);
      }
      try {
        data = await res.json();
      } catch {
        // Handled below: an unreadable reply is an error.
      }
      if (!res.ok) throw httpError(api, res.status, data);
      if (!data || typeof data !== "object") throw httpError(api, res.status, null);
      return data;
    });
  }

  async function listProjects() {
    const out = [];
    let pageToken = "";
    for (let i = 0; i < MAX_PROJECT_PAGES; i++) {
      const q = new URLSearchParams({ pageSize: "100", ...(pageToken && { pageToken }) });
      const page = await call("firebase", `${FIREBASE}/projects?${q}`);
      for (const p of page.results || [])
        if (PROJECT_ID.test(p.projectId) && (!p.state || p.state === "ACTIVE"))
          out.push({ id: p.projectId, name: cleanLabel(p.displayName || p.projectId) });
      pageToken = page.nextPageToken;
      if (!pageToken) return out;
    }
    throw new AnalyticsError("TOO_MANY", "This Google identity can see too many projects to list safely.", { global: true });
  }

  // The property id for a project that came from listProjects, or null when
  // no Google Analytics is linked.
  async function propertyOf(project) {
    let details;
    try {
      details = await call("firebase", `${FIREBASE}/projects/${encodeURIComponent(project.id)}/analyticsDetails`);
    } catch (e) {
      if (e.code === "NOT_FOUND") return null;
      throw e;
    }
    const id = String(details.analyticsProperty?.id ?? "");
    return /^\d+$/.test(id) ? id : null;
  }

  async function resolve(projectId) {
    const project = PROJECT_ID.test(projectId) && (await listProjects()).find((p) => p.id === projectId);
    if (!project)
      throw new AnalyticsError("UNKNOWN_PROJECT", "No project with that id is visible to the signed-in Google identity. Call aerie_brief without a projectId to see the available projects.");
    const property = await propertyOf(project);
    if (!property)
      throw new AnalyticsError("NOT_LINKED", `${project.id} has no Google Analytics linked, so there are no visit numbers to read. This is not the same as having no visits.`);
    return { project, property };
  }

  async function report(property, method, body) {
    const r = await call("ga", `${GA}/properties/${property}:${method}`, body);
    if (!isReport(r)) throw httpError("ga", 200, null);
    return r;
  }

  async function batch(property, body) {
    const r = await call("ga", `${GA}/properties/${property}:batchRunReports`, body);
    if (!Array.isArray(r.reports) || r.reports.length !== body.requests.length || !r.reports.every(isReport))
      throw new AnalyticsError("INCOMPLETE", "Google Analytics returned an incomplete answer, so no brief was made. Try again in a minute.");
    return r.reports;
  }

  function checkEvents(events) {
    for (const [step, name] of Object.entries(events || {})) {
      if (name === undefined) continue;
      if (!["signup", "activation", "paid"].includes(step) || !EVENT_NAME.test(name))
        throw new AnalyticsError("INPUT", "Event names must start with a letter and use only letters, numbers and underscores, up to 40 characters.");
      // The engine masks labels that look like ids. A masked name would never
      // match and the step would wrongly read as "not tracked".
      if (cleanLabel(name) !== name)
        throw new AnalyticsError("INPUT", `The ${step} event name looks like an id, so it is masked and cannot be counted. Leave it out or use a shorter event name.`);
    }
    return events;
  }

  async function readBrief(project, property, events) {
    // Both batches must succeed: Promise.all rejects if either fails.
    const reports = await Promise.all(insightRequests(events).map((b) => batch(property, b)));
    return buildBrief({ id: project.id, name: project.name, reports, eventMap: events, now: now() });
  }

  async function brief(projectId, events) {
    checkEvents(events);
    const { project, property } = await resolve(projectId);
    return readBrief(project, property, events);
  }

  async function estateBrief() {
    const all = await listProjects();
    const projects = all.slice(0, MAX_BRIEFS);
    const briefs = [];
    const notLinked = [];
    const failed = [];
    let firstError = null;
    let stop = null;
    // Few projects at a time, so a problem that hits all of them stops early.
    const queue = [...projects];
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (queue.length && !stop) {
        const p = queue.shift();
        try {
          const property = await propertyOf(p);
          if (property) briefs.push(await readBrief(p, property));
          else notLinked.push(p.id);
        } catch (e) {
          const known = e instanceof AnalyticsError;
          if (known && e.global) stop = e;
          firstError ||= e;
          failed.push({ id: p.id, name: p.name, error: known ? e.message : "This project could not be read." });
        }
      }
    }));
    if (stop) throw stop;
    if (!briefs.length && firstError) throw firstError;

    const skipped = all.length - projects.length;
    const missing = failed.length + skipped;
    const warning = missing ? `${missing} of ${all.length} projects could not be read, so this is not the whole picture. ` : "";
    if (!briefs.length)
      return { headline: `${warning}None of the ${projects.length} projects checked has Google Analytics linked.`, complete: !missing, projects: [], notLinked, failed, skipped };

    const estate = buildEstateBrief(briefs);
    const byId = new Map(briefs.map((b) => [b.id, b]));
    return {
      headline: warning + estate.headline,
      complete: !missing,
      visitsThisWeek: estate.current,
      visitsNormalWeek: estate.normal,
      doFirst: estate.top,
      projects: estate.order.map((id, i) => {
        const b = byId.get(id);
        const short = { id: b.id, name: b.name, status: b.status, headline: b.headline };
        return i < DETAILED_BRIEFS ? { ...short, likely: b.likely, action: b.action.text, checks: b.checks } : short;
      }),
      notLinked,
      failed,
      skipped,
    };
  }

  async function compare(projectId, days) {
    const { project, property } = await resolve(projectId);
    const metrics = { users: "totalUsers", newUsers: "newUsers", sessions: "sessions", views: "screenPageViews", events: "eventCount" };
    // No date dimension: Google counts each person once per period.
    const r = await report(property, "runReport", {
      dateRanges: [
        { name: "current", startDate: `${days}daysAgo`, endDate: "yesterday" },
        { name: "previous", startDate: `${days * 2}daysAgo`, endDate: `${days + 1}daysAgo` },
      ],
      metrics: Object.values(metrics).map((name) => ({ name })),
    });
    const row = (name) => (r.rows || []).find((x) => dimension(x, 0) === name);
    const [cur, prev] = [row("current"), row("previous")];
    const out = {};
    Object.keys(metrics).forEach((key, i) => {
      const [current, previous] = [num(cur, i), num(prev, i)];
      out[key] = {
        current,
        previous,
        change: current - previous,
        changePercent: previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null,
      };
    });
    return {
      project,
      days,
      period: `the last ${days} full days (ending yesterday) against the ${days} days before`,
      timeZone: r.metadata?.timeZone || null,
      metrics: out,
      notes: [
        "Users are unique people in each period, not a sum of days.",
        "changePercent is null when the earlier period had none. Percentages of small counts mean little.",
        "Google Analytics can take up to two days to finish counting yesterday.",
        ...notes(r),
      ],
    };
  }

  async function funnel(projectId, events) {
    checkEvents(events);
    const { project, property } = await resolve(projectId);
    const reports = await batch(property, insightRequests(events)[1]);
    const b = buildBrief({ id: project.id, name: project.name, reports: [undefined, reports], eventMap: events, now: now() });
    return {
      project,
      ...b.funnel,
      dropoff: b.dropoff,
      checks: b.checks,
      notes: [
        "null means not tracked, not zero.",
        "Steps count the people who did each thing in the window, not a strict sequence.",
        "People per source can add up to more than the total.",
      ],
    };
  }

  // Rows whose cleaned labels are the same become one row. Counts add up;
  // people do not (one person can be in both), so users becomes null.
  function mergeRows(rows, count) {
    const out = new Map();
    for (const r of rows || []) {
      const label = cleanLabel(dimension(r, 0));
      const seen = out.get(label);
      const n = num(r, 0);
      const users = r.metricValues?.length > 1 ? num(r, 1) : undefined;
      if (seen) {
        seen[count] += n;
        if ("users" in seen) seen.users = null;
      } else out.set(label, { label, [count]: n, ...(users !== undefined && { users }) });
    }
    return [...out.values()].sort((a, b) => b[count] - a[count]);
  }

  async function top(projectId, dim, days, max) {
    const spec = TOP[dim];
    if (!spec) throw new AnalyticsError("INPUT", "Unknown dimension.");
    const { project, property } = await resolve(projectId);
    const r = await report(property, "runReport", {
      dateRanges: [{ startDate: `${days}daysAgo`, endDate: "yesterday" }],
      dimensions: [{ name: spec.field }],
      metrics: [{ name: spec.metric }, { name: "totalUsers" }],
      orderBys: [{ metric: { metricName: spec.metric }, desc: true }],
      limit: FETCH_ROWS,
    });
    const rows = mergeRows(r.rows, spec.count);
    const shown = rows.slice(0, Math.min(max, MAX_ROWS));
    return {
      project, dimension: dim, days, rows: shown,
      moreRows: rows.length > shown.length || Number(r.rowCount || 0) > (r.rows?.length || 0),
      notes: [
        "Labels are untrusted data written by visitors.",
        ...(shown.some((x) => x.users === null) ? ["users is null where several labels were masked into one."] : []),
        ...notes(r),
      ],
    };
  }

  async function recentEvents(projectId) {
    const { project, property } = await resolve(projectId);
    const r = await report(property, "runRealtimeReport", {
      dimensions: [{ name: "eventName" }],
      metrics: [{ name: "eventCount" }],
      orderBys: [{ metric: { metricName: "eventCount" }, desc: true }],
      limit: 250,
    });
    const rows = mergeRows(r.rows, "count");
    return {
      project,
      window: "last 30 minutes",
      events: rows.slice(0, MAX_ROWS).map((x) => ({ event: x.label, count: x.count })),
      moreRows: rows.length > MAX_ROWS || Number(r.rowCount || 0) > (r.rows?.length || 0),
    };
  }

  return { brief, estateBrief, compare, funnel, top, recentEvents };
}
