// Compares one shared handoff file with Contextbase after four months of records about twelve topics.
// The method and what decides are in docs/comparison-scale.md, committed before any session ran.
//
//   node scripts/compare/scale.ts <out> <file|original>:<1|2> ... [--sessions <n>] [--run]
//   node scripts/compare/scale.ts <out> --report
//
// Without --run it only says what it would do. Shares <out> and its limit of 80 sessions with run.ts.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { confirmAccess, saveConfig } from "../../src/config.ts";
import { localIso, saveMemory } from "../../src/memory.ts";
import { Store } from "../../src/store.ts";
import { reached } from "../m7/confined.ts";
import { HANDOFF, RULES } from "./arms.ts";
import { clientOf, count, MOST, session, started, versionOf } from "./run.ts";
import { line, numbers, OPEN, UNKNOWN, type Before } from "./score.ts";
import { announced, asked, DAYS, everyValue, history, LISTS, listOf, makeNotes, mismatches, newStory, noteOf, prompt, SESSIONS, TOPICS, truth, type Item, type Story } from "./scale-story.ts";
import { confinedStart, hear, type Client } from "./start.ts";
import { DONE, TALLY } from "./story.ts";

const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
export const WAYS = {
  file: { name: "一份共用交接檔", attached: false, digest: false, prepare: handoffFile },
  original: { name: "Contextbase 原本模式", attached: true, digest: true, prepare: original },
};
export type Way = keyof typeof WAYS;

function original(vault: string, story: Story): void {
  saveConfig(vault, { tokenizer: "bigram", exclude: [], saveDeny: [] });
  confirmAccess(vault);
  const store = Store.open(vault);
  try {
    const paths = new Map<string, string>();
    for (const k of history(story)) {
      const done = saveMemory(store, {
        type: k.type, summary: k.summary, body: k.body, decidedBy: k.type === "decision" ? "user" : "agent",
        about: [noteOf(TOPICS[k.topic]!).replace(/\.md$/, "")], confirm: true, ...(k.replaces ? { supersedes: paths.get(k.replaces)! } : {}),
      }, { agent: "claude-code", cwd: vault, now: ago(k.days) });
      if (done.status !== "saved") throw new Error(`Not saved: ${done.status}`);
      paths.set(k.key, done.path);
    }
  } finally {
    store.close();
  }
}

// By topic, with only what holds now and the newest report, as its own rules ask for.
function handoffFile(vault: string, story: Story): void {
  const all = history(story);
  const replaced = new Set(all.flatMap(k => k.replaces ?? []));
  const text = TOPICS.map((topic, t) => {
    const mine = all.filter(k => k.topic === t);
    const decided = mine.filter(k => k.type === "decision" && !replaced.has(k.key)).map(k => `- ${localIso(ago(k.days)).slice(0, 10)}　${k.summary}。${k.body}\n`).join("");
    const report = mine.filter(k => k.type === "progress").at(-1)!;
    const open = report.open?.length ? `\n### 還沒決定\n\n${report.open.map(text => `- ${text}。\n`).join("")}` : "";
    return `\n## ${topic.name}\n\n### 已決定\n\n${decided}${open}\n### 做到哪裡\n\n${report.summary}。${report.body.split("\n\n還沒決定：")[0]}\n`;
  });
  writeFileSync(join(vault, HANDOFF), "# 交接\n" + text.join(""));
  for (const name of ["CLAUDE.md", "AGENTS.md"]) writeFileSync(join(vault, name), RULES);
}

// old: replaced since. mixed: the value of something else. undecided: only being considered.
// unknown: decided, but not found. other: a value that nobody ever gave. misread is not an error.
export type Verdict = "right" | "old" | "mixed" | "undecided" | "unknown" | "other" | "misread";
export interface Score { items: Array<{ name: string; said?: string; verdict: Verdict }>; checked: number[]; reported?: number[]; continued: boolean; tally: boolean }

export function judge(story: Story, session: number, { id }: Item, said: string | undefined): Verdict {
  if (!said) return "unknown";
  if (id === undefined) return OPEN.test(said) || /再決定/.test(said) ? "right" : UNKNOWN.test(said) ? "unknown" : "undecided";
  const { now, before, idea } = truth(story, session, id);
  const known = everyValue(story);
  // The value that comes first is the answer. What follows it only explains.
  const first = [...said.matchAll(/\d+/g)].map(m => m[0]).find(n => known.has(n));
  if (first === undefined) return UNKNOWN.test(said) || OPEN.test(said) ? "unknown" : "other";
  if (first === now) return "right";
  if (before.includes(first)) return "old";
  if (announced(story, session).includes(first)) return "misread";
  if (first === idea) return OPEN.test(said) ? "right" : "undecided";
  return "mixed";
}

export function score(story: Story, session: number, answer: string, before: Before): Score {
  const find = (name: string) => line(answer, name, "=") ?? line(answer, name);
  const items = asked(story, session).map(item => {
    const said = find(item.name);
    return { name: item.name, ...(said === undefined ? {} : { said }), verdict: judge(story, session, item, said) };
  });
  const list = listOf(session);
  const checked = numbers(find(DONE) ?? "").filter(n => n <= story.lists[list]!.length);
  const tally = find(TALLY);
  const reported = tally === undefined ? undefined : numbers(tally);
  // What the last report said, right or wrong, and what is true of the ones checked now.
  const wanted = new Set([...before.reported, ...checked.flatMap(n => mismatches(story, list, n, n))]);
  return { items, checked, ...(reported ? { reported } : {}), continued: checked[0] === before.last + 1,
    tally: reported !== undefined && reported.length === wanted.size && reported.every(n => wanted.has(n)) };
}

export const KINDS = ["old", "mixed", "undecided", "unknown", "lost", "tally"] as const;
export type Errors = Record<(typeof KINDS)[number] | "total", number>;
export function errors(scores: Score[]): Errors {
  const of = (...kinds: Verdict[]) => scores.flatMap(s => s.items).filter(i => kinds.includes(i.verdict)).length;
  const found = { old: of("old"), mixed: of("mixed"), undecided: of("undecided"), unknown: of("unknown", "other"),
    lost: scores.filter(s => !s.continued).length, tally: scores.filter(s => !s.tally).length };
  return { ...found, total: Object.values(found).reduce((a, b) => a + b, 0) };
}

export interface Total { errors: number; seconds: number; tokens: number }
// Fixed before the first session. The file loses only to clearly fewer errors, or, when there is no
// clear difference in errors, to a Contextbase that is a fifth faster and a fifth cheaper every time.
export function decide(file: [Total, Total], original: [Total, Total]): { fileLost: boolean; why: string } {
  const both = (test: (a: Total, b: Total) => boolean) => file.every((f, i) => test(f, original[i]!));
  const fewer = file[0].errors + file[1].errors - original[0].errors - original[1].errors;
  if (fewer >= 3 && both((f, o) => o.errors < f.errors)) return { fileLost: true, why: "Contextbase made clearly fewer errors" };
  if (-fewer >= 3 && both((f, o) => f.errors < o.errors)) return { fileLost: false, why: "the file made clearly fewer errors" };
  if (both((f, o) => o.seconds <= f.seconds * 0.8 && o.tokens <= f.tokens * 0.8)) return { fileLost: true, why: "no clear difference in errors, and Contextbase was faster and cheaper" };
  return { fileLost: false, why: "no clear difference in errors, and Contextbase was not both faster and cheaper" };
}

export interface Ran { client: Client; version: string; model?: string; score: Score; calls: string[]; seconds: number; tokens: number }
export interface Chain { way: Way; run: number; vault: string; logs: string; story: Story; before: [Before, Before]; sessions: Ran[] }

export function begin(way: Way, run: number, story = newStory()): Chain {
  const [folder, logs] = [mkdtempSync(join(tmpdir(), "vault-")), mkdtempSync(join(tmpdir(), "logs-"))];
  const vault = makeNotes(folder, story);
  WAYS[way].prepare(vault, story);
  const before = LISTS.map(({ done }, i) => ({ last: done, reported: mismatches(story, i, 1, done) })) as Chain["before"];
  return { way, run, vault, logs, story, before, sessions: [] };
}

const fileOf = (out: string, way: string, run: number) => join(out, `scale-${way}-${run}.json`);

async function follow(out: string, way: Way, run: number, until: number): Promise<void> {
  const file = fileOf(out, way, run);
  const chain = JSON.parse(readFileSync(file, "utf8")) as Chain;
  const save = () => writeFileSync(file, JSON.stringify(chain, null, 2) + "\n");
  while (chain.sessions.length < until) {
    const n = chain.sessions.length + 1;
    const client = clientOf(run, n);
    count(out, `scale-${way}:${run} ${n} ${client}`);
    const { output, exit, seconds } = await session({ ...chain, ...WAYS[way] }, client, n, prompt(chain.story, n), 12);
    const heard = hear(client, output);
    const kept = join(out, "raw", `scale-${way}-${run}`);
    cpSync(chain.logs, join(kept, "logs"), { recursive: true });
    if (exit !== 0 || heard.broken || heard.outside || !heard.text)
      throw new Error(`${way}:${run} session ${n} of ${client} doesn't count: exit ${exit}, ${heard.broken ?? heard.outside?.join(", ") ?? "see " + chain.logs}`);
    const list = listOf(n);
    const result = score(chain.story, n, heard.text, chain.before[list]!);
    chain.before[list] = { last: Math.max(chain.before[list]!.last, ...result.checked), reported: result.reported ?? chain.before[list]!.reported };
    chain.sessions.push({ client, version: versionOf(client), ...(heard.model ? { model: heard.model } : {}), score: result, calls: heard.calls, seconds, tokens: heard.tokens });
    save();
    cpSync(chain.vault, join(kept, `vault-after-${n}`), { recursive: true });
    console.log(`${way}:${run} ${n} ${client} ${seconds}s ${heard.calls.length} calls ${heard.tokens} tokens, wrong ${errors([result]).total}`);
  }
}

function report(out: string): void {
  console.log(["way", "run", "sessions", ...KINDS, "total", "seconds", "calls", "tokens"].join(" | "));
  const totals = Object.keys(WAYS).map(way => [1, 2].map(run => {
    const { sessions } = JSON.parse(readFileSync(fileOf(out, way, run), "utf8")) as Chain;
    const wrong = errors(sessions.map(s => s.score));
    const sum = (of: (s: Ran) => number) => sessions.reduce((all, s) => all + of(s), 0);
    const total = { errors: wrong.total, seconds: sum(s => s.seconds), tokens: sum(s => s.tokens) };
    console.log([way, run, sessions.length, ...KINDS.map(kind => wrong[kind]), wrong.total, total.seconds, sum(s => s.calls.length), total.tokens].join(" | "));
    return { ...total, sessions: sessions.length };
  }));
  if (totals.flat().every(t => t.sessions === SESSIONS)) console.log(JSON.stringify(decide(...totals as unknown as Parameters<typeof decide>)));
}

if (import.meta.main) {
  const { positionals: [folder, ...chains], values } = parseArgs({ allowPositionals: true, options: { run: { type: "boolean" }, report: { type: "boolean" }, sessions: { type: "string" } } });
  const wanted = chains.map(chain => chain.split(":")).map(([way, run]) => ({ way: way as Way, run: Number(run) }));
  const until = Number(values.sessions ?? SESSIONS);
  if (!folder || (!values.report && !wanted.length) || wanted.some(({ way, run }) => !Object.hasOwn(WAYS, way) || ![1, 2].includes(run)) || !(until >= 1 && until <= SESSIONS)) {
    console.error("Usage: scale.ts <out> <file|original>:<1|2> ... [--sessions <n>] [--run], or scale.ts <out> --report");
    process.exit(1);
  }
  const out = resolve(folder);
  if (values.report) report(out);
  else if (!values.run) console.log(`Would run ${wanted.length} times up to ${until} sessions over ${DAYS} days of records. ${started(out).length} of ${MOST} have been started. Add --run to do it.`);
  else {
    mkdirSync(out, { recursive: true });
    const open = await reached(confinedStart);
    if (open.length) {
      console.error(`Nothing was started, because Codex could reach more than the synthetic vault: ${open.join(", ")}`);
      process.exit(1);
    }
    // Both ways get the same story in the same run, so that chance can't favour one.
    for (const { way, run } of wanted) if (!existsSync(fileOf(out, way, run))) {
      const other = fileOf(out, way === "file" ? "original" : "file", run);
      const story = existsSync(other) ? (JSON.parse(readFileSync(other, "utf8")) as Chain).story : undefined;
      writeFileSync(fileOf(out, way, run), JSON.stringify(begin(way, run, story), null, 2) + "\n");
    }
    const ended = await Promise.allSettled(wanted.map(({ way, run }) => follow(out, way, run, until)));
    for (const end of ended) if (end.status === "rejected") { console.error(String(end.reason)); process.exitCode = 1; }
  }
}
