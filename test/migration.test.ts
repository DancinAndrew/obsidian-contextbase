import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { migration } from "../src/migration.ts";
import { planInstall } from "../src/install.ts";
import { tempVault } from "./helpers.ts";

function probe(tools = ["save"]) {
  const vault = tempVault({ tools });
  const file = join(vault, ".codex/config.toml");
  const original = `model = "keep"
[mcp_servers.contextbase]
command = "node"
args = ["/fixture/src/server.ts"]
env = { CONTEXTBASE_VAULT = ${JSON.stringify(vault)}, CONTEXTBASE_TOOLS = "save" }

[mcp_servers.other]
command = "keep"
`;
  mkdirSync(dirname(file));
  writeFileSync(file, original);
  const ctx = { vault, home: vault, cli: resolve("src/cli.ts"), node: process.execPath, claude: null, scope: "vault" as const };
  const run = (...args: string[]) => spawnSync(process.execPath, [ctx.cli, ...args, "--vault", vault], {
    env: { HOME: vault, PATH: "" }, encoding: "utf8", input: "",
  });
  return { ctx, file, original, run, read: () => readFileSync(file, "utf8"), backup: join(vault, ".contextbase/probe-backup.json") };
}

test("init refuses a probe, migration previews, cancels, repeats and restores byte for byte", () => {
  const p = probe();
  assert.throws(() => planInstall(p.ctx), /outside/);
  const preview = p.run("migrate");
  assert.match(preview.stdout, /src\/server.ts -> .*serve --vault/);
  assert.equal(p.read(), p.original);
  assert.equal(existsSync(p.backup), false);
  assert.equal(p.run("migrate", "--yes").status, 0);
  const upgraded = p.read();
  assert.match(upgraded, /CONTEXTBASE_TOOLS = "save"/);
  assert.ok(upgraded.startsWith('model = "keep"'));
  assert.ok(upgraded.endsWith('[mcp_servers.other]\ncommand = "keep"\n'));
  assert.ok(!upgraded.includes("/fixture/src/server.ts"));
  assert.equal(p.run("migrate", "--yes").status, 0);
  assert.equal(p.read(), upgraded);
  assert.equal(p.run("restore").status, 0);
  assert.equal(p.read(), upgraded);
  assert.equal(p.run("restore", "--yes").status, 0);
  assert.equal(p.read(), p.original);
  assert.equal(p.run("restore", "--yes").status, 0);
});

test("failure after backup never overwrites intervening edits, retry succeeds after reconciliation", () => {
  const p = probe();
  const change = migration(p.ctx, false).changes[0]!;
  const edited = p.original + "# concurrent edit\n";
  writeFileSync(p.file, edited);
  assert.throws(change.apply, /changed/);
  assert.equal(p.read(), edited);
  assert.ok(existsSync(p.backup));
  assert.throws(() => migration(p.ctx, false), /changed/);
  writeFileSync(p.file, p.original);
  migration(p.ctx, false).changes[0]!.apply();
  writeFileSync(p.file, p.read() + "# later edit");
  assert.throws(() => migration(p.ctx, true), /changed/);
});

test("unknown probe formats and expanded tools stop before writing", () => {
  const p = probe(["save", "search"]);
  assert.throws(() => migration(p.ctx, false), /save/);
  assert.equal(p.read(), p.original);
  writeFileSync(p.file, p.original.replace("server.ts", "other.ts"));
  assert.throws(() => migration(p.ctx, false), /Unsupported/);
  assert.ok(!existsSync(p.backup));
});
