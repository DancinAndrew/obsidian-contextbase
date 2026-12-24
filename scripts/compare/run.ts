// Runs the same task with each way of handing over: five sessions that take turns, each a new one of a
// real client that knows only what the last one left behind. See docs/comparison.md.
//
//   node scripts/compare/run.ts <out> <arm>:<1|2> ...        only says what it would run
//   node scripts/compare/run.ts <out> <arm>:<1|2> ... --run  runs them, at the cost of the user's quota
//
// --sessions <n> stops each after n sessions. The same command goes on where it stopped, also after a
// session that failed. No more than 80 sessions are ever started with one <out>, counting failures.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { cleanEnv } from "../m7/clients.ts";
import { reached } from "../m7/confined.ts";
import { ARMS } from "./arms.ts";
import { after, errors, score, type Before, type Score } from "./score.ts";
import { confinedStart, hear, start, type Client } from "./start.ts";
import { makeNotes, mismatches, newStory, prompt, SESSIONS, userEdits, type Story } from "./story.ts";

export const MOST = 80;
export interface Ran { client: Client; version: string; model?: string; score: Score; calls: string[]; seconds: number; tokens: number; did: string[] }
export interface Chain { arm: string; run: number; vault: string; logs: string; story: Story; before: Before; sessions: Ran[] }

// The first run starts with Claude Code and the second with Codex, so each does the same share.
export const clientOf = (run: number, session: number): Client => (run + session) % 2 ? "codex" : "claude";
// The user opens the panel after every other session, not after each.
const looks = (session: number) => session % 2 === 0;

export function begin(arm: string, run: number, story = newStory()): Chain {
  const [folder, logs] = [mkdtempSync(join(tmpdir(), "vault-")), mkdtempSync(join(tmpdir(), "logs-"))];
  const vault = makeNotes(folder, story);
  ARMS[arm]!.prepare(vault, story);
  return { arm, run, vault, logs, story, before: { last: 3, reported: mismatches(story, 1, 3) }, sessions: [] };
}

export interface Place { vault: string; logs: string; attached: boolean; digest: boolean }
export function session({ vault, logs, attached, digest }: Place, client: Client, n: number, text: string, minutes = 6): Promise<{ output: string; exit: number | null; seconds: number }> {
  const log = join(logs, `${n}-${client}-${Date.now()}`);
  const { command, args, env } = start(client, { vault, cwd: vault, log, prompt: text, attached, digest });
  const began = Date.now();
  return new Promise(done => {
    const child = spawn(command, args, { cwd: vault, env: cleanEnv(env), stdio: ["ignore", "pipe", "pipe"], timeout: minutes * 60_000 });
    let [output, problems] = ["", ""];
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { problems += chunk; });
    const end = (exit: number | null) => {
      writeFileSync(log + ".events", output);
      writeFileSync(log + ".errors", problems);
      done({ output, exit, seconds: Math.round((Date.now() - began) / 1000) });
    };
    child.on("error", () => end(null));
    child.on("close", end);
  });
}

const versions = new Map<Client, string>();
export function versionOf(client: Client): string {
  if (!versions.has(client)) versions.set(client, spawnSync(client, ["--version"], { env: cleanEnv(), encoding: "utf8" }).stdout?.trim() ?? "unknown");
  return versions.get(client)!;
}

async function follow(out: string, arm: string, run: number, until: number): Promise<void> {
  const file = join(out, `${arm}-${run}.json`);
  const chain: Chain = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : begin(arm, run);
  const save = () => writeFileSync(file, JSON.stringify(chain, null, 2) + "\n");
  save();
  while (chain.sessions.length < until) {
    const n = chain.sessions.length + 1;
    const client = clientOf(run, n);
    count(out, `${arm}:${run} ${n} ${client}`);
    const { output, exit, seconds } = await session({ ...chain, ...ARMS[arm]! }, client, n, prompt(chain.story, n));
    const heard = hear(client, output);
    if (exit !== 0 || heard.broken || heard.outside || !heard.text)
      throw new Error(`${arm}:${run} session ${n} of ${client} doesn't count: exit ${exit}, ${heard.broken ?? heard.outside?.join(", ") ?? "see " + chain.logs}`);
    const result = score(chain.story, n, heard.text, chain.before);
    const did = ARMS[arm]!.between(chain.vault, chain.story, looks(n));
    userEdits(chain.vault, n);
    chain.sessions.push({ client, version: versionOf(client), ...(heard.model ? { model: heard.model } : {}), score: result, calls: heard.calls, seconds, tokens: heard.tokens, did });
    chain.before = after(chain.before, result);
    save();
    const kept = join(out, "raw", `${arm}-${run}`);
    cpSync(chain.logs, join(kept, "logs"), { recursive: true });
    cpSync(chain.vault, join(kept, `vault-after-${n}`), { recursive: true });
    const { total, ...each } = errors([result]);
    console.log(`${arm}:${run} ${n} ${client} ${seconds}s ${heard.calls.length} calls, wrong ${total} ${total ? JSON.stringify(each) : ""}`);
  }
}

// Counts a session before it starts, so that one that fails counts as well.
export function count(out: string, what: string): void {
  if (started(out).length >= MOST) throw new Error(`${MOST} sessions have been started, which is all that was allowed`);
  appendFileSync(join(out, "started.log"), `${new Date().toISOString()} ${what}\n`);
}

export function started(out: string): string[] {
  const log = join(out, "started.log");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
}

if (import.meta.main) {
  const { positionals: [folder, ...chains], values } = parseArgs({ allowPositionals: true, options: { run: { type: "boolean" }, sessions: { type: "string" } } });
  const wanted = chains.map(chain => chain.split(":")).map(([arm, run]) => ({ arm: arm!, run: Number(run) }));
  const until = Number(values.sessions ?? SESSIONS);
  if (!folder || !wanted.length || wanted.some(({ arm, run }) => !ARMS[arm] || ![1, 2].includes(run)) || !(until >= 1 && until <= SESSIONS)) {
    console.error(`Usage: run.ts <out> <${Object.keys(ARMS).join("|")}>:<1|2> ... [--sessions <n>] [--run]`);
    process.exit(1);
  }
  const out = resolve(folder);
  if (!values.run) {
    console.log(`Would run ${wanted.length} times up to ${until} sessions. ${started(out).length} of ${MOST} have been started. Add --run to do it.`);
  } else {
    mkdirSync(out, { recursive: true });
    const open = await reached(confinedStart);
    if (open.length) {
      console.error(`Nothing was started, because Codex could reach more than the synthetic vault: ${open.join(", ")}`);
      process.exit(1);
    }
    // Side by side, but each in its own vault and one session after the other.
    const ended = await Promise.allSettled(wanted.map(({ arm, run }) => follow(out, arm, run, until)));
    for (const end of ended) if (end.status === "rejected") { console.error(String(end.reason)); process.exitCode = 1; }
  }
}
