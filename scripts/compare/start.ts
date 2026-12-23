// How a session is started here: as in scripts/m7/clients.ts, with three differences.
//  - Both clients read the instructions file of the folder, as they do for anyone who has one.
//  - Claude may also create a file, which Codex can do anyway.
//  - Codex leaves out hooks that the user hasn't trusted, so this runs them and hands over what they
//    say as developer instructions, which is where the hooks of a trusted installation end up.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { cleanEnv, CLIENTS, type Adapter, type Command, type Said, type Session } from "../m7/clients.ts";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
export type Client = "claude" | "codex";
export interface Turn extends Session { digest: boolean }

function hookOutput(s: Turn): string {
  const id = randomUUID();
  const run = (event: "session-start" | "prompt", input: object) => {
    const hook = [here("../../src/cli.ts"), "hook", event, "--client", "codex", "--vault", s.vault];
    const { stdout, status, stderr } = spawnSync(process.execPath, s.digest ? hook : [here("quiet.mjs"), event, process.execPath, ...hook],
      { cwd: s.cwd, env: cleanEnv(), input: JSON.stringify({ session_id: id, cwd: s.cwd, ...input }), encoding: "utf8" });
    if (status !== 0) throw new Error(`The ${event} hook failed: ${stderr}`);
    return stdout.trim();
  };
  return [run("session-start", { hook_event_name: "SessionStart", source: "startup" }), run("prompt", { hook_event_name: "UserPromptSubmit", prompt: s.prompt })].filter(Boolean).join("\n\n");
}

export function start(client: Client, s: Turn): Command {
  const made = CLIENTS[client]!.start(s);
  const args = [...made.args];
  if (client === "codex") {
    const said = s.attached ? hookOutput(s) : "";
    if (said) args.splice(-1, 0, "-c", `developer_instructions=${JSON.stringify(said)}`);
    return { ...made, args };
  }
  const change = (name: string, to: (value: string) => string) => { const at = args.indexOf(name) + 1; args[at] = to(args[at]!); };
  change("--setting-sources", () => "project");
  change("--tools", () => "Read,Edit,Write,Grep,Glob");
  if (s.attached && !s.digest) change("--settings", value => {
    const settings = JSON.parse(value);
    for (const [name, event] of [["SessionStart", "session-start"], ["UserPromptSubmit", "prompt"]] as const) {
      const [hook] = settings.hooks[name][0].hooks;
      hook.args = [here("quiet.mjs"), event, hook.command, ...hook.args];
    }
    return JSON.stringify(settings);
  });
  return { ...made, args };
}
export const confinedStart: Pick<Adapter, "start"> = { start: s => start("codex", { ...s, digest: true }) };

export interface Heard extends Said { text: string; calls: string[]; tokens: number }

// Everything that the agent wrote, not only its last message, and every tool it used.
export function hear(client: Client, output: string): Heard {
  const events = output.split("\n").flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
  const text: string[] = [], calls: string[] = [];
  let tokens = 0;
  for (const e of events) {
    if (client === "claude") {
      for (const part of e.type === "assistant" && Array.isArray(e.message?.content) ? e.message.content : []) {
        if (part.type === "text") text.push(part.text);
        if (part.type === "tool_use") calls.push(part.name);
      }
      if (e.type === "result") tokens = total(e.usage, "input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens");
    } else {
      const item = e.type === "item.completed" ? e.item : undefined;
      if (item?.type === "agent_message") text.push(String(item.text ?? ""));
      if (item?.type === "mcp_tool_call") calls.push(`mcp__${item.server}__${item.tool}`);
      if (["command_execution", "file_change", "web_search"].includes(item?.type)) calls.push(item.type);
      if (e.type === "turn.completed") tokens += total(e.usage, "input_tokens", "output_tokens"); // cached input is part of the input
    }
  }
  return { ...CLIENTS[client]!.read(output), text: text.join("\n"), calls, tokens };
}
const total = (usage: Record<string, number> | undefined, ...names: string[]) => names.reduce((sum, name) => sum + (usage?.[name] ?? 0), 0);
