import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { headOf, recordName } from "../src/decision.ts";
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
