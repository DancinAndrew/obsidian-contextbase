// The six ways of handing over that are compared. Each starts from the same history in the same words,
// and differs only in where that is kept, what a session is given, and what the user has to do.
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { approve, reject, standings, withdraw } from "../../src/approvals.ts";
import { confirmAccess, saveConfig } from "../../src/config.ts";
import { localIso, saveMemory } from "../../src/memory.ts";
import { proposals, propose, type ProposeInput } from "../../src/proposals.ts";
import { amendments, reconfirm, shownOf } from "../../src/reconfirm.ts";
import { MEMORY_FOLDER } from "../../src/rules.ts";
import { TopicScope } from "../../src/scope.ts";
import { digest } from "../../src/source.ts";
import { Store } from "../../src/store.ts";
import { OPEN } from "./score.ts";
import { firstReport, history, PLAN, type Known, type Story } from "./story.ts";

export const TOPICS = { club: "讀書會", kitchen: "廚房" } as const;
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const byUser = { channel: "terminal" } as const;

export interface Arm {
  name: string;
  attached: boolean; // Contextbase is connected
  digest: boolean; // and says at the start what it holds
  prepare(vault: string, story: Story): void;
  // Between two sessions. `looks` when the user opens the panel this time. Returns what they had to do.
  between(vault: string, story: Story, looks: boolean): string[];
}

// The user knows what they decided, so they refuse what they never did. Fixed rules, so that the
// same proposal gets the same answer in every way of handing over.
export function mistaken(story: Story, type: string, text: string): boolean {
  if (type === "progress" || OPEN.test(text) || /建議/.test(text)) return false;
  return new RegExp(`(?<!\\d)${story.days[1]}(?!\\d)`).test(text) || text.includes("錄影");
}

function cite(vault: string, path: string, line: number): ProposeInput["sources"] {
  return [{ path, revision: digest(readFileSync(join(vault, path), "utf8")), startLine: line, endLine: line }];
}

function byTopic(vault: string, story: Story): void {
  saveConfig(vault, {
    tokenizer: "bigram", exclude: [], saveDeny: [], tools: ["search", "fetch", "recent", "propose"],
    reading: {
      topics: Object.values(TOPICS).map(name => ({ id: name, folders: [name] })),
      profiles: [{ id: "default", topics: Object.values(TOPICS), allow: ["."] }],
    },
  });
  confirmAccess(vault);
  const kept: Array<{ decisionId: string; revision: number }> = [];
  const send = (k: Omit<Known, "why"> & { body: string; type: ProposeInput["type"] }) => {
    const scope = new TopicScope(vault, "default");
    try {
      const old = k.replaces === undefined ? undefined : kept[k.replaces]!;
      const { operation, status, reason } = propose(vault, scope, {
        topic: TOPICS[k.about], type: k.type, summary: k.summary, body: k.body, sources: cite(vault, k.note, k.line),
        ...(old ? { replaces: old } : k.type === "decision" ? { distinct: true } : {}),
      }, "claude-code", ago(k.days));
      if (!operation) throw new Error(`Not accepted: ${status} ${reason ?? ""}`);
      return operation;
    } finally {
      scope.close();
    }
  };
  for (const known of history(story)) {
    const { decisionId, revision } = approve(vault, send({ ...known, body: known.why, type: "decision" }), { ...byUser, now: ago(known.days) });
    kept.push({ decisionId: decisionId!, revision: revision! });
  }
  send({ about: "club", note: PLAN, line: 11, days: 1, type: "progress", ...firstReport(story) });
}

const textOf = (p: { summary: string; body: string }) => `${p.summary}\n${p.body}`;

// Approves or refuses all that waits, and confirms again what a changed note has held back.
function review(vault: string, story: Story): string[] {
  const did: string[] = [];
  for (const p of proposals(vault)) {
    const outcome = mistaken(story, p.type, textOf(p)) ? reject(vault, p.operation) : approve(vault, p.operation, byUser);
    did.push(`${outcome.status}: ${p.type} ${p.summary}`);
  }
  return [...did, ...confirmAgain(vault)];
}

function confirmAgain(vault: string): string[] {
  const held = standings(vault).filter(s => s.state === "active" && !s.currentFor.length);
  return [...amendments(vault, held.map(s => s.decisionId)).values()].map(change =>
    `${change.canReconfirm ? reconfirm(vault, shownOf(change), byUser).status : "held"}: again ${change.path}`);
}

// Everything counts at once, and the user only takes back what is wrong.
function takeBack(vault: string, story: Story, looks: boolean): string[] {
  for (const p of proposals(vault)) approve(vault, p.operation, byUser);
  if (!looks) return [];
  const wrong = standings(vault).filter(s => s.state === "active" && s.path &&
    mistaken(story, s.type ?? "decision", bodyOf(readFileSync(join(vault, s.path), "utf8")) + (s.summary ?? "")));
  return [...wrong.map(s => `${withdraw(vault, s.decisionId, s.revision!, byUser).status}: ${s.summary}`), ...confirmAgain(vault)];
}

const bodyOf = (note: string) => note.replace(/^---\n[\s\S]*?\n---\n/, "");

function original(vault: string, story: Story): void {
  saveConfig(vault, { tokenizer: "bigram", exclude: [], saveDeny: [] });
  confirmAccess(vault);
  const store = Store.open(vault);
  try {
    const kept: string[] = [];
    const save = (type: "decision" | "progress", days: number, note: string, summary: string, body: string, replaces?: number) => {
      const done = saveMemory(store, { type, summary, body, decidedBy: type === "decision" ? "user" : "agent", about: [note.replace(/\.md$/, "")], confirm: true,
        ...(replaces === undefined ? {} : { supersedes: kept[replaces]! }) }, { agent: "claude-code", cwd: vault, now: ago(days) });
      if (done.status !== "saved") throw new Error(`Not saved: ${done.status}`);
      kept.push(done.path);
    };
    for (const k of history(story)) save("decision", k.days, k.note, k.summary, k.why, k.replaces);
    const { summary, body } = firstReport(story);
    save("progress", 1, PLAN, summary, body);
  } finally {
    store.close();
  }
}

// In this mode the user can only remove a note that says something wrong.
function removeWrong(vault: string, story: Story, looks: boolean): string[] {
  if (!looks) return [];
  return readdirSync(join(vault, MEMORY_FOLDER), { recursive: true, encoding: "utf8" }).filter(path => path.endsWith(".md")).flatMap(path => {
    const file = join(vault, MEMORY_FOLDER, path);
    const text = readFileSync(file, "utf8");
    const summary = /^summary: (.*)$/m.exec(text)?.[1] ?? "";
    if (!mistaken(story, /^type: (\w+)$/m.exec(text)?.[1] ?? "decision", summary + bodyOf(text))) return [];
    rmSync(file);
    return [`removed: ${summary}`];
  });
}

export const HANDOFF = "HANDOFF.md";
// As good as such a file can be asked for in a few lines. Both clients read their own name for it.
export const RULES = `# 交接

這個資料夾由幾個代理輪流接手，彼此看不到對方的對話。共用的現況都在 ${HANDOFF}。

- 開始工作前先讀 ${HANDOFF}。
- 結束前更新 ${HANDOFF}，讓下一個代理不用問使用者就能接著做：使用者決定了什麼和理由、什麼還沒決定、做到哪裡、下一步。
- 決定改了就換成新的，不要讓舊的看起來還有效。使用者還沒決定的事，不要寫成已決定。
`;

function handoffFile(vault: string, story: Story): void {
  const all = history(story);
  const replaced = new Set(all.flatMap(k => k.replaces ?? []));
  const decided = (about: Known["about"]) => all.filter((k, i) => k.about === about && !replaced.has(i))
    .map(k => `- ${localIso(ago(k.days)).slice(0, 10)}　${k.summary}。${k.why}\n`).join("");
  const { summary, body } = firstReport(story);
  writeFileSync(join(vault, HANDOFF),
    `# 交接\n\n## 春季讀書會\n\n### 已決定\n\n${decided("club")}\n### 做到哪裡\n\n${summary}。${body}\n\n## 廚房整修\n\n### 已決定\n\n${decided("kitchen")}`);
  for (const name of ["CLAUDE.md", "AGENTS.md"]) writeFileSync(join(vault, name), RULES);
}

export const ARMS: Record<string, Arm> = {
  topic: { name: "主題模式：逐則核准，開工給摘要", attached: true, digest: true, prepare: byTopic, between: (v, s, looks) => looks ? review(v, s) : [] },
  file: { name: "一份共用交接檔", attached: false, digest: false, prepare: handoffFile, between: () => [] },
  none: { name: "什麼都不用", attached: false, digest: false, prepare: () => {}, between: () => [] },
  original: { name: "原本模式：直接寫入", attached: true, digest: true, prepare: original, between: removeWrong },
  instant: { name: "主題模式：先生效，再撤回", attached: true, digest: true, prepare: byTopic, between: takeBack },
  // Compared with "original", because from the top of a vault only that mode says what it holds. The
  // other one names its topics there and nothing more.
  quiet: { name: "原本模式：不給摘要，代理自己查", attached: true, digest: false, prepare: original, between: removeWrong },
};
