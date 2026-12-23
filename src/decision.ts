// What makes a memory a current decision. Pure rules: no files, clock, hashing or prompts here.
//
// A decision is a chain of approval records, one per revision. Only the newest record counts, and
// only a trusted host may add one. What a note says about itself (decided_by, status, revision)
// is never evidence of approval; it can only make the reader more careful.
import { z } from "zod";
import { MEMORY_TYPES, type Hash } from "./rules.ts";
import { normalize } from "./text.ts";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.number().int().positive();
export const decisionId = z.string().regex(/^[a-f0-9]{32}$/);

// The cited lines, not the whole note, so that ordinary edits elsewhere do not suspend a decision.
export const citationSchema = z.strictObject({
  path: z.string().min(1), // where the source was when cited; sourceId is what identifies it
  sourceId: sha,
  revision: sha, // the full note as it was read
  lines: z.number().int().positive(),
  passage: sha,
});
export type Citation = z.infer<typeof citationSchema>;

const common = {
  format: z.literal(1),
  vaultId: sha,
  decisionId,
  revision,
  previous: sha.nullable(), // digest of the record before this one
  operation: sha, // the request that caused this record, so a retry can be recognized
  at: z.iso.datetime({ offset: true }),
  channel: z.enum(["terminal", "plugin"]),
};

export const recordSchema = z.discriminatedUnion("state", [
  z.strictObject({
    ...common,
    state: z.literal("active"),
    topic: z.string().min(1),
    type: z.enum(MEMORY_TYPES),
    path: z.string().min(1),
    note: sha, // digest of the approved note, front matter included
    sources: z.array(citationSchema).min(1),
    expires: z.iso.datetime({ offset: true }).optional(),
  }),
  // A withdrawal keeps no wording and no source, only the fact that this revision has ended.
  z.strictObject({ ...common, state: z.literal("withdrawn") }),
]);
export type DecisionRecord = z.infer<typeof recordSchema>;
export type ActiveRecord = Extract<DecisionRecord, { state: "active" }>;

export type Head =
  | { state: "active"; record: ActiveRecord; digest: string }
  | { state: "withdrawn"; record: DecisionRecord; digest: string }
  | { state: "conflict" }; // damaged, incomplete or foreign history: never guess an older revision

// A new decision is named after the request that started it.
export function firstIdOf(operation: string): string {
  return operation.slice(0, 32);
}

export function recordName(value: number): string {
  return String(value).padStart(6, "0") + ".json";
}

// The newest revision, but only if every revision from 1 up to it is present and linked.
export function headOf(hash: Hash, vaultId: string, id: string, files: Map<string, string>): Head {
  let previous: string | null = null;
  let head: DecisionRecord | undefined;
  for (let n = 1; n <= files.size; n++) {
    const text = files.get(recordName(n));
    if (text === undefined) return { state: "conflict" };
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { state: "conflict" };
    }
    const parsed = recordSchema.safeParse(json);
    if (!parsed.success) return { state: "conflict" };
    head = parsed.data;
    if (head.vaultId !== vaultId || head.decisionId !== id || head.revision !== n || head.previous !== previous)
      return { state: "conflict" };
    previous = hash(text);
  }
  if (!head || !previous) return { state: "conflict" };
  return head.state === "active"
    ? { state: "active", record: head, digest: previous }
    : { state: "withdrawn", record: head, digest: previous };
}

export function passage(hash: Hash, lines: string[], first: number, last: number): string {
  return hash(lines.slice(first - 1, last).join("\n"));
}

// The cited text may have moved within its note. It must still be there word for word.
export function passageHolds(hash: Hash, lines: string[], citation: Citation): boolean {
  for (let first = 1; first + citation.lines - 1 <= lines.length; first++) {
    if (passage(hash, lines, first, first + citation.lines - 1) === citation.passage) return true;
  }
  return false;
}

export function expired(expires: string | undefined, now: number): boolean {
  return expires !== undefined && Date.parse(expires) <= now;
}

// For "does this say anything new": letters and digits only, so layout and punctuation don't count.
export function plainText(text: string): string {
  return normalize(text).replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
}
