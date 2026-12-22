// A project's own GA4 event names for the funnel steps, typed by the user.
//
// Like the hidden-projects list, this lives in localStorage only, per signed-in
// Google email. One object per account: project id -> { signup?, activation?,
// paid? }. A missing step means "use the default names".
import { funnelEvents, type EventMap } from "./insights.mjs";

const PREFIX = "aerie_event_names_v1:";
export const EVENT_STEPS = ["signup", "activation", "paid"] as const;

export function eventNamesKey(email: string): string {
  return PREFIX + email.trim().toLowerCase();
}

/** Whether the engine would accept this as an event name. */
export function isEventName(name: string): boolean {
  return funnelEvents({ signup: name }).signup[0] === name;
}

/** A real calendar day, YYYY-MM-DD. */
export function isDay(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

// Keep only known steps with usable names, in a fixed order, so the same map
// always serializes the same way (it is part of the brief cache key).
function clean(raw: unknown): EventMap {
  const out: EventMap = {};
  if (!raw || typeof raw !== "object") return out;
  for (const step of EVENT_STEPS) {
    const v = (raw as Record<string, unknown>)[step];
    if (typeof v === "string" && isEventName(v.trim())) out[step] = v.trim();
  }
  const from = (raw as Record<string, unknown>).correctFrom as Record<string, unknown> | undefined;
  for (const step of EVENT_STEPS) {
    const v = from?.[step];
    if (typeof v === "string" && isDay(v)) out.correctFrom = { ...out.correctFrom, [step]: v };
  }
  return out;
}

function readAll(email: string): Map<string, unknown> {
  try {
    const raw = JSON.parse(localStorage.getItem(eventNamesKey(email)) || "{}");
    return new Map(raw && typeof raw === "object" ? Object.entries(raw) : []);
  } catch {
    return new Map();
  }
}

/** Saved names for one project; {} for no email, bad JSON or no storage. */
export function readEventNames(
  email: string | null | undefined,
  projectId: string
): EventMap {
  return email ? clean(readAll(email).get(projectId)) : {};
}

/** Save one project's names (all blank = back to defaults). False if not saved. */
export function saveEventNames(
  email: string | null | undefined,
  projectId: string,
  names: EventMap
): boolean {
  if (!email) return false;
  const all = readAll(email);
  const next = clean(names);
  if (Object.keys(next).length) all.set(projectId, next);
  else all.delete(projectId);
  try {
    if (all.size)
      localStorage.setItem(eventNamesKey(email), JSON.stringify(Object.fromEntries(all)));
    else localStorage.removeItem(eventNamesKey(email));
  } catch {
    return false;
  }
  version++;
  listeners.forEach((fn) => fn());
  return true;
}

// Lets every open view (dashboard card and project window) re-read on save.
let version = 0;
const listeners = new Set<() => void>();
export const eventNamesVersion = () => version;
export function onEventNames(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
