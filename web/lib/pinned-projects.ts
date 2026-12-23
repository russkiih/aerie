// Projects the user keeps at the top of "What happened and what to do".
//
// Like the hidden list, this lives in localStorage only, per signed-in Google
// email. It changes the order on screen and nothing else: not the advice, not
// which projects a plan shows.

const PREFIX = "aerie_pinned_projects_v1:";

export function pinnedKey(email: string): string {
  return PREFIX + email.trim().toLowerCase();
}

/** Pinned ids for this account; [] for no email, bad JSON or no storage. */
export function readPinned(email: string | null | undefined): string[] {
  if (!email) return [];
  try {
    const raw = JSON.parse(localStorage.getItem(pinnedKey(email)) || "[]");
    return Array.isArray(raw)
      ? Array.from(new Set(raw.filter((x): x is string => typeof x === "string" && x !== "")))
      : [];
  } catch {
    return [];
  }
}

/** False if it could not be saved (storage blocked or full). */
export function savePinned(email: string, ids: string[]): boolean {
  try {
    if (ids.length) localStorage.setItem(pinnedKey(email), JSON.stringify(ids));
    else localStorage.removeItem(pinnedKey(email));
    return true;
  } catch {
    return false;
  }
}

/** Pinned first; within each group the order stays as it was. */
export function pinnedFirst<T extends { id: string }>(rows: T[], ids: string[]): T[] {
  const top = new Set(ids);
  return [...rows.filter((r) => top.has(r.id)), ...rows.filter((r) => !top.has(r.id))];
}
