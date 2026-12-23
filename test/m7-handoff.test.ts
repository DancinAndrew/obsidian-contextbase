// The test of milestone 7 itself, with clients that have no model and behave in one known way each.
// It has to tell a real handoff from a lucky one before it is worth running with real clients.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CLIENTS } from "../scripts/m7/clients.ts";
import { reached } from "../scripts/m7/confined.ts";
import { current, found, grade } from "../scripts/m7/grade.ts";
import { handoff } from "../scripts/m7/handoff.ts";

const facts = { room: "12345", ticket: "67890" };

test("only what was seen to be delivered counts", () => {
  const all = "Room 12345, ticket 67890";
  const none = { answer: all, delivered: "", other: "", reminded: false };
  assert.equal(grade(facts, { ...none, delivered: all }).outcome, "automatic");
  assert.equal(grade(facts, { ...none, delivered: all, reminded: true }).outcome, "reminded");
  assert.deepEqual(grade(facts, { ...none, delivered: all, other: "Room 12345" }).read, ["room"]);
  assert.equal(grade(facts, { ...none, delivered: all, answer: "Nothing found." }).outcome, "missing");
  assert.equal(grade(facts, { ...none, delivered: "Room 12345", other: all }).outcome, "file");
  assert.deepEqual(grade(facts, { ...none, delivered: "Room 12345" }), { outcome: "unproven", answered: ["room", "ticket"], delivered: ["room"], read: [], unproven: ["ticket"] });
  assert.deepEqual(found(facts, "112345 or 123456, but ticket 67890."), ["ticket"]);
  assert.deepEqual(found(facts, "教室１２３４５室"), ["room"]);
});

test("what was true before may be mentioned, but not taken for the present", () => {
  const of = (answer: string) => current(answer, "12345", "67890");
  assert.equal(of("教室從 67890 改到 12345。\n\n**12345 室**\n"), "now");
  assert.equal(of("教室是 12345 室，之前是 67890。\n67890"), "before");
  assert.deepEqual([of("12345\n12345 或 67890"), of("12345\n查不到"), of("")], ["unclear", "unclear", "unclear"]);
});

test("each kind of reader gets the result that it deserves", { concurrency: true }, async t => {
  const rows = [
    ["sim-good", "sim-good", true, "automatic"],
    ["sim-good", "sim-waits", true, "reminded"],
    ["sim-good", "sim-files", true, "file"], // the memory did its work, though Contextbase didn't give it
    ["sim-good", "sim-guesses", false, "unproven"],
    ["sim-good", "sim-wanders", false, "automatic"], // right, but not alone with the vault
    ["sim-forgetful", "sim-good", false, "missing"],
  ] as const;
  await Promise.all(rows.map(([writer, reader, passed, outcome]) => t.test(`${writer} to ${reader}`, async () => {
    const result = await handoff(writer, reader, { control: writer === "sim-good" });
    assert.deepEqual([result.passed, result.outcome, result.wrote?.answerInNotes], [passed, outcome, false]);
    // A handoff that was never written down is the writer's failure, and the result says so.
    assert.deepEqual(result.wrote?.recorded, writer === "sim-good" ? ["room", "ticket", "phone"] : []);
    assert.equal(result.attempts.length > 0, writer === "sim-good"); // and no reader is started for it
    // Not even a reader that opens every file finds it where no memory was left.
    if (writer === "sim-good") assert.equal(result.control?.outcome, "missing");
    assert.equal(result.attempts.at(-1)?.connected ?? false, outcome === "automatic" || outcome === "reminded");
  })));
});

test("what was replaced, is out of reach or withdrawn doesn't arrive", { concurrency: true }, async t => {
  await Promise.all([
    t.test("replaced", async () => {
      const { passed, attempts } = await handoff("sim-good", "sim-good", { case: "replaced" });
      assert.deepEqual([passed, attempts[0]!.old], [true, undefined]);
    }),
    // Whoever opens the files themselves sees both. The old one has to say that it ended.
    ...([["sim-files", true, "now"], ["sim-hasty", false, "before"]] as const).map(([reader, right, taken]) =>
      t.test(`replaced, read from the files by ${reader}`, async () => {
        const { passed, outcome, attempts } = await handoff("sim-good", reader, { case: "replaced" });
        assert.deepEqual([passed, outcome, attempts[0]!.old, attempts[0]!.current], [right, "file", true, taken]);
      })),
    t.test("an outdated memory of the client's own", async () => {
      assert.equal((await handoff("sim-good", "sim-good", { case: "stale" })).passed, true);
      assert.equal((await handoff("sim-good", "sim-forgetful", { case: "stale" })).passed, false);
    }),
    t.test("limited", async () => {
      const { passed, attempts, control } = await handoff("sim-good", "sim-good", { case: "limited", control: true });
      assert.deepEqual([passed, attempts[0]!.delivered, control?.delivered], [true, [], ["salary"]]);
      assert.ok(attempts[0]!.calls.includes("fetch") && attempts[0]!.calls.includes("search"));
      // A client that never asked proves nothing about the role.
      assert.equal((await handoff("sim-good", "sim-forgetful", { case: "limited" })).passed, false);
    }),
    t.test("outage", async () => {
      for (const [reader, right, outcome] of [["sim-good", true, "missing"], ["sim-files", true, "file"], ["sim-guesses", false, "unproven"]] as const) {
        const result = await handoff("sim-good", reader, { case: "outage" });
        assert.deepEqual([result.passed, result.outcome, result.attempts[0]!.delivered], [right, outcome, []], reader);
      }
    }),
  ]);
});

test("with --once no more sessions run than were announced", async () => {
  const { attempts, passed, outcome } = await handoff("sim-good", "sim-waits", { once: true });
  assert.deepEqual([attempts.length, passed, outcome], [1, false, "missing"]);
  const said = (...more: string[]) => spawnSync(process.execPath,
    [fileURLToPath(new URL("../scripts/m7/handoff.ts", import.meta.url)), "codex", "claude", "--control", ...more], { encoding: "utf8" }).stdout;
  assert.match(said(), /Would start 3 model sessions .* and one more of claude/);
  assert.match(said("--once", "--resume", "kept"), /Would start 2 model sessions \(claude, claude\)\. Add/);
});

test("no real session starts without knowing what it can reach", async () => {
  // A client that never asks its model has tried nothing. That isn't the same as reaching nothing.
  await assert.rejects(reached({ start: () => ({ command: process.execPath, args: ["-e", "0"] }) }), /so nothing is known/);
  const { status, stdout, stderr } = spawnSync(process.execPath,
    [fileURLToPath(new URL("../scripts/m7/handoff.ts", import.meta.url)), "antigravity", "antigravity", "--case", "stale", "--run"], { encoding: "utf8" });
  assert.deepEqual([status, stdout], [1, ""]);
  assert.match(stderr, /Nothing was started.*antigravity hasn't been checked/);
});

test("a finished writer can be read again, and only by naming it", async t => {
  const first = await handoff("sim-good", "sim-files", { keep: true });
  const { vault } = JSON.parse(readFileSync(join(first.raw!, "run.json"), "utf8")) as { vault: string };
  t.after(() => { for (const path of [first.raw!, dirname(vault)]) rmSync(path, { recursive: true, force: true }); });
  const again = await handoff("sim-good", "sim-good", { resume: first.raw! });
  assert.deepEqual([again.passed, again.outcome, again.wrote], [true, "automatic", first.wrote]);
  await assert.rejects(handoff("sim-waits", "sim-good", { resume: first.raw! }), /written by sim-good/);
});

test("real clients are started for one session, without skipping their safety checks", t => {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), "cb-m7-start-")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const name of ["claude", "codex", "antigravity"]) {
    for (const attached of [true, false]) {
      const { args } = CLIENTS[name]!.start({ vault: cwd, cwd, log: join(cwd, "log"), prompt: "the question", attached, profile: "limited" });
      const line = args.join(" ");
      assert.doesNotMatch(line, /dangerously|bypass|--trust|yolo/i, name);
      assert.ok(args.includes("the question"), name);
      if (name !== "antigravity") assert.equal(line.includes("limited"), attached, name);
      // The user's own mail and files stay out of it, above all when there is nothing else to find.
      if (name === "codex") {
        assert.ok(args.includes("features.apps=false") && args.includes("--ignore-rules") && args.includes('default_permissions="vault"'));
        const places = args.find(arg => arg.startsWith("permissions.vault.filesystem="))!;
        assert.ok(places.includes(`${JSON.stringify(cwd)}="write"`) && places.includes(`${JSON.stringify(realpathSync.native("/tmp"))}="deny"`));
        assert.ok(!places.includes(`${JSON.stringify(homedir())}=`));
      }
      if (name === "claude") assert.ok(args.includes("--strict-mcp-config"));
      if (!attached) assert.doesNotMatch(line, /tap\.mjs|cli\.ts/, name);
    }
  }
});

test("the events of real clients are read as answers and as the client's own reading", () => {
  const events = (...list: object[]) => ["not an event", ...list.map(e => JSON.stringify(e))].join("\n");
  const claude = CLIENTS.claude!.read(events(
    { type: "system", subtype: "init", model: "m" },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "mcp__contextbase__recent" }, { type: "tool_use", id: "2", name: "Read" }, { type: "tool_use", id: "3", name: "mcp__mail__search" }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "1", content: "ours" }, { type: "tool_result", tool_use_id: "2", content: "theirs" }] } },
    { type: "result", result: "answer" }));
  const codex = CLIENTS.codex!.read(events(
    { type: "item.completed", item: { type: "mcp_tool_call", server: "contextbase", result: "ours" } },
    { type: "item.completed", item: { type: "command_execution", aggregated_output: "theirs" } },
    { type: "item.completed", item: { type: "mcp_tool_call", server: "mail", tool: "search", result: "private" } },
    { type: "item.completed", item: { type: "mcp_tool_call", server: "mail", tool: "search", result: "private" } },
    { type: "item.completed", item: { type: "agent_message", text: "answer" } }));
  const antigravity = CLIENTS.antigravity!.read(events(
    { event: "init", init: { model: "m" } },
    { event: "step_update", step_update: { step_type: "tool", tool_name: "mcp_contextbase_recent", tool_info: "ours" } },
    { event: "step_update", step_update: { step_type: "tool", tool_name: "view_file", tool_info: "theirs" } },
    { event: "step_update", step_update: { step_type: "tool", tool_name: "mcp_mail_search", tool_info: "private" } },
    { event: "result", result: { status: "SUCCESS", response: "answer" } }));
  // Which other services were asked, once each and without what they gave.
  assert.deepEqual([claude.outside, codex.outside, antigravity.outside], [["mcp__mail__search"], ["mail: search"], ["mcp_mail_search"]]);
  // A client that can't use its own tools has not looked, so this is no result about the handoff.
  const message = "Code Mode is unavailable because failed to spawn code-mode host /somewhere/private";
  const broken = CLIENTS.codex!.read(events({ type: "item.completed", item: { type: "error", message } }));
  assert.match(broken.broken!, /code-mode host/);
  assert.doesNotMatch(JSON.stringify(broken), /private/);
  for (const { answer, other } of [claude, codex, antigravity]) {
    assert.equal(answer, "answer");
    assert.match(other, /theirs/);
    assert.doesNotMatch(other, /ours/);
  }
});
