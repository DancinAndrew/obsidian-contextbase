import { mkdtempSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { confirmAccess, saveConfig } from "../src/config.ts";
import { TopicReader } from "../src/reader.ts";

function sqliteBytes(dir: string): number {
  try {
    return readdirSync(dir, { withFileTypes: true }).reduce((total, entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return total + sqliteBytes(path);
      return total + (entry.isFile() && /\.(?:sqlite|sqlite3|db)(?:-wal|-shm)?$/i.test(entry.name) ? statSync(path).size : 0);
    }, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.ceil(sorted.length * p) - 1]!;
}

function measure(count: number) {
  const vault = mkdtempSync(join(tmpdir(), "contextbase-m5-"));
  let reader: TopicReader | undefined;
  try {
    mkdirSync(join(vault, "notes"));
    for (let i = 0; i < count; i++) {
      const body = i === 0
        ? "獨特答案 quasarzeppelin 火星任務 記錄。 Unique source for quasarzeppelin."
        : `一般筆記 ${i} 學習研究與工程。 General research and engineering notes. 日本語の記録。`;
      writeFileSync(join(vault, "notes", `${i}.md`), `---\ntags: [blue]\n---\n\n# Note ${i}\n\n${body}\n`);
    }
    saveConfig(vault, { tokenizer: "bigram", exclude: [], saveDeny: [], reading: { topics: [{ id: "blue", tags: ["blue"] }], profiles: [{ id: "default", allow: ["."], topics: ["blue"] }] } });
    confirmAccess(vault);
    const start = performance.now();
    reader = new TopicReader(vault);
    const query = { tool: "search" as const, topic: "blue", query: "quasarzeppelin" };
    const cold = reader.read(query);
    const coldMs = performance.now() - start;
    if (cold.status !== "ok" || cold.items[0]?.path !== "notes/0.md") throw new Error(`Incorrect first result for ${count} notes`);
    const times: number[] = [];
    for (let i = 0; i < 9; i++) {
      const before = performance.now();
      const result = reader.read(query);
      times.push(performance.now() - before);
      if (result.status !== "ok" || result.items[0]?.path !== "notes/0.md") throw new Error(`Incorrect warm result for ${count} notes`);
    }
    times.sort((a, b) => a - b);
    return { notes: count, coldMs, warmSamples: times.length, warmMedianMs: percentile(times, 0.5), warmP95Ms: percentile(times, 0.95), responseJsonCharacters: JSON.stringify(cold).length, sqliteBytes: sqliteBytes(join(vault, ".contextbase")), readerIndexBytes: reader.indexBytes() };
  } finally {
    reader?.close();
    rmSync(vault, { recursive: true, force: true });
  }
}

console.log(JSON.stringify({ cases: [100, 1000, 3000].map(measure) }, null, 2));
