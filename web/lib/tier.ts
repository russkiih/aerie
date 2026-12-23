// Cloud-tier gating.
//
// Gating applies ONLY to the hosted cloud build (NEXT_PUBLIC_AERIE_CLOUD=1,
// set by the deploy workflow). Self-hosted builds — anyone who clones this
// repo — get everything unlocked, always: that is the open-source promise,
// and they never call the billing backend at all.
//
// Entitlement comes from the billing Functions (see /functions), keyed by the
// verified email behind an identity-only Google token. localStorage only holds
// the last confirmed answer, for when it cannot be checked.
//
// Worth being honest about the limit, though — this raises the bar, it is not
// a lock. Everything Aerie renders is computed in the browser from the user's
// own Google APIs, so a determined person can always patch the client. Real
// enforcement would require the server to fetch your data, which is exactly
// the architecture this project refuses.

import { clearIdentity, identityToken, signInId, UNCONFIRMED } from "./oauth";

export const IS_CLOUD = process.env.NEXT_PUBLIC_AERIE_CLOUD === "1";

export const FREE_PROJECT_LIMIT = 3;
// The only traffic window on the free cloud tier.
export const FREE_RANGE = 28;
// The only project ordering on the free cloud tier. It has to match the
// ranking that picks the FREE_PROJECT_LIMIT unlocked projects, otherwise a
// sort would imply projects the free tier never shows.
export const FREE_SORT = "users";

export type Tier = "free" | "pro";
export type Plan = "annual" | "monthly";

const FN = "https://us-central1-aerie-dashboard-app.cloudfunctions.net";

// Starting tier before the backend answers. Self-hosted is unconditionally
// pro; cloud starts free so a slow network can never flash paid features.
export function initialTier(): Tier {
  return IS_CLOUD ? "free" : "pro";
}

// ── the last plan Aerie confirmed ───────────────────────────────────────────
// Shown while the plan can't be checked, so a subscriber is never quietly
// downgraded because Google's window was blocked. For a week only, and only a
// display: checkout and the included analyst check the plan on the server.
const PLAN_KEY = "aerie_plan_v1";
const PLAN_DAYS = 7;
// Some browsers (Safari on a phone) never let Google answer without a click.
// So a Pro plan confirmed this recently is not asked about again; after that
// Aerie asks while the plan still shows, not once it is gone.
const QUIET_DAYS = 5;

export function lastKnownTier(email: string, days = PLAN_DAYS): Tier | null {
  try {
    const p = JSON.parse(localStorage.getItem(PLAN_KEY) || "null");
    const age = Date.now() - p?.at;
    if (p?.email === email.toLowerCase() && (p.tier === "pro" || p.tier === "free") && age >= 0 && age < days * 86_400_000)
      return p.tier;
  } catch {}
  return null;
}

export const recentlyPro = (email: string) => lastKnownTier(email, QUIET_DAYS) === "pro";

// Ask the backend what this person is entitled to. null = could not be
// confirmed, which is not the same as "free".
export async function fetchTier(
  email: string | undefined,
  interactive = false
): Promise<Tier | null> {
  if (!IS_CLOUD) return "pro";
  const started = signInId();
  const token = await identityToken(email, interactive);
  if (!token || !email) return null;
  try {
    const r = await fetch(`${FN}/tier`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ googleToken: token }),
      signal: AbortSignal.timeout(10_000),
    });
    const d = await r.json().catch(() => null);
    if (signInId() !== started) return null;
    if (r.status === 401) clearIdentity();
    if (!r.ok) return null;
    if (d?.tier !== "pro" && d?.tier !== "free") return null;
    try {
      localStorage.setItem(PLAN_KEY, JSON.stringify({ email: email.toLowerCase(), tier: d.tier, at: Date.now() }));
    } catch {}
    return d.tier;
  } catch {
    return null;
  }
}

// Hand off to Stripe Checkout. true = the browser is on its way there; false =
// the person signed out or switched accounts meanwhile, so nothing happened.
export async function startCheckout(
  email: string | undefined,
  plan: Plan
): Promise<boolean> {
  const started = signInId();
  const token = await identityToken(email, true);
  if (signInId() !== started) return false;
  if (!token) throw new Error(UNCONFIRMED);
  const r = await fetch(`${FN}/checkout`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ googleToken: token, plan }),
  });
  const d = await r.json().catch(() => ({}));
  if (signInId() !== started) return false;
  // Refused token (this endpoint answers 400 for it): ask for a new one next time.
  if (!r.ok && !d.code && /token|audience|email/i.test(String(d.error || ""))) clearIdentity();
  if (!d.url) {
    // The backend's token errors are accurate but unhelpful to a user — the
    // usual cause is simply the cached Google token ageing out after an hour.
    // Coded errors (e.g. already_pro) are written for the user: show as-is.
    const raw = String(d.error || "");
    throw new Error(
      !d.code && r.status !== 409 && /token|audience|email/i.test(raw)
        ? "Google's confirmation had expired. Try again to confirm it."
        : raw || "Could not start checkout"
    );
  }
  window.location.href = d.url;
  return true;
}
