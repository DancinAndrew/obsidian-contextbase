// Stands between a client and a Contextbase process and writes down what passes, so that a result
// rests on what was really delivered. Usage: tap.mjs <log file> <name> <command> [args...]
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";

const [log, name, command, ...args] = process.argv.slice(2);
const note = way => chunk => appendFileSync(log, JSON.stringify({ name, way, text: chunk.toString("utf8") }) + "\n");
const child = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
note("start")("");
process.stdin.on("data", note("in")).pipe(child.stdin);
child.stdout.on("data", note("out")).pipe(process.stdout);
child.stdin.on("error", () => {}); // the process ended before it had read everything
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
child.on("error", () => { process.exitCode = 127; });
child.on("close", code => { process.exitCode = code ?? 1; process.stdin.destroy(); });
