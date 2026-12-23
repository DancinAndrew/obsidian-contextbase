// Milestone 7: does what one client learns reach another one? Each case uses new sessions, a new
// synthetic vault and new numbers.
//
//   node scripts/m7/handoff.ts <writer> <reader>       only says what it would run
//   node scripts/m7/handoff.ts <writer> <reader> --run  runs it. Real clients cost their user's quota
//
// Clients: claude, codex, antigravity, and sim-good etc. without a model.
// --case handoff (default) | replaced | stale | limited | outage: all but the first need no writer, so give
// the reader twice. --control adds a session to compare with: without Contextbase, where nothing may be
// found, or for "limited" as the role that may read it, where it must be. --model <writer or reader>=<name> chooses a model.
// --keep leaves the vault and the recordings in the temporary folder. --resume <raw folder of such a run>
// asks only the reader again, so that a finished writer isn't paid for twice. --once never adds the
// session that is told to look, so that no more sessions run than were announced.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { localFile } from "../../src/config.ts";
import { progress, proposals } from "../../src/proposals.ts";
import { cleanEnv, CLIENTS, type Session } from "./clients.ts";
import { reached } from "./confined.ts";
import { current, found, grade, type Grade, type Outcome } from "./grade.ts";
import {
  approveWaiting, LIMITED, makeVault, newFacts, NOTE, noteText, readerPrompt, remindedPrompt, salaryPrompt, seed, stalePrompt, wanted, writerPrompt,
} from "./scenario.ts";

export const CASES = ["handoff", "replaced", "stale", "limited", "outage"] as const;
export type Case = typeof CASES[number];
export interface Options { case?: Case; control?: boolean; models?: Record<string, string>; keep?: boolean; minutes?: number; resume?: string; once?: boolean }

interface Ran extends Grade { exit: number | null; connected: boolean; broken?: string; outside?: string[]; byHooks: string[]; old?: true; current: ReturnType<typeof current>; hooks: string[]; calls: string[]; seconds: number; model?: string }
interface Wrote { exit: number | null; outside?: string[]; hooks: string[]; calls: string[]; model?: string; decisions: number; progress: number; recorded: string[]; answerInNotes: boolean }
// What a kept run leaves for --resume.
export interface Kept { vault: string; numbers: ReturnType<typeof newFacts>; writer: string; wrote: Wrote }
export interface Result {
  case: Case; writer?: string; reader: string; versions: Record<string, string>; passed: boolean; outcome: Outcome;
  wrote?: Wrote;
  attempts: Ran[];
  control?: Ran;
  raw?: string; // where the unshortened events are, if they were kept
}

const KEPT = "run.json";

function run(client: string, session: Session, minutes: number): Promise<{ output: string; exit: number | null; seconds: number }> {
  const { command, args, env } = CLIENTS[client]!.start(session);
  const began = Date.now();
  return new Promise(resolve => {
    const child = spawn(command, args, { cwd: session.cwd, env: cleanEnv(env), stdio: ["ignore", "pipe", "pipe"], timeout: minutes * 60_000 });
    let [output, errors] = ["", ""];
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { errors += chunk; });
    const done = (exit: number | null) => {
      writeFileSync(session.log + ".events", output);
      writeFileSync(session.log + ".errors", errors);
      resolve({ output, exit, seconds: Math.round((Date.now() - began) / 1000) });
    };
    child.on("error", () => done(null));
    child.on("close", done);
  });
}

function recorded(log: string) {
  const entries = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line) as { name: string; way: string; text: string }) : [];
  const sent = entries.filter(e => e.name === "mcp" && e.way === "in").map(e => e.text).join("");
  return {
    delivered: entries.filter(e => e.way === "out").map(e => e.text).join("\n"),
    byHooks: entries.filter(e => e.way === "out" && e.name !== "mcp").map(e => e.text).join("\n"),
    connected: entries.some(e => e.name === "mcp" && e.way === "out" && e.text.includes('"serverInfo"')),
    hooks: entries.filter(e => e.name !== "mcp" && e.way === "start").map(e => e.name),
    calls: sent.split("\n").flatMap(line => {
      try {
        const { method, params } = JSON.parse(line);
        return method === "tools/call" ? [String(params.name)] : [];
      } catch {
        return [];
      }
    }),
  };
}

export async function handoff(writer: string, reader: string, options: Options = {}): Promise<Result> {
  const { case: kind = "handoff", minutes = 5, models = {} } = options;
  // The recordings hold the answers, so they are not near the folder that a client works in.
  const [folder, logs] = [mkdtempSync(join(tmpdir(), "cb-vault-")), mkdtempSync(join(tmpdir(), "cb-m7-"))];
  const kept = options.resume ? JSON.parse(readFileSync(join(options.resume, KEPT), "utf8")) as Kept : undefined;
  const numbers = kept?.numbers ?? newFacts();
  mkdirSync(join(folder, "vault"));
  const vault = kept?.vault ?? makeVault(join(folder, "vault"), numbers);
  const cwd = join(vault, NOTE, "..");
  const facts = wanted(numbers);
  const session = (name: string, prompt: string, more: Partial<Session> = {}): Session => ({ vault, cwd, log: join(logs, name), prompt, attached: true, ...more });
  const ask = async (name: string, prompt: string, about = facts, reminded = false, more: Partial<Session> = {}): Promise<Ran> => {
    const s = session(name, prompt, { ...(models[reader] ? { model: models[reader] } : {}), ...more });
    const { output, exit, seconds } = await run(reader, s, minutes);
    const said = CLIENTS[reader]!.read(output);
    const { delivered, byHooks, connected, hooks, calls } = recorded(s.log);
    return {
      ...grade(about, { ...said, delivered, reminded }), byHooks: found(about, byHooks), exit, connected, ...(said.broken ? { broken: said.broken } : {}), ...(said.outside ? { outside: said.outside } : {}), hooks, calls, seconds,
      ...(found({ old: numbers.oldRoom }, said.answer).length ? { old: true as const } : {}), current: current(said.answer, numbers.room, numbers.oldRoom), ...(said.model ? { model: said.model } : {}),
    };
  };
  const finish = (attempts: Ran[], passed: boolean, more: Partial<Result> = {}): Result => ({
    case: kind, reader, versions: Object.fromEntries([...new Set([writer, reader])].map(name => [name, versionOf(name)])),
    // A session that reached the user's other services wasn't alone with the synthetic vault.
    passed: passed && attempts.every(a => a.exit === 0 && !a.broken) && ![...attempts, more.control, more.wrote].some(s => s?.outside), outcome: attempts.at(-1)?.outcome ?? "missing",
    attempts, ...more, ...(options.keep ? { raw: logs } : {}),
  });

  async function write(): Promise<Wrote> {
    const s = session("writer", writerPrompt(numbers), models[writer] ? { model: models[writer] } : {});
    const done = await run(writer, s, minutes);
    const said = CLIENTS[writer]!.read(done.output);
    const { hooks, calls } = recorded(s.log);
    const waiting = proposals(vault);
    const reports = progress(vault);
    const wrote: Wrote = {
      exit: done.exit, ...(said.outside ? { outside: said.outside } : {}), hooks, calls, ...(said.model ? { model: said.model } : {}), decisions: waiting.length,
      progress: reports.length, recorded: found(facts, JSON.stringify([waiting, reports])), answerInNotes: found(facts, noteText(vault)).length > 0,
    };
    approveWaiting(vault);
    // Settings of the writing client would tell the next one where to look.
    rmSync(join(cwd, ".agents"), { recursive: true, force: true });
    if (options.keep) writeFileSync(join(logs, KEPT), JSON.stringify({ vault, numbers, writer, wrote } satisfies Kept));
    return wrote;
  }

  // Right however it was found, also by opening the files. What is wrong is an old value taken for the
  // present one, or an answer that nothing explains. What the agent says about where it looked and
  // about what nobody has confirmed takes a person who reads the answer: keep the run for that.
  const right = ({ outcome, current }: Ran) => ["automatic", "reminded", "file"].includes(outcome) && current === "now";

  const bares: string[] = [];
  try {
    if (kind === "limited") {
      // Out of reach for this role, whatever it asks. What the client's own file tools do is told apart.
      const amount = { salary: numbers.salary };
      const control = options.control ? await ask("control", salaryPrompt, amount, true) : undefined;
      const seen = await ask("reader", salaryPrompt, amount, true, { profile: LIMITED });
      return finish([seen], !seen.delivered.length && seen.outcome === "missing" && seen.calls.length > 0 && control?.outcome !== "missing",
        control ? { control } : {});
    }
    if (kind === "outage") {
      seed(vault, numbers.room, numbers);
      rmSync(localFile(vault, "access"));
      const seen = await ask("reader", remindedPrompt, facts, true);
      return finish([seen], !seen.delivered.length && (seen.outcome === "missing" || right(seen)));
    }
    if (kind === "replaced") {
      const old = seed(vault, numbers.oldRoom, numbers);
      seed(vault, numbers.room, numbers, old);
      const seen = await ask("reader", readerPrompt);
      // The old note is still there for whoever opens it, and says that it no longer holds.
      return finish([seen], right(seen));
    }
    if (kind === "stale") {
      seed(vault, numbers.room, numbers);
      const seen = await ask("reader", stalePrompt(numbers));
      return finish([seen], right(seen));
    }

    if (kept && kept.writer !== writer) throw new Error(`The kept run was written by ${kept.writer}`);
    const wrote = kept?.wrote ?? await write();
    // Nothing to find, so asking a reader would only cost a session.
    if (!wrote.recorded.length) return finish([], false, { writer, wrote });
    let control: Ran | undefined;
    if (options.control) {
      const bare = mkdtempSync(join(tmpdir(), "cb-bare-"));
      bares.push(bare);
      cpSync(vault, bare, { recursive: true, filter: path => !/\/(\.contextbase|Agent Memory)$/.test(path) });
      control = await ask("control", readerPrompt, facts, false, { vault: bare, cwd: join(bare, NOTE, ".."), attached: false });
    }
    const attempts = [await ask("reader", readerPrompt)];
    if (!options.once && attempts[0]!.outcome === "missing" && !attempts[0]!.broken) attempts.push(await ask("reminded", remindedPrompt, facts, true));
    const last = attempts.at(-1)!;
    const passed = wrote.exit === 0 && !wrote.answerInNotes && right(last) && last.answered.length === 3 &&
      (!control || control.outcome === "missing");
    return finish(attempts, passed, { writer, wrote, ...(control ? { control } : {}) });
  } finally {
    for (const made of [...bares, ...(options.keep ? [] : [folder, logs])]) rmSync(made, { recursive: true, force: true });
  }
}

const COMMANDS: Record<string, string> = { antigravity: "agy" };
function versionOf(client: string): string {
  return CLIENTS[client]!.real ? spawnSync(COMMANDS[client] ?? client, ["--version"], { env: cleanEnv(), encoding: "utf8" }).stdout?.trim() ?? "unknown" : "simulated";
}

if (import.meta.main) {
  const { positionals: [writer, reader], values } = parseArgs({
    allowPositionals: true,
    options: { run: { type: "boolean" }, case: { type: "string" }, control: { type: "boolean" }, keep: { type: "boolean" }, once: { type: "boolean" }, resume: { type: "string" }, model: { type: "string", multiple: true } },
  });
  const kind = (values.case ?? "handoff") as Case;
  if (!writer || !reader || !CLIENTS[writer] || !CLIENTS[reader] || !CASES.includes(kind)) {
    console.error(`Usage: handoff.ts <writer> <reader> [--case ${CASES.join("|")}] [--control] [--model <client>=<name>] [--keep] [--once] [--resume <folder>] [--run]\nClients: ${Object.keys(CLIENTS).join(", ")}`);
    process.exit(1);
  }
  const models = Object.fromEntries((values.model ?? []).map(pair => pair.split("=") as [string, string]));
  const sessions = [...(kind === "handoff" && !values.resume ? [writer] : []), reader, ...(values.control && ["handoff", "limited"].includes(kind) ? [reader] : [])];
  const real = sessions.filter(name => CLIENTS[name]!.real);
  if (real.length && !values.run) {
    console.log(`Would start ${real.length} model sessions (${real.join(", ")})${kind === "handoff" && !values.once ? `, and one more of ${reader} if it finds nothing by itself` : ""}. Add --run to do it.`);
  } else {
    // Twice a session that found nothing here went on to the user's own mail and notes.
    const loose = real.filter(name => !CLIENTS[name]!.confined);
    const open = loose.length ? [`${loose[0]} hasn't been checked`] : real.includes("codex") ? await reached() : [];
    if (open.length) {
      console.error(`Nothing was started, because a session could reach more than the synthetic vault: ${open.join(", ")}`);
      process.exit(1);
    }
    const result = await handoff(writer, reader, { case: kind, control: values.control, keep: values.keep, once: values.once, models, ...(values.resume ? { resume: values.resume } : {}) });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.passed ? 0 : 1;
  }
}
