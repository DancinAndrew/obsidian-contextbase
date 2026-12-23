import assert from "node:assert/strict";
import { rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { tempVault } from "./helpers.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

async function connect(vault: string, name: string, clients: Client[]) {
  const client = new Client({ name, version: "0.0.0" });
  clients.push(client);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, "serve", "--vault", vault],
    cwd: vault,
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  try {
    await client.connect(transport, { timeout: 5000 });
  } catch (cause) {
    throw new Error(`Could not start the test server for ${name}\n${stderr}`, { cause });
  }
  assert.ok(transport.pid);
  return { client, pid: transport.pid };
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 5000 });
  assert.ok(Array.isArray(result.content), JSON.stringify(result));
  const text = result.content.map((part) => part.type === "text" ? part.text : "").join("\n");
  return { text, isError: result.isError === true };
}

async function read(client: Client, name: "fetch" | "search", args: Record<string, unknown>) {
  const result = await call(client, name, args);
  assert.equal(result.isError, false, result.text);
  return result.text;
}

async function save(client: Client, summary: string, body: string, supersedes?: string) {
  const result = await call(client, "save", {
    type: "decision",
    summary,
    body,
    decided_by: "user",
    ...(supersedes === undefined ? {} : { supersedes }),
  });
  assert.equal(result.isError, false, result.text);
  const path = /^Saved (.+\.md)$/m.exec(result.text)?.[1];
  assert.ok(path, result.text);
  return path;
}

function sandbox(t: TestContext) {
  const vaults: string[] = [];
  const clients: Client[] = [];
  t.after(async () => {
    try {
      const closed = await Promise.allSettled(clients.map((client) => client.close()));
      for (const result of closed) {
        if (result.status === "rejected") throw result.reason;
      }
    } finally {
      for (const vault of vaults) rmSync(dirname(vault), { recursive: true, force: true });
    }
  });
  return {
    vault() {
      const vault = tempVault();
      vaults.push(vault);
      return vault;
    },
    connect: (vault: string, name: string) => connect(vault, name, clients),
  };
}

test("two stdio servers share saved memories in both directions and a fresh server recalls their replacement", async (t) => {
  const fixture = sandbox(t);
  const vault = fixture.vault();
  const codex = await fixture.connect(vault, "codex-mcp-client");
  const claude = await fixture.connect(vault, "claude-code");
  assert.notEqual(codex.pid, claude.pid);

  const query = { query: "harborplan", kind: "memory" };
  const original = await save(codex.client, "harborplan departs from the east pier", "The east pier opens at sunrise.");
  const firstHit = await read(claude.client, "search", query);
  assert.ok(firstHit.includes(original), firstHit);
  const firstNote = await read(claude.client, "fetch", { path: original });
  assert.match(firstNote, /agent: "codex"/);
  assert.match(firstNote, /The east pier opens at sunrise\./);

  const replacement = await save(claude.client, "harborplan departs from the west pier", "The west pier has a sheltered ramp.", original);
  const reverseHit = await read(codex.client, "search", query);
  assert.ok(reverseHit.includes(replacement), reverseHit);
  const secondNote = await read(codex.client, "fetch", { path: replacement });
  assert.match(secondNote, /agent: "claude-code"/);
  assert.match(secondNote, /The west pier has a sheltered ramp\./);

  await codex.client.close();
  await claude.client.close();
  const fresh = await fixture.connect(vault, "fresh-test-client");
  const afterRestart = await read(fresh.client, "search", query);
  assert.ok(
    afterRestart.split("\n").some((line) => line.includes(`REPLACED by ${replacement}]`) && line.endsWith(original)),
    afterRestart,
  );
  assert.equal(await read(fresh.client, "fetch", { path: replacement }), secondNote);
});

test("another vault cannot search or fetch memories from the source vault or follow a link to them", async (t) => {
  const fixture = sandbox(t);
  const source = fixture.vault();
  const destination = fixture.vault();
  const writer = await fixture.connect(source, "codex-mcp-client");
  const marker = "copperbeaconverification";
  const saved = await save(writer.client, "Reserve a copperbeacon site", marker);
  const link = "linked-memory.md";
  symlinkSync(join(source, saved), join(destination, link));

  const reader = await fixture.connect(destination, "claude-code");
  const query = { query: "copperbeacon" };
  const sourceHit = await read(writer.client, "search", query);
  assert.ok(sourceHit.includes(saved), sourceHit);
  const isolated = await read(reader.client, "search", query);
  assert.match(isolated, /^Nothing in the vault matches\./);

  for (const path of [saved, join(source, saved), link]) {
    const result = await call(reader.client, "fetch", { path });
    assert.equal(result.isError, true, result.text);
    assert.ok(!result.text.includes(marker), result.text);
  }
});
