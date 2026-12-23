// What an agent may send, and the proposals that wait because of it.
//
// propose() is the only thing here that an agent can reach. A decision or a fact waits for the
// user. Progress is kept as the agent's own unconfirmed word for a while, and never replaces
// anything. Bringing something into effect is in approvals.ts, for the user's interfaces only.
import { z } from "zod";
import {
  citationSchema, decisionId as decisionIdSchema, expired, firstIdOf, passage, plainText, type Citation, type Head,
} from "./decision.ts";
import { addProposal, loadProposal, loadRecords, proposalNames, removeProposal } from "./ledger.ts";
import { localIso, monthOf } from "./memory.ts";
import { keptOut, type Note } from "./projection.ts";
import { MEMORY_FOLDER, MEMORY_TYPES } from "./rules.ts";
import type { TopicScope } from "./scope.ts";
import { topicNamed } from "./reading-policy.ts";
import { digest, vaultKey } from "./source.ts";
import { jaccard, tokenize } from "./text.ts";

// Unconfirmed progress has its own limit and ends by itself (assumption G9).
export const LIMITS = { summary: 200, body: 4000, sources: 8, waiting: 100, progress: 200, progressDays: 14 } as const;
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
  distinct: z.literal(true).optional(), // similar decisions existed, and the agent said this is something else
});
export type Proposal = z.infer<typeof waiting>;
// What is left of a refused proposal: enough to recognize and to count it, not what it said.
// Earlier versions wrote neither its type nor who sent it.
const refused = z.strictObject({
  format: z.literal(1), state: z.literal("rejected"), operation: z.string(), at: z.string(),
  type: z.enum(MEMORY_TYPES).optional(), proposedBy: z.string().max(100).optional(),
});

export interface Outcome {
  status:
    | "recorded" // progress: kept as unconfirmed until expiresAt
    | "waiting" | "approved" | "rejected" | "withdrawn" | "replaced" // where this request stands
    | "similar" | "known" // nothing new to record
    | "stale" | "conflict" | "refused" | "missing" | "incomplete";
  operation?: string;
  decisionId?: string;
  revision?: number;
  path?: string;
  expiresAt?: string;
  similar?: Similar[];
  reason?: string;
}

export interface Similar { decisionId: string; revision: number; path: string }

export type View = NonNullable<ReturnType<TopicScope["view"]>>;

// The same request gives the same operation, whoever sends it and however often. Unrelated edits
// to a source don't make it a new request, so its full-note revision and location are left out.
function operationOf(vaultId: string, p: Pick<Proposal, keyof typeof content | "sources" | "profile">) {
  return digest(JSON.stringify([
    vaultId, p.topic, p.type, p.summary, p.body, p.sources.map(s => [s.sourceId, s.passage]).sort(),
    p.replaces ? [p.replaces.decisionId, p.replaces.revision] : null, p.expires ?? null,
    // Unconfirmed progress belongs to the profile that recorded it (assumption G18).
    ...(p.type === "progress" ? [p.profile] : []),
  ]));
}

export function refuse(reason: string): Outcome {
  return { status: "refused", reason };
}

export function targetOf(p: Pick<Proposal, "replaces" | "operation">): string {
  return p.replaces?.decisionId ?? firstIdOf(p.operation);
}

// Where an operation stands according to the approval records, if they mention it at all.
export function recorded(vault: string, head: Head | undefined, id: string, operation: string): Outcome | undefined {
  if (!head || head.state === "conflict") return;
  const found = loadRecords(vault, id).find(record => record.operation === operation);
  if (!found) return;
  const status = head.state === "withdrawn" ? "withdrawn" : head.record.operation === operation ? "approved" : "replaced";
  return { status, operation, decisionId: id, revision: found.revision };
}

export function baseMatches(head: Head | undefined, p: Pick<Proposal, "replaces" | "topic">): boolean {
  if (!p.replaces) return head === undefined;
  return head?.state === "active" && head.record.revision === p.replaces.revision && head.record.topic === p.topic;
}

export function memoryFolder(now: Date): string {
  return `${MEMORY_FOLDER}/${monthOf(now)}`;
}

export function rulesAllow(view: View, p: Pick<Proposal, "topic" | "summary" | "body" | "expires">, paths: string[], now: Date): Outcome | undefined {
  if (expired(p.expires, now.getTime())) return refuse("already expired");
  const reason = keptOut(view, memoryFolder(now), [p.topic, p.summary, p.body, ...paths]);
  if (reason === "word") return refuse("this vault keeps that subject out of agent memory");
  if (reason === "folder")
    return refuse(`this profile cannot read ${MEMORY_FOLDER}, so an approved decision would never be found`);
}

// Only ordinary notes are evidence. One recorded summary can't vouch for the next.
export function ordinary(view: View, note: Note | undefined): note is Note {
  return !!note && !note.memory && view.selection.notes.has(note);
}

export function propose(vault: string, scope: TopicScope, input: unknown, agent: string, now = new Date()): Outcome {
  const parsed = proposeSchema.safeParse(input);
  if (!parsed.success) return refuse("invalid proposal: " + parsed.error.issues.map(i => i.path.join(".") || i.message).join(", "));
  const { sources, distinct, ...asked } = parsed.data;
  const topic = topicNamed(scope.names(), asked.topic);
  const view = topic === undefined ? undefined : scope.view(topic);
  if (!view) {
    const names = scope.names().map(name => JSON.stringify(name)).join(", ");
    return refuse("topic not available" + (names && `. Use one of: ${names}`));
  }
  // From here on only the name in the rules, or the same proposal would count as two.
  const wanted = { ...asked, topic: view.topic.id };
  const { tools } = view;
  if (!tools.includes("propose")) return refuse("proposals are not enabled");
  const unconfirmed = wanted.type === "progress";
  if (unconfirmed && wanted.replaces)
    return refuse("progress never replaces a decision. Send it without `replaces`, also to correct an earlier report, or send a decision for the user to approve");
  const citations: Citation[] = [];
  const cited: Note[] = [];
  for (const source of sources) {
    const note = view.index.paths.get(source.path.normalize("NFC")) ?? undefined;
    // Said only of a memory that this agent can read, or it would learn that there is one.
    if (note?.memory && view.selection.notes.has(note))
      return refuse("a memory can't back another one. Cite the ordinary note that it is about, or send nothing if you only repeat what it says");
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
  const operation = operationOf(view.vaultId, { ...request, profile: view.profile.id });
  const id = targetOf({ ...wanted, operation });
  const head = view.heads.get(id);
  const earlier = recorded(vault, head, id, operation);
  if (earlier) return earlier;
  const before = sentBefore(vault, view.vaultId, operation, now);
  if (before) return before;
  if (!baseMatches(head, wanted)) return { status: "conflict", reason: "that is not the current revision, read it again" };

  // A decision often changes in its summary alone, for the same reason as before. A replacement has
  // to differ from what it replaces, and nothing else can make it superfluous.
  const [headline, said] = [plainText(wanted.summary), plainText(wanted.body)];
  const says = (note: Note) => plainText(wordsOf(note)).includes(said);
  const { replaces } = wanted;
  if ((!replaces && cited.some(says)) || inEffect(view).some(({ note, record }) =>
    (!replaces || record.decisionId === replaces.decisionId) && says(note) && plainText(summaryOf(note)).includes(headline)))
    return { status: "known", reason: "the notes already say this" };
  // One report of progress is always much like the last, and it doesn't compete with a decision.
  const similar = unconfirmed ? [] : similarTo(view, request);
  // A process that may not search doesn't learn which decisions exist.
  if (similar.length && !wanted.replaces && !distinct) return { status: "similar", ...(tools.includes("search") ? { similar } : {}) };
  if (unconfirmed) dropExpired(vault, now);
  if (unconfirmed && progress(vault, now).length >= LIMITS.progress)
    return refuse("too much unconfirmed progress is kept already, until the user confirms or discards some or it expires");
  if (!unconfirmed && proposals(vault).length >= LIMITS.waiting) return refuse("too many proposals are waiting for the user");

  const proposal: Proposal = {
    format: 1, state: "waiting", operation, vaultId: view.vaultId, profile: view.profile.id, ...request,
    proposedBy: visible(agent) ? agent.slice(0, 100) : "unknown", createdAt: localIso(now),
    // The agent may go on in spite of the warning, but the user gets to see that it did.
    ...(similar.length && distinct ? { distinct } : {}),
  };
  if (addProposal(vault, operation, JSON.stringify(proposal, null, 2) + "\n")) return standing(proposal);
  // Another process sent the same a moment ago, and its copy counts.
  return sentBefore(vault, view.vaultId, operation, now) ?? { status: "conflict", reason: "it changed at this moment, send it again" };
}

function standing(p: Proposal): Outcome {
  return p.type === "progress"
    ? { status: "recorded", operation: p.operation, expiresAt: progressEnd(p) } : { status: "waiting", operation: p.operation };
}

// What became of the same request, if it was sent before. Progress that has run out may be recorded again.
function sentBefore(vault: string, vaultId: string, operation: string, now: Date): Outcome | undefined {
  const text = loadProposal(vault, operation);
  if (text === undefined) return;
  if (refused.safeParse(jsonOf(text)).success) return { status: "rejected", operation };
  const p = proposalOf(vaultId, operation, text);
  // The user can't see it, so it isn't waiting for anyone. It may be a damaged refusal, so keep it.
  if (!p) return refuse("a damaged file is in the way of this proposal, and only the user can remove it");
  if (p.type !== "progress" || lasts(p, now)) return standing(p);
  removeProposal(vault, operation);
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return;
  }
}

// Undefined for anything that isn't exactly what propose() wrote for this vault.
function proposalOf(vaultId: string, operation: string, text: string): Proposal | undefined {
  const { data } = waiting.safeParse(jsonOf(text));
  return data && data.vaultId === vaultId && data.operation === operation && operationOf(vaultId, data) === operation &&
    !(data.type === "progress" && data.replaces) ? data : undefined;
}

function read(vault: string, vaultId: string, operation: string): Proposal | undefined {
  let text: string | undefined;
  try {
    text = loadProposal(vault, operation);
  } catch {
    // Not a file, or not readable: as good as damaged.
  }
  return text === undefined ? undefined : proposalOf(vaultId, operation, text);
}

export function readProposal(vault: string, operation: string): Proposal | undefined {
  return read(vault, vaultKey(vault), operation);
}

// Oldest first. Files may come and go while this runs, because other processes propose and decide.
function entries(vault: string): Proposal[] {
  const vaultId = vaultKey(vault);
  return proposalNames(vault).flatMap(operation => read(vault, vaultId, operation) ?? [])
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.operation < b.operation ? -1 : 1));
}

// What has no effect until the user approves it, oldest first. Progress is not among it.
export function proposals(vault: string): Proposal[] {
  return entries(vault).filter(p => p.type !== "progress");
}

function wordsOf(note: Note): string {
  return note.lines.slice(note.bodyStart).join("\n");
}

function summaryOf(note: Note): string {
  return note.signals.properties.summary?.[0] ?? "";
}

function inEffect(view: View) {
  return [...view.selection.notes].flatMap(([note, record]) => record ? [{ note, record }] : []);
}

// Decisions in effect that say nearly the same as this proposal, closest first.
export function similarTo(view: View, p: Pick<Proposal, "summary" | "body" | "sources" | "replaces">): Similar[] {
  const terms = (text: string) => new Set(tokenize(text, "bigram"));
  const mine = terms(p.summary + "\n" + p.body);
  return inEffect(view).filter(({ record }) => record.decisionId !== p.replaces?.decisionId).flatMap(({ note, record }) => {
    const overlap = jaccard(mine, terms(summaryOf(note) + "\n" + wordsOf(note)));
    const shared = record.sources.some(s => p.sources.some(c => c.sourceId === s.sourceId));
    return overlap >= SIMILAR.any || (shared && overlap >= SIMILAR.sameSource)
      ? [{ decisionId: record.decisionId, revision: record.revision, path: note.path, overlap }] : [];
  }).sort((a, b) => b.overlap - a.overlap).slice(0, SIMILAR.max).map(({ overlap: _, ...rest }) => rest);
}

export interface Progress {
  proposal: Proposal;
  expiresAt: string;
}

// Progress that agents recorded and nobody confirmed, newest first, without what has expired.
export function progress(vault: string, now = new Date()): Progress[] {
  return entries(vault).filter(p => p.type === "progress" && lasts(p, now)).reverse()
    .map(proposal => ({ proposal, expiresAt: progressEnd(proposal) }));
}

// Counted from when it was recorded, each time it is read. The agent can only ask for less, and an
// edited file can't get more than this from now.
function progressEnd(p: Proposal): string {
  const latest = Date.parse(p.createdAt) + LIMITS.progressDays * 86_400_000;
  return localIso(new Date(Math.min(latest, p.expires ? Date.parse(p.expires) : latest)));
}

function lasts(p: Proposal, now: Date): boolean {
  return Date.parse(p.createdAt) <= now.getTime() && now.getTime() < Date.parse(progressEnd(p));
}

function dropExpired(vault: string, now: Date): void {
  for (const p of entries(vault))
    if (p.type === "progress" && expired(progressEnd(p), now.getTime())) removeProposal(vault, p.operation);
}
