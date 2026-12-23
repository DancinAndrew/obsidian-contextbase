// When something under a decision changed: show what, and let the user confirm it again or put the
// approved note back. For the user's own interfaces only, like approvals.ts.
import { realpathSync } from "node:fs";
import {
  decisionNotes, dropCopies, ended, findPassage, followUp, keepCopies, noteFile, noteSince, noteText, reconfirmationOf,
  recover, type Approver, type DecisionNote,
} from "./approvals.ts";
import { approvedConfig } from "./config.ts";
import { decisionId as decisionIdSchema, expired, type ActiveRecord, type Citation } from "./decision.ts";
import { appendRecord, kept, loadHead, loadHeads, loadRecords, placeNote, setAside } from "./ledger.ts";
import { localIso } from "./memory.ts";
import { noteSignals, type NoteSignals } from "./note-signals.ts";
import type { Note } from "./projection.ts";
import { ordinary, recorded, refuse, type Outcome, type View } from "./proposals.ts";
import { isExcluded } from "./rules.ts";
import { TopicScope } from "./scope.ts";
import { digest, vaultKey } from "./source.ts";
import { tokenize } from "./text.ts";

// How many words a changed passage must share with the approved one to be suggested in its place.
// The same share as for two decisions with the same source (assumption M8).
const CLOSE = 0.3;

export interface Lines { startLine: number; lines: number; text: string }

export interface Amendment {
  decisionId: string;
  revision: number;
  topic: string;
  path: string; // where the note is now, or was last recorded
  // The approved note. `approved` is missing when no copy was kept, `now` when the note is gone.
  note: { changed: boolean; approved?: string; now?: string };
  // `approved` is what the user saw when they approved. `now` is the same passage, or the closest
  // one the note has if it changed, or missing when the source is gone or out of reach. A source
  // that no profile reaches has neither, because the user may have hidden it on purpose.
  sources: Array<{ sourceId: string; path: string; changed: boolean; approved?: string; now?: Lines }>;
  canReconfirm: boolean; // there is a change, and everything needed to confirm it is there
  canRestore: boolean; // the note changed or is gone, and the approved copy was kept
  obstacle?: Obstacle; // why this decision could not be confirmed again now, whether or not it changed
  copies?: string[]; // the notes that all claim to be this one, if there are several
}

export type Obstacle = "expired" | "records" | "copies" | "source" | "note" | "properties" | "passage";

export const OBSTACLES: Record<Obstacle, string> = {
  expired: "it has expired",
  records: "its note belongs to a revision that is missing from the records, or says that it ended",
  copies: "several notes carry this decision, and only one may",
  source: "a cited note is gone or out of reach",
  note: "the note is gone, lost its decision_id, or is where agents with this topic can't read it",
  properties: "the topic, type or expiry in the note is not the approved one",
  passage: "nothing close to a cited passage is left in its note",
};

// Exactly what the user was looking at when they confirmed.
export interface Shown {
  decisionId: string;
  revision: number;
  note: string; // digest of `note.now`
  sources: Array<{ sourceId: string; startLine: number; lines: number; passage: string }>;
}

export function amendment(vault: string, decisionId: string): Amendment | undefined {
  return amendments(vault, [decisionId]).get(decisionId);
}

// Several decisions with one look at the vault. Leaves out the ones that are not active.
export function amendments(vault: string, ids: string[]): Map<string, Amendment> {
  return new Map([...examined(vault, ids)].map(([id, { change }]) => [id, change]));
}

interface Examined { change: Amendment; reached: Array<Note | undefined> }

function examined(vault: string, ids: string[]): Map<string, Examined> {
  const root = realpathSync.native(vault);
  const { exclude, reading } = approvedConfig(root);
  const heads = loadHeads(root, vaultKey(root));
  const active = ids.flatMap(id => {
    const head = heads.get(id);
    return head?.state === "active" ? [head.record] : [];
  });
  const notes = active.length ? decisionNotes(root) : new Map<string, DecisionNote[]>();
  const views = new Map<string, View[]>(); // by topic, of every profile that has it
  const scopes = new Map<string, TopicScope>();
  try {
    return new Map(active.map(record => {
      let known = views.get(record.topic);
      if (!known) {
        known = (reading?.profiles ?? []).filter(p => p.topics.includes(record.topic)).flatMap(({ id }) => {
          const scope = scopes.get(id) ?? new TopicScope(root, id);
          scopes.set(id, scope);
          return scope.view(record.topic) ?? [];
        });
        views.set(record.topic, known);
      }
      return [record.decisionId, examine(root, record, notes.get(record.decisionId) ?? [], known, exclude)];
    }));
  } finally {
    for (const scope of scopes.values()) scope.close();
  }
}

function examine(root: string, record: ActiveRecord, found: DecisionNote[], views: View[], exclude: string[]): Examined {
  // Notes of replaced revisions carry the same id. A higher revision than the newest record, or a
  // note that says it ended, means that records were lost: then nothing here may bring it back.
  const since = noteSince(loadRecords(root, record.decisionId), record.revision);
  const revisionOf = (properties: NoteSignals["properties"]) => Number(properties.decision_revision?.[0]);
  const mine = found.filter(n => !(revisionOf(n.properties) < since));
  const lost = mine.some(n => revisionOf(n.properties) > record.revision || ended(n));
  const only = mine.length === 1 ? mine[0] : undefined;
  // Without its decision_id no reader would find the note again, but it may still be the edited one.
  const left = mine.length || isExcluded(record.path, exclude) ? undefined : noteText(root, record.path);
  const taken = left !== undefined && noteSignals(left).properties.decision_id?.[0] !== undefined;
  const here = only ?? mine.find(n => n.revision === record.note) ?? mine.find(n => n.path === record.path) ?? mine[0];
  const now = here?.text ?? (taken ? undefined : left);
  const changed = now === undefined || digest(now) !== record.note;
  const path = here?.path ?? record.path;

  // Only one profile's view counts, because a decision is only offered to whoever reaches all of it.
  const reach = (view: View) => record.sources.map(c => sourceIn(view, c));
  const sees = (view: View) => {
    const note = only && view.index.paths.get(only.path.normalize("NFC"));
    return !!note && note.revision === only.revision && view.index.valid(note) && !isExcluded(note.path, view.topic.exclude ?? []);
  };
  const score = (view: View) => 2 * reach(view).filter(Boolean).length + Number(sees(view));
  const view = views.reduce<View | undefined>((best, v) => !best || score(v) > score(best) ? v : best, undefined);
  const reached = view ? reach(view) : [];
  const sources = record.sources.map((cited, i): Amendment["sources"][number] => {
    const source = reached[i];
    const { sourceId } = cited;
    if (!source) return { sourceId, path: cited.path, changed: true };
    const same = findPassage(source.lines, cited);
    if (same) return { sourceId, path: source.path, changed: false, approved: same.text, now: same };
    const approved = kept(root, cited.passage);
    const near = approved === undefined ? undefined : closest(source, approved, cited.lines);
    return { sourceId, path: source.path, changed: true, ...(approved === undefined ? {} : { approved }), ...(near ? { now: near } : {}) };
  });

  const { topic, type, expires } = here?.properties ?? {};
  const agrees = topic?.[0] === record.topic && type?.[0] === record.type && expires?.[0] === record.expires;
  const over = expired(record.expires, Date.now());
  const obstacle: Obstacle | undefined = over ? "expired" : lost ? "records" : mine.length > 1 ? "copies" :
    !view || reached.some(s => !s) ? "source" : !sees(view) ? "note" : !agrees ? "properties" :
    sources.some(s => !s.now) ? "passage" : undefined;
  const approved = changed ? kept(root, record.note) : now;
  const change: Amendment = {
    decisionId: record.decisionId, revision: record.revision, topic: record.topic, path,
    note: { changed, ...(approved === undefined ? {} : { approved }), ...(now === undefined ? {} : { now }) },
    sources,
    canReconfirm: !obstacle && (changed || sources.some(s => s.changed)),
    canRestore: changed && approved !== undefined && !over && !lost && !taken && mine.length <= 1 && !isExcluded(path, exclude),
    ...(obstacle ? { obstacle } : {}),
    ...(mine.length > 1 ? { copies: mine.map(n => n.path) } : {}),
  };
  return { change, reached };
}

function sourceIn(view: View, cited: Citation): Note | undefined {
  const note = view.index.ids.get(cited.sourceId) ?? undefined;
  return ordinary(view, note) ? note : undefined;
}

// The part of the note that shares the most words with the approved passage, if any comes close.
function closest(note: Note, approved: string, length: number): Lines | undefined {
  const wanted = new Set(tokenize(approved, "bigram"));
  const terms = note.lines.map(line => new Set(tokenize(line, "bigram")));
  let best = CLOSE;
  let found: { first: number; end: number } | undefined;
  for (const wish of [length, length + 1, length - 1]) {
    const size = Math.min(wish, terms.length - note.bodyStart);
    // Jaccard similarity, kept up to date while the window moves down one line at a time.
    const inside = new Map<string, number>();
    let shared = 0;
    for (let end = note.bodyStart + 1; size > 0 && end <= terms.length; end++) {
      for (const term of terms[end - 1]!) {
        if (!inside.has(term) && wanted.has(term)) shared++;
        inside.set(term, (inside.get(term) ?? 0) + 1);
      }
      const first = end - size;
      if (first < note.bodyStart) continue;
      const score = shared / (wanted.size + inside.size - shared);
      if (score > best) [best, found] = [score, { first, end }];
      for (const term of terms[first]!) {
        const left = inside.get(term)! - 1;
        if (left) inside.set(term, left);
        else {
          inside.delete(term);
          if (wanted.has(term)) shared--;
        }
      }
    }
  }
  if (!found) return;
  let { first, end } = found;
  while (!note.lines[first]!.trim()) first++;
  while (!note.lines[end - 1]!.trim()) end--;
  return { startLine: first + 1, lines: end - first, text: note.lines.slice(first, end).join("\n") };
}

export function shownOf(change: Amendment): Shown {
  return {
    decisionId: change.decisionId, revision: change.revision, note: digest(change.note.now ?? ""),
    sources: change.sources.flatMap(({ sourceId, now }) =>
      now ? [{ sourceId, startLine: now.startLine, lines: now.lines, passage: digest(now.text) }] : []),
  };
}

// Adds a revision that approves the note and the passages as shown. "stale" when they changed since.
export function reconfirm(vault: string, shown: Shown, { channel, now = new Date() }: Approver): Outcome {
  const root = realpathSync.native(vault);
  const { decisionId } = shown;
  recover(root);
  const vaultId = vaultKey(root);
  const revision = shown.revision + 1;
  const operation = reconfirmationOf({ vaultId, ...shown, revision });
  const head = decisionIdSchema.safeParse(decisionId).success ? loadHead(root, vaultId, decisionId) : undefined;
  if (!head) return { status: "missing", reason: "no such decision" };
  const outcome = (path: string): Outcome => ({ status: "approved", operation, decisionId, revision, path });
  if (head.state === "active" && head.record.operation === operation) return outcome(head.record.path);
  if (head.state !== "active" || head.record.revision !== shown.revision)
    return { status: "conflict", decisionId, reason: "that is not the current revision" };

  const beaten: Outcome = { status: "conflict", decisionId, reason: "another change was recorded first" };
  const { change, reached } = examined(root, [decisionId]).get(decisionId) ?? {};
  // Another process may record a revision while this one reads the notes, and then mark or place some
  // of them. A record always comes before what it does to the notes. So if there is still none now,
  // nothing that was read is halfway through such a change, and if there is one, only that counts.
  const meanwhile = (): Outcome | undefined => {
    const latest = loadHead(root, vaultId, decisionId);
    if (latest?.state === "active" && latest.record.operation === operation) return outcome(latest.record.path);
    if (latest?.state !== "active" || latest.record.revision !== shown.revision) return beaten;
  };
  const other = meanwhile();
  if (other) return other;
  if (!change || !reached) return beaten;
  // Where a passage is may differ, what it says may not.
  if (operation !== reconfirmationOf({ vaultId, ...shownOf(change), revision }))
    return { status: "stale", decisionId, reason: "it changed after it was shown, look at it again" };
  if (change.obstacle) return { ...refuse(OBSTACLES[change.obstacle]), decisionId };
  if (!change.canReconfirm) return { ...refuse("nothing changed, so there is nothing to confirm"), decisionId };
  const text = change.note.now!;
  if (barred(root, change, text)) return { ...refuse(BARRED), decisionId };

  const passages = change.sources.map(s => s.now!);
  const record: ActiveRecord = {
    ...head.record, revision, previous: head.digest, operation, at: localIso(now), channel, path: change.path, note: shown.note,
    sources: passages.map(({ lines, text }, i) => {
      const { path, sourceId, revision } = reached[i]!;
      return { path, sourceId, revision, lines, passage: digest(text) };
    }),
  };
  keepCopies(root, [text, ...passages.map(p => p.text)]);
  if (!appendRecord(root, record)) {
    dropCopies(root, vaultId, record);
    return meanwhile() ?? beaten; // the same confirmation given twice at once is one confirmation
  }
  followUp(root, vaultId, decisionId, false);
  return outcome(change.path);
}

const BARRED = "this vault keeps that subject out of agent memory";

function barred(root: string, change: Amendment, text: string): boolean {
  const said = [text, change.topic, change.path, ...change.sources.map(s => s.path)];
  return approvedConfig(root).saveDeny.some(word => said.some(t => t.includes(word)));
}

// Puts the approved wording back. An edited version is moved to .contextbase/replaced/, not deleted,
// and its new place is returned as `kept`. No new record: it is the decision that was approved.
export function restore(vault: string, decisionId: string, revision: number): Outcome & { kept?: string } {
  const root = realpathSync.native(vault);
  recover(root);
  const change = amendment(root, decisionId);
  if (!change) return { status: "missing", reason: "no such decision in effect" };
  if (change.revision !== revision) return { status: "conflict", decisionId, reason: "that is not the current revision" };
  const place = { decisionId, revision, path: change.path };
  const { changed, approved, now } = change.note;
  if (!changed && !change.copies) return { status: "approved", ...place };
  if (!change.canRestore) return { ...refuse(approved === undefined ? "no copy of the approved note was kept"
    : change.obstacle ? OBSTACLES[change.obstacle] : "the approved note can't go back to its path"), decisionId };
  if (barred(root, change, approved!)) return { ...refuse(BARRED), decisionId };
  let kept: string | undefined;
  let reason = "something else is at that path";
  try {
    const file = noteFile(root, change.path);
    // What is moved is the file as it is at this moment, even if it was edited again just now.
    if (now !== undefined) kept = setAside(root, file, new Date());
    if (placeNote(root, file, approved!)) return { status: "approved", ...place, ...(kept ? { kept } : {}) };
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  return {
    status: "incomplete", ...place, ...(kept ? { kept } : {}),
    reason: `the approved note could not be put back (${reason}). ` +
      (kept ? `Your version is safe in ${kept}` : "The note at that path was not touched"),
  };
}
