// Google sign-in for the analytics tools: Application Default Credentials,
// read from this computer. The token goes only into requests to Google.

import { GoogleAuth } from "google-auth-library";
import { networkError, signInError } from "../core/analytics.mjs";

// Asked for when a service account is used. A gcloud sign-in keeps the scopes
// it was given at login.
export const SCOPES = [
  "https://www.googleapis.com/auth/analytics.readonly",
  "https://www.googleapis.com/auth/firebase.readonly",
];

export function createGoogleAuth(env = process.env) {
  let client = null;
  return async () => {
    try {
      client ||= await new GoogleAuth({ scopes: SCOPES }).getClient();
      const { token } = await client.getAccessToken();
      return { token, quotaProject: env.AERIE_QUOTA_PROJECT || client.quotaProjectId || null };
    } catch (e) {
      // The library's message can hold file paths and server replies.
      client = null; // so signing in again works without a restart
      const code = String(e?.cause?.code || e?.code || "");
      if (/^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|UND_ERR_)/.test(code)) throw networkError("Google sign-in");
      throw signInError();
    }
  };
}
