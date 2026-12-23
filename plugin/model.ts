// What the panel shows, worked out without Obsidian. Whether a decision counts, and why not, always
// comes from src/. This file only sorts it into sections and compares lines of text.
import { existsSync } from "node:fs";
import { standings, type Standing } from "../src/approvals.ts";
import { approvedConfig, loadConfig, localFile, severalRoles } from "../src/config.ts";
import { olderMemories, type OlderMemory } from "../src/older.ts";
import type { Doubt } from "../src/projection.ts";
import { progress, proposals, type Outcome, type Proposal } from "../src/proposals.ts";
import type { Texts } from "./strings.ts";

// Besides the core's doubts: the record itself is unusable, no profile asks for its topic, or the
// approved note is intact, because others get it, but this profile can't read it.
export type Reason = "damaged" | "nowhere" | "unreadable";

export interface Attention {
  standing: Standing;
  why: Array<{ reason: Doubt | Reason; profiles: string[] }>; // none if every agent shares one
}

export interface Report { proposal: Proposal; days: number }

export type Overview =
  | { kind: "unset" | "older" | "unconfirmed" }
  | { kind: "error"; message: string }
  | { kind: "ready"; waiting: Proposal[]; attention: Attention[]; reports: Report[]; effect: Standing[]; older: OlderMemory[] };

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// How the rules stand. Throws when the config file is damaged.
export function modeOf(vault: string): "unset" | "older" | "unconfirmed" | "confirmed" {
  if (!existsSync(localFile(vault, "config.json"))) return "unset";
  if (!loadConfig(vault).reading) return "older";
  try {
    approvedConfig(vault);
    return "confirmed";
  } catch {
    return "unconfirmed";
  }
}

export function overview(vault: string, now = new Date()): Overview {
  try {
    const mode = modeOf(vault);
    if (mode !== "confirmed") return { kind: mode };
    return {
      kind: "ready",
      waiting: proposals(vault),
      reports: progress(vault, now).map(({ proposal, expiresAt }) =>
        ({ proposal, days: Math.ceil((Date.parse(expiresAt) - now.getTime()) / 86_400_000) })),
      ...sections(standings(vault), severalRoles(loadConfig(vault))),
      older: olderMemories(vault, loadConfig(vault)),
    };
  } catch (error) {
    return { kind: "error", message: messageOf(error) };
  }
}

// A decision that only some profiles get is in both lists: it counts, and it needs a look.
export function sections(list: Standing[], several: boolean): { attention: Attention[]; effect: Standing[] } {
  const attention = list.flatMap(standing => {
    const why = reasons(standing).map(w => several ? w : { ...w, profiles: [] });
    return why.length ? [{ standing, why }] : [];
  });
  const newest = (a: Standing, b: Standing) => Date.parse(b.approvedAt ?? "") - Date.parse(a.approvedAt ?? "") || 0;
  return {
    attention: attention.sort((a, b) => Math.sign(a.standing.currentFor.length) - Math.sign(b.standing.currentFor.length)),
    effect: list.filter(s => s.state === "active" && s.currentFor.length).sort(newest),
  };
}

function reasons({ state, currentFor, doubts }: Standing): Attention["why"] {
  if (state === "withdrawn") return [];
  if (state === "conflict") return [{ reason: "damaged", profiles: [] }];
  const profiles = new Map<Doubt | Reason, string[]>();
  for (const doubt of doubts) {
    const reason = doubt.reason === "missing" && currentFor.length ? "unreadable" : doubt.reason;
    profiles.set(reason, [...new Set([...profiles.get(reason) ?? [], doubt.profile])]);
  }
  if (!profiles.size && !currentFor.length) return [{ reason: "nowhere", profiles: [] }];
  return [...profiles].map(([reason, ids]) => ({ reason, profiles: ids }));
}

// The outcome in words. `done` when there is nothing left to look at.
export function tell(t: Texts, outcome: Outcome): { done: boolean; text: string; detail?: string } {
  const done = ["approved", "rejected", "withdrawn"].includes(outcome.status);
  // The core gives its reasons in English. They only add something when it refused.
  return { done, text: t.outcomes[outcome.status], ...(outcome.status === "refused" && outcome.reason ? { detail: outcome.reason } : {}) };
}

export type Line = { kind: "same" | "removed" | "added"; text: string } | { kind: "folded"; count: number };

// Line by line, removed before added. Long unchanged parts are folded, except for `context` lines.
export function compareLines(before: string, after: string, context = 2): Line[] {
  const a = before.split("\n"), b = after.split("\n");
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const lines: Array<Exclude<Line, { kind: "folded" }>> = [
    ...a.slice(0, start).map(text => ({ kind: "same" as const, text })),
    ...middle(a.slice(start, a.length - end), b.slice(start, b.length - end)),
    ...a.slice(a.length - end).map(text => ({ kind: "same" as const, text })),
  ];
  const near = (i: number) => lines.slice(Math.max(0, i - context), i + context + 1).some(line => line.kind !== "same");
  const result: Line[] = [];
  for (let i = 0; i < lines.length; i++) {
    let last = i;
    while (last < lines.length && !near(last)) last++;
    // Folding a single line would save nothing.
    if (last - i > 1) {
      result.push({ kind: "folded", count: last - i });
      i = last - 1;
    } else result.push(lines[i]!);
  }
  return result;
}

// The longest common subsequence. Texts too long for the table are shown as replaced as a whole.
function middle(a: string[], b: string[]): Array<Exclude<Line, { kind: "folded" }>> {
  const removed = (text: string) => ({ kind: "removed" as const, text });
  const added = (text: string) => ({ kind: "added" as const, text });
  if (a.length * b.length > 1_000_000) return [...a.map(removed), ...b.map(added)];
  const width = b.length + 1;
  const common = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    common[i * width + j] = a[i] === b[j] ? common[(i + 1) * width + j + 1]! + 1
      : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
  const lines: ReturnType<typeof middle> = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push({ kind: "same", text: a[i++]! });
      j++;
    } else if (common[(i + 1) * width + j]! >= common[i * width + j + 1]!) lines.push(removed(a[i++]!));
    else lines.push(added(b[j++]!));
  }
  return [...lines, ...a.slice(i).map(removed), ...b.slice(j).map(added)];
}
