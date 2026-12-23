// Runs a hook and passes on only what it says about recording, without what the memory holds.
// Usage: quiet.mjs <event> <command> [args...]
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const [event, command, ...args] = process.argv.slice(2);
const { stdout, status } = spawnSync(command, args, { input: readFileSync(0), encoding: "utf8" });
if (event === "session-start") process.stdout.write(stdout.split("\n\n")[0] ?? "");
process.exitCode = status ?? 1;
