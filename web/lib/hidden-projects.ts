// Projects the user chose to hide from the dashboard.
//
// The project list comes from the Google account (every Firebase project it
// can see), so "remove" can only ever mean "hide here" — nothing is touched in
// Firebase. Like the user-delta baselines, this lives in localStorage only:
// per browser, never on our servers. Keyed per signed-in Google email so two
// accounts on one browser keep separate lists.

const PREFIX = "aerie_hidden_projects_v1:";

export function hiddenKey(email: string): string {
  return PREFIX + email.trim().toLowerCase();
}

/** Stored hidden ids for this account; [] for no email, bad JSON or no storage. */
export function readHidden(email: string | null | undefined): string[] {
  if (!email) return [];
  try {
    const raw = JSON.parse(localStorage.getItem(hiddenKey(email)) || "[]");
    if (!Array.isArray(raw)) return [];
    return Array.from(
      new Set(raw.filter((x): x is string => typeof x === "string" && x !== ""))
    );
  } catch {
    return [];
  }
}

function writeHidden(email: string, ids: string[]) {
  try {
    if (ids.length === 0) localStorage.removeItem(hiddenKey(email));
    else localStorage.setItem(hiddenKey(email), JSON.stringify(ids));
  } catch {}
}

/** Hide (hide=true) or show one project; returns the new list. */
export function setProjectHidden(
  email: string | null | undefined,
  id: string,
  hide: boolean
): string[] {
  if (!email) return [];
  const cur = readHidden(email).filter((x) => x !== id);
  const next = hide ? [...cur, id] : cur;
  writeHidden(email, next);
  return next;
}

/** Show every hidden project for this account; returns []. */
export function showAllHidden(email: string | null | undefined): string[] {
  if (email) writeHidden(email, []);
  return [];
}

/**
 * Split projects into [shown, hidden]. A stored id that matches no loaded
 * project is simply ignored (it is kept in storage: access may come back).
 */
export function splitHidden<T extends { id: string }>(
  projects: T[],
  hiddenIds: string[]
): [T[], T[]] {
  if (hiddenIds.length === 0) return [projects, []];
  const set = new Set(hiddenIds);
  const shown: T[] = [];
  const hidden: T[] = [];
  for (const p of projects) (set.has(p.id) ? hidden : shown).push(p);
  return [shown, hidden];
}
