// Synthetic protocol clients only. Invoked on the disposable copy in package-smoke.sh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [cli, vault] = process.argv.slice(2);
assert.match(vault, /^\/private\/tmp\/contextbase-package\.[a-zA-Z0-9]{6}\/vault$/);
assert.equal(vault, join(process.env.HOME, "..", "vault"));
const root = { cwd: vault, encoding: "utf8" };

async function session(name, work) {
  const client = new Client({ name, version: "synthetic" });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [cli, "serve", "--vault", vault], cwd: vault,
    }), { timeout: 10000 });
    await work(async (tool, args) => {
      const response = await client.callTool({ name: tool, arguments: args });
      assert.ok(!response.isError, JSON.stringify(response));
      return response.content.map((item) => item.text).join("\n");
    });
  } finally {
    await client.close();
  }
}

async function save(call, summary, body) {
  const result = await call("save", {
    type: "decision", decided_by: "user", about: ["京都 2026 行程"], summary, body,
  });
  const path = /^Saved (Agent Memory\/.+\.md)$/m.exec(result)?.[1];
  assert.ok(path, result);
  return path;
}

function hook(client, event, id, prompt) {
  return execFileSync(cli, ["hook", event, "--client", client, "--vault", vault], {
    ...root, input: JSON.stringify({ session_id: id, source: "startup", cwd: vault, prompt }),
  });
}

async function verify(call, client, agent, question, topic, expected) {
  const digest = hook(client, "session-start", client);
  assert.ok(digest.includes("recorded by " + agent), digest);
  const related = hook(client, "prompt", client, question);
  const hits = await call("search", { query: question, kind: "memory" });
  const path = hits.split("\n").find((line) => line.includes(topic))?.match(/Agent Memory\/.+\.md/)?.[0];
  assert.ok(path, hits);
  assert.ok(related.includes(path), "First prompt did not identify the retrieved source");
  const note = await call("fetch", { path });
  assert.ok(note.includes('agent: "' + agent + '"'));
  assert.ok(note.includes(expected), note);
  assert.ok(readFileSync(join(vault, path), "utf8").includes(expected));
  console.log(JSON.stringify({ synthetic: true, client, digest: digest.split("\n").filter((line) => line.startsWith("- ")),
    promptContainsSource: related.includes(path), fetched: path, verified: true }));
  return path;
}

let first;
let second;
await session("codex-mcp-client", async (call) => {
  first = await save(call, "第二天改去宇治，嵐山移到第四天", "第二天只有半天，嵐山太趕。");
});
await session("claude-code", async (call) => {
  const found = await verify(call, "claude", "codex", "第二天為什麼不去嵐山了？", "宇治", "第二天只有半天，嵐山太趕");
  assert.equal(found, first);
  second = await save(call, "第三天晚餐訂好祇園京料理", "第三天晚上七點，祇園京料理已訂好。");
});
await session("codex-mcp-client", async (call) => {
  const found = await verify(call, "codex", "claude-code", "第三天晚上的安排是什麼？訂好了嗎？", "晚餐", "七點，祇園京料理已訂好");
  assert.equal(found, second);
});
hook("codex", "session-start", "unrelated");
assert.equal(hook("codex", "prompt", "unrelated", "幫我寫一首關於秋天的詩"), "");
