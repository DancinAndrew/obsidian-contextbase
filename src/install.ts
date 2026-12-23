// One-command install, update and uninstall for Claude Code and Codex (plan 5.2, assumptions H8–H13
// and G37–G47).
//
// `init` only plans by default: every change names the file it touches, and nothing is written
// until the user agrees. In the user's own files only Contextbase's entries are added, replaced or
// removed (entries.ts tells which ones those are). Files that already exist are copied to
// <file>.before-contextbase once, before init first changes them. Uninstall makes no copies, because
// by then the file holds Contextbase's own entries. Running init again is how an installation is
// updated, after an interruption as well as after a new version.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { accessConfirmed, allowedTools, approvedConfig, contextbaseDir, ensureContextbaseDir, loadConfig, requirePersistentTools, severalRoles, toolsFor, type VaultConfig } from "./config.ts";
import {
  CLIENTS, codexBlock, EVENTS, hasUnmanagedServer, hookOf, readCodexBlock, readHook, readRegistration, SERVER, serverCommand, setsWait, shellQuote,
  withCodexBlock, withoutCodexBlock, type Client, type Entry, type Hook,
} from "./entries.ts";
import { localIso } from "./memory.ts";
import { olderMemories } from "./older.ts";
import { MEMORY_FOLDER } from "./rules.ts";
import { backupOf, jsonText, readJson, readText, removeIfEmpty, replaceFile, type Json } from "./settings-file.ts";
import { readHookRuns } from "./state.ts";
import { Store } from "./store.ts";
import { realPath } from "./vault.ts";

export type Scope = "vault" | "user";

export interface InstallContext {
  vault: string; // absolute
  scope: Scope;
  home: string;
  node: string; // absolute path of the Node.js that runs Contextbase
  cli: string; // absolute path of this CLI
  claude: string | null; // the Claude Code CLI, if installed
  clients?: Client[]; // which clients to set up or to remove, all of them by default
  profile?: string; // the role they get. Without one, each keeps the role it has (G46)
}

export interface Change {
  what: string;
  apply: () => void;
}

export interface Plan {
  changes: Change[];
  notes: string[]; // things only the user can do, printed after the changes
  first?: string; // what a person has to do before any of the changes can be made
}

const PERMISSION = "mcp__contextbase";
const NAMES: Record<Client, string> = { claude: "Claude Code", codex: "Codex" };

export function files(ctx: InstallContext) {
  const vaultScope = ctx.scope === "vault";
  return {
    claudeSettings: vaultScope ? join(ctx.vault, ".claude", "settings.local.json") : join(ctx.home, ".claude", "settings.json"),
    codexConfig: vaultScope ? join(ctx.vault, ".codex", "config.toml") : join(ctx.home, ".codex", "config.toml"),
    codexHooks: vaultScope ? join(ctx.vault, ".codex", "hooks.json") : join(ctx.home, ".codex", "hooks.json"),
    codexUserConfig: join(ctx.home, ".codex", "config.toml"),
  };
}

// ---- what is installed now ---------------------------------------------------------------------

interface Installed {
  registration: Entry | "missing" | "other" | "unknown"; // Claude Code's own record of the server
  block?: Entry; // the server in Codex's settings
  hooks: Record<Client, Found[]>;
}

interface Found { event: string; hook: Hook; entry: Entry }

interface HookGroup {
  matcher?: string;
  hooks?: Hook[];
}

const hookFile = (ctx: InstallContext, client: Client) => client === "claude" ? files(ctx).claudeSettings : files(ctx).codexHooks;

// Reads everything before anything is planned, and throws when an entry is not certainly ours.
function inspect(ctx: InstallContext, clients: Client[]): Installed {
  checkSettings(ctx, clients);
  const { codexConfig } = files(ctx);
  const own = (entry: Entry | "changed", file: string): Entry => {
    if (entry === "changed")
      throw new Error(`Contextbase's own entry in ${file} differs from what it writes, so somebody changed it. Nothing was touched. Remove that entry by hand, then run the command again.`);
    // Settings inside this vault that name another one were moved or copied along with the folder.
    if (ctx.scope === "user" && realPath(entry.vault) !== realPath(ctx.vault))
      throw new Error(`${file} connects every project to another vault: ${entry.vault}. Nothing was touched. Run uninstall --scope user for that vault first.`);
    return entry;
  };
  const text = clients.includes("codex") ? readText(codexConfig) ?? "" : "";
  const block = readCodexBlock(text);
  const hooks: Installed["hooks"] = { claude: [], codex: [] };
  for (const client of clients) {
    const file = hookFile(ctx, client);
    eachHook(readJson(file), client, (event, hook, entry) => { hooks[client].push({ event, hook, entry: own(entry, file) }); });
  }
  return {
    registration: clients.includes("claude") ? claudeRegistration(ctx) : "missing",
    ...(block ? { block: own(block, codexConfig) } : {}),
    hooks,
  };
}

function eachHook(settings: Json, client: Client, visit: (event: string, hook: Hook, entry: Entry | "changed") => void): void {
  for (const [event, name] of EVENTS) {
    const groups = (settings.hooks as Record<string, HookGroup[]> | undefined)?.[event];
    for (const group of Array.isArray(groups) ? groups : []) for (const hook of group.hooks ?? []) {
      const entry = readHook(hook, name, client);
      if (entry) visit(event, hook, entry);
    }
  }
}

function entriesOf(found: Installed, client: Client): Entry[] {
  const server = client === "codex" ? found.block : found.registration;
  return [...(server && typeof server === "object" ? [server] : []), ...found.hooks[client].map(({ entry }) => entry)];
}

// An update must not hand a client another role, least of all a wider one.
function roleFor(ctx: InstallContext, client: Client, found: Installed, config: VaultConfig): string | undefined {
  const before = [...new Set(entriesOf(found, client).map(entry => entry.profile))];
  if (ctx.profile === undefined && before.length > 1)
    throw new Error(`${NAMES[client]}'s entries name different roles: ${before.map(id => JSON.stringify(id ?? "default")).join(" and ")}. Say which one with --profile.`);
  const role = ctx.profile ?? before[0];
  const roles = config.reading?.profiles.map(({ id }) => id);
  if (!roles && role !== undefined) throw new Error("Roles need a reading policy, and this vault has none. Set up topics first.");
  if (roles && !roles.includes(role ?? "default"))
    throw new Error(`The rules have no role ${JSON.stringify(role ?? "default")}, so ${NAMES[client]} would get nothing. Choose one with --profile: ${roles.map(id => JSON.stringify(id)).join(", ")}.`);
  return role;
}

// ---- install and update ------------------------------------------------------------------------

export function planInstall(ctx: InstallContext): Plan {
  if (/[\\/]_npx[\\/]/.test(ctx.cli)) {
    throw new Error(
      "Install Contextbase with `npm install -g obsidian-contextbase` first, then run `contextbase init`: " +
        "npx keeps packages in a cache that can be cleaned, which would break the paths written into your settings.",
    );
  }
  const paths = files(ctx);
  const clients = ctx.clients ?? CLIENTS;
  const config = loadConfig(ctx.vault);
  requirePersistentTools(config);
  const found = inspect(ctx, clients);
  const { registration } = found;
  if (clients.includes("codex") && hasUnmanagedServer(readText(paths.codexConfig) ?? "")) {
    throw new Error(
      `${paths.codexConfig} already defines [mcp_servers.${SERVER}] outside Contextbase's managed block. ` +
        "Keep the existing entry. Preview migrate for a supported save-only probe.",
    );
  }
  if (registration === "other") throw new Error("Claude Code already has an unverified contextbase. Left unchanged.");
  const entries = Object.fromEntries(clients.map(client => {
    const profile = roleFor(ctx, client, found, config);
    return [client, { node: ctx.node, cli: ctx.cli, vault: ctx.vault, ...(profile === undefined ? {} : { profile }) }];
  })) as Record<Client, Entry>;

  const changes: Change[] = [
    {
      what: config.reading ? "Check the approved read-only policy (no persistent topic index)"
        : `Create ${join(ctx.vault, ".contextbase")}/ (kept out of Git by its own .gitignore) and build the search index`,
      apply: () => {
        if (approvedConfig(ctx.vault).reading) return;
        ensureContextbaseDir(ctx.vault);
        const store = Store.open(ctx.vault);
        try {
          store.sync();
        } finally {
          store.close();
        }
      },
    },
  ];
  const notes: string[] = [];
  const edit = (what: string, file: string, before: string | undefined, after: string, ours: boolean) => {
    // A file that holds our entries already is no longer what it was before Contextbase.
    changes.push({ what, apply: () => replaceFile(file, before, after, !ours) });
  };

  if (clients.includes("claude")) {
    const entry = entries.claude;
    const args = ["mcp", "add", SERVER, "--scope", claudeScope(ctx), "--", ...serverCommand(entry)];
    const command = `claude ${args.map(shellQuote).join(" ")}`;
    const where = ctx.scope === "vault" ? "sessions started in this vault" : "every project";
    if (registration === "unknown") notes.push(`Claude Code's CLI was not found or did not answer. To register the server, run in ${ctx.vault}: ${command}`);
    else if (registration === "missing") {
      // `add` refuses a name that is taken, so nothing that appeared since can be overwritten.
      changes.push({ what: `Register the MCP server with Claude Code for ${where}: ${command}${roleText(entry)}`, apply: () => runClaude(ctx, args) });
    } else if (!isDeepStrictEqual(registration, entry)) {
      changes.push({
        what: `Replace the MCP server registered with Claude Code for ${where}: ${command}${difference(registration, entry)}`,
        apply: () => {
          if (!isDeepStrictEqual(claudeRegistration(ctx), registration)) throw new Error("Claude Code's contextbase changed after the preview. Left unchanged.");
          runClaude(ctx, removeArgs(ctx));
          try {
            runClaude(ctx, args);
          } catch (error) {
            throw new Error(`${messageOf(error)}\nThe earlier registration is removed already. Run init again to finish.`);
          }
        },
      });
    }
    const settings = readJson(paths.claudeSettings);
    const allowed = (settings.permissions as { allow?: unknown } | undefined)?.allow;
    if (!Array.isArray(allowed) || !allowed.includes(PERMISSION) || !upToDate(found.hooks.claude, entry, "claude")) {
      edit(`${verb(found.hooks.claude)} (session start, prompt, stop) and the permission rule ${PERMISSION} to ${paths.claudeSettings}${changed(found.hooks.claude, entry)}`,
        paths.claudeSettings, readText(paths.claudeSettings), jsonText(addPermission(addHooks(settings, entry, "claude"))), found.hooks.claude.length > 0);
    }
  }
  if (clients.includes("codex")) {
    const entry = entries.codex;
    const text = readText(paths.codexConfig);
    const own = ctx.scope === "vault" && setsWait(readText(paths.codexUserConfig));
    const waits = own || setsWait(text);
    if (!isDeepStrictEqual(found.block, entry) || !waits) {
      const what = !found.block ? `Add the MCP server, with its tools approved, to ${paths.codexConfig}${roleText(entry)}`
        : isDeepStrictEqual(found.block, entry) ? `Update ${paths.codexConfig}`
        : `Replace the MCP server in ${paths.codexConfig}${difference(found.block, entry)}`;
      edit(what + (waits ? "" : ". Codex will wait up to 10 seconds for MCP servers when it starts, not 1, so that a busy computer doesn't leave Contextbase out"),
        paths.codexConfig, text, withCodexBlock(text ?? "", entry, own), Boolean(found.block));
    }
    if (!upToDate(found.hooks.codex, entry, "codex")) {
      edit(`${verb(found.hooks.codex)} to ${paths.codexHooks}${changed(found.hooks.codex, entry)}`,
        paths.codexHooks, readText(paths.codexHooks), jsonText(addHooks(readJson(paths.codexHooks), entry, "codex")), found.hooks.codex.length > 0);
      notes.push("In Codex, run /hooks once and trust the three Contextbase hooks; until then Codex skips them without a warning. It asks again after every change.");
    }
    if (ctx.scope === "vault" && !codexTrusts(ctx)) {
      notes.push(`Codex reads ${paths.codexConfig} only for trusted folders: open Codex in ${ctx.vault} once and trust it.`);
    }
  }

  const ignore = missingIgnores(ctx, clients);
  if (ignore.length > 0) {
    const gitignore = join(ctx.vault, ".gitignore");
    const text = readText(gitignore);
    changes.push({
      what: `Add ${ignore.join(" and ")} to ${gitignore}, so these local settings stay out of the vault's Git history`,
      apply: () => replaceFile(gitignore, text, `${(text ?? "").trimEnd()}\n${ignore.join("\n")}\n`.trimStart()),
    });
  }
  notes.push(`Start a new ${clients.map(client => NAMES[client]).join(" or ")} session${ctx.scope === "vault" ? " in the vault" : ""}; sessions that are already open do not load the changes.`);
  const first = accessConfirmed(ctx.vault, config) ? undefined
    : `Confirm what agents may read, in the settings of the Obsidian plugin or with: contextbase access --vault ${shellQuote(ctx.vault)}`;
  return { changes, notes, ...(first === undefined ? {} : { first }) };
}

const claudeScope = (ctx: InstallContext) => ctx.scope === "vault" ? "local" : "user";
const removeArgs = (ctx: InstallContext) => ["mcp", "remove", SERVER, "--scope", claudeScope(ctx)];
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const roleText = ({ profile }: Entry) => profile === undefined ? "" : ` (role ${JSON.stringify(profile)})`;
const verb = (found: Found[]) => found.length ? "Write the current three hooks" : "Add three hooks";

// What an update replaces, so that the user sees whose entry it was.
function difference(from: Entry, to: Entry): string {
  const parts = [
    ...(from.node !== to.node || from.cli !== to.cli ? [`it ran ${from.node} ${from.cli}`] : []),
    ...(from.vault !== to.vault ? [`it served another vault, ${from.vault}`] : []),
    ...(from.profile !== to.profile ? [`its role was ${JSON.stringify(from.profile ?? "default")} and becomes ${JSON.stringify(to.profile ?? "default")}`] : []),
  ];
  return parts.length ? ` (${parts.join("; ")})` : "";
}

const changed = (found: Found[], entry: Entry) => found[0] ? difference(found[0].entry, entry) : roleText(entry);

function upToDate(found: Found[], entry: Entry, client: Client): boolean {
  return isDeepStrictEqual(found.map(({ event, hook }) => [event, hook]), EVENTS.map(([event, name]) => [event, hookOf(entry, name, client)]));
}

function addHooks(settings: Json, entry: Entry, client: Client): Json {
  const cleaned = removeHooks(settings, client);
  const hooks = { ...(cleaned.hooks as Record<string, HookGroup[]> | undefined) };
  for (const [event, name] of EVENTS) hooks[event] = [...(hooks[event] ?? []), { hooks: [hookOf(entry, name, client)] }];
  return { ...cleaned, hooks };
}

function addPermission(settings: Json): Json {
  const permissions = (settings.permissions ?? {}) as { allow?: string[] };
  return { ...settings, permissions: { ...permissions, allow: [...(permissions.allow ?? []).filter(rule => rule !== PERMISSION), PERMISSION] } };
}

// ---- uninstall ---------------------------------------------------------------------------------

export function planUninstall(ctx: InstallContext): Plan {
  const paths = files(ctx);
  const clients = ctx.clients ?? CLIENTS;
  const changes: Change[] = [];
  const notes: string[] = [];
  const copies: string[] = []; // from before Contextbase, still of use to the user
  const found = inspect(ctx, clients);
  const { registration } = found;
  // A file that init made has no copy from before. It goes when nothing else is left in it. One that
  // says the same as its copy again gets the user's own layout back, and the copy has served.
  const edit = (what: string, file: string, after: string, empty: boolean) => {
    const before = readText(file);
    const copy = readText(backupOf(file));
    const gone = empty && copy === undefined;
    const back = copy !== undefined && sameSettings(file, copy, after);
    changes.push({
      what: gone ? `Remove ${file}, which holds nothing but Contextbase's entries` : what,
      apply: () => {
        replaceFile(file, before, gone ? undefined : back ? copy : after);
        if (back) replaceFile(backupOf(file), copy, undefined);
        if (gone && ctx.scope === "vault") removeIfEmpty(dirname(file));
      },
    });
    if (copy !== undefined && !back) copies.push(backupOf(file));
  };
  if (clients.includes("claude")) {
    const command = `claude ${removeArgs(ctx).join(" ")}`;
    if (registration === "unknown") {
      notes.push(`Claude Code's CLI was not found or did not answer, so its registration was not checked. Only after verifying the scope and command, remove the server in ${ctx.vault}: ${command}`);
    } else if (registration === "other") {
      notes.push("Claude Code has a contextbase that init did not register this way. It was left alone.");
    } else if (registration !== "missing") {
      changes.push({
        what: `Remove the MCP server from Claude Code: ${command}`,
        apply: () => {
          if (!isDeepStrictEqual(claudeRegistration(ctx), registration)) throw new Error("Claude Code's contextbase changed after the preview. Left unchanged.");
          runClaude(ctx, removeArgs(ctx));
        },
      });
    }
    const settings = readJson(paths.claudeSettings);
    const left = removePermission(removeHooks(settings, "claude"));
    if (found.hooks.claude.length || !isDeepStrictEqual(left, settings))
      edit(`Remove Contextbase's hooks and permission rule from ${paths.claudeSettings}`, paths.claudeSettings, jsonText(left), !Object.keys(left).length);
  }
  if (clients.includes("codex")) {
    const text = readText(paths.codexConfig) ?? "";
    const left = withoutCodexBlock(text);
    if (left !== text) {
      edit(`Remove Contextbase's block from ${paths.codexConfig}`, paths.codexConfig, left, !left);
    }
    if (found.hooks.codex.length) {
      const left = removeHooks(readJson(paths.codexHooks), "codex");
      edit(`Remove Contextbase's hooks from ${paths.codexHooks}`, paths.codexHooks, jsonText(left), !Object.keys(left).length);
    }
  }
  notes.push(...kept(ctx, copies));
  return { changes, notes };
}

// Uninstalling takes the clients' connection away, never what they recorded or the user approved (G42).
function kept(ctx: InstallContext, copies: string[]): string[] {
  const dir = contextbaseDir(ctx.vault);
  return [
    `Memories stay in ${join(ctx.vault, MEMORY_FOLDER)}/.`,
    ...(existsSync(dir) ? [`The rules, your approvals and unconfirmed progress stay in ${dir}/. Keep that folder: without it no approved decision counts any more.`] : []),
    ...(existsSync(join(dir, "index.sqlite")) ? [`Only ${join(dir, "index.sqlite")} can be deleted safely. It is built from your notes.`] : []),
    ...(copies.length ? [`Your settings from before Contextbase are still in ${copies.join(" and ")}. Delete them when you no longer need them.`] : []),
  ];
}

function sameSettings(file: string, a: string, b: string): boolean {
  if (!file.endsWith(".json")) return a.trimEnd() === b.trimEnd();
  try {
    return isDeepStrictEqual(JSON.parse(a), JSON.parse(b));
  } catch {
    return false; // the copy was an empty file
  }
}

// Other people's hooks and groups stay as they are, and so do lists that were empty before.
function removeHooks(settings: Json, client: Client): Json {
  const ours = new Set<Hook>();
  eachHook(settings, client, (_, hook) => { ours.add(hook); });
  if (!ours.size) return settings;
  const hooks: Record<string, HookGroup[]> = {};
  for (const [event, groups] of Object.entries(settings.hooks as Record<string, HookGroup[]>)) {
    const left = Array.isArray(groups) ? groups.flatMap(group => {
      const others = group.hooks?.filter(hook => !ours.has(hook));
      return others?.length === group.hooks?.length ? [group] : others?.length ? [{ ...group, hooks: others }] : [];
    }) : groups;
    if (!Array.isArray(left) || left.length || !groups.length) hooks[event] = left;
  }
  const { hooks: _, ...rest } = settings;
  return Object.keys(hooks).length ? { ...settings, hooks } : rest;
}

function removePermission(settings: Json): Json {
  const { permissions, ...rest } = settings as { permissions?: { allow?: unknown } };
  if (!permissions || !Array.isArray(permissions.allow) || !permissions.allow.includes(PERMISSION)) return settings;
  const { allow, ...others } = permissions as { allow: unknown[] };
  const left = allow.filter(rule => rule !== PERMISSION);
  const next = left.length ? { ...permissions, allow: left } : others;
  return Object.keys(next).length ? { ...settings, permissions: next } : rest;
}

// ---- checks ------------------------------------------------------------------------------------

// The copy from before Contextbase and a file being written sit next to the settings, so the
// pattern covers them too (G47).
function missingIgnores(ctx: InstallContext, clients: Client[]): string[] {
  if (ctx.scope !== "vault" || !existsSync(join(ctx.vault, ".git"))) return [];
  const wanted: Record<Client, { pattern: string; paths: string[] }> = {
    codex: { pattern: ".codex/", paths: [".codex/config.toml"] },
    claude: { pattern: ".claude/settings.local.json*", paths: [".claude/settings.local.json", backupOf(".claude/settings.local.json")] },
  };
  const lines = (readText(join(ctx.vault, ".gitignore")) ?? "").split(/\r?\n/).map(line => line.trim());
  return (["codex", "claude"] as const).filter(client => clients.includes(client)).flatMap(client => {
    const { pattern, paths } = wanted[client];
    const ignored = paths.every(path => {
      const { status } = spawnSync("git", ["-C", ctx.vault, "check-ignore", "-q", path]);
      return status === 0 || (status !== 1 && lines.includes(pattern)); // git missing: a plain look
    });
    return ignored ? [] : [pattern];
  });
}

function codexTrusts(ctx: InstallContext): boolean {
  const text = readText(files(ctx).codexUserConfig) ?? "";
  const header = `[projects.${JSON.stringify(ctx.vault)}]`;
  const start = text.indexOf(header);
  if (start === -1) return false;
  const section = text.slice(start + header.length).split(/\n\[/)[0] ?? "";
  return /trust_level\s*=\s*"trusted"/.test(section);
}

export function doctor(ctx: InstallContext): string[] {
  const paths = files(ctx);
  const lines: string[] = [];
  const mark = (ok: boolean, text: string) => lines.push(`${ok ? "✓" : "✗"} ${text}`);

  const config = approvedConfig(ctx.vault);
  mark(true, "Access confirmed. Tools: " + allowedTools(config).join(", "));
  if (config.reading) {
    const older = olderMemories(ctx.vault, config).length;
    if (older) lines.push(`? ${older} older ${older === 1 ? "memory" : "memories"} in ${JSON.stringify(MEMORY_FOLDER)} that no agent gets, because you never approved ${older === 1 ? "it" : "them"}. Run contextbase access to list ${older === 1 ? "it" : "them"}`);
  } else {
    const store = Store.open(ctx.vault);
    try {
      const stats = store.sync();
      const counts = store.counts();
      mark(true, `Index: ${counts.notes} notes and ${counts.memories} memories (tokenizer ${store.tokenizer}, ${stats.ms} ms to check)`);
    } finally {
      store.close();
    }
  }

  // An entry can outlive the program it runs, for example after an update that moved it.
  const state = (found: Entry[]): { ok: boolean; more: string } => {
    const gone = [...new Set(found.flatMap(({ node, cli }) => [node, cli]))].filter(path => !existsSync(path));
    if (gone.length) return { ok: false, more: `: ${gone.join(" and ")} is gone. Run init again` };
    const away = found.find(({ vault }) => realPath(vault) !== realPath(ctx.vault));
    if (away) return { ok: false, more: `: it serves another vault, ${away.vault}. Run init again` };
    return { ok: found.length > 0, more: found.length ? "" : ": not installed" };
  };
  const entries: Record<Client, Array<Entry | "changed">> = { claude: [], codex: [] };
  const own = (found: Array<Entry | "changed">) => found.filter(entry => entry !== "changed");
  const report = (what: string, found: Array<Entry | "changed">) => {
    const { ok, more } = found.includes("changed") ? { ok: false, more: ": somebody changed Contextbase's entry" } : state(own(found));
    mark(ok, what + more);
  };

  if (ctx.claude) {
    const result = askClaude(ctx);
    const status = /Status:\s*(.+)/.exec(result.stdout ?? "")?.[1]?.trim();
    const registration = claudeRegistration(ctx, result);
    if (typeof registration === "object") entries.claude.push(registration);
    const { ok, more } = typeof registration === "object" ? state([registration]) : { ok: false, more: "" };
    mark(ok && Boolean(status?.includes("Connected")), `Claude Code MCP server: ${status ?? "not registered for this vault"}${more}`);
  } else {
    lines.push("? Claude Code MCP server: the claude CLI was not found, so it cannot be checked");
  }
  const hooks = (client: Client) => {
    const found: Array<Entry | "changed"> = [];
    eachHook(readJson(hookFile(ctx, client)), client, (_, _hook, entry) => { found.push(entry); });
    entries[client].push(...found);
    return found;
  };
  report(`Claude Code hooks in ${paths.claudeSettings}`, hooks("claude"));
  const codex = readText(paths.codexConfig) ?? "";
  if (codex.includes("# contextbase migrated save-only probe")) {
    lines.push("? Migrated Codex probe: verify save-only with tools/list. No hooks installed by migrate.");
  } else {
    const block = readCodexBlock(codex);
    if (block) entries.codex.push(block);
    report(`Codex MCP server in ${paths.codexConfig}`, block ? [block] : []);
    if (block && ![codex, readText(paths.codexUserConfig)].some(setsWait))
      lines.push("? Codex waits only 1 second for MCP servers, so on a busy computer it can start without Contextbase. Run init again");
  }
  report(`Codex hooks in ${paths.codexHooks}`, hooks("codex"));
  const trusted = (readText(paths.codexUserConfig) ?? "").includes(`[hooks.state."${paths.codexHooks}:session_start`);
  mark(trusted, trusted ? "Codex hooks trusted" : "Codex hooks not trusted yet: run /hooks in Codex and trust them");

  const runs = readHookRuns(ctx.vault);
  for (const client of CLIENTS) {
    if (config.reading) {
      const roles = [...new Set(own(entries[client]).map(({ profile }) => profile ?? "default"))];
      for (const role of roles) {
        const tools = toolsFor(config, role);
        mark(tools.length > 0, tools.length
          ? `${NAMES[client]} ${severalRoles(config) ? `has the role ${JSON.stringify(role)} and ` : ""}may use: ${tools.join(", ")}`
          : `${NAMES[client]} has the role ${JSON.stringify(role)}, which the rules don't have. It gets nothing`);
      }
      if (roles.length > 1) mark(false, `${NAMES[client]}'s entries name different roles. Run init again with --profile`);
    }
    const last = Object.entries(runs)
      .filter(([key]) => key.startsWith(`${client}:`))
      .map(([, at]) => at)
      .sort()
      .at(-1);
    // Codex drops its trust in a hook that changed, and says nothing about it.
    const written = statSync(hookFile(ctx, client), { throwIfNoEntry: false })?.mtimeMs;
    const since = last && written !== undefined && written > Date.parse(last) ? ", before their settings last changed. Start a new session to see them run" : "";
    mark(Boolean(last) && !since, last ? `${client} hooks last ran at ${localIso(new Date(last))}${since}` : `${client} hooks have not run yet`);
  }
  return lines;
}

function checkSettings(ctx: InstallContext, clients: Client[]): void {
  const paths = files(ctx);
  const settings = [...(clients.includes("codex") ? [paths.codexConfig, paths.codexHooks] : []), ...(clients.includes("claude") ? [paths.claudeSettings] : [])];
  for (const file of [...settings, join(ctx.vault, ".gitignore")]) {
    if ([dirname(file), file].some((path) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()))
      throw new Error("Refusing linked settings: " + file);
  }
}

function askClaude(ctx: InstallContext) {
  return spawnSync(ctx.claude!, ["mcp", "get", SERVER], { cwd: ctx.vault, encoding: "utf8", timeout: 30_000 });
}

// Only a registration in our scope, for this vault, that init could have written is ours.
function claudeRegistration(ctx: InstallContext, result?: ReturnType<typeof askClaude>): Installed["registration"] {
  if (!ctx.claude) return "unknown";
  const { status, stdout } = result ?? askClaude(ctx);
  if (status === null) return "unknown"; // it could not start, crashed or took too long
  if (status !== 0) return "missing";
  const scoped = (stdout ?? "").split(/\r?\n/).some((line) => line.trim().startsWith(ctx.scope === "vault" ? "Scope: Local" : "Scope: User"));
  return (scoped && readRegistration(stdout ?? "", ctx.vault)) || "other";
}

function runClaude(ctx: InstallContext, args: string[]): void {
  const result = spawnSync(ctx.claude!, args, { cwd: ctx.vault, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`claude ${args.join(" ")} failed: ${(result.stderr || result.stdout || "").trim()}`);
  }
}

// Homebrew runs Node from a versioned Cellar folder that the next upgrade deletes, while the
// `node` in its bin folder is a link that follows upgrades. Prefer the first `node` on PATH when it
// is the same program, so the commands written into settings keep working after an upgrade.
export function stableNodePath(execPath: string): string {
  const onPath = findOnPath("node");
  if (!onPath || onPath === execPath) return execPath;
  try {
    return realpathSync(onPath) === realpathSync(execPath) ? onPath : execPath;
  } catch {
    return execPath;
  }
}

export function findOnPath(command: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, command);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}
