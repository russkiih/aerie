// Shared Firebase reader used by the snapshot builder, the CLI and the MCP
// server. Authenticates via the Firebase CLI (FIREBASE_TOKEN or
// GOOGLE_APPLICATION_CREDENTIALS). Read-only — never mutates the account.

import { execFileSync } from "node:child_process";
import { SafeError } from "./errors.mjs";

// The CLI's own error text can hold the account's email, so it is neither passed
// on nor printed (stderr is captured, not inherited).
function fb(args) {
  let out;
  try {
    out = execFileSync("firebase", [...args, "--json"], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    throw new SafeError(
      e.code === "ENOENT"
        ? "This needs the Firebase CLI. Install it with `npm install -g firebase-tools`, then run `firebase login`."
        : "The Firebase CLI could not read this. Run `firebase projects:list` in a terminal to see why; you may need `firebase login --reauth`."
    );
  }
  try {
    const start = out.indexOf("{");
    if (start < 0) throw new Error("no JSON in firebase output");
    const answer = JSON.parse(out.slice(start));
    if (answer.status === "error") throw new Error("firebase reported an error");
    return answer;
  } catch {
    throw new SafeError("The Firebase CLI gave an answer Aerie could not read. Update it with `npm install -g firebase-tools`.");
  }
}

const platformOf = (p) =>
  ({ WEB: "web", IOS: "ios", ANDROID: "android" }[p] || String(p).toLowerCase());

export function listProjects({ includeSelf = false } = {}) {
  const res = fb(["projects:list"]);
  return (res.result || []).filter(
    (p) =>
      p.state === "ACTIVE" &&
      (includeSelf || p.projectId !== "aerie-dashboard-app")
  );
}

// `strict` reports a failed read instead of answering "no apps".
export function listApps(projectId, { strict = false } = {}) {
  try {
    const res = fb(["apps:list", "--project", projectId]);
    return (Array.isArray(res.result) ? res.result : []).map((a) => ({
      id: a.appId,
      name: a.displayName || a.appId,
      platform: platformOf(a.platform),
      namespace: a.namespace || null,
      state: a.state || "ACTIVE",
    }));
  } catch (e) {
    if (strict) throw e;
    return [];
  }
}

// `onFail` hears about a read that failed, so its empty answer is not taken
// for "there is none".
export function firestoreStatus(projectId, onFail) {
  try {
    const res = fb(["firestore:databases:list", "--project", projectId]);
    const dbs = res.result?.databases || res.result || [];
    if (!Array.isArray(dbs) || dbs.length === 0) return { configured: false };
    const primary =
      dbs.find((d) => (d.name || "").endsWith("/(default)")) || dbs[0];
    return {
      configured: true,
      count: dbs.length,
      mode: primary.type || null,
      edition: primary.databaseEdition || primary.edition || null,
    };
  } catch {
    onFail?.("firestore");
    return { configured: false };
  }
}

export function hostingSites(projectId, onFail) {
  try {
    const res = fb(["hosting:sites:list", "--project", projectId]);
    return (res.result?.sites || []).map((s) => ({
      url: s.defaultUrl || null,
      type: s.type || null,
    }));
  } catch {
    onFail?.("hostingSites");
    return [];
  }
}

// `webApps` is the project's web apps (from listApps). Each one is asked by
// app id: `apps:sdkconfig WEB` WITHOUT an app id fails non-interactively when
// a project has more than one web app, which reported every multi-web-app
// project as "GA4 not wired". The first app that has a measurementId wins.
// (A boolean is still accepted for backward compatibility: true → ask
// without an app id, as before.)
export function analyticsWired(projectId, webApps, onFail) {
  const ids = Array.isArray(webApps)
    ? webApps.map((a) => a.id).filter(Boolean)
    : webApps
    ? [null]
    : [];
  let failed = false;
  for (const appId of ids) {
    try {
      const args = ["apps:sdkconfig", "WEB"];
      if (appId) args.push(appId);
      const res = fb([...args, "--project", projectId]);
      const r = res.result || res;
      const cfg =
        r.sdkConfig || (r.fileContents ? JSON.parse(r.fileContents) : r) || {};
      const mid = cfg.measurementId || null;
      if (mid) return { wired: true, measurementId: mid };
    } catch {
      failed = true; // try the next web app
    }
  }
  if (failed) onFail?.("analytics");
  return { wired: false, measurementId: null };
}

export function enrichProject(p) {
  const unread = new Set();
  const onFail = (part) => unread.add(part);
  let apps = [];
  try {
    apps = listApps(p.projectId, { strict: true });
  } catch {
    onFail("apps");
    onFail("analytics");
  }
  const res = p.resources || {};
  const webApps = apps.filter((a) => a.platform === "web");
  return {
    id: p.projectId,
    number: p.projectNumber,
    name: p.displayName || p.projectId,
    state: p.state,
    hostingSite: res.hostingSite || null,
    storageBucket: res.storageBucket || null,
    databaseUrl: res.realtimeDatabaseInstance
      ? `${res.realtimeDatabaseInstance}.firebaseio.com`
      : null,
    locationId: res.locationId || null,
    firestore: firestoreStatus(p.projectId, onFail),
    hostingSites: hostingSites(p.projectId, onFail),
    analytics: analyticsWired(p.projectId, webApps, onFail),
    apps,
    platforms: {
      web: apps.filter((a) => a.platform === "web").length,
      ios: apps.filter((a) => a.platform === "ios").length,
      android: apps.filter((a) => a.platform === "android").length,
    },
    // Parts that could not be read. Their values above are unknown, not none.
    ...(unread.size && { unread: [...unread] }),
  };
}

export function collectSnapshot({ onProgress, generatedAt } = {}) {
  const projects = listProjects();
  const enriched = [];
  for (const p of projects) {
    const e = enrichProject(p);
    enriched.push(e);
    onProgress?.(e);
  }

  const totalApps = enriched.reduce((s, p) => s + p.apps.length, 0);
  const platformTotals = enriched.reduce(
    (acc, p) => {
      acc.web += p.platforms.web;
      acc.ios += p.platforms.ios;
      acc.android += p.platforms.android;
      return acc;
    },
    { web: 0, ios: 0, android: 0 }
  );

  return {
    generatedAt: generatedAt || new Date().toISOString(),
    account: {
      projectCount: enriched.length,
      appCount: totalApps,
      activeProjects: enriched.filter((p) => p.state === "ACTIVE").length,
      withApps: enriched.filter((p) => p.apps.length > 0).length,
      withoutApps: enriched.filter((p) => p.apps.length === 0).length,
      firestoreEnabled: enriched.filter((p) => p.firestore?.configured).length,
      analyticsWired: enriched.filter((p) => p.analytics?.wired).length,
      liveSites: enriched.reduce(
        (s, p) => s + (p.hostingSites?.length || 0),
        0
      ),
      platformTotals,
      // Projects with a part that could not be read: the totals are minimums.
      partlyUnread: enriched.filter((p) => p.unread).length,
    },
    projects: enriched.sort((a, b) => b.apps.length - a.apps.length),
  };
}
