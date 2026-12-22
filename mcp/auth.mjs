// Google sign-in for the analytics tools: Application Default Credentials,
// read from this computer. The token goes only into requests to Google.

import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { GoogleAuth } from "google-auth-library";
import { AnalyticsError, networkError, signInError } from "../core/analytics.mjs";

// Asked for when a service account is used. A gcloud sign-in keeps the scopes
// it was given at login.
export const SCOPES = [
  "https://www.googleapis.com/auth/analytics.readonly",
  "https://www.googleapis.com/auth/firebase.readonly",
];

/** The credentials file google-auth-library will read. */
export function credentialsPath(env = process.env) {
  const own = env.GOOGLE_APPLICATION_CREDENTIALS || env.google_application_credentials;
  if (own) return own;
  const dir = env.CLOUDSDK_CONFIG ||
    (process.platform === "win32" ? join(env.APPDATA || "", "gcloud") : join(env.HOME || homedir(), ".config", "gcloud"));
  return join(dir, "application_default_credentials.json");
}

// Changes whenever someone signs in again, switches account or swaps the key.
function fingerprint(path) {
  try {
    const s = statSync(path);
    return [path, s.mtimeMs, s.ctimeMs, s.size, s.ino].join("|");
  } catch {
    return `${path}|missing`;
  }
}

// Say what really failed: Google refusing the sign-in is not the same as
// Google being down or this computer being offline.
function tokenError(e) {
  const status = Number(e?.response?.status || e?.status) || 0;
  if (status >= 500 || status === 429)
    return new AnalyticsError("UPSTREAM", "Google's sign-in service is not answering properly right now. Your sign-in may be fine; try again in a minute.", { global: true });
  if (status) return signInError();
  const code = String(e?.cause?.code || e?.code || "");
  if (e?.config || /^(ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|EPIPE|ENETUNREACH|EHOSTUNREACH|UND_ERR_)/.test(code))
    return networkError("Google sign-in");
  return signInError();
}

const loadClient = () => new GoogleAuth({ scopes: SCOPES }).getClient();

/**
 * Returns getAuth(): the current token, plus an `identity` that changes with the
 * credentials file. getAuth.reset() drops the client, so the next call starts
 * from the file again.
 */
export function createGoogleAuth({ env = process.env, load = loadClient } = {}) {
  const path = credentialsPath(env);
  let cached = null; // { identity, client: Promise }

  async function getAuth() {
    const identity = fingerprint(path);
    if (cached?.identity !== identity) cached = { identity, client: Promise.resolve().then(load) };
    const mine = cached;
    try {
      const client = await mine.client;
      // The file changed while it was being read: start again from the new one.
      if (fingerprint(path) !== identity) return getAuth();
      const { token } = await client.getAccessToken();
      return { token, identity, quotaProject: env.AERIE_QUOTA_PROJECT || client.quotaProjectId || null };
    } catch (e) {
      // The library's message can hold file paths and server replies.
      if (cached === mine) cached = null;
      throw e instanceof AnalyticsError ? e : tokenError(e);
    }
  }
  getAuth.reset = () => {
    cached = null;
  };
  return getAuth;
}
