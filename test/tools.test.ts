import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PATHS, tempVault } from "./helpers.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const oldSummary = "第二天改去宇治，嵐山移到第四天";
const oldLink = "2026-11-09 1432 第二天改去宇治";

function setup(t: TestContext, tools: string, vaultTools?: string[]) {
  const config = vaultTools === undefined ? {} : { tools: vaultTools, exclude: ["私人"] };
  const vault = tempVault(config);
  const env = { ...getDefaultEnvironment(), CONTEXTBASE_TOOLS: tools };
  const client = new Client({ name: "tool-policy-test", version: "0.0.0" });
  t.after(async () => {
    try {
      await client.close();
    } finally {
      rmSync(dirname(vault), { recursive: true, force: true });
    }
  });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, "serve", "--vault", vault],
    cwd: vault,
    env,
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });

  return {
    client,
    connect: () => client.connect(transport, { timeout: 5000 }),
    stderr: () => stderr,
    hook(event: "session-start" | "prompt") {
      const result = spawnSync(process.execPath, [cli, "hook", event, "--vault", vault, "--client", "codex"], {
        cwd: vault,
        env,
        encoding: "utf8",
        timeout: 5000,
        input: JSON.stringify({
          session_id: "tools-hook",
          source: "startup",
          prompt: "第二天的交通怎麼排？",
          cwd: vault,
        }),
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stderr, /contextbase hook|Error:/);
      return result.stdout;
    },
  };
}

function call(client: Client, name: string, args: Record<string, unknown>) {
  return client.callTool({ name, arguments: args }, undefined, { timeout: 5000 });
}

function save(client: Client, args: Record<string, unknown>) {
  return call(client, "save", {
    type: "decision",
    summary: "確認旅程時間",
    body: "確認當天上午出發。",
    decided_by: "user",
    ...args,
  });
}

test("save-only environment exposes only save", async (t) => {
  const fixture = setup(t, "save");
  await fixture.connect();
  const { tools } = await fixture.client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name), ["save"]);
  const saved = await save(fixture.client, { summary: "Reserve the copperbeacon site", body: "Meet beside the ramp." });
  assert.notEqual(saved.isError, true, JSON.stringify(saved));
  assert.match(JSON.stringify(saved), /Saved Agent Memory/);
});

test("direct calls to disabled tools fail even when the caller knows their names", async (t) => {
  const fixture = setup(t, "save");
  await fixture.connect();
  for (const [name, args] of [
    ["search", { query: "宇治" }],
    ["recent", {}],
    ["fetch", { path: PATHS.current }],
  ] as const) {
    const result = await call(fixture.client, name, args);
    assert.equal(result.isError, true, `${name}: ${JSON.stringify(result)}`);
  }
});

test("save-only similarity replies do not reveal existing memories", async (t) => {
  const fixture = setup(t, "save");
  await fixture.connect();
  const result = await save(fixture.client, {
    body: "第二天只有半天，嵐山想留給完整的一天，所以第二天改去宇治，嵐山移到第四天。",
    about: ["京都 2026 行程"],
  });
  const response = JSON.stringify(result);
  assert.match(response, /Not saved/);
  assert.ok(!response.includes(oldSummary), response);
  assert.ok(!response.includes(oldLink), response);
});

test("save-only unresolved references do not suggest vault notes", async (t) => {
  const fixture = setup(t, "save");
  await fixture.connect();
  const result = await save(fixture.client, { about: ["京都 2026 行"] });
  const response = JSON.stringify(result);
  assert.equal(result.isError, true, response);
  assert.ok(!response.includes("京都 2026 行程"), response);
  assert.ok(!response.includes("Did you mean"), response);
});

for (const [name, value, vaultTools] of [
  ["an empty environment value", "", undefined],
  ["an unknown tool mixed with a valid tool", "save,unknown", undefined],
  ["an empty intersection", "save", ["search"]],
] as const) {
  test(`refuses to start with ${name}`, async (t) => {
    const fixture = setup(t, value, vaultTools === undefined ? undefined : [...vaultTools]);
    await assert.rejects(fixture.connect());
    assert.match(fixture.stderr(), /tools?/i);
  });
}

test("vault and environment allowlists are intersected", async (t) => {
  const fixture = setup(t, "save,fetch", ["save", "search"]);
  await fixture.connect();
  const { tools } = await fixture.client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name), ["save"]);
});

for (const event of ["session-start", "prompt"] as const) {
  test(`save-only ${event} does not inject content`, (t) => {
    const fixture = setup(t, "save");
    const start = fixture.hook("session-start");
    assert.equal(event === "session-start" ? start : fixture.hook(event), "");
  });
}

test("environment-only restrictions cannot confirm a broader hook policy", () => {
  const vault = tempVault();
  const result = spawnSync(process.execPath, [cli, "access", "--vault", vault, "--yes"], {
    env: { CONTEXTBASE_TOOLS: "save" }, encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Persist restricted tools/);
});
