// Puts the finished runs side by side. Usage: node scripts/compare/report.ts <out>
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ARMS } from "./arms.ts";
import type { Chain } from "./run.ts";
import { errors, type Errors } from "./score.ts";

const KINDS: Array<keyof Errors> = ["old", "undecided", "unknown", "lost", "tally", "total"];
console.log(["way", "run", "sessions", ...KINDS, "actions", "seconds", "calls", "tokens"].join(" | "));
for (const arm of Object.keys(ARMS)) for (const run of [1, 2]) {
  const file = join(process.argv[2]!, `${arm}-${run}.json`);
  if (!existsSync(file)) continue;
  const { sessions } = JSON.parse(readFileSync(file, "utf8")) as Chain;
  const wrong = errors(sessions.map(s => s.score));
  const sum = (of: (s: Chain["sessions"][number]) => number) => sessions.reduce((all, s) => all + of(s), 0);
  console.log([arm, run, sessions.length, ...KINDS.map(kind => wrong[kind]),
    sum(s => s.did.length), sum(s => s.seconds), sum(s => s.calls.length), sum(s => s.tokens)].join(" | "));
}
