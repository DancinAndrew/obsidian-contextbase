import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { headOf, passage, recordName, type Head } from "../src/decision.ts";
import { backing, catalog, inspectNote, select, type Report } from "../src/projection.ts";
import { digest } from "../src/source.ts";

test("the shared rules reach no Node or Obsidian module, directly or through an import", () => {
  const seen = new Set<string>();
  const outside = new Set<string>();
  const pending = ["projection.ts", "decision.ts", "reading-policy.ts", "note-signals.ts"];
  for (let file = pending.pop(); file; file = pending.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(new URL("../src/" + file, import.meta.url), "utf8");
    assert.doesNotMatch(text, /\b(?:process|Buffer|require|import)\s*[.(]/, file);
    for (const [, name] of text.matchAll(/\bfrom\s+"([^"]+)"/g)) {
      if (name!.startsWith("./")) pending.push(name!.slice(2));
      else outside.add(name!);
    }
  }
  assert.deepEqual([...outside], ["zod"]);
  assert.ok(seen.has("text.ts") && !seen.has("vault.ts") && !seen.has("store.ts"));
});

// Every module that is loaded because of `entry`, and what it takes from outside. `import type` is
// erased, but `import { type X }` still loads its module.
function loaded(entry: string) {
  const files = new Set<string>();
  const outside = new Set<string>();
  const pending = [entry];
  for (let file = pending.pop(); file; file = pending.pop()) {
    if (files.has(file)) continue;
    files.add(file);
    const text = readFileSync(new URL("../src/" + file, import.meta.url), "utf8");
    const imports = /^\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\bfrom\s+)?"([^"]+)"|\bimport\(\s*"([^"]+)"/gm;
    for (const [, name = "", dynamic = ""] of text.matchAll(imports)) {
      const from = name || dynamic;
      if (from.startsWith("./")) pending.push(from.slice(2));
      else outside.add(from);
    }
  }
  return { files, outside };
}

test("what the plugin bundles never loads SQLite", () => {
  // The search engine itself shows that the check can find it, through one import and through two.
  assert.ok(loaded("store.ts").outside.has("node:sqlite"));
  assert.ok(loaded("server.ts").files.has("reader.ts") && loaded("server.ts").outside.has("node:sqlite"));
  for (const entry of ["approvals.ts", "access.ts", "preview.ts", "reconfirm.ts", "proposals.ts", "scope.ts"]) {
    const { files, outside } = loaded(entry);
    for (const engine of ["store.ts", "reader.ts"]) assert.ok(!files.has(engine), `${entry} loads ${engine}`);
    assert.ok(!outside.has("node:sqlite"), `${entry} loads node:sqlite`);
  }
  assert.ok(loaded("approvals.ts").files.has("ledger.ts"));
});

test("whether a report may be shown is decided from the notes and rules alone", () => {
  const note = (path: string, text: string) => inspectNote(digest, "v", path, text, 0);
  const plan = note("Study/Plan.md", "# Plan\nSpeaking on Mondays.\n");
  const index = catalog([plan, note("Agent Memory/a.md", "---\ndecision_id: x\n---\nText.\n")]);
  const topic = { id: "study", folders: ["Study"] };
  const rules = { config: { saveDeny: [] as string[] }, profile: { id: "p", topics: ["study"], allow: ["."] }, topic };
  const heads = new Map<string, Head>();
  const host = { heads, now: 0, hash: digest };
  const report: Report = {
    operation: "a".repeat(64), topic: "study", profile: "p", summary: "Done", body: "Finished.",
    sources: [{ path: "old name.md", sourceId: plan.sourceId, revision: digest("old text"), lines: 1, passage: passage(digest, plan.lines, 2, 2) }],
  };
  const shown = (change: Partial<Report> = {}, more: Partial<typeof rules> = {}, folder = "Agent Memory/2026-12") =>
    backing({ ...report, ...change }, index, select(index, topic, host), host, { ...rules, ...more }, folder)?.map(n => n.path);
  assert.deepEqual(shown(), ["Study/Plan.md"]);
  assert.equal(shown({ topic: "exam" }), undefined);
  assert.equal(shown({ profile: "other" }), undefined);
  assert.equal(shown({ sources: [{ ...report.sources[0]!, sourceId: index.notes[1]!.sourceId, passage: passage(digest, index.notes[1]!.lines, 4, 4) }] }), undefined);
  assert.equal(shown({}, { config: { saveDeny: ["Finished"] } }), undefined);
  assert.equal(shown({}, { profile: { ...rules.profile, allow: ["Study"] } }), undefined);
  heads.set("a".repeat(32), { state: "conflict" });
  assert.equal(shown(), undefined);
});

test("a decision's history counts only when every revision is present and linked", () => {
  const vaultId = digest("vault");
  const id = "c".repeat(32);
  const files = new Map<string, string>();
  let previous: string | null = null;
  for (let revision = 1; revision <= 3; revision++) {
    const text = JSON.stringify({
      format: 1, vaultId, decisionId: id, revision, previous, operation: digest("op" + revision), channel: "plugin",
      at: "2026-12-23T08:00:00+08:00", state: "active", topic: "t", type: "fact", path: "x.md", note: digest("note" + revision),
      sources: [{ path: "s.md", sourceId: digest("s"), revision: digest("r"), lines: 1, passage: digest("p") }],
    });
    files.set(recordName(revision), text);
    previous = digest(text);
  }
  const head = (change: (m: Map<string, string>) => void) => {
    const copy = new Map(files);
    change(copy);
    return headOf(digest, vaultId, id, copy);
  };
  const whole = head(() => {});
  assert.equal(whole.state === "active" && whole.record.revision, 3);
  for (const n of [1, 2]) assert.equal(head(m => m.delete(recordName(n))).state, "conflict");
  assert.equal(head(m => m.clear()).state, "conflict");
  assert.equal(head(m => m.set("notes.txt", "")).state, "conflict");
  assert.equal(head(m => m.set(recordName(2), files.get(recordName(2))!.replace("x.md", "y.md"))).state, "conflict");
  assert.equal(head(m => m.set(recordName(3), files.get(recordName(3))!.replace('"format":1', '"format":2'))).state, "conflict");
  assert.equal(headOf(digest, digest("other"), id, files).state, "conflict");
  assert.equal(headOf(digest, vaultId, "d".repeat(32), files).state, "conflict");
});
