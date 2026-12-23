#!/usr/bin/env node
// The `contextbase` command: the MCP server, the hooks, installation, and a few commands for
// looking at the index by hand. Hooks run on every prompt, so the MCP SDK is loaded only by the
// commands that need it.
import { parseArgs } from "node:util";
import { UsageError, vaultOf, type Options } from "./args.ts";
import { scanVault } from "./vault.ts";
import { configuredTools, allowedTools, confirmAccess, loadConfig, normalizeFolder, saveConfig } from "./config.ts";
import { buildDigest } from "./digest.ts";
import { formatHit } from "./format.ts";
import { Store } from "./store.ts";
import { VERSION } from "./version.ts";
import { readOnce, scanGrant } from "./reader.ts";

const USAGE = `contextbase ${VERSION}: shared memory for AI agents, kept as notes in an Obsidian vault

Usage:
  contextbase access --vault <path> [--yes]        review and confirm visibility
  contextbase serve --vault <path>                 run the MCP server on stdio
  contextbase index --vault <path>                 bring the index up to date
  contextbase search <words> --vault <path>        search notes and memories
  contextbase recent --vault <path>                print the recent-work digest
  contextbase fetch <path> --topic <id> --vault <path> [--lines 1-10] [--revision <hash>]
  contextbase proposals|decisions --vault <path>   what waits for you, what is in effect
  contextbase approve|reject <id> --vault <path>   decide on a proposal, in a terminal
  contextbase withdraw <id> --vault <path>         end a decision, in a terminal
  contextbase exclude list|add|remove [folder] --vault <path>
  contextbase hook session-start|prompt|stop --vault <path> --client claude|codex
  contextbase migrate|restore --vault <path> [--yes]  vault-local Codex save probe
  contextbase init --vault <path> [--scope vault|user] [--yes]
  contextbase uninstall --vault <path> [--scope vault|user] [--yes]
  contextbase doctor --vault <path>

With a reading policy, search/recent/fetch also accept --topic <id> or --active <note.md>.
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
    case "access": {
      const vault = vaultOf(values);
      const config = loadConfig(vault);
      console.log("Vault:", vault, "Vault tools:", configuredTools(config).join(", "), "This process:", allowedTools(config).join(", "));
      if (config.reading) {
        console.log("Host profiles and topics:", JSON.stringify(config.reading));
        if (configuredTools(config).includes("propose"))
          console.log("Agents may send proposals. None takes effect until you approve it in a terminal.");
        console.log("All profiles, present and future Markdown. Global exclusions:", JSON.stringify(config.exclude));
        for (const profile of config.reading.profiles) {
          const files = scanGrant(vault, config, profile);
          console.log(JSON.stringify(profile.id), files.length, "files readable locally to evaluate topics. No bodies indexed.");
          for (const file of files) console.log(JSON.stringify(file.path));
        }
      } else {
        console.log("All present and future Markdown except dot paths, node_modules, symlinks and:", JSON.stringify(config.exclude));
        const files = scanVault(vault, config.exclude);
        for (const file of files) console.log(JSON.stringify(file.path));
        console.log(files.length, "visible files. This preview does not index bodies.");
      }
      if (values.yes) confirmAccess(vault, config);
      else console.log("Repeat access with --yes to confirm these rules.");
      return 0;
    }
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
  console.log(`${action === "add" ? "Excluded" : "No longer excluded"}: ${target}. Review access, confirm with --yes, then restart clients.`);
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
