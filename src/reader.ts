import { DatabaseSync } from "node:sqlite";
import { approvedConfig, type VaultConfig } from "./config.ts";
import { firstIdOf } from "./decision.ts";
import { chunkLines } from "./markdown.ts";
import { loadHead, loadHeads } from "./ledger.ts";
import {
  backing, present, safeText, select, type Catalog, type Governance, type Note, type Selection, type VisibleNote,
} from "./projection.ts";
import { memoryFolder, progress, readProposal, type Progress } from "./proposals.ts";
import { matchesPath, topicNamed, type Profile, type Topic } from "./reading-policy.ts";
import { TopicScope } from "./scope.ts";
import { digest, readSource } from "./source.ts";
import { indexText, matchQuery, tokenize, type TokenizerName } from "./text.ts";
import { isExcluded, locationOf } from "./vault.ts";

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
  whole?: true; // for the host only: `recent` gives all of a decision, not just its first passage, and the hubs first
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
  const { record } = note;
  return {
    ...citation(note), kind: record ? "memory" : "note", type: record?.type,
    ...(note.entry ? { entry: note.entry } : {}),
    ...(record ? {
      summary: safeText(note.signals.properties.summary?.[0] ?? ""),
      decisionId: record.decisionId, decisionRevision: record.revision, approvedAt: record.at,
    } : {}),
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
  needsReview?: number; // decisions in this topic that can't be confirmed right now. Never their wording.
  items: ReturnType<typeof evidence>[];
  unconfirmed?: Unconfirmed[]; // what agents say they did. Never mixed with `items`
}

export interface Unconfirmed {
  operation: string;
  summary: string;
  text: string;
  proposedBy: string;
  recordedAt: string;
  expiresAt: string;
  sources: Array<{ path: string; sourceId: string; revision: string }>;
  truncated?: boolean;
}

// All unconfirmed texts of one answer together, which is as much as one passage may have.
const UNCONFIRMED = { entries: 5, text: 6000 } as const;

export function emptyResult(status: Status): ReadResult {
  return { status, checkedAt: new Date().toISOString(), items: [] };
}

export interface TopicSummary { id: string; decisions: number; reports: number; last?: string }

// What a new session starts with. Which topics there are only matters when it isn't clear which one.
export function briefOnce(vault: string, req: Omit<ReadRequest, "tool">): { result: ReadResult; topics: TopicSummary[] } {
  let reader: TopicReader | undefined;
  try {
    reader = new TopicReader(vault);
    const result = reader.read({ ...req, tool: "recent", limit: 50, whole: true });
    return { result, topics: result.status === "select" ? reader.topics() : [] };
  } catch {
    return { result: emptyResult("unavailable"), topics: [] };
  } finally {
    reader?.close();
  }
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

// Decisions first, the newest approval leading: a sync or a clone may give every file the same time.
// Then what the topic's hubs say to read, in their order, and then what changed last.
function byRecency({ note: a }: Passage, { note: b }: Passage): number {
  const place = (note: VisibleNote) => note.rank ?? Number.MAX_SAFE_INTEGER;
  const time = (note: VisibleNote) => note.record ? Date.parse(note.record.at) : note.mtime;
  return Number(!!b.record) - Number(!!a.record) || place(a) - place(b) || time(b) - time(a) || (a.path < b.path ? -1 : 1);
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
    const matches = (p: Passage) => !req.kind || req.kind === "all" || req.kind === (p.note.record ? "memory" : "note");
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
      const found = [...this.first.values()].filter(matches).sort(byRecency);
      // However many decisions there are, a briefing says where to start.
      if (req.whole) found.sort((a, b) => Number(!!b.note.entry) - Number(!!a.note.entry));
      result.items = found.slice(0, limit).map(p =>
        evidence(req.whole && p.note.record ? { note: p.note, first: p.note.bodyStart + 1, last: p.note.lines.length } : p));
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

export class TopicReader extends TopicScope {
  private index?: PassageIndex;
  private indexKey?: string;

  private clearIndex() {
    this.index?.db.close();
    this.index = undefined;
    this.indexKey = undefined;
  }

  protected override notesChanged() {
    this.clearIndex();
  }

  override close() {
    this.clearIndex();
    super.close();
  }

  indexBytes(): number {
    return this.index?.bytes() ?? 0;
  }

  private choose(req: ReadRequest, topics: Topic[], index: Catalog, pick: (topic: Topic) => Selection) {
    if (req.active !== undefined) {
      const active = index.paths.get(req.active.normalize("NFC"));
      if (!active) return;
      const hits = topics.filter(t => pick(t).notes.has(active));
      return hits.length === 1 ? hits[0] : undefined;
    }
    const location = locationOf(this.root, req.cwd);
    if (!location) return;
    const hits = topics.filter(t => matchesPath(location, t.folders) && !isExcluded(location, t.exclude ?? []));
    return hits.length === 1 ? hits[0] : undefined;
  }

  private reports(now: number): Progress[] {
    try {
      return progress(this.root, new Date(now));
    } catch {
      return []; // a damaged folder leaves only these out
    }
  }

  // Not in the index: these come and go without any note changing, and never compete with evidence.
  private unconfirmed(req: ReadRequest, rules: { config: VaultConfig; profile: Profile; topic: Topic }, index: Catalog,
    selection: Selection, governance: Governance): Unconfirmed[] {
    if (req.tool === "fetch" || req.kind === "note") return [];
    let ranked = this.reports(governance.now).filter(({ proposal: p }) => p.topic === rules.topic.id && p.profile === rules.profile.id)
      .map(report => ({ ...report, summary: safeText(report.proposal.summary), text: safeText(report.proposal.body), score: 0 }));
    if (req.tool === "search") {
      const terms = (text: string) => tokenize(text, rules.config.tokenizer);
      const wanted = [...new Set(terms(req.query ?? "").slice(0, 128))];
      for (const report of ranked) {
        const has = new Set(terms(report.summary + "\n" + report.text));
        report.score = wanted.filter(term => has.has(term)).length;
      }
      ranked = ranked.filter(report => report.score).sort((a, b) => b.score - a.score); // equal scores stay newest first
    }
    const chosen: ((typeof ranked)[number] & { cited: Note[] })[] = [];
    for (const report of ranked) {
      if (chosen.length >= Math.min(UNCONFIRMED.entries, req.limit ?? UNCONFIRMED.entries)) break;
      const cited = backing(report.proposal, index, selection, governance, rules, memoryFolder(new Date(governance.now)));
      if (cited) chosen.push({ ...report, cited });
    }
    // The words decide which reports are shown, but the time in what order: whoever goes on with some
    // work reports again, and then what the earlier report calls the next step is out of date.
    chosen.sort((a, b) => Date.parse(b.proposal.createdAt) - Date.parse(a.proposal.createdAt));
    const found: Unconfirmed[] = [];
    let room: number = UNCONFIRMED.text;
    for (const { proposal: p, expiresAt, summary, text, cited } of chosen) {
      found.push({
        operation: p.operation, summary, text: text.slice(0, room), proposedBy: p.proposedBy, recordedAt: p.createdAt, expiresAt,
        sources: [...new Set(cited)].map(citation), ...(text.length > room ? { truncated: true } : {}),
      });
      room -= Math.min(room, text.length);
    }
    return found;
  }

  // How much each topic holds for this profile, and since when. Nothing of what it says.
  topics(): TopicSummary[] {
    const views = this.views();
    const now = Date.now();
    const reports = this.reports(now);
    const topics = views.map(({ config, profile, topic, index, heads, selection }) => {
      const governance = { heads, now, hash: digest };
      const mine = reports.filter(r =>
        backing(r.proposal, index, selection, governance, { config, profile, topic }, memoryFolder(new Date(now))));
      const decided = [...selection.notes.values()].flatMap(record => record ? [record.at] : []);
      const last = [...decided, ...mine.map(r => r.proposal.createdAt)].sort((a, b) => Date.parse(b) - Date.parse(a))[0];
      return { id: topic.id, decisions: decided.length, reports: mine.length, ...(last ? { last } : {}) };
    });
    // As in read(): rules that changed meanwhile end this reader.
    if (this.version(approvedConfig(this.root)) !== this.policyVersion) {
      this.close();
      return [];
    }
    return topics;
  }

  read(req: ReadRequest): ReadResult {
    if (this.closed) return emptyResult("unavailable");
    try {
      const rules = this.rules();
      if (!rules) {
        this.close();
        return emptyResult("denied");
      }
      const { config, profile, topics, tools } = rules;
      if (!tools.includes(req.tool)) return emptyResult("denied");
      const meta = { vaultId: this.vaultId, policyVersion: this.policyVersion, delivery: profile.delivery ?? ("passages" as const) };
      const requested = req.topic ?? process.env.CONTEXTBASE_TOPIC;
      const named = requested === undefined ? undefined : topicNamed(profile.topics, requested);
      // Agents guess a topic from the folder's name. The answer is the same whether it exists or not.
      if (requested !== undefined && named === undefined) return { ...emptyResult("denied"), ...meta, topics: profile.topics };
      if (requested === undefined && req.active === undefined) {
        const location = locationOf(this.root, req.cwd);
        if (!location || !matchesPath(location, profile.allow))
          return { ...emptyResult("select"), ...meta, topics: profile.topics };
      }
      const index = this.snapshot(config, profile);
      const governance = { heads: loadHeads(this.root, this.vaultId), now: Date.now(), hash: digest };
      const pick = (t: Topic) => select(index, t, governance);
      const topic = named === undefined ? this.choose(req, topics, index, pick) : topics.find(t => t.id === named);
      if (!topic) return { ...emptyResult("select"), ...meta, topics: profile.topics };
      const selection = pick(topic);
      // Approvals, withdrawals and expiry change the selection without changing any note.
      const records = [...selection.notes.values()].flatMap(r => r ? [r.decisionId, r.revision] : []);
      const key = JSON.stringify([topic.id, records]);
      if (!this.index || this.indexKey !== key) {
        this.clearIndex();
        this.index = new PassageIndex(present(index, selection), config.tokenizer);
        this.indexKey = key;
      }
      const result = this.index.query(req);
      const unconfirmed = result.status === "denied" ? [] : this.unconfirmed(req, { config, profile, topic }, index, selection, governance);
      if (unconfirmed.length) result.unconfirmed = unconfirmed;
      const needsReview = selection.doubts.filter(d => d.reason !== "source").length;
      if (needsReview) result.needsReview = needsReview;
      if (profile.delivery === "references") {
        for (const item of result.items) {
          item.text = "";
          delete item.summary;
          item.links = [];
          item.redacted = true;
        }
        for (const report of unconfirmed) report.summary = report.text = "";
      }
      // Check returned sources, selection evidence and hub membership again after ranking.
      const verify = new Set<string>(topic.hubs ?? []);
      if (req.active) verify.add(req.active);
      for (const item of result.items) {
        verify.add(item.path);
        for (const ref of item.sources) verify.add(ref.path);
        for (const link of item.links) verify.add(link);
      }
      for (const report of unconfirmed) for (const ref of report.sources) verify.add(ref.path);
      for (const path of verify) {
        const source = index.paths.get(path.normalize("NFC"));
        if (source && source.revision !== digest(readSource(this.root, source.path))) {
          this.clearIndex();
          return { ...emptyResult("stale"), ...meta, topic: topic.id };
        }
      }
      for (const item of result.items) {
        if (item.decisionId === undefined) continue;
        const head = loadHead(this.root, this.vaultId, item.decisionId);
        if (head?.state !== "active" || head.record.revision !== item.decisionRevision)
          return { ...emptyResult("stale"), ...meta, topic: topic.id };
      }
      // Rejected, approved or replaced since it was listed.
      for (const { operation } of unconfirmed) {
        if (!readProposal(this.root, operation) || loadHead(this.root, this.vaultId, firstIdOf(operation)))
          return { ...emptyResult("stale"), ...meta, topic: topic.id };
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
