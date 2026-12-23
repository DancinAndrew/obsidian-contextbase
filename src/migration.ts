// Intentionally narrow: migrate only a simple vault-local Codex save probe. Never
// interpret arbitrary TOML, move unrelated sections, or import probe logging settings.
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { approvedConfig, contextbaseDir } from "./config.ts";
import { files, type InstallContext, type Plan } from "./install.ts";

const header = "[mcp_servers.contextbase]";
const marker = "# contextbase migrated save-only probe";

function checkedRead(path: string): string | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile()) throw new Error("Expected a regular file: " + path);
  return readFileSync(path, "utf8");
}

function replace(path: string, before: string, after: string) {
  const tmp = path + "." + randomUUID();
  writeFileSync(tmp, after, { flag: "wx", mode: 0o600 });
  try {
    if (checkedRead(path) !== before) throw new Error("Settings changed since preview");
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function requireSaveOnly(vault: string) {
  if (approvedConfig(vault).tools?.join(",") !== "save")
    throw new Error('Set vault config "tools":["save"] and confirm access first');
}

export function migration(ctx: InstallContext, restore: boolean): Plan {
  if (ctx.scope !== "vault") throw new Error("Migration requires vault scope");
  const file = files(ctx).codexConfig;
  if (lstatSync(join(ctx.vault, ".codex")).isSymbolicLink()) throw new Error("Linked settings directory");
  const backup = join(contextbaseDir(ctx.vault), "probe-backup.json");
  const current = checkedRead(file);
  if (!current) throw new Error("Missing Codex config");
  const saved = checkedRead(backup);
  const done = { changes: [], notes: ["Already in the requested state."] };
  if (restore && saved === undefined) throw new Error("No migration backup");
  const snapshot = saved === undefined ? undefined : JSON.parse(saved);
  const before: string = snapshot === undefined ? current : snapshot?.before;
  if (typeof before !== "string") throw new Error("Invalid backup");
  const lines = before.split("\n");
  const start = lines.indexOf(header);
  if (start < 0 || lines.lastIndexOf(header) !== start || before.includes(marker) ||
      before.includes('"""') || before.includes("'''")) throw new Error("Unsupported or ambiguous probe");
  let end = start + 1;
  while (end < lines.length && !lines[end]!.startsWith("[")) end++;
  const block = lines.slice(start + 1, end).filter((line) => line.trim());
  if (block.length !== 3 || !/^command\s*=\s*"(?:[^"]*\/)?node"$/.test(block[0]!) ||
      !/^args\s*=\s*\[\s*"[^"]*\/src\/server\.ts"\s*\]$/.test(block[1]!) ||
      block[2] !== `env = { CONTEXTBASE_VAULT = ${JSON.stringify(ctx.vault)}, CONTEXTBASE_TOOLS = "save" }` ||
      lines.some((line, i) => i !== start && /mcp_servers.*contextbase/.test(line)))
    throw new Error("Unsupported probe. Leave it in place and review manually.");
  const replacement = [marker, header, "command = " + JSON.stringify(ctx.node),
    "args = " + JSON.stringify([ctx.cli, "serve", "--vault", ctx.vault]), 'env = { CONTEXTBASE_TOOLS = "save" }', ""];
  const after = [...lines.slice(0, start), ...replacement, ...lines.slice(end)].join("\n");
  if (snapshot && snapshot.after !== after) throw new Error("Backup or installation changed. Review manually.");
  if (current === (restore ? before : after)) return done;
  if (current !== (restore ? after : before)) throw new Error("Settings changed. Compare the backup manually.");
  if (!restore) requireSaveOnly(ctx.vault);
  const what = restore ? "Restore original Codex probe from " + backup :
    `Back up ${file} to ${backup}. Replace only ${header}: src/server.ts -> ${ctx.cli} serve --vault ${ctx.vault}. Keep save only, no hooks.`;
  return { notes: ["Restart clients and verify tools/list."], changes: [{ what, apply() {
    if (!restore) requireSaveOnly(ctx.vault);
    if (saved === undefined) writeFileSync(backup, JSON.stringify({ before, after }), { flag: "wx", mode: 0o600 });
    replace(file, current, restore ? before : after);
  } }] };
}
