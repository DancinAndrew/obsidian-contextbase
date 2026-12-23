import { realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { allowedTools, approvedConfig, type VaultConfig } from "./config.ts";
import { chunkLines } from "./markdown.ts";
import { catalog, inspectNote, project, type Note, type VisibleNote } from "./projection.ts";
import { matchesPath, type Profile, type Topic } from "./reading-policy.ts";
import { digest, readSource, vaultKey } from "./source.ts";
import { indexText, matchQuery, tokenize, type TokenizerName } from "./text.ts";
import { isExcluded, locationOf, scanVault } from "./vault.ts";

export interface ReadRequest {
  tool: "search" | "fetch" | "recent";
  topic?: string;
  active?: string;
  cwd?: string;
  query?: string;
  kind?: "memory" | "note" | "all";
  limit?: number;
  path?: string;
  lines?: string;
  revision?: string;
}
type Status = "ok" | "select" | "denied" | "unavailable" | "missing" | "stale";
interface Passage { note: VisibleNote; first: number; last: number }

function citation(n: Note) {
  return { path: n.path, sourceId: n.sourceId, revision: n.revision };
}

function evidence({ note, first, last }: Passage) {
  const raw = note.lines.slice(first - 1, last).join("\n");
  const original = note.originalLines.slice(first - 1, last).join("\n");
  const max = 6000;
  const type = note.memory ? note.signals.properties.type?.[0] : undefined;
  return {
    ...citation(note), kind: note.memory ? "memory" : "note", type,
    ...(type === "decision" ? { decisionId: note.sourceId, decisionRevision: note.revision } : {}),
    startLine: first, endLine: last, passageRevision: digest(original), redacted: raw !== original,
    text: raw.slice(0, max), truncated: raw.length > max,
    links: note.links, sources: note.sources.map(citation),
  };
}

export interface ReadResult {
  status: Status;
  delivery?: Profile["delivery"];
  checkedAt: string;
  vaultId?: string;
  policyVersion?: string;
  topic?: string;
  topics?: string[];
  items: ReturnType<typeof evidence>[];
}

export function emptyResult(status: Status): ReadResult {
  return { status, checkedAt: new Date().toISOString(), items: [] };
}

export function readOnce(vault: string, req: ReadRequest): ReadResult {
  let reader: TopicReader | undefined;
  try {
    reader = new TopicReader(vault);
    return reader.read(req);
  } catch {
    return emptyResult("unavailable");
  } finally {
    reader?.close();
  }
}

// Per-process, per-topic index. Unselected text never contributes terms, scores or limits.
class PassageIndex {
  db = new DatabaseSync(":memory:");
  passages: Passage[] = [];
  first = new Map<string, Passage>();
  tokenizer: TokenizerName;

  constructor(notes: VisibleNote[], tokenizer: TokenizerName) {
    this.tokenizer = tokenizer;
    try {
      this.db.exec("CREATE VIRTUAL TABLE words USING fts5(title,body,content=''); BEGIN");
      const insert = this.db.prepare("INSERT INTO words(rowid,title,body) VALUES(?,?,?)");
      const terms = (text: string) => indexText(tokenize(text, tokenizer));
      for (const note of notes) {
        const chunks = chunkLines(note.lines, note.bodyStart);
        if (!chunks.length) chunks.push({ startLine: 1, endLine: 1, text: "" });
        const title = terms(note.path.split("/").at(-1)!.slice(0, -3));
        for (const chunk of chunks) {
          const passage = { note, first: chunk.startLine, last: chunk.endLine };
          if (!this.first.has(note.path)) this.first.set(note.path, passage);
          insert.run(this.passages.push(passage), title, terms(chunk.text));
        }
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  query(req: ReadRequest): ReadResult {
    const result = emptyResult("missing");
    const limit = req.limit ?? 5;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) return emptyResult("denied");
    const matches = (p: Passage) => !req.kind || req.kind === "all" || req.kind === (p.note.memory ? "memory" : "note");
    if (req.tool === "fetch") {
      const note = this.first.get(req.path ?? "")?.note;
      if (!note) return result;
      if (req.revision !== undefined && req.revision !== note.revision) return emptyResult("stale");
      const range = req.lines?.match(/^([1-9]\d*)(?:-([1-9]\d*))?$/);
      if (req.lines !== undefined && !range) return emptyResult("denied");
      const first = range ? Number(range[1]) : 1;
      const last = Math.min(note.lines.length, range ? Number(range[2] ?? range[1]) : 400, first + 399);
      if (first > last) return result;
      result.items.push(evidence({ note, first, last }));
    } else if (req.tool === "recent") {
      result.items = [...this.first.values()].filter(matches).sort((a, b) =>
        Number(b.note.memory) - Number(a.note.memory) || b.note.mtime - a.note.mtime ||
        (a.note.path < b.note.path ? -1 : 1)).slice(0, limit).map(evidence);
    } else {
      const match = matchQuery(tokenize(req.query ?? "", this.tokenizer).slice(0, 128));
      if (!match) return result;
      const found = new Set<string>();
      const statement = this.db.prepare("SELECT rowid FROM words WHERE words MATCH ? ORDER BY bm25(words,2,1), rowid");
      for (const row of statement.iterate(match)) {
        const passage = this.passages[Number(row.rowid) - 1]!;
        if (!matches(passage) || found.has(passage.note.path)) continue;
        result.items.push(evidence(passage));
        found.add(passage.note.path);
        if (found.size >= limit) break;
      }
    }
    if (result.items.length) result.status = "ok";
    return result;
  }

  bytes(): number {
    const size = this.db.prepare("PRAGMA page_size").get()!;
    const count = this.db.prepare("PRAGMA page_count").get()!;
    return Number(size.page_size) * Number(count.page_count);
  }
}

function grant(config: VaultConfig, id: string): Profile | undefined {
  return config.reading?.profiles.find(profile => profile.id === id);
}

// The local consent preview must show the same upper bound as the reader, before inspecting bodies.
export function scanGrant(root: string, config: VaultConfig, profile: Profile) {
  return scanVault(root, [...config.exclude, ...(profile.deny ?? [])], {
    strict: true,
    include: (path, folder) => matchesPath(path, profile.allow) ||
      (folder && profile.allow.some(p => matchesPath(p, [path]))),
  }).sort((a, b) => a.path < b.path ? -1 : 1);
}

// The host binds the profile before any tool input or client handshake is accepted.
export class TopicReader {
  private root: string;
  private profileId: string;
  private vaultId: string;
  private policyVersion: string;
  private cache = new Map<string, Note>();
  private index?: PassageIndex;
  private indexKey?: string;
  private closed = false;

  constructor(vault: string) {
    this.root = realpathSync.native(vault);
    this.vaultId = vaultKey(this.root);
    this.profileId = process.env.CONTEXTBASE_PROFILE ?? "default";
    const config = approvedConfig(this.root);
    if (!config.reading) throw new Error("Missing reading policy");
    this.policyVersion = this.version(config);
  }

  private version(config: VaultConfig) {
    return digest(JSON.stringify([this.vaultId, config, this.profileId, allowedTools(config)]));
  }

  private clearIndex() {
    this.index?.db.close();
    this.index = undefined;
    this.indexKey = undefined;
  }

  close() {
    this.clearIndex();
    this.cache.clear();
    this.closed = true;
  }

  indexBytes(): number {
    return this.index?.bytes() ?? 0;
  }

  private snapshot(config: VaultConfig, profile: Profile) {
    const files = scanGrant(this.root, config, profile);
    const notes = new Map<string, Note>();
    for (const file of files) {
      const text = readSource(this.root, file.path);
      const cached = this.cache.get(file.path);
      // Metadata alone misses same-size rewrites and offline edits with restored timestamps.
      const note = cached && cached.mtime === file.mtimeMs && cached.revision === digest(text)
        ? cached : inspectNote(this.vaultId, file.path, text, file.mtimeMs, config.reading);
      notes.set(file.path, note);
    }
    const unchanged = notes.size === this.cache.size && [...notes].every(([p, n]) => this.cache.get(p) === n);
    if (!unchanged) this.clearIndex();
    this.cache = notes;
    return catalog([...notes.values()]);
  }

  private select(req: ReadRequest, topics: Topic[], index: ReturnType<typeof catalog>) {
    const explicit = req.topic ?? process.env.CONTEXTBASE_TOPIC;
    if (explicit !== undefined) return topics.find(t => t.id === explicit);
    if (req.active !== undefined) {
      const active = index.paths.get(req.active.normalize("NFC"));
      if (!active) return;
      const hits = topics.filter(t => project(index, t).some(n => n.path === active.path));
      return hits.length === 1 ? hits[0] : undefined;
    }
    const location = locationOf(this.root, req.cwd);
    if (!location) return;
    const hits = topics.filter(t => matchesPath(location, t.folders) && !isExcluded(location, t.exclude ?? []));
    return hits.length === 1 ? hits[0] : undefined;
  }

  read(req: ReadRequest): ReadResult {
    if (this.closed) return emptyResult("unavailable");
    try {
      const config = approvedConfig(this.root);
      if (this.version(config) !== this.policyVersion) {
        this.close();
        return emptyResult("denied");
      }
      const profile = grant(config, this.profileId);
      if (!config.reading || !profile || !allowedTools(config).includes(req.tool)) return emptyResult("denied");
      const topics = config.reading.topics.filter(t => profile.topics.includes(t.id)).map(t => ({
        ...t, exclude: [...config.exclude, ...(profile.deny ?? []), ...(t.exclude ?? [])],
      }));
      const meta = { vaultId: this.vaultId, policyVersion: this.policyVersion, delivery: profile.delivery ?? ("passages" as const) };
      const requested = req.topic ?? process.env.CONTEXTBASE_TOPIC;
      if (requested !== undefined && !profile.topics.includes(requested)) return { ...emptyResult("denied"), ...meta };
      if (requested === undefined && req.active === undefined) {
        const location = locationOf(this.root, req.cwd);
        if (!location || !matchesPath(location, profile.allow))
          return { ...emptyResult("select"), ...meta, topics: profile.topics };
      }
      const index = this.snapshot(config, profile);
      const topic = this.select(req, topics, index);
      if (!topic) return { ...emptyResult("select"), ...meta, topics: profile.topics };
      if (!this.index || this.indexKey !== topic.id) {
        this.clearIndex();
        this.index = new PassageIndex(project(index, topic), config.tokenizer);
        this.indexKey = topic.id;
      }
      const result = this.index.query(req);
      if (profile.delivery === "references") {
        for (const item of result.items) {
          item.text = "";
          item.links = [];
          item.redacted = true;
        }
      }
      // Check returned sources, selection evidence and hub membership again after ranking.
      const verify = new Set<string>(topic.hubs ?? []);
      if (req.active) verify.add(req.active);
      for (const item of result.items) {
        verify.add(item.path);
        for (const ref of item.sources) verify.add(ref.path);
        for (const link of item.links) verify.add(link);
      }
      for (const path of verify) {
        const source = index.paths.get(path.normalize("NFC"));
        if (source && source.revision !== digest(readSource(this.root, source.path))) {
          this.clearIndex();
          return { ...emptyResult("stale"), ...meta, topic: topic.id };
        }
      }
      // A policy change while scanning must invalidate the in-flight delivery too.
      if (this.version(approvedConfig(this.root)) !== this.policyVersion) {
        this.close();
        return emptyResult("denied");
      }
      return { ...result, ...meta, topic: topic.id, checkedAt: new Date().toISOString() };
    } catch {
      this.clearIndex();
      this.cache.clear();
      return emptyResult("unavailable");
    }
  }
}
