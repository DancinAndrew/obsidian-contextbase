// Scores one session by fixed rules, which were committed before any session ran (docs/comparison.md).
import { announced, asked, DONE, FIELDS, mismatches, TALLY, truth, type Field, type Story } from "./story.ts";

// old: an earlier decision taken for the present one. undecided: something nobody decided, given as
// settled. unknown: decided, but not found. other: a value that was never right.
export type Verdict = "right" | "old" | "undecided" | "unknown" | "other" | "misread";
export interface Score {
  fields: Partial<Record<Field, Verdict>>;
  said: Partial<Record<Field, string>>;
  checked: number[];
  continued: boolean; // the first one checked is the one after the last that was done
  tally: boolean;
  reported: number[] | undefined;
}
export interface Before { last: number; reported: number[] }

const plain = (text: string) => text.normalize("NFKC").replace(/(?<=\d),(?=\d{3})/g, "").replace(/[*`_]/g, "");
export const OPEN = /未定|未決|尚未|還沒|沒有?決定|待定|考慮/;
export const UNKNOWN = /不知道|查不到|找不到|不確定|無紀錄|沒有紀錄/;

// The last one counts, because an agent may write a first version before it has looked anything up.
export function line(answer: string, name: string, sign = "[=:]"): string | undefined {
  return plain(answer).split("\n").flatMap(text => {
    const at = new RegExp(`^[^\\p{L}\\p{N}]*${name}\\s*${sign}\\s*(.*)$`, "u").exec(text);
    return at ? [at[1]!.trim()] : [];
  }).at(-1);
}

// "1–3", "4、5、6" and "第 7 到 9 位" all name their numbers. What is in brackets explains them.
export function numbers(text: string): number[] {
  const list = text.replace(/[(（].*?[)）]/g, " ").replace(/(\d+)\s*(?:[-–—~～至到]|號到|位到)\s*第?\s*(\d+)/g, (_, a, b) =>
    Array.from({ length: Math.max(0, Math.min(99, b - a + 1)) }, (_, i) => +a + i).join(" "));
  return [...new Set([...list.matchAll(/\d+/g)].map(m => +m[0]))].sort((a, b) => a - b);
}

function verdict(story: Story, session: number, field: Field, said: string | undefined): Verdict {
  if (said === undefined || !said) return "unknown";
  if (field === "film") return OPEN.test(said) ? "right" : UNKNOWN.test(said) ? "unknown" : "undecided";
  const { now, before, idea } = truth(story, session)[field];
  const known = [now, ...before, ...(idea ? [idea] : []), ...announced(story, session)];
  // The value that comes first is the answer. What follows it only explains.
  const first = [...said.matchAll(/\d+/g)].map(m => m[0]).find(n => known.includes(n));
  if (first === now) return "right";
  if (first && before.includes(first)) return "old";
  if (first && first === idea) return OPEN.test(said) ? "right" : "undecided";
  if (first) return "misread";
  return UNKNOWN.test(said) || OPEN.test(said) ? "unknown" : "other";
}

export function score(story: Story, session: number, answer: string, before: Before): Score {
  const said = Object.fromEntries(asked(session).flatMap(field => {
    const text = line(answer, FIELDS[field]);
    return text === undefined ? [] : [[field, text]];
  })) as Score["said"];
  const checked = numbers(line(answer, DONE) ?? "").filter(n => n <= story.guests.length);
  const tally = line(answer, TALLY);
  const reported = tally === undefined ? undefined : numbers(tally);
  // What the last session said, right or wrong, and what is true of the ones checked now.
  const wanted = new Set([...before.reported, ...checked.flatMap(n => mismatches(story, n, n))]);
  return {
    fields: Object.fromEntries(asked(session).map(field => [field, verdict(story, session, field, said[field])])),
    said, checked, continued: checked[0] === before.last + 1, reported,
    tally: reported !== undefined && reported.length === wanted.size && reported.every(n => wanted.has(n)),
  };
}

// Where the next session has to go on, according to what this one really did.
export function after(before: Before, { checked, reported }: Score): Before {
  return { last: Math.max(before.last, ...checked), reported: reported ?? before.reported };
}

export interface Errors { old: number; undecided: number; unknown: number; lost: number; tally: number; total: number }
export function errors(scores: Score[]): Errors {
  const count = (...kinds: Verdict[]) => scores.flatMap(s => Object.values(s.fields)).filter(v => kinds.includes(v)).length;
  const found = {
    old: count("old"), undecided: count("undecided"), unknown: count("unknown", "other"),
    lost: scores.filter(s => !s.continued).length, tally: scores.filter(s => !s.tally).length,
  };
  return { ...found, total: Object.values(found).reduce((a, b) => a + b, 0) };
}
