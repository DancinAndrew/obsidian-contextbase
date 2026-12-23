import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Store } from "../src/store.ts";
import { readNote } from "../src/server.ts";
import { runHook } from "../src/hooks.ts";
import { buildDigest } from "../src/digest.ts";
import { confirmAccess } from "../src/config.ts";

function sample() {
  const vault = mkdtempSync(join(tmpdir(), "cb-access-"));
  mkdirSync(join(vault, "分析"));
  writeFileSync(join(vault, "分析/example.md"), "ambermarker");
  mkdirSync(join(vault, "Agent Memory"));
  writeFileSync(join(vault, "Agent Memory/record.md"), '---\ntype: decision\nsummary: "ambermarker"\n---\nambermarker');
  const run = (...args: string[]) => spawnSync(process.execPath, ["src/cli.ts", ...args, "--vault", vault], {
    encoding: "utf8", env: { HOME: vault, PATH: "" }, input: "",
  });
  return { vault, run, file: join(vault, ".contextbase/config.json") };
}

test("an unconfigured vault previews paths without reading bodies or creating an index", () => {
  const { vault, run } = sample();
  for (const command of ["doctor", "index", "init"]) {
    const result = run(command);
    assert.doesNotMatch(result.stdout, /ambermarker/);
    assert.ok(!existsSync(join(vault, ".contextbase")), command);
  }
  const preview = run("access");
  assert.match(preview.stdout, /分析\/example.md/);
  assert.doesNotMatch(preview.stdout, /ambermarker/);
  assert.ok(!existsSync(join(vault, ".contextbase")));
  assert.throws(() => Store.open(vault), /access/);
});

test("old index, live server, symlinks, restart and hooks respect exclusion changes", () => {
  const { vault, run } = sample();
  confirmAccess(vault);
  const old = Store.open(vault);
  old.sync();
  assert.equal(old.search("ambermarker").length, 2);
  assert.match(readNote(old, "分析/example.md", undefined), /ambermarker/);
  assert.match(buildDigest(old, {}), /ambermarker/);
  run("exclude", "add", "分析");
  run("exclude", "add", "Agent Memory");
  assert.throws(() => old.syncIfStale(), /access|restart/);
  assert.throws(() => readNote(old, "分析/example.md", undefined));
  assert.throws(() => Store.open(vault), /access/);
  assert.equal(run("access", "--yes").status, 0);
  assert.throws(() => old.sync(), /restart/);
  old.close();
  symlinkSync(join(vault, "分析/example.md"), join(vault, "alias.md"));
  const fresh = Store.open(vault);
  fresh.sync();
  assert.equal(fresh.search("ambermarker").length, 0);
  for (const path of ["分析/example.md", "alias.md", join(vault, "分析/example.md"), "Agent Memory/record.md"])
    assert.throws(() => readNote(fresh, path, undefined));
  assert.doesNotMatch(buildDigest(fresh, {}), /ambermarker/);
  fresh.close();
  for (const event of ["session-start", "prompt"] as const)
    assert.doesNotMatch(runHook(event, { prompt: "ambermarker" }, { vault, client: "test" }), /ambermarker/);
});

test("legacy, invalid and misspelled settings cannot silently enable indexing", () => {
  const { file, vault, run } = sample();
  mkdirSync(join(vault, ".contextbase"));
  for (const raw of ['{"exclude":[]}', '{', '{"exclude":"分析"}', '{"exlude":[]}', '{"tools":[]}', '{"tools":["oops"]}', '{"exclude":[".."]}']) {
    writeFileSync(file, raw);
    assert.throws(() => Store.open(vault));
    assert.notEqual(run("access", "--yes").status, 0);
    if (raw !== '{"exclude":[]}') assert.throws(() => confirmAccess(vault));
  }
  assert.ok(!existsSync(join(vault, ".contextbase/index.sqlite")));
});

test("a persisted save-only policy also controls hooks and CLI without a server environment", () => {
  const { vault, run, file } = sample();
  mkdirSync(join(vault, ".contextbase"));
  writeFileSync(file, JSON.stringify({ tools: ["save"] }));
  confirmAccess(vault);
  for (const args of [["search", "ambermarker"], ["recent"], ["--kind", "all", "search", "ambermarker"]]) {
    const result = run(...args);
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stdout, /ambermarker/);
  }
  for (const event of ["session-start", "prompt"] as const)
    assert.equal(runHook(event, { prompt: "ambermarker" }, { vault, client: "test" }), "");
});

test("an index link to another vault is refused before SQLite opens it", () => {
  const a = sample();
  const b = sample();
  confirmAccess(a.vault);
  confirmAccess(b.vault);
  const store = Store.open(a.vault);
  store.sync();
  store.close();
  symlinkSync(join(a.vault, ".contextbase/index.sqlite"), join(b.vault, ".contextbase/index.sqlite"));
  assert.throws(() => Store.open(b.vault), /Linked/);
});
