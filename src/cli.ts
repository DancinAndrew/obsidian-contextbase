#!/usr/bin/env node
// The `contextbase` command: the MCP server, the hooks, installation, and a few commands for
// looking at the index by hand. Hooks run on every prompt, so the MCP SDK is loaded only by the
// commands that need it.
import { parseArgs } from "node:util";
import { UsageError, vaultOf, type Options } from "./args.ts";
import { applyAccess, previewAccess } from "./access.ts";
import { allowedTools, loadConfig, normalizeFolder, requirePersistentTools, saveConfig, severalRoles } from "./config.ts";
import { buildDigest } from "./digest.ts";
import { formatHit } from "./format.ts";
import { Store } from "./store.ts";
import { VERSION } from "./version.ts";
import { LIMITS } from "./proposals.ts";
import { readOnce } from "./reader.ts";
import { MEMORY_FOLDER } from "./rules.ts";
import { digest } from "./source.ts";
import { confirmed, printable } from "./terminal.ts";

const USAGE = `contextbase ${VERSION}: shared memory for AI agents, kept as notes in an Obsidian vault

Usage:
  contextbase access --vault <path>                review who may read what, confirm it in a terminal
  contextbase access --vault <path> --yes          confirm without a question, unless it widens access
  contextbase serve --vault <path> [--profile <id>]  run the MCP server on stdio
  contextbase index --vault <path>                 bring the index up to date
  contextbase search <words> --vault <path>        search notes and memories
  contextbase recent --vault <path>                print the recent-work digest
  contextbase fetch <path> --topic <id> --vault <path> [--lines 1-10] [--revision <hash>]
  contextbase proposals|decisions --vault <path>   what waits for you, what is in effect
  contextbase approve|reject <id> --vault <path>   decide on a proposal, in a terminal
  contextbase withdraw <id> --vault <path>         end a decision, in a terminal
  contextbase reconfirm <id> --vault <path>        approve a decision again after a change, in a terminal
  contextbase restore-note <id> --vault <path>     put the approved note back, in a terminal
  contextbase exclude list|add|remove [folder] --vault <path>
  contextbase hook session-start|prompt|stop --vault <path> --client claude|codex|antigravity [--profile <id>]
  contextbase migrate|restore --vault <path> [--yes]  vault-local Codex save probe
  contextbase init --vault <path> [--scope vault|user] [--client claude|codex] [--profile <id>] [--yes]
                                                   connect the clients, or update that connection
  contextbase uninstall --vault <path> [--scope vault|user] [--client claude|codex] [--yes]
  contextbase doctor --vault <path>

With a reading policy, search/recent/fetch also accept --topic <id> or --active <note.md>, and --profile <id>
names the role a command runs as. Without it, that is "default".
--vault can be left out when CONTEXTBASE_VAULT is set.`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      vault: { type: "string" },
      kind: { type: "string" },
      limit: { type: "string" },
      cwd: { type: "string" },
      client: { type: "string" },
      scope: { type: "string" },
      topic: { type: "string" },
      profile: { type: "string" },
      active: { type: "string" },
      lines: { type: "string" },
      revision: { type: "string" },
      yes: { type: "boolean", short: "y" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean" },
    },
  });
  const [command, ...rest] = positionals;
  if (values.version) {
    console.log(VERSION);
    return 0;
  }
  if (values.help || !command) {
    console.log(USAGE);
    return command || values.help ? 0 : 1;
  }

  if (values.profile !== undefined) {
    if (!["serve", "hook", "search", "recent", "fetch", "doctor", "init"].includes(command))
      throw new UsageError(`--profile has no meaning for ${command}`);
    const given = process.env.CONTEXTBASE_PROFILE;
    if (given !== undefined && given !== values.profile) throw new UsageError("--profile and CONTEXTBASE_PROFILE name different roles");
    process.env.CONTEXTBASE_PROFILE = values.profile;
  }

  if (command === "search" || command === "recent" || command === "fetch") {
    const vault = vaultOf(values);
    if (loadConfig(vault).reading || command === "fetch" || values.topic !== undefined || values.active !== undefined
        || process.env.CONTEXTBASE_PROFILE !== undefined || process.env.CONTEXTBASE_TOPIC !== undefined) {
      const result = readOnce(vault, {
        tool: command, topic: values.topic, active: values.active, cwd: values.cwd ?? process.cwd(),
        query: rest.join(" "), path: rest[0], lines: values.lines, revision: values.revision,
        kind: values.kind === "memory" || values.kind === "note" ? values.kind : "all",
        limit: Number(values.limit ?? 5),
      });
      console.log(JSON.stringify(result));
      return ["denied", "unavailable", "stale"].includes(result.status) ? 1 : 0;
    }
  }
  switch (command) {
    case "access":
      return access(values);
    case "serve": {
      if (values.topic !== undefined) process.env.CONTEXTBASE_TOPIC = values.topic;
      const { runServer } = await import("./server.ts");
      await runServer(vaultOf(values));
      return 0;
    }
    case "index":
      return withStore(values, command, (store) => {
        const stats = store.sync();
        const counts = store.counts();
        console.log(
          `${counts.notes} notes and ${counts.memories} memories indexed ` +
            `(${stats.indexed} re-read, ${stats.removed} removed, ${stats.ms} ms, tokenizer ${store.tokenizer}).`,
        );
        return 0;
      });
    case "search":
      return withStore(values, command, (store) => {
        store.sync();
        const kind = values.kind === "memory" || values.kind === "note" ? values.kind : "all";
        const hits = store.search(rest.join(" "), {
          kind,
          limit: Number(values.limit ?? 5),
          cwd: typeof values.cwd === "string" ? values.cwd : process.cwd(),
        });
        console.log(hits.length ? hits.map((hit, index) => formatHit(hit, index + 1)).join("\n") : "No matches.");
        return 0;
      });
    case "recent":
      return withStore(values, command, (store) => {
        store.sync();
        const cwd = typeof values.cwd === "string" ? values.cwd : process.cwd();
        console.log(buildDigest(store, { cwd }) || "No memories yet.");
        return 0;
      });
    case "exclude":
      return exclude(values, rest);
    default: {
      const { run } = await import("./commands.ts");
      return run(command, rest, values);
    }
  }
}

function withStore(values: Options, command: string, work: (store: Store) => number): number {
  const store = Store.open(vaultOf(values));
  try {
    if ((command === "search" || command === "recent") && !allowedTools(store.config).includes(command))
      throw new UsageError("Tool disabled");
    return work(store);
  } finally {
    store.close();
  }
}

async function access(values: Options): Promise<number> {
  const vault = vaultOf(values);
  const config = loadConfig(vault);
  const preview = previewAccess(vault, config);
  const say = (...parts: Array<string | number>) => console.log(printable(parts.join(" ")));
  const list = (files: string[]) => { for (const file of files) say(JSON.stringify(file)); };
  say("Vault:", vault, "Vault tools:", preview.tools.join(", "), "This process:", allowedTools(config).join(", "));
  if (config.saveDeny.length) say("Agents may not record what mentions:", JSON.stringify(config.saveDeny));
  if (config.reading) {
    say("Topics and what agents may read:", JSON.stringify(config.reading));
    if (preview.tools.includes("propose")) {
      say("Agents may send decisions and facts. None takes effect until you approve it.");
      say("Agents may record progress without your approval. It is marked as unconfirmed and expires after", LIMITS.progressDays, "days.");
    }
    say("Present and future Markdown. Excluded for every agent:", JSON.stringify(config.exclude));
    for (const { id, tools, files } of preview.profiles) {
      say(severalRoles(config) ? JSON.stringify(id) : "Agents", "may use", (tools.join(", ") || "nothing") + ".", files.length, "files readable locally to evaluate topics. No bodies indexed.");
      list(files);
    }
  } else {
    say("All present and future Markdown except dot paths, node_modules, symlinks and:", JSON.stringify(config.exclude));
    list(preview.files);
    say(preview.files.length, "visible files. This preview does not index bodies.");
  }

  if (preview.older.length) {
    say("\n" + preview.older.length, "in", JSON.stringify(MEMORY_FOLDER), "that agents saved without your approval. No agent gets these under the rules above. The notes stay where they are.");
    for (const { path, type, summary } of preview.older) say("  -", JSON.stringify(path) + (summary === undefined ? "" : `: ${type ? `${type}, ` : ""}${summary}`));
  }

  // What the user is asked to judge comes last, next to the question.
  say({
    first: "\nFirst confirmation: it is not known which rules were confirmed before, if any.",
    wider: "\nThese rules may give agents more than the rules confirmed last:",
    tighter: "\nThese rules only take access away, compared with the rules confirmed last.",
    same: "\nThese rules give the same access as the rules confirmed last.",
  }[preview.change]);
  for (const reason of preview.reasons) say("  -", reason);
  if (preview.change === "first" || preview.change === "wider") {
    requirePersistentTools(config); // or the answer would be refused after the question
    if (!(await confirmed(digest(JSON.stringify(config)).slice(0, 6)))) return 1;
  } else if (!values.yes) {
    console.log("Repeat access with --yes to confirm these rules.");
    return 0;
  }
  applyAccess(vault, config, preview.onDisk);
  console.log("Confirmed. Restart the clients that are running.");
  return 0;
}

function exclude(values: Options, rest: string[]): number {
  const vault = vaultOf(values);
  const config = loadConfig(vault);
  const [action = "list", folder] = rest;
  if (action === "list") {
    console.log(config.exclude.length ? config.exclude.join("\n") : "Nothing excluded besides dot-folders and node_modules.");
    return 0;
  }
  if (!folder || (action !== "add" && action !== "remove")) {
    throw new UsageError("Usage: contextbase exclude list|add|remove <folder> --vault <path>");
  }
  const target = normalizeFolder(folder);
  if (!target || target.split("/").includes("..") || /^[\\/]|^[A-Za-z]:/.test(folder))
    throw new UsageError("Expected a vault-relative folder");
  const next = config.exclude.filter((item) => item !== target);
  if (action === "add") next.push(target);
  saveConfig(vault, { ...config, exclude: next.sort() });
  console.log(`${action === "add" ? "Excluded" : "No longer excluded"}: ${target}. Review and confirm it with contextbase access, then restart clients.`);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code !== 0) process.exitCode = code; // `serve` keeps running until the client hangs up
  },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(error instanceof UsageError ? message : `contextbase: ${message}`);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  },
);
