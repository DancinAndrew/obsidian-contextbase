// Two roles on one vault, as clients are started in M7: one that works, and one that may only look
// at part of it. Real processes, and the role comes from the command that starts them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { previewAccess } from "../src/access.ts";
import { approve } from "../src/approvals.ts";
import { hookInput, hookOutput } from "../src/clients.ts";
import { confirmAccess, saveConfig, toolsFor, type VaultConfig } from "../src/config.ts";
import { proposals, propose } from "../src/proposals.ts";
import { topicNamed } from "../src/reading-policy.ts";
import { TopicScope } from "../src/scope.ts";
import { digest } from "../src/source.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const PLAN = "# Plan\nThe exam is in March.\n";
const RULES: VaultConfig = {
  tokenizer: "bigram", exclude: [], saveDeny: [], tools: ["search", "fetch", "recent", "propose"],
  reading: {
    topics: [{ id: "study", folders: ["Study"] }, { id: "money", folders: ["Money"] }],
    profiles: [
      { id: "default", topics: ["study", "money"], allow: ["."] },
      { id: "limited", topics: ["study"], allow: ["Study"], tools: ["search", "recent"], delivery: "references" },
    ],
  },
};

function fixture(t: TestContext) {
  const vault = realpathSync.native(mkdtempSync(join(tmpdir(), "cb-roles-")));
  const clients: Client[] = [];
  t.after(async () => {
    await Promise.allSettled(clients.map(client => client.close()));
    rmSync(vault, { recursive: true, force: true });
  });
  for (const [folder, name, text] of [["Study", "Plan.md", PLAN], ["Money", "Salary.md", "A secret sum.\n"]] as const) {
    mkdirSync(join(vault, folder));
    writeFileSync(join(vault, folder, name), text);
  }
  saveConfig(vault, RULES);
  confirmAccess(vault);
  return {
    vault,
    run(args: string[], { input = {}, env = {} }: { input?: object; env?: Record<string, string> } = {}) {
      const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args, "--vault", vault],
        { cwd: vault, env, input: JSON.stringify(input), encoding: "utf8", timeout: 10_000 });
      return { status, stdout, stderr };
    },
    async connect(...role: string[]) {
      const client = new Client({ name: "fixture", version: "0.0.0" });
      clients.push(client);
      await client.connect(new StdioClientTransport({
        command: process.execPath, args: [cli, "serve", "--vault", vault, ...role], cwd: vault, env: {}, stderr: "pipe",
      }), { timeout: 10_000 });
      return async (name: string, args: object) => {
        const { content, isError } = await client.callTool({ name, arguments: { ...args } });
        return { text: (content as Array<{ text: string }>)[0]!.text, isError, tools: (await client.listTools()).tools.map(tool => tool.name) };
      };
    },
  };
}

test("the working role reports, the limited one neither sees the report nor what is out of reach", async t => {
  const { connect } = fixture(t);
  const [work, limited] = await Promise.all([connect(), connect("--profile", "limited")]);
  const report = {
    topic: "study", type: "progress", summary: "Partner booked", body: "Next: pick a room.",
    sources: [{ path: "Study/Plan.md", revision: digest(PLAN), startLine: 2, endLine: 2 }],
  };
  const refused = await limited("propose", report);
  assert.deepEqual([refused.isError, refused.tools], [true, ["search", "recent"]]);
  assert.equal(JSON.parse((await work("propose", report)).text).status, "recorded");
  assert.match((await work("recent", { topic: "study" })).text, /pick a room/);

  const seen = JSON.parse((await limited("recent", { topic: "study" })).text);
  assert.deepEqual([seen.delivery, seen.items.map((i: { path: string; text: string }) => [i.path, i.text]), seen.unconfirmed],
    ["references", [["Study/Plan.md", ""]], undefined]);
  for (const [tool, args] of [["recent", { topic: "money" }], ["search", { topic: "money", query: "secret" }], ["recent", { active: "Money/Salary.md" }]] as const) {
    const { text } = await limited(tool, args);
    assert.deepEqual(JSON.parse(text).items, []);
    assert.doesNotMatch(text, /Salary|secret|"money"/);
  }
});

test("a wrong topic is answered with the ones that the role may use, and nothing about others", async t => {
  const { connect } = fixture(t);
  const [work, limited] = await Promise.all([connect(), connect("--profile", "limited")]);
  const ask = async (topic: string) => {
    const { checkedAt: _, ...rest } = JSON.parse((await limited("recent", { topic })).text);
    return rest;
  };
  const other = await ask("money");
  assert.deepEqual([other.status, other.items, other.topics], ["denied", [], ["study"]]);
  assert.deepEqual(await ask("nothing"), other);
  assert.deepEqual(await ask("Money"), other); // nor that it only has the case wrong
  const report = { type: "progress", summary: "Partner booked", body: "Next: pick a room.", sources: [{ path: "Study/Plan.md", revision: digest(PLAN), startLine: 2, endLine: 2 }] };
  const { text, isError } = await work("propose", { ...report, topic: "Studies" });
  assert.deepEqual([isError, JSON.parse(text).reason], [true, 'topic not available. Use one of: "study", "money"']);
});

test("a topic is found whatever its case, and kept under its own name", async t => {
  const { vault, connect, run } = fixture(t);
  const work = await connect();
  const ask = async (tool: string, args: object) => {
    const { checkedAt: _, ...rest } = JSON.parse((await work(tool, args)).text);
    return rest;
  };
  for (const [tool, args] of [["recent", {}], ["search", { query: "exam" }], ["fetch", { path: "Study/Plan.md" }]] as const) {
    const usual = await ask(tool, { ...args, topic: "study" });
    assert.deepEqual([usual.status, usual.topic, usual.items.length], ["ok", "study", 1], tool);
    assert.deepEqual(await ask(tool, { ...args, topic: "Study" }), usual, tool);
  }
  assert.match(run(["recent", "--topic", "STUDY"]).stdout, /March/);

  const decision = {
    type: "decision", summary: "Study with a partner", body: "It is easier to keep going.",
    sources: [{ path: "Study/Plan.md", revision: digest(PLAN), startLine: 2, endLine: 2 }],
  };
  const first = await ask("propose", { ...decision, topic: "Study" });
  assert.equal(first.status, "waiting");
  assert.equal((await ask("propose", { ...decision, topic: "study" })).operation, first.operation);
  assert.deepEqual(proposals(vault).map(p => p.topic), ["study"]);
});

test("a name that could be two topics is not guessed", () => {
  const names = ["Work", "work", "caf\u00e9", "study", "study"];
  assert.deepEqual(["Work", "work", "WORK", "Cafe\u0301", "Study", "stud", ""].map(name => topicNamed(names, name)),
    ["Work", "work", undefined, "caf\u00e9", "study", undefined, undefined]);
});

test("hooks run as the role that their command names", t => {
  const { vault, run } = fixture(t);
  const input = { session_id: "s", source: "startup", cwd: vault, prompt: "exam" };
  const hook = (event: string, ...role: string[]) => run(["hook", event, "--client", "claude", ...role], { input }).stdout;
  assert.match(hook("session-start"), /`propose`[\s\S]*"study"[\s\S]*"money"/);
  const limited = hook("session-start", "--profile", "limited");
  assert.match(limited, /"study"/);
  assert.doesNotMatch(limited, /propose|money/);
  hook("prompt", "--profile", "limited");
  const later = Date.now() / 1000 + 5;
  utimesSync(join(vault, "Study/Plan.md"), later, later);
  assert.equal(hook("stop", "--profile", "limited"), "");
  assert.match(hook("stop"), /"block"/);
  assert.equal(hook("session-start", "--profile", "nobody"), "");
});

test("a role is named once, and only where it means something", t => {
  const { run } = fixture(t);
  const env = { CONTEXTBASE_PROFILE: "default" };
  const twice = run(["recent", "--topic", "study", "--profile", "limited"], { env });
  assert.notEqual(twice.status, 0);
  assert.match(twice.stderr, /different roles/);
  assert.equal(run(["recent", "--topic", "study", "--profile", "limited"], { env: { CONTEXTBASE_PROFILE: "limited" } }).status, 0);
  assert.equal(run(["recent", "--topic", "money", "--profile", "limited"]).status, 1);
  assert.match(run(["access", "--profile", "limited"]).stderr, /no meaning/);
  assert.match(run(["access"]).stdout, /"limited" may use search, recent\. 1 files/);
});

test("where every agent shares one role, nothing the user reads names it", t => {
  const { vault, run } = fixture(t);
  const scope = new TopicScope(vault, "default");
  const { operation } = propose(vault, scope, {
    topic: "study", type: "decision", summary: "Speaking first", body: "The slot moved.",
    sources: [{ path: "Study/Plan.md", revision: digest(PLAN), startLine: 2, endLine: 2 }],
  }, "fixture");
  scope.close();
  approve(vault, operation!, { channel: "terminal" });
  writeFileSync(join(vault, "Study/Plan.md"), "# Plan\nThe exam is in May.\n"); // so it is held back
  assert.match(run(["decisions"]).stdout, /held back from default: a cited passage changed/);

  const [shared] = RULES.reading!.profiles;
  const alone: VaultConfig = { ...RULES, reading: { ...RULES.reading!, profiles: [{ ...shared!, allow: ["Study", "Agent Memory"] }] } };
  saveConfig(vault, alone);
  confirmAccess(vault);
  const wider: VaultConfig = { ...alone, reading: { ...alone.reading!, profiles: [shared!] } };
  assert.deepEqual(previewAccess(vault, wider).reasons, ["Agents may also read every folder"]);
  const access = run(["access"]).stdout;
  assert.match(access, /^Agents may use search, fetch, recent, propose\. 2 files/m);
  const decisions = run(["decisions"]).stdout;
  assert.match(decisions, /current for: nobody\n +held back: a cited passage changed/);
  writeFileSync(join(vault, "Study/Plan.md"), PLAN);
  const again = run(["decisions"]).stdout;
  assert.match(again, /current for: every agent/);
  // Except for the rules themselves, which are shown as they are in the file.
  assert.doesNotMatch(access.replace(vault, "").replace(/^Topics and what agents may read:.*$/m, "") + decisions + again, /default|profile|role/i);
});

test("a role never gets a tool that the vault or its process doesn't allow", t => {
  const { vault, run } = fixture(t);
  const tools = (vaultTools: string[], own?: Array<"search" | "propose">) => {
    const rules: VaultConfig = {
      ...RULES, tools: vaultTools, reading: { ...RULES.reading!, profiles: [{ id: "default", topics: ["study"], allow: ["."], ...(own ? { tools: own } : {}) }] },
    };
    assert.deepEqual(previewAccess(vault, rules).profiles[0]!.tools, toolsFor(rules)); // the user is shown the same
    return toolsFor(rules);
  };
  const status = (args: string[], env = {}) => run([...args, "--topic", "study"], { env }).status;
  assert.deepEqual([status(["recent"]), status(["recent"], { CONTEXTBASE_TOOLS: "search" })], [0, 1]);
  assert.deepEqual([status(["fetch", "Study/Plan.md"]), status(["fetch", "Study/Plan.md", "--profile", "limited"])], [0, 1]);
  assert.deepEqual(tools(["search", "recent"]), ["search", "recent"]);
  assert.deepEqual(tools(["search", "recent"], ["search", "propose"]), ["search"]);
  assert.deepEqual(tools(["recent"], ["propose"]), []);
  assert.deepEqual(toolsFor(RULES, "nobody"), []);
});

test("Antigravity's own names and replies are translated, and the others' are left alone", t => {
  assert.deepEqual(hookInput("antigravity", { conversationId: "c", workspacePaths: ["/v"], lastUserInput: "hi", continuationActive: true, toolCall: {} }),
    { session_id: "c", cwd: "/v", prompt: "hi", stop_hook_active: true });
  assert.deepEqual(hookInput("antigravity", null), {});
  assert.deepEqual(hookInput("codex", { session_id: "s", cwd: "/v" }), { session_id: "s", cwd: "/v" });
  assert.equal(hookOutput("claude", "session-start", "text"), "text");
  assert.equal(hookOutput("antigravity", "stop", ""), "");

  const { vault, run } = fixture(t);
  const input = { conversationId: "c", cwd: vault };
  const hook = (event: string) => run(["hook", event, "--client", "antigravity"], { input }).stdout;
  assert.match(JSON.parse(hook("session-start")).injectSteps[0].systemMessage.systemMessage, /"study"/);
  const later = Date.now() / 1000 + 5;
  utimesSync(join(vault, "Study/Plan.md"), later, later);
  const stop = JSON.parse(hook("stop"));
  assert.equal(stop.decision, "continue");
  assert.match(stop.reason, /`propose`/);
});
