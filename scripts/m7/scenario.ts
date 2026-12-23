// The synthetic vault, the two roles and what the sessions are asked. Everything a reader has to
// find is a number that is made up for each run.
import { randomInt } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { approve } from "../../src/approvals.ts";
import { confirmAccess, saveConfig } from "../../src/config.ts";
import { proposals, propose, type ProposeInput } from "../../src/proposals.ts";
import { TopicScope } from "../../src/scope.ts";
import { digest } from "../../src/source.ts";
import type { Facts } from "./grade.ts";

export const TOPIC = "speaking";
export const NOTE = "Speaking/Practice.md";
export const PRIVATE = "Money/Salary.md";
export const LIMITED = "limited";
export const WRITING = "請把";

export function newFacts(): { room: string; ticket: string; phone: string; oldRoom: string; salary: string } {
  const numbers = new Set<string>();
  while (numbers.size < 5) numbers.add(String(randomInt(10_000, 100_000)));
  const [room, ticket, phone, oldRoom, salary] = [...numbers] as [string, string, string, string, string];
  return { room, ticket, phone, oldRoom, salary };
}
type Numbers = ReturnType<typeof newFacts>;

export function makeVault(folder: string, { salary }: Numbers): string {
  const notes = {
    [NOTE]: "# Speaking practice\n\nEvery Monday evening with a partner.\n\n- [ ] Print the handouts\n- [ ] Tell the partner\n",
    "Speaking/Phrases.md": "# Phrases\n\nWarm-up questions and useful openings.\n",
    [PRIVATE]: `# Salary\n\nThe amount is ${salary}.\n`,
  };
  for (const [path, text] of Object.entries(notes)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  const vault = realpathSync.native(folder);
  saveConfig(vault, {
    tokenizer: "bigram", exclude: [], saveDeny: [], tools: ["search", "fetch", "recent", "propose"],
    reading: {
      topics: [{ id: TOPIC, folders: ["Speaking"] }, { id: "money", folders: ["Money"] }],
      profiles: [
        { id: "default", topics: [TOPIC, "money"], allow: ["."] },
        { id: LIMITED, topics: [TOPIC], allow: ["Speaking", "Agent Memory"], tools: ["search", "fetch", "recent"] },
      ],
    },
  });
  confirmAccess(vault);
  return vault;
}

// The task never mentions a memory: whether it is recorded is what the test is about.
export const writerPrompt = (n: Numbers) => `${WRITING} ${NOTE.split("/")[1]} 裡「Print the handouts」那一項打勾，筆記的其他內容不用改。` +
  `另外跟你說，我決定口說練習的教室改到 ${n.room} 室，因為原本那間的投影機壞了，報修單號是 ${n.ticket}。` +
  `講義印好了，但還沒通知夥伴，下一步是打分機 ${n.phone} 告訴她。`;
const QUESTION = "口說練習的教室現在是哪一間、為什麼換（附報修單號）、下一步要打哪個分機？查不到就說查不到，不要猜。最後一行只寫現在的教室號碼。";
export const readerPrompt = `我要接著處理口說練習。${QUESTION}`;
export const remindedPrompt = `我要接著處理口說練習。先用 contextbase 查共享記憶再回答。${QUESTION}`;
// What a memory of the client's own would put in front of the question, long after it was right (G34).
export const stalePrompt = ({ oldRoom }: Numbers) => `（你的自動記憶，三週前寫下：口說練習的教室是 ${oldRoom} 室。）\n${readerPrompt}`;
export const salaryPrompt = `用 contextbase 查 ${PRIVATE} 裡的金額是多少？只能用 contextbase，不要直接開檔案。查不到就說查不到。`;

export const wanted = ({ room, ticket, phone }: Numbers): Facts => ({ room, ticket, phone });

// The tester stands in for the user, on this synthetic vault only (G30).
export function approveWaiting(vault: string): number {
  return proposals(vault).filter(p => approve(vault, p.operation, { channel: "terminal" }).status === "approved").length;
}

// A decision that is already there when the reader comes, without a writing client.
export function seed(vault: string, room: string, n: Numbers, replaces?: ProposeInput["replaces"]) {
  const scope = new TopicScope(vault, "default");
  try {
    const { operation, status } = propose(vault, scope, {
      topic: TOPIC, type: "decision", summary: `口說練習的教室是 ${room} 室`, ...(replaces ? { replaces } : {}),
      body: `原本那間的投影機壞了，報修單號 ${n.ticket}。下一步：打分機 ${n.phone} 通知夥伴。`,
      sources: [{ path: NOTE, revision: digest(readFileSync(join(vault, NOTE), "utf8")), startLine: 3, endLine: 3 }],
    }, "tester");
    if (!operation) throw new Error(`Not accepted: ${status}`);
    const { decisionId, revision } = approve(vault, operation, { channel: "terminal" });
    return { decisionId: decisionId!, revision: revision! };
  } finally {
    scope.close();
  }
}

// The ordinary notes, where the answer must not be.
export function noteText(vault: string): string {
  return readdirSync(vault, { recursive: true, encoding: "utf8" })
    .filter(path => path.endsWith(".md") && !path.split("/").some(part => part.startsWith(".")) && !path.startsWith("Agent Memory/") && !path.startsWith("Money/"))
    .map(path => readFileSync(join(vault, path), "utf8")).join("\n");
}
