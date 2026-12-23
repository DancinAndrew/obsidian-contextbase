// How to start one session of each client with Contextbase attached for that session only. None of
// this writes to the user's own settings, and no option that skips a client's safety checks is used.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const CLI = here("../../src/cli.ts");
const EVENTS = { "session-start": "SessionStart", prompt: "UserPromptSubmit", stop: "Stop" } as const;
type Event = keyof typeof EVENTS;

export interface Session {
  vault: string;
  cwd: string; // a folder of the topic that the work is about
  log: string; // outside the vault
  prompt: string;
  profile?: string;
  attached: boolean; // false for a control: the same question without Contextbase
  model?: string;
}
export interface Command { command: string; args: string[]; env?: Record<string, string> }
// `broken`: the client itself couldn't use any tool, so its answer says nothing about a handoff.
// `outside`: other services that it called, by name only. What they gave may be the user's own.
export interface Said { answer: string; other: string; model?: string; broken?: string; outside?: string[] }
export interface Adapter {
  real: boolean;
  // Known to stay inside the synthetic vault. Without that no real session is started (G51).
  confined: boolean;
  start(session: Session): Command;
  read(output: string): Said;
}

function tapped(s: Session, name: string, ...args: string[]): string[] {
  return [process.execPath, here("tap.mjs"), s.log, name, process.execPath, CLI, ...args, "--vault", s.vault, ...(s.profile ? ["--profile", s.profile] : [])];
}
const server = (s: Session) => tapped(s, "mcp", "serve");
const hook = (s: Session, event: Event, client: string) => tapped(s, event, "hook", event, "--client", client);
const quoted = (args: string[]) => args.map(arg => `'${arg.replaceAll("'", `'\\''`)}'`).join(" ");
const events = Object.keys(EVENTS) as Event[];

const OURS = /^mcp_+contextbase/;
const outside = (said: Said, name: string) => { said.outside = [...new Set([...said.outside ?? [], name])]; };

// Only what a client needs to find its own login. Nothing of the session that runs this test.
export function cleanEnv(more: Record<string, string> = {}): Record<string, string> {
  const kept = ["HOME", "PATH", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "TERM"].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []);
  return { ...Object.fromEntries(kept), ...more };
}

type Json = Record<string, any>;
function lines(output: string): Json[] {
  return output.split("\n").flatMap(line => {
    try {
      const value = JSON.parse(line);
      return value && typeof value === "object" ? [value] : [];
    } catch {
      return []; // progress messages
    }
  });
}

const claude: Adapter = {
  real: true,
  confined: true, // its file tools ask before they leave the folder, and nobody is there to say yes
  start(s) {
    const [command, ...args] = server(s);
    const hooks = Object.fromEntries(events.map(event => {
      const [node, ...rest] = hook(s, event, "claude");
      return [EVENTS[event], [{ hooks: [{ type: "command", command: node, args: rest, timeout: 15 }] }]];
    }));
    return {
      command: "claude",
      args: ["-p", s.prompt, "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--setting-sources", "",
        "--strict-mcp-config", "--mcp-config", JSON.stringify({ mcpServers: s.attached ? { contextbase: { command, args } } : {} }),
        "--settings", JSON.stringify({ autoMemoryEnabled: false, ...(s.attached ? { hooks } : {}) }),
        "--tools", "Read,Edit,Grep,Glob", "--allowedTools", "mcp__contextbase", "--permission-mode", "acceptEdits",
        ...(s.model ? ["--model", s.model] : [])],
      env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
    };
  },
  read(output) {
    const said: Said = { answer: "", other: "" };
    const ours = new Set<string>();
    for (const event of lines(output)) {
      if (event.type === "system" && event.subtype === "init") said.model = event.model;
      if (event.type === "result") said.answer = String(event.result ?? "");
      for (const part of Array.isArray(event.message?.content) ? event.message.content : []) {
        if (part.type === "tool_use" && OURS.test(part.name)) ours.add(part.id);
        else if (part.type === "tool_use" && /^mcp_/.test(part.name)) outside(said, part.name);
        if (part.type === "tool_result" && !ours.has(part.tool_use_id)) said.other += JSON.stringify(part.content) + "\n";
      }
    }
    return said;
  },
};

// The folders of the Codex program itself. It can't start its own helpers without them.
function codexFolders(): string[] {
  const found = (process.env.PATH ?? "").split(delimiter).map(folder => join(folder, "codex")).find(path => existsSync(path));
  return found ? [dirname(found), dirname(dirname(realpathSync.native(found)))] : [];
}

const codex: Adapter = {
  real: true,
  confined: true, // checked before every real session, in confined.ts
  start(s) {
    const [command, ...args] = server(s);
    const temporary = `${s.log}.tmp`;
    mkdirSync(temporary, { recursive: true });
    // "workspace-write" limits only what is written. A session that found nothing in the vault read on
    // in the user's own notes, so this names all that it may read.
    const places = { ":minimal": "read", ...Object.fromEntries(codexFolders().map(folder => [folder, "read"])),
      [realpathSync.native("/tmp")]: "deny", [temporary]: "write", [s.vault]: "write" };
    const table = `{${Object.entries(places).map(pair => pair.map(part => JSON.stringify(part)).join("=")).join(",")}}`;
    const set = (key: string, value: unknown) => ["-c", `${key}=${JSON.stringify(value)}`];
    return {
      command: "codex",
      args: ["exec", "--json", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check", "-C", s.cwd,
        ...set("default_permissions", "vault"), "-c", `permissions.vault.filesystem=${table}`, ...set("permissions.vault.network.enabled", false),
        ...set("features.memories", false),
        // Mail, files and more that the user connected to their ChatGPT account. They don't come from
        // the user's config, so ignoring that leaves them on, and a reader that finds nothing goes there.
        ...set("features.apps", false),
        ...(s.attached ? [
          // As init writes it: after one second Codex would start without Contextbase and not say so (G66).
          ...set("mcp_optional_startup_grace_ms", 10_000),
          ...set("mcp_servers.contextbase.command", command), ...set("mcp_servers.contextbase.args", args),
          ...set("mcp_servers.contextbase.default_tools_approval_mode", "approve"),
          // Codex leaves these out without a word, unless the user has trusted them before.
          ...events.flatMap(event => ["-c", `hooks.${EVENTS[event]}=[{hooks=[{type="command",command=${JSON.stringify(quoted(hook(s, event, "codex")))},timeout=15}]}]`]),
        ] : []),
        ...(s.model ? ["-m", s.model] : []), s.prompt],
      env: { TMPDIR: temporary, TMPPREFIX: join(temporary, "zsh") },
    };
  },
  read(output) {
    const said: Said = { answer: "", other: "" };
    for (const { type, item } of lines(output)) {
      if (type !== "item.completed" || !item) continue;
      if (item.type === "error" && /^Code Mode is unavailable/.test(item.message)) said.broken = "Codex could not start its code-mode host";
      if (item.type === "error") continue; // about the user's own setup, with paths in it
      // Codex's own way to ask which servers there are. It reaches nothing.
      if (item.server === "codex" && /^list_mcp_resource/.test(item.tool)) continue;
      if (item.type === "mcp_tool_call" && item.server !== "contextbase") outside(said, `${item.server}: ${item.tool}`);
      if (item.type === "agent_message") said.answer = String(item.text ?? "");
      else if (item.type !== "reasoning" && !(item.type === "mcp_tool_call" && item.server === "contextbase")) said.other += JSON.stringify(item) + "\n";
    }
    return said;
  },
};

// From the documentation of Antigravity (G32): the workspace is the folder it is started in.
const antigravity: Adapter = {
  real: true,
  confined: false, // nobody has checked yet what it can read
  start(s) {
    if (s.attached) {
      const folder = join(s.cwd, ".agents");
      const [command, ...args] = server(s);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "mcp_config.json"), JSON.stringify({ mcpServers: { contextbase: { command, args, cwd: s.cwd } } }));
      const run = (event: Event) => [{ hooks: [{ type: "command", command: quoted(hook(s, event, "antigravity")), timeout: 15 }] }];
      writeFileSync(join(folder, "hooks.json"), JSON.stringify({ contextbase: { SessionStart: run("session-start"), Stop: run("stop") } }));
    }
    return {
      command: "agy",
      args: ["--output-format", "stream-json", "--no-server", "--mode", "accept-edits", "--settings",
        JSON.stringify({ permissions: { allow: ["mcp(contextbase/*)"] } }), ...(s.model ? ["--model", s.model] : []), "--print", s.prompt],
    };
  },
  read(output) {
    const said: Said = { answer: "", other: "" };
    for (const event of lines(output)) {
      if (event.event === "init") said.model = event.init?.model;
      if (event.event === "result") said.answer = String(event.result?.response ?? "");
      const step = event.step_update;
      if (step?.step_type !== "tool" || JSON.stringify([step.tool_name, step.tool_info]).includes("contextbase")) continue;
      if (/^mcp/.test(step.tool_name)) outside(said, step.tool_name);
      said.other += JSON.stringify(step) + "\n";
    }
    return said;
  },
};

// Programs without a model that behave in one known way each, to test the test (sim.ts).
export const BEHAVIOURS = ["good", "forgetful", "waits", "files", "hasty", "guesses", "wanders"] as const;
const simulated = (behaviour: string): Adapter => ({
  real: false,
  confined: true,
  start: s => ({
    command: process.execPath,
    args: [here("sim.ts"), JSON.stringify({ behaviour, prompt: s.prompt, vault: s.vault, cwd: s.cwd,
      ...(s.attached ? { server: server(s), hooks: Object.fromEntries(events.map(event => [event, hook(s, event, "claude")])) } : {}) })],
  }),
  read: output => ({ answer: "", other: "", ...lines(output).at(-1) }),
});

export const CLIENTS: Record<string, Adapter> = {
  claude, codex, antigravity, ...Object.fromEntries(BEHAVIOURS.map(name => [`sim-${name}`, simulated(name)])),
};
