// Executable M4 design examples. No adapter, disk, model or actual authorization here.
// These tests describe decisions after a trusted host has verified identity and read fresh sources.
// Replace this small reference model with the production API in M5/M6, retaining the cases.
import { deepStrictEqual, strictEqual } from "node:assert";
import { test } from "node:test";

type Source = { id: string; revision: number };
type State = {
  vault: string;
  scope: string;
  grants: ReadonlySet<string>;
  // The host omits sources which are missing, ambiguous or no longer allowed in this scope.
  verified: ReadonlyMap<string, number>;
  policy: number;
  now: number;
  available: boolean;
};
type Decision = {
  vault: string;
  scope: string;
  key: string;
  revision: number;
  sources: Source[];
  expires?: number;
};
type Head = Decision | "withdrawn" | "conflict";

function current(state: State, head: Head | undefined) {
  if (!state.available) return "unavailable";
  if (!state.scope || !state.grants.has(state.scope)) return "denied";
  if (!head || typeof head === "string") return head ?? "missing";
  if (head.vault !== state.vault || head.scope !== state.scope) return "denied";
  if (head.expires !== undefined && head.expires <= state.now) return "stale";
  if (!head.sources.length || head.sources.some(ref => state.verified.get(ref.id) !== ref.revision)) return "unverified";
  return { ...head, policy: state.policy };
}

// One decision key, checked inside the writer's critical section. Approval is a separate host event.
function replace(state: State, head: Head, candidate: Decision, base: number, approvedByHost: boolean) {
  const before = current(state, head);
  if (typeof before === "string") return before;
  const next = current(state, candidate);
  if (typeof next === "string") return next;
  if (next.key !== before.key || before.revision !== base || next.revision !== base + 1) return "conflict";
  return approvedByHost ? next : "pending";
}

const state: State = {
  vault: "A", scope: "study", grants: new Set(["study"]), policy: 7, now: 10, available: true,
  verified: new Map([["plan", 3], ["evidence", 1]]),
};
const head: Decision = {
  vault: "A", scope: "study", key: "practice", revision: 2,
  sources: [{ id: "plan", revision: 3 }, { id: "evidence", revision: 1 }],
};
const next = { ...head, revision: 3 };

test("only the requested and authorized scope is eligible, including at vault root", () => {
  strictEqual(current(state, { ...head, vault: "B" }), "denied");
  strictEqual(current(state, { ...head, scope: "journal" }), "denied");
  strictEqual(current({ ...state, scope: "journal" }, { ...head, scope: "journal" }), "denied");
  strictEqual(current({ ...state, scope: "" }, head), "denied");
});

test("any missing, revoked or changed dependency invalidates the view", () => {
  strictEqual(current({ ...state, verified: new Map([["plan", 3]]) }, head), "unverified");
  strictEqual(current({ ...state, verified: new Map([["plan", 4], ["evidence", 1]]) }, head), "unverified");
  strictEqual(current(state, { ...head, sources: [] }), "unverified");
  strictEqual(current(state, { ...head, expires: 10 }), "stale");
});

test("a new proposal or a field claiming user approval cannot replace the current decision", () => {
  const proposal = { ...next, decidedBy: "user" };
  strictEqual(replace(state, head, proposal, 2, false), "pending");
  deepStrictEqual(current(state, head), { ...head, policy: 7 });
});

test("only one update against a given base can be published", () => {
  const published = replace(state, head, next, 2, true);
  if (typeof published === "string") throw new Error(published);
  deepStrictEqual(published, { ...next, policy: 7 });
  strictEqual(replace(state, published, next, 2, true), "conflict");
  strictEqual(replace(state, head, { ...next, key: "other" }, 2, true), "conflict");
});

test("unavailability, absence, revocation and conflict never select an older version", () => {
  strictEqual(current({ ...state, available: false }, head), "unavailable");
  strictEqual(current(state, undefined), "missing");
  strictEqual(current(state, "withdrawn"), "withdrawn");
  strictEqual(current(state, "conflict"), "conflict");
  strictEqual(replace({ ...state, available: false }, head, next, 2, true), "unavailable");
});
