// What a trial left behind in a vault, in numbers. Reads only, and starts no model.
//
//   node scripts/trial.ts <vault>              counts, without anything that was written
//   node scripts/trial.ts <vault> --progress   also the progress that is kept, to judge it by reading
//
// It can't tell whether an agent answered right, or whether approving was a nuisance. Ask the user.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { DecisionRecord } from "../src/decision.ts";
import { progress, proposals } from "../src/proposals.ts";
import type { SessionState } from "../src/state.ts";

const { positionals: [vault], values } = parseArgs({ allowPositionals: true, options: { progress: { type: "boolean" } } });
if (!vault || !existsSync(join(vault, ".contextbase"))) throw new Error("Name a vault that uses Contextbase");
const folder = (...names: string[]) => join(vault, ".contextbase", ...names);
const files = (path: string) => existsSync(path) ? readdirSync(path).filter(name => name.endsWith(".json")).sort().map(name => join(path, name)) : [];
const json = <T>(path: string): T[] => {
  try {
    return [JSON.parse(readFileSync(path, "utf8")) as T];
  } catch {
    return []; // damaged, or just being replaced
  }
};
const count = (names: string[]) => {
  const sums = new Map<string, number>();
  for (const name of names) sums.set(name, (sums.get(name) ?? 0) + 1);
  return [...sums].sort().map(([name, n]) => `${n} ${name}`).join(", ") || "none";
};
const proposer = (note: string) => existsSync(join(vault, note))
  ? /^proposed_by: "?(.*?)"?$/m.exec(readFileSync(join(vault, note), "utf8"))?.[1] ?? "unknown" : "unknown";

const sessions = files(folder("sessions")).flatMap(path => json<SessionState>(path));
console.log("Sessions:            ", count(sessions.map(s => s.client)), `(${sessions.reduce((sum, s) => sum + s.turn, 0)} prompts, ${sessions.filter(s => s.lastSaveAt).length} sessions sent something)`);

const chains = existsSync(folder("decisions")) ? readdirSync(folder("decisions")).map(id => files(folder("decisions", id)).flatMap(path => json<DecisionRecord>(path))) : [];
const active = chains.flat().flatMap(record => record.state === "active" ? [record] : []);
console.log("Approved revisions:  ", count(active.map(record => `${record.type} from ${proposer(record.path)}`)));
console.log("Withdrawn:           ", chains.filter(chain => chain.at(-1)?.state === "withdrawn").length, "of", chains.length, "decisions");

const refused = files(folder("proposals")).flatMap(path => json<{ state: string; type?: string; proposedBy?: string }>(path)).filter(p => p.state === "rejected");
console.log("Rejected, discarded: ", count(refused.map(p => `${p.type ?? "unknown"} from ${p.proposedBy ?? "unknown"}`)));
console.log("Waiting for the user:", count(proposals(vault).map(p => `${p.type} from ${p.proposedBy}`)));
const kept = progress(vault);
console.log("Unconfirmed progress:", count(kept.map(({ proposal }) => `from ${proposal.proposedBy}`)));
if (values.progress) for (const { proposal } of kept) console.log(`\n${proposal.createdAt} ${proposal.proposedBy}, ${proposal.topic}: ${proposal.summary}\n${proposal.body}`);
