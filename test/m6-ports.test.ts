import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { confirmAccess, saveConfig } from "../src/config.ts";
import { approve } from "../src/proposals.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

function fixture(t: TestContext) {
  const vault = mkdtempSync(join(tmpdir(), "cb-m6-ports-"));
  const clients: Client[] = [];
  t.after(async () => {
    await Promise.allSettled(clients.map(client => client.close()));
    rmSync(vault, { recursive: true, force: true });
  });
  mkdirSync(join(vault, "Notes"));
  writeFileSync(join(vault, "Notes/Trip.md"), "# Trip\nDay two is Uji.\n");
  saveConfig(vault, {
    tokenizer: "bigram", exclude: [], saveDeny: [], tools: ["search", "fetch", "recent", "propose"],
    reading: {
      topics: [{ id: "trip", folders: ["Notes"] }],
      profiles: [{ id: "default", allow: ["."], topics: ["trip"] }],
    },
  });
  confirmAccess(vault);
  return {
    vault,
    run(...args: string[]) {
      const result = spawnSync(process.execPath, [cli, ...args, "--vault", vault], { cwd: vault, env: {}, encoding: "utf8", timeout: 5000 });
      assert.ifError(result.error);
      return { code: result.status, out: result.stdout + result.stderr };
    },
    async connect(name: string, env: Record<string, string> = {}) {
      const client = new Client({ name, version: "0.0.0" });
      clients.push(client);
      await client.connect(new StdioClientTransport({
        command: process.execPath, args: [cli, "serve", "--vault", vault], cwd: vault, env, stderr: "pipe",
      }), { timeout: 5000 });
      return client;
    },
  };
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const { content, isError } = await client.callTool({ name, arguments: args }, undefined, { timeout: 5000 });
  const [part] = content as Array<{ type: string; text: string }>;
  return { isError: isError === true, text: part!.text };
}

test("one client proposes, only the user can approve, and then another client reads the same decision", async t => {
  const { vault, run, connect } = fixture(t);
  const writer = await connect("codex-mcp-client");
  const reader = await connect("claude-code");
  const { tools } = await writer.listTools(undefined, { timeout: 5000 });
  assert.deepEqual(tools.map(tool => tool.name).sort(), ["fetch", "propose", "recent", "search"]);
  assert.match(writer.getInstructions() ?? "", /only the user can approve/);

  const found = JSON.parse((await call(writer, "search", { topic: "trip", query: "Uji" })).text).items[0];
  const request = {
    topic: "trip", type: "decision", summary: "Swap day two and four", body: "Rain is forecast, so the river walk moves.",
    sources: [{ path: found.path, revision: found.revision, startLine: found.startLine, endLine: found.endLine }],
  };
  const sent = JSON.parse((await call(writer, "propose", request)).text);
  assert.deepEqual([sent.status, sent.inEffect], ["waiting", false]);
  assert.deepEqual(JSON.parse((await call(reader, "propose", request)).text), sent);
  const recent = async (client: Client) => JSON.parse((await call(client, "recent", { topic: "trip", kind: "memory" })).text);
  assert.equal((await recent(reader)).status, "missing");

  // Nothing an agent can call approves it, and the command wants a person at a terminal.
  for (const name of ["approve", "withdraw", "save"]) assert.ok((await call(writer, name, { operation: sent.operation })).isError);
  assert.match(run("proposals").out, /Swap day two and four/);
  for (const command of ["approve", "reject"]) {
    const refused = run(command, sent.operation.slice(0, 12));
    assert.equal(refused.code, 1);
    assert.match(refused.out, /Rain is forecast[\s\S]*Day two is Uji[\s\S]*interactive terminal/);
    assert.equal(run(command, sent.operation, "--yes").code, 2);
  }
  assert.equal((await recent(reader)).status, "missing");
  assert.ok(!existsSync(join(vault, "Agent Memory")));

  assert.equal(approve(vault, sent.operation, { channel: "terminal" }).status, "approved");
  const [a, b] = await Promise.all([recent(writer), recent(reader)]);
  assert.match(a.items[0].text, /river walk/);
  assert.deepEqual(a.items, b.items);
  assert.equal(JSON.parse((await call(writer, "propose", request)).text).inEffect, true);
  assert.match(run("decisions").out, /active r1 .*\[trip\][\s\S]*current for: default/);
  assert.equal(run("withdraw", a.items[0].decisionId).code, 1);
  assert.equal((await recent(reader)).items.length, 1);
});

test("a process can be started without the right to propose", async t => {
  const { connect, vault } = fixture(t);
  const client = await connect("fixture", { CONTEXTBASE_TOOLS: "search,fetch,recent" });
  const { tools } = await client.listTools(undefined, { timeout: 5000 });
  assert.ok(!tools.some(tool => tool.name === "propose"));
  assert.match(client.getInstructions() ?? "", /^Read-only/);
  assert.ok((await call(client, "propose", {})).isError);
  assert.ok(!existsSync(join(vault, ".contextbase/proposals")));
});
