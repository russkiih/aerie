// Starts the real server over stdio with no credentials.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("the stdio server lists read-only tools and validates input", async (t) => {
  const client = new Client({ name: "smoke", version: "0.0.0" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../server.mjs", import.meta.url))],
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
    assert.match(tools.find((x) => x.name === name).description, /untrusted data/);
  assert.ok(tools.find((x) => x.name === "aerie_compare").inputSchema.properties.days);

  const call = (name, args) => client.callTool({ name, arguments: args });
  for (const [name, args] of [
    ["aerie_compare", { projectId: "123456789", days: 7 }],
    ["aerie_compare", { projectId: "demo-one", days: 91 }],
    ["aerie_compare", { projectId: "demo-one", days: 7, propertyId: "123" }],
    ["aerie_top", { projectId: "demo-one", dimension: "userId" }],
    ["aerie_top", { projectId: "demo-one", dimension: "page", limit: 51 }],
    ["aerie_funnel", { projectId: "demo-one", events: { paid: "bad name" } }],
  ]) {
    const r = await call(name, args);
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /validation|invalid/i);
  }
  const r = await call("aerie_brief", {});
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /gcloud auth application-default login/);
  assert.doesNotMatch(r.content[0].text, /private-name/);
});
