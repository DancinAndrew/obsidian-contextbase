// The user's side of the approval step: contextbase proposals, approve, reject, decisions, withdraw.
//
// Whatever changes a decision needs a person at a terminal, so there is no --yes here. That keeps
// an agent from approving by accident or by habit. It is not a security boundary: a program that
// may run anything as this user can also imitate a terminal or edit the records.
import { createInterface } from "node:readline/promises";
import { UsageError, vaultOf, type Options } from "./args.ts";
import { approvedConfig } from "./config.ts";
import { passageHolds } from "./decision.ts";
import { approve, proposals, recover, reject, standings, withdraw, type Outcome, type Proposal } from "./proposals.ts";
import { TopicReader } from "./reader.ts";
import { digest, readSource } from "./source.ts";

const DOUBTS: Record<string, string> = {
  source: "a cited note is gone or out of this profile's reach",
  changed: "a cited passage changed",
  expired: "expired",
  missing: "the approved note was edited or removed",
  conflict: "records or copies disagree",
  unrecorded: "the approval record is missing",
};

export async function review(command: string, rest: string[], values: Options): Promise<number> {
  const vault = vaultOf(values);
  if (!approvedConfig(vault).reading) throw new UsageError("This vault has no reading policy, so nothing here needs approval.");
  if (values.yes) throw new UsageError(`${command} has no --yes: a person has to confirm it.`);
  if (command === "proposals") {
    const list = proposals(vault);
    for (const p of list) console.log(`${p.operation.slice(0, 12)}  ${p.createdAt}  [${p.topic}] ${p.type}: ${p.summary}`);
    console.log(list.length ? "\nReview one with: contextbase approve <id> or contextbase reject <id>" : "No proposals are waiting.");
    return 0;
  }
  if (command === "decisions") {
    const list = standings(vault);
    for (const d of list) {
      console.log(`${d.decisionId.slice(0, 12)}  ${d.state}${d.revision ? ` r${d.revision}` : ""}  ${d.topic ? `[${printable(d.topic)}] ` : ""}${printable(d.path ?? "")}`);
      if (d.state === "active" || d.doubts.length) console.log(`    current for: ${d.currentFor.join(", ") || "nobody"}`);
      for (const { profile, reason } of d.doubts) console.log(`    held back from ${profile}: ${DOUBTS[reason]}`);
    }
    if (!list.length) console.log("No decisions are recorded.");
    return 0;
  }
  recover(vault);
  if (command === "withdraw") {
    const d = one(standings(vault).filter(d => d.state === "active"), d => d.decisionId, rest[0]);
    console.log(`Withdraw revision ${d.revision} of ${printable(d.path ?? "")}`);
    console.log("No agent gets it any more, and no older revision takes its place. The note itself stays where it is.");
    if (!(await confirmed(d.decisionId))) return 1;
    return report(withdraw(vault, d.decisionId, d.revision!, { channel: "terminal" }));
  }
  const p = one(proposals(vault), p => p.operation, rest[0]);
  show(vault, p);
  if (!(await confirmed(p.operation))) return 1;
  return report(command === "approve" ? approve(vault, p.operation, { channel: "terminal" }) : reject(vault, p.operation));
}

function one<T>(list: T[], id: (item: T) => string, wanted: string | undefined): T {
  if (!wanted || !/^[a-f0-9]{8,64}$/.test(wanted)) throw new UsageError("Give the id as the list prints it, at least 8 characters.");
  const found = list.filter(item => id(item).startsWith(wanted));
  if (found.length !== 1) throw new UsageError(found.length ? "That id is ambiguous. Give more of it." : "Nothing with that id is waiting or active.");
  return found[0]!;
}

function printable(text: string): string {
  return text.replace(/[^\P{Cc}\n\t]|[\u202a-\u202e\u2066-\u2069]/gu, "\ufffd");
}

function block(text: string): string {
  return printable(text).split("\n").map(line => "  | " + line).join("\n");
}

function show(vault: string, p: Proposal): void {
  console.log(`${p.type} for topic ${p.topic}, sent by a client that calls itself ${JSON.stringify(p.proposedBy)}\n`);
  console.log(`${p.summary}\n${block(p.body)}\n`);
  if (p.expires) console.log(`Expires ${p.expires}\n`);
  const reader = new TopicReader(vault, p.profile);
  try {
    const view = reader.view(p.topic);
    for (const source of p.sources) {
      const note = view?.index.ids.get(source.sourceId);
      const at = note?.lines.findIndex((_, i) => passageHolds(digest, note.lines.slice(i, i + source.lines), source)) ?? -1;
      console.log(`Based on ${printable(note?.path ?? source.path)}${at < 0 ? ": this passage is no longer there" : ` line ${at + 1}`}`);
      if (note && at >= 0) console.log(block(note.lines.slice(at, at + source.lines).join("\n")));
    }
    const head = p.replaces && view?.heads.get(p.replaces.decisionId);
    if (head) {
      const old = head.state === "active" && head.record.revision === p.replaces!.revision ? head.record : undefined;
      console.log(old ? `\nReplaces revision ${old.revision}, ${printable(old.path)}` : "\nThe decision it wants to replace has changed since.");
      if (old) console.log(block(noteBody(vault, old.path)));
    }
  } finally {
    reader.close();
  }
}

function noteBody(vault: string, path: string): string {
  try {
    const text = readSource(vault, path);
    return text.slice(text.indexOf("\n---\n", 4) + 5).trim();
  } catch {
    return "(this note is no longer at that path)";
  }
}

async function confirmed(id: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error("\nNothing was changed. A person has to confirm this in an interactive terminal.");
    return false;
  }
  const code = id.slice(0, 6);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if ((await prompt.question(`\nType ${code} to confirm: `)).trim() === code) return true;
  } finally {
    prompt.close();
  }
  console.log("Nothing was changed.");
  return false;
}

function report(result: Outcome): number {
  console.log(`${result.status}${result.path ? `: ${printable(result.path)}` : ""}${result.reason ? ` (${result.reason})` : ""}`);
  if (result.status === "incomplete") console.log("It is recorded, but its note could not be written. Clear that path and run this again.");
  return ["approved", "rejected", "withdrawn"].includes(result.status) ? 0 : 1;
}
