// Runs the CLI in a real pseudo-terminal and answers its question, as a person would. The pipes of
// spawnSync never count as a terminal, so the commands that need a person can't be tested with them.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const SECONDS = 30;

// Use as the `skip` option of a test: false, or the reason why there is no terminal here.
export const noTerminal: string | false =
  spawnSync("python3", ["-I", "-c", "import pty"]).status === 0 ? false : "python3 with its pty module is not installed";

// Node has no pseudo-terminal of its own. Files carry the screen, the answer and the exit code, so
// that inTerminal can stay synchronous and still look at the screen before it answers.
const HOST = `
import os, pty, select, signal, sys, time
folder, command = sys.argv[1], sys.argv[2:]
pid, terminal = pty.fork()
if pid == 0:
    os.execv(command[0], command)
def put(name, data):
    with open(os.path.join(folder, name + ".part"), "wb") as file: file.write(data)
    os.rename(os.path.join(folder, name + ".part"), os.path.join(folder, name))
screen, asked, answered = b"", False, False
answer, end = os.path.join(folder, "answer"), time.time() + ${SECONDS}
while True:
    if time.time() > end:
        os.kill(pid, signal.SIGKILL)
        break
    if select.select([terminal], [], [], 0.02)[0]:
        try: data = os.read(terminal, 65536)
        except OSError: break
        if not data: break
        screen += data
    if not asked and b"to confirm: " in screen:
        asked = True
        put("asked", screen)
    if asked and not answered and os.path.exists(answer):
        answered = True
        with open(answer, "rb") as file: os.write(terminal, file.read() + b"\\r")
status = os.waitpid(pid, 0)[1]
put("screen", screen)
put("code", str(os.WEXITSTATUS(status) if os.WIFEXITED(status) else -1).encode())
`;

// `answer` is typed at the "Type ... to confirm: " question. As a function it gets the screen so
// far, and what it does to the vault happens while the question is open. It isn't called when the
// command ends without asking. HOME is a temporary folder unless `env` says otherwise.
export function inTerminal(args: string[], options: {
  answer: string | ((output: string) => string);
  env?: Record<string, string>;
  cwd?: string;
}): { code: number; output: string } {
  const folder = mkdtempSync(join(tmpdir(), "contextbase-terminal-"));
  const file = (name: string) => join(folder, name);
  const screen = (name = "screen") => readFileSync(file(name), "utf8").replace(/\r+\n/g, "\n");
  const host = spawn("python3", ["-I", "-c", HOST, folder, process.execPath, cli, ...args], {
    cwd: options.cwd ?? folder, stdio: "ignore",
    // On a "dumb" terminal readline adds no cursor codes of its own, so the output is what was printed.
    env: { PATH: process.env.PATH ?? "", HOME: folder, ...options.env, TERM: "dumb" },
  });
  host.on("error", () => {}); // reported below, as a command that never ended
  try {
    const end = Date.now() + (SECONDS + 5) * 1000;
    let answered = false;
    while (!existsSync(file("code"))) {
      if (Date.now() > end) throw new Error("The terminal session never ended");
      if (!answered && existsSync(file("asked"))) {
        answered = true;
        const answer = typeof options.answer === "string" ? options.answer : options.answer(screen("asked"));
        writeFileSync(file("answer.part"), answer);
        renameSync(file("answer.part"), file("answer"));
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
    const code = Number(readFileSync(file("code"), "utf8"));
    if (code < 0) throw new Error("The command was stopped, or waited too long:\n" + screen());
    return { code, output: screen() };
  } finally {
    host.kill();
    rmSync(folder, { recursive: true, force: true });
  }
}
