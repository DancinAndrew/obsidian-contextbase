// A small vault with a reading policy, and short names for what the agent and the user do in it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs, { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { approve } from "../src/approvals.ts";
import { confirmAccess, saveConfig, type VaultConfig } from "../src/config.ts";
import { propose, type ProposeInput } from "../src/proposals.ts";
import { TopicReader } from "../src/reader.ts";
import type { Shown } from "../src/reconfirm.ts";
import { digest } from "../src/source.ts";

export const PLAN = "# Plan\nThe exam is in March.\nPractice speaking on Mondays.\n";

export function setup(t: TestContext, config: Partial<VaultConfig> = {}) {
  const vault = mkdtempSync(join(tmpdir(), "cb-decide-"));
  t.after(() => rmSync(vault, { recursive: true, force: true }));
  const at = (path: string) => join(vault, path);
  const write = (path: string, text: string) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), text);
  };
  write("Study/Plan.md", PLAN);
  write("Study/Log.md", "Week one went fine.\n");
  write("Diary/Today.md", "The exam makes me nervous. diarymarker\n");
  saveConfig(vault, {
    tokenizer: "bigram", exclude: [], saveDeny: [], tools: ["search", "fetch", "recent", "propose"],
    reading: {
      topics: [{ id: "study", folders: ["Study"] }, { id: "exam", files: ["Study/Plan.md"] }, { id: "diary", folders: ["Diary"] }],
      profiles: [
        { id: "default", allow: ["Study", "Agent Memory"], topics: ["study", "exam"] },
        { id: "owner", allow: ["."], topics: ["study", "exam", "diary"] },
      ],
    },
    ...config,
  });
  confirmAccess(vault);
  function using<T>(work: (reader: TopicReader) => T, profile = "default"): T {
    const reader = new TopicReader(vault, profile);
    try {
      return work(reader);
    } finally {
      reader.close();
    }
  }
  const cite = (path = "Study/Plan.md", startLine = 3, endLine = startLine) =>
    ({ path, revision: digest(readFileSync(at(path), "utf8")), startLine, endLine });
  const input = (more: Partial<ProposeInput> = {}): ProposeInput => ({
    topic: "study", type: "decision", summary: "Speaking before writing",
    body: "Speaking first, because the examiner slot was moved forward. Next: book a partner.", sources: [cite()], ...more,
  });
  const send = (more: Partial<ProposeInput> = {}, profile = "default") =>
    using(reader => propose(vault, reader, input(more), "fixture"), profile);
  const accept = (operation: string | undefined) => approve(vault, operation!, { channel: "terminal" });
  const read = (topic = "study", profile = "default") =>
    using(reader => reader.read({ tool: "recent", topic, kind: "memory", limit: 50 }), profile);
  const current = (topic?: string, profile?: string) => read(topic, profile).items.map(i => [i.decisionId, i.decisionRevision]);
  // A first decision and one that replaced it.
  function two() {
    const first = accept(send().operation);
    const second = accept(send({ summary: "Writing before speaking", body: "Swapped: the partner is away until February.",
      replaces: { decisionId: first.decisionId!, revision: 1 } }).operation);
    assert.deepEqual([first.status, second.status, second.revision], ["approved", "approved", 2]);
    assert.deepEqual(current(), [[first.decisionId, 2]]);
    const folder = at(".contextbase/decisions/" + first.decisionId);
    return { id: first.decisionId!, first: at(first.path!), second: at(second.path!), folder };
  }
  return { vault, at, write, using, cite, input, send, accept, read, current, two };
}

// Does `rival` at the moment that `work` first reads a file whose path ends like this. Separate
// processes only meet there by chance, and on a fast computer hardly ever.
export function during<T>(t: TestContext, path: string, rival: () => void, work: () => T): T {
  let met = false;
  const mocks = (["openSync", "readFileSync"] as const).map(name => {
    const original = fs[name] as (...args: unknown[]) => unknown;
    return t.mock.method(fs, name, (...args: unknown[]) => {
      if (!met && typeof args[0] === "string" && args[0].endsWith(path)) {
        met = true;
        rival();
      }
      return original(...args);
    });
  });
  syncBuiltinESMExports();
  try {
    return work();
  } finally {
    for (const mock of mocks) mock.mock.restore();
    syncBuiltinESMExports();
    assert.ok(met, `${path} was never read`);
  }
}

// Approves proposals (by operation) and reconfirms decisions (by what was shown), each in its own
// process and all at the same moment. Returns the outcomes in the same order.
export function atOnce(vault: string, jobs: Array<string | Shown>): Promise<string[]> {
  const url = (name: string) => JSON.stringify(new URL("../src/" + name, import.meta.url).href);
  const script = `
    const { approve } = await import(${url("approvals.ts")});
    const { reconfirm } = await import(${url("reconfirm.ts")});
    const [vault, job, start] = process.argv.slice(1);
    const wanted = JSON.parse(job);
    while (Date.now() < Number(start));
    process.stdout.write((typeof wanted === "string" ? approve : reconfirm)(vault, wanted, { channel: "terminal" }).status);`;
  const start = String(Date.now() + 1500);
  return Promise.all(jobs.map(job => new Promise<string>((resolve, fail) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, vault, JSON.stringify(job), start], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", chunk => out += chunk);
    child.stderr.on("data", chunk => err += chunk);
    child.on("close", code => code === 0 ? resolve(out) : fail(new Error(err)));
  })));
}
