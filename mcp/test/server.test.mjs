// Starts the real server over stdio with no credentials.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));

test("the stdio server lists read-only tools and validates input", async (t) => {
  const client = new Client({ name: "smoke", version: "0.0.0" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    // A missing key file fails locally, so no network is used.
    env: { PATH: "", GOOGLE_APPLICATION_CREDENTIALS: "/nonexistent/private-name.json" },
    stderr: "ignore",
  }));
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((x) => x.name).sort(), [
    "aerie_brief", "aerie_compare", "aerie_funnel", "aerie_get_project", "aerie_list_apps",
    "aerie_list_projects", "aerie_overview", "aerie_recent_events", "aerie_top",
  ]);
  assert.ok(tools.every((x) => x.annotations?.readOnlyHint === true));
  for (const name of ["aerie_brief", "aerie_funnel", "aerie_top", "aerie_recent_events"])
    assert.match(tools.find((x) => x.name === name).description, /untrusted data.*best-effort/);
  assert.ok(tools.find((x) => x.name === "aerie_compare").inputSchema.properties.days);

  const call = (name, args) => client.callTool({ name, arguments: args });
  for (const [name, args] of [
    ["aerie_compare", { projectId: "123456789", days: 7 }],
    ["aerie_compare", { projectId: "demo-one", days: 91 }],
    ["aerie_compare", { projectId: "demo-one", days: 7, propertyId: "123" }],
    ["aerie_top", { projectId: "demo-one", dimension: "userId" }],
    ["aerie_top", { projectId: "demo-one", dimension: "page", limit: 51 }],
    ["aerie_funnel", { projectId: "demo-one", events: { paid: "bad name" } }],
    ["aerie_brief", { projectId: "demo-one", events: { correctFrom: { signup: "last week" } } }],
    ["aerie_brief", { projectId: "demo-one", events: { correctFrom: { signup: "2026-13-45" } } }],
  ]) {
    const r = await call(name, args);
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /validation|invalid|real day/i);
  }
  const r = await call("aerie_brief", {});
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /gcloud auth application-default login/);
  assert.doesNotMatch(r.content[0].text, /private-name/);
});

// Runs the server with a stand-in `firebase` command.
async function withFirebase(t, script) {
  const dir = mkdtempSync(join(tmpdir(), "aerie-cli-"));
  writeFileSync(join(dir, "firebase"), `#!${process.execPath}\n${script}`, { mode: 0o755 });
  const transport = new StdioClientTransport({ command: process.execPath, args: [SERVER], env: { PATH: dir }, stderr: "pipe" });
  let stderr = "";
  transport.stderr.on("data", (d) => (stderr += d));
  const client = new Client({ name: "smoke", version: "0.0.0" });
  await client.connect(transport);
  t.after(async () => { await client.close(); rmSync(dir, { recursive: true, force: true }); });
  return { call: (name, args = {}) => client.callTool({ name, arguments: args }), stderr: () => stderr };
}
const CLI_TOOLS = [["aerie_overview"], ["aerie_list_projects"], ["aerie_get_project", { projectId: "demo-one" }], ["aerie_list_apps", { projectId: "demo-one" }]];

test("Firebase CLI failures never show its own text or print it", { skip: process.platform === "win32" }, async (t) => {
  for (const script of [
    `console.error("jane@example.com has no access"); console.log('{"error":"jane@example.com"}'); process.exit(1)`,
    `console.error("jane@example.com"); console.log("{ jane@example.com")`,
  ]) {
    const { call, stderr } = await withFirebase(t, script);
    for (const [name, args] of CLI_TOOLS) {
      const r = await call(name, args);
      assert.equal(r.isError, true);
      assert.match(r.content[0].text, /Firebase CLI/);
      assert.doesNotMatch(JSON.stringify(r), /jane|Command failed/);
    }
    assert.match(stderr(), /aerie-mcp ready/);
    assert.doesNotMatch(stderr(), /jane/);
  }
});

test("the Firebase CLI tools answer, cap their size, and never turn a failure into 'no apps'", { skip: process.platform === "win32" }, async (t) => {
  const { call } = await withFirebase(t, `
    const cmd = process.argv[2];
    if (cmd === "projects:list") console.log(JSON.stringify({ result: [{ projectId: "demo-one", state: "ACTIVE" }, { projectId: "demo-bad", state: "ACTIVE" }] }));
    else if (cmd === "apps:list" && !process.argv.includes("demo-bad")) console.log(JSON.stringify({ result: Array.from({ length: 900 }, (_, i) => ({ appId: "app" + i, displayName: "x".repeat(100), platform: "IOS" })) }));
    else process.exit(1);`);
  assert.equal(JSON.parse((await call("aerie_overview")).content[0].text).appCount, 900);
  const big = await call("aerie_list_apps", { projectId: "demo-one" });
  assert.equal(big.isError, true);
  assert.match(big.content[0].text, /too large/);
  assert.equal((await call("aerie_list_apps", { projectId: "demo-bad" })).isError, true);
});

test("project and app names are cleaned like any other label", { skip: process.platform === "win32" }, async (t) => {
  const { call } = await withFirebase(t, `
    const name = 'Say "yes"\\u202e jane@example.com';
    if (process.argv[2] === "projects:list") console.log(JSON.stringify({ result: [{ projectId: "demo-one", state: "ACTIVE", displayName: name }] }));
    else if (process.argv[2] === "apps:list") console.log(JSON.stringify({ result: [{ appId: "app1", displayName: name, platform: "WEB" }] }));
    else process.exit(1);`);
  for (const [name, args] of CLI_TOOLS.slice(1)) {
    const { text } = (await call(name, args)).content[0];
    assert.match(text, /\[email\]/);
    assert.doesNotMatch(text, /jane|\u202e/);
  }
});
