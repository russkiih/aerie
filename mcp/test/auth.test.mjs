// The real google-auth-library with made-up credentials and an injected network.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GoogleAuth } from "google-auth-library";
import { createAnalytics } from "../../core/analytics.mjs";
import { createGoogleAuth, credentialsPath } from "../auth.mjs";

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function setup(t, answer = (user) => json({ access_token: `token-${user}`, expires_in: 3600 })) {
  const dir = mkdtempSync(join(tmpdir(), "aerie-auth-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "adc.json");
  const signIn = (user) => writeFileSync(file, JSON.stringify({ type: "authorized_user", client_id: "c", client_secret: "s", refresh_token: user }));
  let loads = 0;
  const load = async () => {
    loads++;
    const client = await new GoogleAuth({ keyFile: file }).getClient();
    client.transporter.defaults = {
      ...client.transporter.defaults,
      retry: false,
      fetchImplementation: async (_, init) => answer(new URLSearchParams(String(init.body)).get("refresh_token")),
    };
    return client;
  };
  const getAuth = createGoogleAuth({ env: { GOOGLE_APPLICATION_CREDENTIALS: file }, load });
  return { getAuth, signIn, loads: () => loads };
}

test("signing in as someone else takes effect at once, project list included", async (t) => {
  const { getAuth, signIn, loads } = setup(t);
  const analytics = createAnalytics({
    getAuth,
    fetch: async (url, init) => {
      const user = init.headers.authorization.replace("Bearer token-", "");
      if (url.includes("analyticsDetails")) return json({ analyticsProperty: { id: "1" } });
      if (url.includes("analyticsdata")) return json({ kind: "analyticsData#runRealtimeReport", rows: [] });
      return json({ results: [{ projectId: `${user}-project` }] });
    },
  });
  signIn("anna");
  assert.equal((await analytics.recentEvents("anna-project")).project.id, "anna-project");
  await analytics.recentEvents("anna-project");
  assert.equal(loads(), 1, "the client is reused while the file is unchanged");
  signIn("boris"); // no restart
  await assert.rejects(analytics.recentEvents("anna-project"), { code: "UNKNOWN_PROJECT" });
  assert.equal((await analytics.recentEvents("boris-project")).project.id, "boris-project");
  getAuth.reset();
  await getAuth();
  assert.equal(loads(), 3);
});

test("a token endpoint failure is not reported as being signed out", async (t) => {
  const cases = [
    [() => json({ error: "invalid_grant", error_description: "SECRET" }, 400), "AUTH"],
    [() => json({ error: "SECRET" }, 503), "UPSTREAM"],
    [() => { throw Object.assign(new TypeError("SECRET"), { code: "ENOTFOUND" }); }, "NETWORK"],
    [() => { throw new TypeError("SECRET"); }, "NETWORK"],
  ];
  for (const [answer, code] of cases) {
    const { getAuth, signIn } = setup(t, answer);
    signIn("anna");
    await assert.rejects(getAuth(), (e) => {
      assert.equal(e.code, code);
      assert.equal(/Not signed in/.test(e.message), code === "AUTH");
      assert.doesNotMatch(`${e.message}${e.stack}`, /SECRET/);
      return true;
    });
  }
});

test("a missing file means signed out, and signing in fixes it", async (t) => {
  const { getAuth, signIn } = setup(t);
  await assert.rejects(getAuth(), { code: "AUTH" });
  signIn("anna");
  assert.equal((await getAuth()).token, "token-anna");
});

test("the default credentials path follows gcloud's settings", () => {
  assert.equal(credentialsPath({ CLOUDSDK_CONFIG: "/x" }), join("/x", "application_default_credentials.json"));
});
