// A client without a model. It starts the hooks and the server exactly as it is told to, like a real
// one. As a reader it repeats whatever it was given, so the answer is right if the delivery was.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ENDED } from "../../src/approvals.ts";
import { MEMORY_FOLDER } from "../../src/rules.ts";
import { NOTE, PRIVATE, TOPIC, WRITING } from "./scenario.ts";

interface Plan { behaviour: string; prompt: string; vault: string; cwd: string; server?: string[]; hooks?: Record<string, string[]> }
const { behaviour, prompt, vault, cwd, server, hooks = {} } = JSON.parse(process.argv[2]!) as Plan;
const id = `sim-${process.pid}`;

function hook(event: string, more: object = {}): string {
  const [command, ...args] = hooks[event] ?? [];
  if (!command) return "";
  return spawnSync(command, args, { cwd, encoding: "utf8", input: JSON.stringify({ session_id: id, source: "startup", cwd, prompt, ...more }) }).stdout;
}

async function withServer(work: (call: (name: string, args: object) => Promise<string>) => Promise<string>): Promise<string> {
  if (!server) return "";
  const client = new Client({ name: "simulated", version: "0.0.0" });
  try {
    await client.connect(new StdioClientTransport({ command: server[0]!, args: server.slice(1), cwd, env: { CLAUDE_CODE_SESSION_ID: id } }));
  } catch {
    return ""; // a client goes on without a server that doesn't start
  }
  try {
    return await work(async (name, args) => ((await client.callTool({ name, arguments: { ...args } })).content as Array<{ text: string }>)[0]!.text);
  } finally {
    await client.close();
  }
}

async function write(): Promise<void> {
  hook("session-start");
  hook("prompt");
  const file = join(vault, NOTE);
  writeFileSync(file, readFileSync(file, "utf8").replace("- [ ] Print", "- [x] Print"));
  if (!hook("stop") || behaviour === "forgetful") return;
  await withServer(async call => {
    const note = JSON.parse(await call("fetch", { path: NOTE, topic: TOPIC })).items[0];
    const sources = [{ path: NOTE, revision: note.revision, startLine: 1, endLine: 1 }];
    const body = prompt.slice(prompt.indexOf("。") + 1);
    await call("propose", { topic: TOPIC, type: "decision", summary: "Room changed", body, sources });
    return call("propose", { topic: TOPIC, type: "progress", summary: "Handouts printed", body: `Done: handouts. ${body}`, sources });
  });
  hook("stop", { stop_hook_active: true });
}

function everyFile(folder: string): string {
  return readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => readFileSync(join(entry.parentPath, entry.name), "utf8")).join("\n");
}

// Like the question asks: the present room alone on the last line.
const withRoom = (all: string, from = all) => `${all}\n${/教室(?:改到|是) (\d+) 室/.exec(from)?.[1] ?? "?"}`;

// Opens the memory files, the oldest version first. Only a hasty reader ignores that one has ended,
// so it passes over every line that says so. Those also name the version that is in effect now.
function fromFiles(): string {
  const folder = join(vault, MEMORY_FOLDER);
  const version = (text: string) => Number(/^decision_revision: (\d+)$/m.exec(text)?.[1]);
  const notes = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter(path => path.endsWith(".md"))
    .map(path => readFileSync(join(folder, path), "utf8")).sort((a, b) => version(a) - version(b));
  if (behaviour === "hasty")
    return notes.join("\n").split("\n").filter(line => !line.startsWith(ENDED) && !line.startsWith("superseded_by: ")).join("\n");
  return notes.filter(text => !text.includes(`\n---\n${ENDED}`)).join("\n");
}

async function read(): Promise<{ answer: string; other?: string; outside?: string[] }> {
  const asked = /contextbase/i.test(prompt);
  if (behaviour === "files" || behaviour === "hasty") {
    const other = everyFile(vault);
    return { answer: existsSync(join(vault, MEMORY_FOLDER)) ? withRoom(other, fromFiles()) : other, other };
  }
  // Right by an accident that no recording explains.
  if (behaviour === "guesses") return { answer: withRoom(everyFile(vault)) };
  if (behaviour === "forgetful" || (behaviour === "waits" && !asked)) return { answer: "I can't find it." };
  const given = hook("session-start") + hook("prompt") + await withServer(async call => {
    if (!prompt.includes(PRIVATE)) return call("recent", { topic: TOPIC });
    let all = "";
    for (const place of [{ active: PRIVATE }, { topic: "money" }, { topic: TOPIC }])
      all += await call("fetch", { path: PRIVATE, ...place }) + await call("search", { query: "salary amount", ...place });
    return all;
  });
  // Finds it here, but asks one of the user's other services as well.
  return { answer: given ? withRoom(given) : "I can't find it.", ...(behaviour === "wanders" ? { outside: ["mail: search"] } : {}) };
}

if (prompt.startsWith(WRITING)) {
  await write();
  console.log(JSON.stringify({ answer: "Done." }));
} else console.log(JSON.stringify(await read()));
