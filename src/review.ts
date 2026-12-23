// The user's side of the approval step: contextbase proposals, approve, reject, decisions,
// withdraw, reconfirm, restore-note.
//
// Whatever changes a decision needs a person at a terminal, so there is no --yes here. That keeps
// an agent from approving by accident or by habit. It is not a security boundary: a program that
// may run anything as this user can also imitate a terminal or edit the records.
import { UsageError, vaultOf, type Options } from "./args.ts";
import { approve, recover, reject, standings, withdraw, type Standing } from "./approvals.ts";
import { approvedConfig, severalRoles } from "./config.ts";
import { parseNote } from "./markdown.ts";
import { previewProposal } from "./preview.ts";
import { progress, proposals, type Outcome } from "./proposals.ts";
import { amendment, amendments, OBSTACLES, reconfirm, restore, shownOf, type Amendment } from "./reconfirm.ts";
import { digest } from "./source.ts";
import { confirmed, printable } from "./terminal.ts";

const DOUBTS: Record<string, string> = {
  source: "a cited note is gone or out of reach",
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
  if (command === "proposals") return listProposals(vault);
  if (command === "decisions") return listDecisions(vault);
  recover(vault);
  if (command === "approve" || command === "reject") {
    const waiting = [...proposals(vault), ...progress(vault).map(p => p.proposal)];
    const { operation } = one(waiting, p => p.operation, rest[0]);
    showProposal(vault, operation);
    if (!(await confirmed(operation.slice(0, 6)))) return 1;
    return report(command === "approve" ? approve(vault, operation, { channel: "terminal" }) : reject(vault, operation));
  }
  const d = one(standings(vault).filter(d => d.state === "active"), d => d.decisionId, rest[0]);
  if (command === "withdraw") {
    say(`Withdraw revision ${d.revision} of ${flat(d.path)}`);
    say("No agent gets it any more, and no older revision takes its place. The note itself stays where it is.");
    if (!(await confirmed(d.decisionId.slice(0, 6)))) return 1;
    return report(withdraw(vault, d.decisionId, d.revision!, { channel: "terminal" }));
  }
  const change = amendment(vault, d.decisionId);
  if (!change) throw new UsageError("That decision has just ended.");
  return command === "reconfirm" ? confirmAgain(vault, change) : putBack(vault, change);
}

function one<T>(list: T[], id: (item: T) => string, wanted: string | undefined): T {
  if (!wanted || !/^[a-f0-9]{8,64}$/.test(wanted)) throw new UsageError("Give the id as the list prints it, at least 8 characters.");
  const found = list.filter(item => id(item).startsWith(wanted));
  if (found.length !== 1) throw new UsageError(found.length ? "That id is ambiguous. Give more of it." : "Nothing with that id is waiting or active.");
  return found[0]!;
}

// Everything is printed through here, because nearly every line has a path or words from a note in it.
function say(text = ""): void {
  console.log(printable(text));
}

// For a path or a summary: a line break in it could pass for a line of this program.
function flat(text: string | undefined): string {
  return (text ?? "").replace(/[\n\t]/g, "\ufffd");
}

function block(text: string): void {
  say(text.split("\n").map(line => "  | " + line).join("\n"));
}

function listProposals(vault: string): number {
  const waiting = proposals(vault);
  for (const p of waiting) say(`${p.operation.slice(0, 12)}  ${p.createdAt}  [${p.topic}] ${p.type}: ${p.summary}`);
  say(waiting.length ? "\nReview one with: contextbase approve <id> or contextbase reject <id>" : "No proposals are waiting.");
  const reports = progress(vault);
  if (reports.length) say("\nUnconfirmed progress, on the word of the agent that recorded it. It ends by itself.");
  for (const { proposal: p, expiresAt } of reports) say(`${p.operation.slice(0, 12)}  until ${expiresAt}  [${p.topic}] ${p.summary}`);
  if (reports.length) say("\nKeep one with: contextbase approve <id>. Drop one with: contextbase reject <id>");
  return 0;
}

function listDecisions(vault: string): number {
  const list = standings(vault);
  const several = severalRoles(approvedConfig(vault));
  const changes = amendments(vault, list.filter(d => d.state === "active" && d.doubts.length).map(d => d.decisionId));
  for (const d of list) {
    say(`${d.decisionId.slice(0, 12)}  ${d.state}${d.revision ? ` r${d.revision}` : ""}  ${d.topic ? `[${d.topic}] ` : ""}${flat(d.path)}`);
    if (d.summary) say(`    ${flat(d.summary)}`);
    if (d.state === "active" || d.doubts.length) say(`    current for: ${(several ? d.currentFor.join(", ") : d.currentFor.length && "every agent") || "nobody"}`);
    for (const { profile, reason } of d.doubts) say(`    held back${several ? ` from ${profile}` : ""}: ${DOUBTS[reason]}`);
    for (const line of advice(d, changes.get(d.decisionId))) say(`    ${line}`);
  }
  if (!list.length) say("No decisions are recorded.");
  return 0;
}

// Which command helps with a decision that is held back.
function advice(d: Standing, change: Amendment | undefined): string[] {
  if (change?.copies) return ["keep only one of these notes:", ...change.copies.map(path => "  " + flat(path))];
  if (!change || (d.currentFor.length && !change.canReconfirm && !change.canRestore)) return [];
  const id = d.decisionId.slice(0, 12);
  const lines = [
    ...(change.canReconfirm ? [`if it still holds as it is now: contextbase reconfirm ${id}`] : []),
    ...(change.canRestore ? [`to put the approved note back: contextbase restore-note ${id}`] : []),
  ];
  if (!change.canReconfirm && change.obstacle) lines.push(`it can't be confirmed again: ${OBSTACLES[change.obstacle]}`);
  return [...lines, `to end it: contextbase withdraw ${id}`];
}

function showProposal(vault: string, operation: string): void {
  const preview = previewProposal(vault, operation);
  if (!preview) throw new UsageError("That proposal is no longer waiting.");
  const { proposal: p, sources, replaces, similar } = preview;
  say(`${p.type} for topic ${p.topic}, sent by a client that calls itself ${JSON.stringify(p.proposedBy)}\n`);
  say(p.summary);
  block(p.body);
  say();
  if (p.expires) say(`Expires ${p.expires}\n`);
  for (const { path, startLine, text } of sources) {
    say(`Based on ${flat(path)}${startLine === undefined ? ": this passage is no longer there, or out of reach" : ` line ${startLine}`}`);
    if (text !== undefined) block(text);
  }
  if (replaces?.state === "changed") say("\nThe decision it wants to replace has changed since.");
  if (replaces?.state === "current") {
    say(`\nReplaces revision ${replaces.revision}, ${flat(replaces.path)}`);
    if (replaces.text === undefined) say("  (held back at the moment, and no copy of its approved wording was kept)");
    else block(replaces.text);
  }
  if (similar.length) say("\nDecisions in effect that say nearly the same:");
  for (const s of similar) {
    say(`\n${flat(s.path)} (${s.decisionId.slice(0, 12)} r${s.revision})\n${flat(s.summary)}`);
    block(s.text);
  }
  if (p.distinct) say("\nThe agent was told that similar decisions exist, and claims that this one is different.");
  if (similar.length || p.distinct) say("Approving adds this one next to them. It replaces nothing that is not named above as replaced.");
}

// The two versions of a note, without the properties when those are the same in both.
function showVersions({ approved, now }: Amendment["note"], titles: [string, string]): void {
  const [a, b] = [approved, now].map(text => {
    const { lines, bodyStart } = parseNote(text ?? "");
    return { front: lines.slice(0, bodyStart).join("\n"), body: lines.slice(bodyStart).join("\n") };
  }) as [{ front: string; body: string }, { front: string; body: string }];
  const same = approved !== undefined && now !== undefined && a.front === b.front;
  say(titles[0]);
  if (approved === undefined) say("  (no copy was kept)");
  else block(same ? a.body : approved);
  say(titles[1]);
  if (now === undefined) say("  (it is gone)");
  else block(same ? b.body : now);
  if (same) say(a.body === b.body ? "Only the line ends differ." : "The properties are the same in both.");
}

function showChange(change: Amendment): void {
  const { note, sources } = change;
  say(`Revision ${change.revision} for topic ${change.topic}, ${flat(change.path)}\n`);
  if (note.changed) showVersions(note, ["The note as you approved it:", "The note now:"]);
  else {
    say("The note is as you approved it:");
    const { lines, bodyStart } = parseNote(note.now!);
    block(lines.slice(bodyStart).join("\n").trim());
  }
  for (const s of sources) {
    if (!s.changed) {
      say(`\nBased on ${flat(s.path)} line ${s.now!.startLine}, unchanged`);
      block(s.now!.text);
      continue;
    }
    say(`\nBased on ${flat(s.path)}, as you approved it:`);
    if (s.approved === undefined) say("  (no copy was kept, or the note is gone or out of reach)");
    else block(s.approved);
    say(s.now ? `The closest passage now, line ${s.now.startLine}:` : "Nothing close to it is there now.");
    if (s.now) block(s.now.text);
  }
}

// The code follows from what is on the screen, so it can't be known without looking.
function codeFor(command: string, shown: unknown): string {
  return digest(JSON.stringify([command, shown])).slice(0, 6);
}

async function confirmAgain(vault: string, change: Amendment): Promise<number> {
  showChange(change);
  if (!change.canReconfirm) {
    say(change.obstacle ? `\nThis can't be confirmed again now: ${OBSTACLES[change.obstacle]}.` : "\nThere is nothing to confirm, because nothing changed.");
    return 1;
  }
  say("\nConfirming approves the note and the passages as they are now, as a new revision.");
  const shown = shownOf(change);
  if (!(await confirmed(codeFor("reconfirm", shown)))) return 1;
  return report(reconfirm(vault, shown, { channel: "terminal" }));
}

async function putBack(vault: string, change: Amendment): Promise<number> {
  const { changed, approved, now } = change.note;
  if (!change.canRestore) {
    say(!changed ? "The note is as you approved it." : approved === undefined ? "No copy of the approved note was kept."
      : `The approved note can't be put back: ${change.obstacle ? OBSTACLES[change.obstacle] : "its path is taken"}.`);
    return 1;
  }
  showVersions(change.note, [`The approved note, which goes back to ${flat(change.path)}:`,
    now === undefined ? "The note now:" : "The version that is there now, which moves to .contextbase/replaced/ and is not deleted:"]);
  if (change.sources.some(s => s.changed)) say("\nA cited passage changed too, so it stays held back until you confirm it again.");
  if (!(await confirmed(codeFor("restore-note", [change.revision, change.path, approved, now])))) return 1;
  const result = restore(vault, change.decisionId, change.revision);
  if (result.status !== "approved") return report(result);
  say(`restored: ${flat(result.path)}${result.kept ? `\nYour version is now ${flat(result.kept)}` : ""}`);
  return 0;
}

function report(result: Outcome): number {
  say(`${result.status}${result.path ? `: ${flat(result.path)}` : ""}${result.reason ? ` (${result.reason})` : ""}`);
  if (result.status === "incomplete" && !result.reason)
    say("It is recorded, but its note could not be written. Clear that path and run this again.");
  return ["approved", "rejected", "withdrawn"].includes(result.status) ? 0 : 1;
}
