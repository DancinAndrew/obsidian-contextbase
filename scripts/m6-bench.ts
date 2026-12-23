// What approval records add to a query: 3,000 short notes, plus decisions with two revisions each.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { confirmAccess, saveConfig } from "../src/config.ts";
import { passage, recordName } from "../src/decision.ts";
import { TopicReader } from "../src/reader.ts";
import { sourceKey } from "../src/rules.ts";
import { digest, vaultKey } from "../src/source.ts";

function measure(notes: number, decisions: number) {
  const vault = mkdtempSync(join(tmpdir(), "contextbase-m6-"));
  let reader: TopicReader | undefined;
  try {
    for (const dir of ["notes", "Agent Memory", ".contextbase/decisions"]) mkdirSync(join(vault, dir), { recursive: true });
    const vaultId = vaultKey(vault);
    const texts = Array.from({ length: notes }, (_, i) => `# Note ${i}\n\n一般筆記 ${i} 學習研究與工程。 General research and engineering notes.\n`);
    texts.forEach((text, i) => writeFileSync(join(vault, "notes", `${i}.md`), text));
    for (let d = 0; d < decisions; d++) {
      const id = digest("decision" + d).slice(0, 32);
      const source = `notes/${d % notes}.md`;
      const text = texts[d % notes]!;
      mkdirSync(join(vault, ".contextbase/decisions", id));
      let previous: string | null = null;
      for (const revision of [1, 2]) {
        const path = `Agent Memory/${d} r${revision}.md`;
        const note = `---\ntype: decision\nsummary: "d${d}"\ntopic: "t"\ndecision_id: "${id}"\ndecision_revision: ${revision}\n---\nquasar${d} because of reason ${d}.\n`;
        writeFileSync(join(vault, path), note);
        const record = JSON.stringify({
          format: 1, vaultId, decisionId: id, revision, previous, operation: digest(id + revision), at: "2026-12-23T08:00:00+08:00",
          channel: "terminal", state: "active", topic: "t", type: "decision", path, note: digest(note),
          sources: [{ path: source, sourceId: sourceKey(digest, vaultId, source), revision: digest(text), lines: 1, passage: passage(digest, text.split("\n"), 3, 3) }],
        });
        writeFileSync(join(vault, ".contextbase/decisions", id, recordName(revision)), record);
        previous = digest(record);
      }
    }
    saveConfig(vault, { tokenizer: "bigram", exclude: [], saveDeny: [], reading: { topics: [{ id: "t", folders: ["notes"] }], profiles: [{ id: "default", allow: ["."], topics: ["t"] }] } });
    confirmAccess(vault);
    reader = new TopicReader(vault);
    const wanted = decisions ? { query: `quasar${decisions - 1}`, kind: "memory" as const } : { query: "engineering", kind: "note" as const };
    const times: number[] = [];
    for (let i = 0; i < 12; i++) {
      const before = performance.now();
      const result = reader.read({ tool: "search", topic: "t", limit: 1, ...wanted });
      times.push(performance.now() - before);
      if (result.status !== "ok" || result.needsReview || (decisions && result.items[0]?.decisionRevision !== 2)) throw new Error("Unexpected result");
    }
    const [coldMs, ...warm] = times;
    warm.sort((a, b) => a - b);
    return { notes, decisions, coldMs: Math.round(coldMs!), warmMedianMs: Math.round(warm[5]!), warmMaxMs: Math.round(warm.at(-1)!) };
  } finally {
    reader?.close();
    rmSync(vault, { recursive: true, force: true });
  }
}

console.log(JSON.stringify({ cases: [measure(3000, 0), measure(3000, 200), measure(3000, 1000)] }, null, 2));
