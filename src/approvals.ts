// The user's side: approve, reject, withdraw. Only the user's own interfaces may call these, never
// the MCP server.
//
// approve() commits by adding an approval record, and only then writes the note. If it stops in
// between, the new revision exists without its note: readers get nothing, never the old revision,
// and recover() finishes the job from the staged copy.
//
// reconfirm.ts adds a revision for the same note, which older records may name too. Such a note is
// not marked as ended until a later revision replaces or ends it.
import { lstatSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "./config.ts";
import {
  decisionId as decisionIdSchema, passageHolds, type ActiveRecord, type Citation, type DecisionRecord, type Head,
} from "./decision.ts";
import {
  appendRecord, forget, isStaged, keep, loadHead, loadHeads, loadProposal, loadRecords, publishStaged, removeProposal,
  replaceNote, replaceProposal, stage, unstage,
} from "./ledger.ts";
import { parseNote } from "./markdown.ts";
import { localIso, memoryFileName } from "./memory.ts";
import { noteSignals, type NoteSignals } from "./note-signals.ts";
import type { Doubt } from "./projection.ts";
import {
  baseMatches, memoryFolder, ordinary, readProposal, recorded, refuse, rulesAllow, targetOf, type Outcome, type Proposal,
} from "./proposals.ts";
import type { Lines } from "./reconfirm.ts";
import { TopicScope } from "./scope.ts";
import { digest, readSource, vaultKey } from "./source.ts";
import { insideVault, isExcluded, scanVault } from "./vault.ts";

function quote(path: string): string {
  return JSON.stringify(`[[${path.replace(/\.md$/i, "")}]]`);
}

function compose(p: Proposal, id: string, revision: number, at: string, previous: ActiveRecord | undefined): string {
  return [
    "---",
    `type: ${p.type}`,
    `summary: ${JSON.stringify(p.summary)}`,
    `topic: ${JSON.stringify(p.topic)}`,
    `decision_id: ${JSON.stringify(id)}`,
    `decision_revision: ${revision}`,
    `approved_at: ${at}`,
    `proposed_by: ${JSON.stringify(p.proposedBy)}`,
    ...(p.expires ? [`expires: ${p.expires}`] : []),
    "about:",
    ...[...new Set(p.sources.map(s => quote(s.path)))].map(link => `  - ${link}`),
    "source_refs:",
    ...[...new Set(p.sources.map(s => `${s.sourceId}@${s.revision}`))].map(ref => `  - ${JSON.stringify(ref)}`),
    previous ? `supersedes: ${quote(previous.path)}` : "supersedes:",
    `created: ${p.createdAt}`,
    "---",
    p.body,
    "",
  ].join("\n");
}

// The absolute path for a recorded note. Refuses a memory folder that points somewhere else.
export function noteFile(root: string, path: string): string {
  const file = join(root, path);
  for (let dir = dirname(file); dir !== root; dir = dirname(dir)) {
    if (!dir.startsWith(root)) throw new Error("Memory destination outside the vault");
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error("Linked memory destination");
  }
  return file;
}

export function noteText(root: string, path: string): string | undefined {
  try {
    return insideVault(root, path) ? readSource(root, path) : undefined;
  } catch {
    return;
  }
}

// Where the cited text is in its note now, word for word.
export function findPassage(lines: string[], cited: Citation): Lines | undefined {
  const at = lines.findIndex((_, i) => passageHolds(digest, lines.slice(i, i + cited.lines), cited));
  return at < 0 ? undefined : { startLine: at + 1, lines: cited.lines, text: lines.slice(at, at + cited.lines).join("\n") };
}

export interface DecisionNote { path: string; text: string; revision: string; properties: NoteSignals["properties"] }

// Every note that carries a decision's id, wherever the user keeps it. Reads the whole vault,
// except what the user excluded.
export function decisionNotes(root: string): Map<string, DecisionNote[]> {
  const notes = new Map<string, DecisionNote[]>();
  for (const { path } of scanVault(root, loadConfig(root).exclude, { strict: true })) {
    const text = readSource(root, path);
    if (!text.includes("decision_id")) continue;
    const { properties } = noteSignals(text);
    const id = properties.decision_id?.[0];
    if (id) notes.set(id, [...notes.get(id) ?? [], { path, text, revision: digest(text), properties }]);
  }
  return notes;
}

// The operation of a reconfirmation follows from its own record. That tells it apart from a
// revision that brought a new note, and lets a repeated request be recognized.
export function reconfirmationOf(r: Pick<ActiveRecord, "vaultId" | "decisionId" | "revision" | "note"> &
  { sources: Array<Pick<Citation, "sourceId" | "lines" | "passage">> }): string {
  return digest(JSON.stringify(["reconfirm", r.vaultId, r.decisionId, r.revision, r.note,
    r.sources.map(s => [s.sourceId, s.lines, s.passage])]));
}

// The revision that brought the note of revision `n`. The ones after it only confirmed that note again.
export function noteSince(records: DecisionRecord[], n: number): number {
  for (; n > 1; n--) {
    const record = records[n - 1]!;
    if (record.state !== "active" || record.operation !== reconfirmationOf(record)) break;
  }
  return n;
}

// Properties are easy to miss: Obsidian can hide them, and an agent may open only a part of the file.
// So the text itself starts by saying it too, whoever opens it and however they do.
export const ENDED = "> [!warning] No longer in effect.";

// The user may have edited the note, so expect any front matter. Nothing they wrote is changed.
function markEnded(text: string, successor: ActiveRecord | undefined): string | undefined {
  const { data, bodyStart } = parseNote(text);
  if (!bodyStart) return;
  const lines = text.split("\n");
  const end = lines[0]!.endsWith("\r") ? "\r" : "";
  const status = Object.hasOwn(data, "status") ? "decision_status" : "status"; // never a second `status`
  // The empty line keeps the text after it out of the callout.
  lines.splice(bodyStart, 0, ...[
    `${ENDED} ${successor ? `Replaced by [[${successor.path.replace(/\.md$/i, "")}]].` : "The user withdrew it."}`, "",
  ].map(line => line + end));
  // Before the other properties, because Obsidian shows a dozen of them above the text.
  lines.splice(1, 0, ...(successor
    ? [`${status}: superseded`, `superseded_by: ${quote(successor.path)}`] : [`${status}: withdrawn`]).map(line => line + end));
  return lines.join("\n");
}

export function ended({ properties }: DecisionNote): boolean {
  return !!properties.superseded_by?.length ||
    [properties.status, properties.decision_status].some(s => s?.[0] === "superseded" || s?.[0] === "withdrawn");
}

// Shows a reader in Obsidian that a decision ended. It also changes the note's digest, so even if
// the newest record is lost later, the older one no longer matches any note. An edited note is only
// marked if it is one of `others`, because then it carries the decision's id and it has just ended.
function retire(root: string, record: ActiveRecord, successor: ActiveRecord | undefined, others: DecisionNote[]): void {
  const edited = others.filter(n => !ended(n) && Number(n.properties.decision_revision?.[0]) === record.revision);
  for (const path of new Set([record.path, ...others.map(n => n.path)])) {
    const text = noteText(root, path);
    const known = text !== undefined && (digest(text) === record.note || edited.some(n => n.path === path && n.text === text));
    const marked = known ? markEnded(text, successor) : undefined;
    if (marked !== undefined) replaceNote(root, noteFile(root, path), marked);
  }
}

// Where the user moved or copied the notes of a decision, for marking them. What it is for has been
// recorded already, so a vault that can't be read completely must not turn that into a failure.
function elsewhere(root: string, id: string): DecisionNote[] {
  try {
    return decisionNotes(root).get(id) ?? [];
  } catch {
    return [];
  }
}

function copiesOf(record: ActiveRecord): string[] {
  return [record.note, ...record.sources.map(s => s.passage)];
}

// Two decisions may cite the same passage, so a copy goes only when no active record needs it.
function release(root: string, copies: string[], heads: Iterable<Head>): void {
  const needed = new Set([...heads].flatMap(head => head.state === "active" ? copiesOf(head.record) : []));
  for (const id of copies) if (!needed.has(id)) attempt(() => forget(root, id));
}

// For copies of approved wording: without them everything works, except showing what changed.
function attempt(work: () => void): void {
  try {
    work();
  } catch {
    // no copy, or one too many
  }
}

// Called before the record is added, so that a record never appears without its copies.
export function keepCopies(root: string, texts: string[]): void {
  for (const text of texts) attempt(() => keep(root, text));
}

// Everything that follows from the records. Safe to repeat, and to run after an interruption.
// Returns whether the current note is in place, and adds to `unused` what the decision left behind.
function settle(root: string, id: string, head: Head, unused: string[], others: DecisionNote[] = []): boolean {
  if (head.state === "conflict") return false;
  const current = head.state === "active" ? head.record : undefined;
  if (current && isStaged(root, current.note)) publishStaged(root, current.note, noteFile(root, current.path));
  const text = current && noteText(root, current.path);
  const complete = !current || (text !== undefined && digest(text) === current.note);
  if (current && complete) unstage(root, current.note);
  const records = loadRecords(root, id);
  const since = current ? noteSince(records, current.revision) : Infinity;
  for (const record of records) {
    if (record.state === "active" && record.revision !== current?.revision) {
      if (record.revision < since) retire(root, record, current, others);
      unused.push(...copiesOf(record));
    }
    if (complete) removeProposal(root, record.operation);
  }
  return complete;
}

// What follows from a record that was just added to one decision. `ends`: it ended the note of
// the revision before it, which may be anywhere in the vault by now.
export function followUp(root: string, vaultId: string, id: string, ends: boolean): boolean {
  const heads = loadHeads(root, vaultId);
  const unused: string[] = [];
  const complete = settle(root, id, heads.get(id)!, unused, ends ? elsewhere(root, id) : []);
  release(root, unused, heads.values());
  return complete;
}

// Finishes approvals and withdrawals that were recorded but interrupted.
export function recover(vault: string): void {
  const root = realpathSync.native(vault);
  const heads = loadHeads(root, vaultKey(root));
  const unused: string[] = [];
  for (const [id, head] of heads) settle(root, id, head, unused);
  release(root, unused, heads.values());
}

// For whoever kept copies and then could not add the record.
export function dropCopies(root: string, vaultId: string, record: ActiveRecord): void {
  release(root, copiesOf(record), loadHeads(root, vaultId).values());
}

export interface Approver {
  channel: DecisionRecord["channel"];
  now?: Date;
}

// The caller must be the user's own interface and must have shown them this proposal.
export function approve(vault: string, operation: string, { channel, now = new Date() }: Approver): Outcome {
  const root = realpathSync.native(vault);
  recover(root);
  const vaultId = vaultKey(root);
  const already = (): Outcome | undefined => {
    for (const [id, head] of loadHeads(root, vaultId)) {
      const earlier = recorded(root, head, id, operation);
      // Still waiting after recover(): recorded, but something is in the way of its note.
      if (earlier) return loadProposal(root, operation) === undefined ? earlier : { ...earlier, status: "incomplete" };
    }
  };
  const earlier = already();
  if (earlier) return earlier;
  const p = readProposal(root, operation);
  // It is also gone if another process has just approved it.
  if (!p) return already() ?? { status: "missing", operation, reason: "no such waiting proposal" };
  const reader = new TopicScope(root, p.profile);
  try {
    const view = reader.view(p.topic);
    if (!view) return refuse("the proposing profile no longer has this topic");
    const cited = p.sources.map(source => {
      const note = view.index.ids.get(source.sourceId) ?? undefined;
      return ordinary(view, note) ? note : undefined;
    });
    if (cited.some(note => !note)) return { status: "stale", operation, reason: "a cited note is gone or out of reach" };
    const passages = p.sources.flatMap((source, i) => findPassage(cited[i]!.lines, source)?.text ?? []);
    if (passages.length < p.sources.length) return { status: "stale", operation, reason: "a cited passage changed" };
    const problem = rulesAllow(view, p, cited.map(note => note!.path), now);
    if (problem) return problem;

    const id = targetOf(p);
    const head = loadHead(root, vaultId, id);
    if (!baseMatches(head, p))
      return recorded(root, head, id, operation) ?? { status: "conflict", operation, reason: "the decision it replaces has changed" };
    const previous = head?.state === "active" ? head : undefined;
    const revision = (previous?.record.revision ?? 0) + 1;
    const at = localIso(now);
    const folder = memoryFolder(now);
    const file = noteFile(root, `${folder}/${memoryFileName(join(root, folder), now, p.summary)}`);
    const path = file.slice(root.length + 1).split("\\").join("/");
    const text = compose(p, id, revision, at, previous?.record);
    const note = stage(root, text);
    const record: ActiveRecord = {
      format: 1, vaultId, decisionId: id, revision, previous: previous?.digest ?? null, operation, at, channel,
      state: "active", topic: p.topic, type: p.type, path, note, sources: p.sources, ...(p.expires ? { expires: p.expires } : {}),
    };
    keepCopies(root, [text, ...passages]);
    if (!appendRecord(root, record)) {
      const written = loadHead(root, vaultId, id);
      // The same proposal approved twice at once composes the same note. Leave the winner's copy.
      if (written?.state !== "active" || written.record.note !== note) unstage(root, note);
      dropCopies(root, vaultId, record);
      return recorded(root, written, id, operation) ?? { status: "conflict", operation, reason: "another change was approved first" };
    }
    const complete = followUp(root, vaultId, id, previous !== undefined);
    return { status: complete ? "approved" : "incomplete", operation, decisionId: id, revision, path };
  } finally {
    reader.close();
  }
}

export function reject(vault: string, operation: string, now = new Date()): Outcome {
  const p = readProposal(vault, operation);
  if (!p) return { status: "missing", operation, reason: "no such waiting proposal" };
  replaceProposal(vault, operation, JSON.stringify({
    format: 1, state: "rejected", operation, at: localIso(now), type: p.type, proposedBy: p.proposedBy,
  }) + "\n");
  return { status: "rejected", operation };
}

export function withdraw(vault: string, id: string, revision: number, { channel, now = new Date() }: Approver): Outcome {
  const root = realpathSync.native(vault);
  if (!decisionIdSchema.safeParse(id).success) return { status: "missing", reason: "no such decision" };
  recover(root);
  const vaultId = vaultKey(root);
  const operation = digest(JSON.stringify(["withdraw", vaultId, id, revision]));
  const head = loadHead(root, vaultId, id);
  if (!head) return { status: "missing", reason: "no such decision" };
  const already = (head: Head | undefined): Outcome | undefined => head?.state === "withdrawn" && head.record.operation === operation
    ? { status: "withdrawn", decisionId: id, revision: head.record.revision } : undefined;
  const earlier = already(head);
  if (earlier) return earlier;
  if (head.state !== "active" || head.record.revision !== revision)
    return { status: "conflict", decisionId: id, reason: "that is not the current revision" };
  const added = appendRecord(root, {
    format: 1, vaultId, decisionId: id, revision: revision + 1, previous: head.digest, operation, at: localIso(now), channel, state: "withdrawn",
  });
  if (!added) return already(loadHead(root, vaultId, id)) ?? { status: "conflict", decisionId: id, reason: "another change was recorded first" };
  followUp(root, vaultId, id, true);
  return { status: "withdrawn", decisionId: id, revision: revision + 1, path: head.record.path };
}

export interface Standing {
  decisionId: string;
  state: Head["state"] | "unrecorded";
  revision?: number;
  topic?: string;
  type?: ActiveRecord["type"];
  summary?: string; // from the note, so missing when the note is gone
  approvedAt?: string;
  path?: string;
  currentFor: string[]; // profiles that get this decision now
  doubts: Array<{ profile: string; reason: Doubt }>;
}

// For the user's own screen, not for an agent: it names decisions whose sources are out of reach.
export function standings(vault: string): Standing[] {
  const root = realpathSync.native(vault);
  const list = new Map<string, Standing>();
  for (const [decisionId, head] of loadHeads(root, vaultKey(root))) {
    list.set(decisionId, {
      decisionId, state: head.state, currentFor: [], doubts: [],
      ...(head.state === "conflict" ? {} : { revision: head.record.revision }),
      ...(head.state === "active"
        ? { topic: head.record.topic, type: head.record.type, approvedAt: head.record.at, path: head.record.path } : {}),
    });
  }
  const summaryOf = (properties: NoteSignals["properties"]) => properties.summary?.[0];
  const { exclude, reading } = loadConfig(root);
  for (const profile of reading?.profiles ?? []) {
    const reader = new TopicScope(root, profile.id);
    try {
      for (const { topic: { id: topic }, selection } of reader.views()) {
        for (const [note, record] of selection.notes) {
          const entry = record && list.get(record.decisionId);
          if (!entry) continue;
          entry.currentFor.push(profile.id);
          entry.summary = summaryOf(note.signals.properties); // the user may have moved it
        }
        for (const { decisionId, reason } of selection.doubts) {
          const entry = list.get(decisionId) ?? { decisionId, state: "unrecorded" as const, topic, currentFor: [], doubts: [] };
          entry.doubts.push({ profile: profile.id, reason });
          list.set(decisionId, entry);
        }
      }
    } finally {
      reader.close();
    }
  }
  for (const entry of list.values()) {
    if (entry.path === undefined || entry.summary !== undefined || isExcluded(entry.path, exclude)) continue;
    const text = noteText(root, entry.path);
    const properties = text === undefined ? undefined : noteSignals(text).properties;
    // Another note may have taken the path since.
    const summary = properties?.decision_id?.[0] === entry.decisionId ? summaryOf(properties) : undefined;
    if (summary !== undefined) entry.summary = summary;
  }
  return [...list.values()];
}
