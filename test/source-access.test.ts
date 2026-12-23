import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { confirmAccess, loadConfig, saveConfig } from "../src/config.ts";
import { buildDigest, recentMemories } from "../src/digest.ts";
import { runHook } from "../src/hooks.ts";
import { saveMemory } from "../src/memory.ts";
import { readNote } from "../src/server.ts";
import { Store } from "../src/store.ts";

function setup(t: TestContext) {
  const vault = mkdtempSync(join(tmpdir(), "cb-links-"));
  t.after(() => rmSync(vault, { recursive: true, force: true }));
  for (const folder of ["Journal", "Public", "Agent Memory"]) mkdirSync(join(vault, folder));
  writeFileSync(join(vault, "Journal/Weekly.md"), "diary");
  writeFileSync(join(vault, "Public/Plan.md"), "plan");
  confirmAccess(vault);
  return vault;
}

function excludeJournal(vault: string) {
  saveConfig(vault, { ...loadConfig(vault), exclude: ["Journal"] });
  confirmAccess(vault);
}

function save(store: Store, summary: string, about: string[], supersedes?: string, cwd = store.vault) {
  const result = saveMemory(store, {
    type: "decision", decidedBy: "agent", summary, body: summary, about, supersedes, confirm: true,
  }, { agent: "fixture", cwd });
  if (result.status !== "saved") throw new Error(result.status);
  return result.path;
}

test("revoking any source also hides related memories across restart, hooks, suggestions and direct reads", t => {
  const vault = setup(t);
  const store = Store.open(vault);
  const linked = save(store, "ambermarker", ["Public/Plan", "Journal/Weekly"]);
  const child = save(store, "amberchild", [linked]);
  const replacement = save(store, "amberreplacement", [], linked);
  const byFolder = save(store, "amberfolder", [], undefined, join(vault, "Journal"));
  const publicOnly = save(store, "publicmarker", ["Public/Plan"]);
  store.close();
  // A shorter same-name source must not take over a previously bound reference.
  writeFileSync(join(vault, "Weekly.md"), "unrelated");
  excludeJournal(vault);
  const fresh = Store.open(vault);
  try {
    fresh.sync();
    assert.deepEqual(recentMemories(fresh).map(item => item.path), [publicOnly]);
    assert.doesNotMatch(buildDigest(fresh), /amber/);
    assert.match(readNote(fresh, publicOnly, undefined), /publicmarker/);
    for (const path of [linked, child, replacement, byFolder]) {
      assert.ok(existsSync(join(vault, path)), "the original note must stay on disk");
      assert.equal(fresh.resolve(path), null);
      assert.equal(fresh.memoryText(path), "");
      assert.throws(() => readNote(fresh, path, undefined));
    }
    assert.deepEqual(fresh.search("ambermarker"), []);
    assert.ok(!fresh.suggest("ambermarker").some(item => item.includes("amber")));
  } finally {
    fresh.close();
  }
  for (const event of ["session-start", "prompt"] as const) {
    assert.doesNotMatch(runHook(event, { prompt: "ambermarker" }, { vault, client: "fixture" }), /amber/);
  }
});

test("a legacy short link with no unique target is unavailable even after a full rebuild", t => {
  const vault = setup(t);
  const legacy = "Agent Memory/old.md";
  writeFileSync(join(vault, legacy), '---\ntype: fact\nabout:\n  - "[[Weekly]]"\n---\nlegacysecret');
  writeFileSync(join(vault, "Public/Weekly.md"), "another");
  const store = Store.open(vault);
  try {
    store.sync();
    assert.equal(store.memory(legacy), undefined);
    unlinkSync(join(vault, "Public/Weekly.md"));
    store.sync();
    assert.ok(store.memory(legacy));
  } finally {
    store.close();
  }
  excludeJournal(vault);
  unlinkSync(join(vault, ".contextbase/index.sqlite"));
  const fresh = Store.open(vault);
  try {
    assert.throws(() => readNote(fresh, legacy, undefined));
    assert.deepEqual(fresh.search("legacysecret"), []);
  } finally {
    fresh.close();
  }
});

test("ambiguous links and excluded working folders cannot create new memories", t => {
  const vault = setup(t);
  writeFileSync(join(vault, "Public/Weekly.md"), "another");
  let store = Store.open(vault);
  const input = { type: "fact", decidedBy: "agent", summary: "test", body: "test" } as const;
  try {
    const result = saveMemory(store, { ...input, about: ["Weekly"] }, { agent: "fixture" });
    assert.equal(result.status, "unresolved");
  } finally {
    store.close();
  }
  excludeJournal(vault);
  store = Store.open(vault);
  try {
    const result = saveMemory(store, input, { agent: "fixture", cwd: join(vault, "Journal") });
    assert.equal(result.status, "refused");
    assert.deepEqual(store.memories(), []);
  } finally {
    store.close();
  }
});

test("a resolved path must still obey saveDeny, even if only the basename was supplied", t => {
  const vault = setup(t);
  saveConfig(vault, { ...loadConfig(vault), saveDeny: ["Journal"] });
  confirmAccess(vault);
  const store = Store.open(vault);
  try {
    const result = saveMemory(store, {
      type: "fact", decidedBy: "agent", summary: "test", body: "test", about: ["Weekly"],
    }, { agent: "fixture" });
    assert.equal(result.status, "refused");
    assert.deepEqual(store.memories(), []);
  } finally {
    store.close();
  }
});

test("a lost source hides a whole replacement chain without deleting or promoting earlier decisions", t => {
  const vault = setup(t);
  const store = Store.open(vault);
  try {
    const prior = save(store, "previous", ["Public/Plan"]);
    const latest = save(store, "current", ["Journal/Weekly"], prior);
    unlinkSync(join(vault, "Journal/Weekly.md"));
    assert.throws(() => readNote(store, latest, undefined));
    assert.deepEqual(recentMemories(store), []);
    assert.equal(store.isIndexed(prior), false);
    assert.ok(existsSync(join(vault, prior)));
    writeFileSync(join(vault, "Journal/Weekly.md"), "diary");
    store.sync();
    assert.equal(store.memory(prior)?.supersededBy, latest);
    assert.deepEqual(recentMemories(store).map(item => item.path), [latest]);
  } finally {
    store.close();
  }
});
