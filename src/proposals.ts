// From an agent's proposal to a decision the user approved, and back out again.
//
//   propose   any agent with the tool. Writes a waiting proposal and changes nothing else.
//   approve   the user, on this computer. The only way a decision comes into effect.
//   reject, withdraw   the user, on this computer.
//
// approve() commits by adding an approval record, and only then writes the note. If it stops in
// between, the new revision exists without its note: readers get nothing, never the old revision,
// and recover() finishes the job from the staged copy.
import { lstatSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { allowedTools, loadConfig } from "./config.ts";
import {
  citationSchema, decisionId as decisionIdSchema, passage, passageHolds, plainText,
  type ActiveRecord, type Citation, type DecisionRecord, type Head,
} from "./decision.ts";
import {
  addProposal, appendRecord, isStaged, loadHead, loadHeads, loadProposal, loadRecords, proposalNames, publishStaged,
  removeProposal, replaceNote, replaceProposal, stage, unstage,
} from "./ledger.ts";
import { localIso, memoryFileName, monthOf } from "./memory.ts";
import type { Doubt, Note } from "./projection.ts";
import { TopicReader } from "./reader.ts";
import { matchesPath } from "./reading-policy.ts";
import { isExcluded, MEMORY_FOLDER, MEMORY_TYPES } from "./rules.ts";
import { digest, readSource, vaultKey } from "./source.ts";
import { jaccard, tokenize } from "./text.ts";
import { insideVault } from "./vault.ts";

export const LIMITS = { summary: 200, body: 4000, sources: 8, waiting: 100 } as const;
// Assumption M8, as in save: the same source and 30 % shared character pairs, or 50 % on their own.
const SIMILAR = { sameSource: 0.3, any: 0.5, max: 3 } as const;

// Terminal control codes and direction overrides could make a preview show something else.
const visible = (text: string) => !/[^\P{Cc}\n\t]|[\u202a-\u202e\u2066-\u2069]/u.test(text);
const base = z.strictObject({ decisionId: decisionIdSchema, revision: z.number().int().positive() });
const content = {
  topic: z.string().min(1).max(128).refine(visible),
  type: z.enum(MEMORY_TYPES),
  summary: z.string().trim().min(1).max(LIMITS.summary).refine(text => visible(text) && !/[\n\t]/.test(text)),
  body: z.string().transform(text => text.replace(/\r\n?/g, "\n").trim()).pipe(z.string().min(1).max(LIMITS.body).refine(visible)),
  replaces: base.optional(),
  expires: z.iso.datetime({ offset: true }).optional(),
};
export const proposeSchema = z.strictObject({
  ...content,
  sources: z.array(z.strictObject({
    path: z.string().min(1), revision: z.string(),
    startLine: z.number().int().positive(), endLine: z.number().int().positive(),
  })).min(1).max(LIMITS.sources),
  distinct: z.boolean().optional(),
});
export type ProposeInput = z.input<typeof proposeSchema>;

const waiting = z.strictObject({
  format: z.literal(1), state: z.literal("waiting"), operation: z.string(), vaultId: z.string(), profile: z.string(),
  ...content, sources: z.array(citationSchema).min(1).max(LIMITS.sources),
  proposedBy: z.string().max(100), createdAt: z.iso.datetime({ offset: true }),
});
export type Proposal = z.infer<typeof waiting>;
// What is left of a refused proposal: enough to recognize it, not what it said.
const refused = z.strictObject({ format: z.literal(1), state: z.literal("rejected"), operation: z.string(), at: z.string() });

export interface Outcome {
  status:
    | "waiting" | "approved" | "rejected" | "withdrawn" | "replaced" // where this request stands
    | "similar" | "known" // nothing new to record
    | "stale" | "conflict" | "refused" | "missing" | "incomplete";
  operation?: string;
  decisionId?: string;
  revision?: number;
  path?: string;
  similar?: Array<{ decisionId: string; revision: number; path: string }>;
  reason?: string;
}

type View = NonNullable<ReturnType<TopicReader["view"]>>;

// The same request gives the same operation, whoever sends it and however often. Unrelated edits
// to a source don't make it a new request, so its full-note revision and location are left out.
function operationOf(vaultId: string, p: Omit<Proposal, "format" | "state" | "operation" | "vaultId" | "profile" | "proposedBy" | "createdAt">) {
  return digest(JSON.stringify([
    vaultId, p.topic, p.type, p.summary, p.body, p.sources.map(s => [s.sourceId, s.passage]).sort(),
    p.replaces ? [p.replaces.decisionId, p.replaces.revision] : null, p.expires ?? null,
  ]));
}

function refuse(reason: string): Outcome {
  return { status: "refused", reason };
}

function targetOf(p: Pick<Proposal, "replaces" | "operation">): string {
  return p.replaces?.decisionId ?? p.operation.slice(0, 32);
}

// Where an operation stands according to the approval records, if they mention it at all.
function recorded(vault: string, head: Head | undefined, id: string, operation: string): Outcome | undefined {
  if (!head || head.state === "conflict") return;
  const found = loadRecords(vault, id).find(record => record.operation === operation);
  if (!found) return;
  const status = head.state === "withdrawn" ? "withdrawn" : head.record.operation === operation ? "approved" : "replaced";
  return { status, operation, decisionId: id, revision: found.revision };
}

function baseMatches(head: Head | undefined, p: Pick<Proposal, "replaces" | "topic">): boolean {
  if (!p.replaces) return head === undefined;
  return head?.state === "active" && head.record.revision === p.replaces.revision && head.record.topic === p.topic;
}

function rulesAllow(view: View, p: Pick<Proposal, "topic" | "summary" | "body" | "expires">, paths: string[], now: Date): Outcome | undefined {
  if (view.config.saveDeny.some(word => [p.topic, p.summary, p.body, ...paths].some(text => text.includes(word))))
    return refuse("this vault keeps that subject out of agent memory");
  if (p.expires && Date.parse(p.expires) <= now.getTime()) return refuse("already expired");
  const folder = `${MEMORY_FOLDER}/${monthOf(now)}`;
  if (isExcluded(folder, view.topic.exclude ?? []) || !matchesPath(folder, view.profile.allow))
    return refuse(`this profile cannot read ${MEMORY_FOLDER}, so an approved decision would never be found`);
}

// Only ordinary notes are evidence. One recorded summary can't vouch for the next.
function ordinary(view: View, note: Note | undefined): note is Note {
  return !!note && !note.memory && view.selection.notes.has(note);
}

export function propose(vault: string, reader: TopicReader, input: unknown, agent: string, now = new Date()): Outcome {
  const parsed = proposeSchema.safeParse(input);
  if (!parsed.success) return refuse("invalid proposal: " + parsed.error.issues.map(i => i.path.join(".") || i.message).join(", "));
  const { sources, distinct, ...wanted } = parsed.data;
  const view = reader.view(wanted.topic);
  if (!view) return refuse("topic not available");
  const tools = allowedTools(view.config);
  if (!tools.includes("propose")) return refuse("proposals are not enabled");
  const citations: Citation[] = [];
  const cited: Note[] = [];
  for (const source of sources) {
    const note = view.index.paths.get(source.path.normalize("NFC")) ?? undefined;
    if (!ordinary(view, note)) return { status: "missing", reason: "a cited note is not available in this topic" };
    if (note.revision !== source.revision) return { status: "stale", reason: "a cited note changed, read it again" };
    const last = source.endLine;
    if (last < source.startLine || last > note.lines.length || source.startLine <= note.bodyStart ||
        !plainText(note.lines.slice(source.startLine - 1, last).join("\n")))
      return refuse("cite existing lines with text in them, below the properties");
    citations.push({
      path: note.path, sourceId: note.sourceId, revision: note.revision,
      lines: last - source.startLine + 1, passage: passage(digest, note.lines, source.startLine, last),
    });
    cited.push(note);
  }
  const problem = rulesAllow(view, wanted, cited.map(n => n.path), now);
  if (problem) return problem;

  const request = { ...wanted, sources: citations };
  const operation = operationOf(view.vaultId, request);
  const id = targetOf({ ...wanted, operation });
  const head = view.heads.get(id);
  const earlier = recorded(vault, head, id, operation);
  if (earlier) return earlier;
  const existing = loadProposal(vault, operation);
  if (existing) return { status: refused.safeParse(JSON.parse(existing)).success ? "rejected" : "waiting", operation };
  if (!baseMatches(head, wanted)) return { status: "conflict", reason: "that is not the current revision, read it again" };

  const current = [...view.selection.notes].flatMap(([note, record]) => record ? [{ note, record }] : []);
  const said = plainText(wanted.body);
  const wordsOf = (note: Note) => note.lines.slice(note.bodyStart).join("\n");
  if ([...cited, ...current.map(c => c.note)].some(note => plainText(wordsOf(note)).includes(said)))
    return { status: "known", reason: "the notes already say this" };
  if (!wanted.replaces && !distinct) {
    const terms = (text: string) => new Set(tokenize(text, "bigram"));
    const mine = terms(wanted.summary + "\n" + wanted.body);
    const similar = current.flatMap(({ note, record }) => {
      const overlap = jaccard(mine, terms((note.signals.properties.summary?.[0] ?? "") + "\n" + wordsOf(note)));
      const shared = record.sources.some(s => citations.some(c => c.sourceId === s.sourceId));
      return overlap >= SIMILAR.any || (shared && overlap >= SIMILAR.sameSource)
        ? [{ decisionId: record.decisionId, revision: record.revision, path: note.path, overlap }] : [];
    }).sort((a, b) => b.overlap - a.overlap).slice(0, SIMILAR.max);
    // A process that may not search doesn't learn which decisions exist.
    if (similar.length) return { status: "similar", ...(tools.includes("search") ? { similar: similar.map(({ overlap: _, ...rest }) => rest) } : {}) };
  }
  if (proposals(vault).length >= LIMITS.waiting) return refuse("too many proposals are waiting for the user");

  const proposal: Proposal = {
    format: 1, state: "waiting", operation, vaultId: view.vaultId, profile: view.profile.id, ...request,
    proposedBy: visible(agent) ? agent.slice(0, 100) : "unknown", createdAt: localIso(now),
  };
  addProposal(vault, operation, JSON.stringify(proposal, null, 2) + "\n");
  return { status: "waiting", operation };
}

// Undefined for anything that isn't exactly what propose() wrote for this vault.
export function readProposal(vault: string, operation: string): Proposal | undefined {
  const text = loadProposal(vault, operation);
  if (text === undefined) return;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return;
  }
  const { data } = waiting.safeParse(json);
  return data && data.vaultId === vaultKey(vault) && data.operation === operation &&
    operationOf(data.vaultId, data) === operation ? data : undefined;
}

export function proposals(vault: string): Proposal[] {
  return proposalNames(vault).flatMap(operation => readProposal(vault, operation) ?? [])
    .sort((a, b) => a.createdAt < b.createdAt ? -1 : 1);
}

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
function noteFile(root: string, path: string): string {
  const file = join(root, path);
  for (let dir = dirname(file); dir !== root; dir = dirname(dir)) {
    if (!dir.startsWith(root)) throw new Error("Memory destination outside the vault");
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error("Linked memory destination");
  }
  return file;
}

function noteText(root: string, path: string): string | undefined {
  try {
    return insideVault(root, path) ? readSource(root, path) : undefined;
  } catch {
    return;
  }
}

// Shows a reader in Obsidian that a decision ended. It also changes the note's digest, so even if
// the newest record is lost later, the older one no longer matches any note. Skips edited notes.
function retire(root: string, record: ActiveRecord, successor?: ActiveRecord): void {
  const text = noteText(root, record.path);
  if (text === undefined || digest(text) !== record.note) return;
  const end = text.indexOf("\n---\n", 4);
  const status = successor ? `\nstatus: superseded\nsuperseded_by: ${quote(successor.path)}` : "\nstatus: withdrawn";
  replaceNote(root, noteFile(root, record.path), text.slice(0, end) + status + text.slice(end));
}

// Everything that follows from the records. Safe to repeat, and to run after an interruption.
function settle(root: string, id: string, head: Head): boolean {
  if (head.state === "conflict") return false;
  const current = head.state === "active" ? head.record : undefined;
  if (current && isStaged(root, current.note)) publishStaged(root, current.note, noteFile(root, current.path));
  const text = current && noteText(root, current.path);
  const complete = !current || (text !== undefined && digest(text) === current.note);
  if (current && complete) unstage(root, current.note);
  for (const record of loadRecords(root, id)) {
    if (record.state === "active" && record.revision !== current?.revision) retire(root, record, current);
    if (complete) removeProposal(root, record.operation);
  }
  return complete;
}

// Finishes approvals and withdrawals that were recorded but interrupted.
export function recover(vault: string): void {
  const root = realpathSync.native(vault);
  for (const [id, head] of loadHeads(root, vaultKey(root))) settle(root, id, head);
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
  for (const [id, head] of loadHeads(root, vaultId)) {
    const earlier = recorded(root, head, id, operation);
    // Still waiting after recover(): recorded, but something is in the way of its note.
    if (earlier) return loadProposal(root, operation) === undefined ? earlier : { ...earlier, status: "incomplete" };
  }
  const p = readProposal(root, operation);
  if (!p) return { status: "missing", operation, reason: "no such waiting proposal" };
  const reader = new TopicReader(root, p.profile);
  try {
    const view = reader.view(p.topic);
    if (!view) return refuse("the proposing profile no longer has this topic");
    const cited = p.sources.map(source => {
      const note = view.index.ids.get(source.sourceId) ?? undefined;
      return ordinary(view, note) ? note : undefined;
    });
    if (cited.some(note => !note)) return { status: "stale", operation, reason: "a cited note is gone or out of reach" };
    if (p.sources.some((source, i) => source.revision !== cited[i]!.revision && !passageHolds(digest, cited[i]!.lines, source)))
      return { status: "stale", operation, reason: "a cited passage changed" };
    const problem = rulesAllow(view, p, cited.map(note => note!.path), now);
    if (problem) return problem;

    const id = targetOf(p);
    const head = loadHead(root, vaultId, id);
    if (!baseMatches(head, p)) return { status: "conflict", operation, reason: "the decision it replaces has changed" };
    const previous = head?.state === "active" ? head : undefined;
    const revision = (previous?.record.revision ?? 0) + 1;
    const at = localIso(now);
    const folder = `${MEMORY_FOLDER}/${monthOf(now)}`;
    const file = noteFile(root, `${folder}/${memoryFileName(join(root, folder), now, p.summary)}`);
    const path = file.slice(root.length + 1).split("\\").join("/");
    const note = stage(root, compose(p, id, revision, at, previous?.record));
    const record: ActiveRecord = {
      format: 1, vaultId, decisionId: id, revision, previous: previous?.digest ?? null, operation, at, channel,
      state: "active", topic: p.topic, type: p.type, path, note, sources: p.sources, ...(p.expires ? { expires: p.expires } : {}),
    };
    const added = appendRecord(root, record);
    const written = loadHead(root, vaultId, id);
    if (!added) {
      // The same proposal approved twice at once composes the same note. Leave the winner's copy.
      if (written?.state !== "active" || written.record.note !== note) unstage(root, note);
      return recorded(root, written, id, operation) ?? { status: "conflict", operation, reason: "another change was approved first" };
    }
    const complete = written !== undefined && settle(root, id, written);
    return { status: complete ? "approved" : "incomplete", operation, decisionId: id, revision, path };
  } finally {
    reader.close();
  }
}

export function reject(vault: string, operation: string, now = new Date()): Outcome {
  const p = readProposal(vault, operation);
  if (!p) return { status: "missing", operation, reason: "no such waiting proposal" };
  replaceProposal(vault, operation, JSON.stringify({ format: 1, state: "rejected", operation, at: localIso(now) }) + "\n");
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
  if (head.state === "withdrawn" && head.record.operation === operation)
    return { status: "withdrawn", decisionId: id, revision: head.record.revision };
  if (head.state !== "active" || head.record.revision !== revision)
    return { status: "conflict", decisionId: id, reason: "that is not the current revision" };
  const added = appendRecord(root, {
    format: 1, vaultId, decisionId: id, revision: revision + 1, previous: head.digest, operation, at: localIso(now), channel, state: "withdrawn",
  });
  if (!added) return { status: "conflict", decisionId: id, reason: "another change was recorded first" };
  settle(root, id, loadHead(root, vaultId, id)!);
  return { status: "withdrawn", decisionId: id, revision: revision + 1, path: head.record.path };
}

export interface Standing {
  decisionId: string;
  state: Head["state"] | "unrecorded";
  revision?: number;
  topic?: string;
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
      ...(head.state === "active" ? { topic: head.record.topic, path: head.record.path } : {}),
    });
  }
  for (const profile of loadConfig(root).reading?.profiles ?? []) {
    const reader = new TopicReader(root, profile.id);
    try {
      for (const topic of profile.topics) {
        const selection = reader.view(topic)?.selection;
        for (const record of selection?.notes.values() ?? [])
          if (record) list.get(record.decisionId)?.currentFor.push(profile.id);
        for (const { decisionId, reason } of selection?.doubts ?? []) {
          const entry = list.get(decisionId) ?? { decisionId, state: "unrecorded" as const, topic, currentFor: [], doubts: [] };
          entry.doubts.push({ profile: profile.id, reason });
          list.set(decisionId, entry);
        }
      }
    } finally {
      reader.close();
    }
  }
  return [...list.values()];
}
