// Google Identity Services (GIS) token flow — pure browser, no server.
// The user clicks "Connect", Google shows consent, and we get a short-lived
// access token. We cache it (with expiry) so a page reload within the token's
// lifetime does NOT prompt again — no logging in every time.

import { GOOGLE_CLIENT_ID, OAUTH_SCOPES } from "./firebaseConfig";

declare global {
  interface Window {
    google?: any;
  }
}

const KEY = "aerie_token_v3"; // bump when scopes change → forces fresh consent

// Identity-only token cache, kept separate from the full cloud-platform token
// above. See identityToken() below. v1 tokens could carry the full permissions,
// so they are dropped, never reused.
const IDENTITY_KEY = "aerie_id_token_v2";
const OLD_IDENTITY_KEY = "aerie_id_token_v1";

let scriptPromise: Promise<void> | null = null;

function loadGis(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => {
      // Let the next click try again instead of failing until a reload.
      scriptPromise = null;
      s.remove();
      reject(new Error("Failed to load Google sign-in"));
    };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

export function isConfigured() {
  return Boolean(GOOGLE_CLIENT_ID);
}

function store(token: string, expiresInSec: number, key: string = KEY) {
  try {
    localStorage.setItem(
      key,
      JSON.stringify({ token, exp: Date.now() + (expiresInSec - 90) * 1000 })
    );
  } catch {}
}

// Returns a still-valid cached token, or null.
export function getStoredToken(key: string = KEY): string | null {
  try {
    const r = JSON.parse(localStorage.getItem(key) || "null");
    if (r && r.token && r.exp > Date.now()) return r.token;
  } catch {}
  return null;
}

// Goes up at every sign-out and every new sign-in. Whatever was asked before
// that is for someone else by now: its answer is dropped, not used or saved.
let session = 0;
export const signInId = () => session;

export function clearToken(revokeToken?: string) {
  session++;
  try {
    localStorage.removeItem(KEY);
    localStorage.removeItem(IDENTITY_KEY);
    localStorage.removeItem(OLD_IDENTITY_KEY);
  } catch {}
  // Revoke so the next sign-in shows the account chooser (switch accounts).
  if (revokeToken && window.google?.accounts?.oauth2?.revoke) {
    try {
      window.google.accounts.oauth2.revoke(revokeToken, () => {});
    } catch {}
  }
}

export interface UserInfo {
  email?: string;
  name?: string;
  picture?: string;
}

export async function getUserInfo(token: string): Promise<UserInfo | null> {
  try {
    const res = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as UserInfo;
  } catch {
    return null;
  }
}

// Whose token the cached one is, kept with it: after a reload Aerie then knows
// who is signed in even when Google's user-info call fails.
export async function getSignedInUser(token: string): Promise<UserInfo | null> {
  const u = (await getUserInfo(token)) || (await getUserInfo(token));
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "null");
    if (saved?.token === token) {
      if (!u?.email) return saved.email ? { email: saved.email } : null;
      localStorage.setItem(KEY, JSON.stringify({ ...saved, email: u.email }));
    }
  } catch {}
  return u?.email ? u : null;
}

// interactive=false attempts a silent grant (no popup) when the user already
// consented this session; falls back to the consent popup otherwise.
export async function requestToken(interactive = true): Promise<string> {
  if (!GOOGLE_CLIENT_ID) {
    throw new Error("OAuth Client ID not configured yet.");
  }
  const cached = getStoredToken();
  if (cached) return cached;

  const started = session;
  await loadGis();
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: OAUTH_SCOPES,
      prompt: interactive ? "" : "none",
      callback: (resp: any) => {
        if (session !== started) {
          reject(new Error("Signed out"));
        } else if (resp?.access_token) {
          session++;
          store(resp.access_token, Number(resp.expires_in) || 3600);
          resolve(resp.access_token);
        } else {
          reject(new Error(resp?.error || "Authorization failed"));
        }
      },
      error_callback: (err: any) =>
        reject(new Error(err?.message || "Authorization cancelled")),
    });
    client.requestAccessToken();
  });
}

// ── identity-only token ─────────────────────────────────────────────────────
// Aerie's backend only ever needs to know WHO is asking (see verifiedEmail()
// in functions/index.js), so it gets a separate token that can do nothing but
// say that. The full token never goes there, not even when this one can't be
// had: identityToken() then returns null and the caller says so.
//
// `include_granted_scopes: false` is what makes the token narrow. Google's
// default is true, which quietly adds every permission granted before, so the
// answer's scopes are checked too, and Google is asked whose token it is: a
// browser with two accounts can answer for the wrong one.
const IDENTITY_SCOPES = new Set([
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
]);

export function isIdentityOnly(scope: unknown): boolean {
  const scopes = String(scope || "").split(/\s+/).filter(Boolean);
  return scopes.length > 0 && scopes.every((s) => IDENTITY_SCOPES.has(s));
}

const sameEmail = (a?: string, b?: string) =>
  Boolean(a && b) && a!.toLowerCase() === b!.toLowerCase();

export const UNCONFIRMED =
  "Google didn't confirm who you are. Allow its window if your browser blocked it, choose the same account, and try again.";

// Google's window can stay open while someone reads it. Without a click the
// answer comes at once or not at all (an ad blocker, a blocked popup), and a
// promise that never settles would leave the plan unknown without saying so.
const SILENT_WAIT_MS = 8_000;
const CLICK_WAIT_MS = 120_000;

// interactive = the user just clicked something, so Google may open a window.
// null when there is no such token for this person right now. Never throws.
export async function identityToken(
  email: string | undefined,
  interactive = false
): Promise<string | null> {
  if (!GOOGLE_CLIENT_ID || !email) return null;
  try {
    localStorage.removeItem(OLD_IDENTITY_KEY);
    const saved = JSON.parse(localStorage.getItem(IDENTITY_KEY) || "null");
    if (saved?.token && saved.exp > Date.now() && sameEmail(saved.email, email))
      return saved.token;
  } catch {}
  const started = session;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), interactive ? CLICK_WAIT_MS : SILENT_WAIT_MS);
  });
  try {
    const token = await Promise.race([mintIdentityToken(email, interactive), deadline]);
    return session === started ? token : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// The backend refused it (revoked, expired early): ask for a new one next time.
export function clearIdentity() {
  try {
    localStorage.removeItem(IDENTITY_KEY);
  } catch {}
}

async function mintIdentityToken(email: string, interactive: boolean): Promise<string | null> {
  const started = session;
  await loadGis();
  if (!window.google?.accounts?.oauth2) return null;
  const resp: any = await new Promise((resolve) => {
    window.google.accounts.oauth2
      .initTokenClient({
        client_id: GOOGLE_CLIENT_ID,
        scope: "openid email profile",
        include_granted_scopes: false,
        login_hint: email,
        prompt: interactive ? "" : "none",
        callback: resolve,
        error_callback: () => resolve(null),
      })
      .requestAccessToken();
  });
  if (!resp?.access_token || !isIdentityOnly(resp.scope)) return null;
  const owner = await getUserInfo(resp.access_token);
  if (!sameEmail(owner?.email, email) || session !== started) return null;
  try {
    localStorage.setItem(
      IDENTITY_KEY,
      JSON.stringify({
        token: resp.access_token,
        email,
        exp: Date.now() + ((Number(resp.expires_in) || 3600) - 90) * 1000,
      })
    );
  } catch {}
  return resp.access_token;
}
