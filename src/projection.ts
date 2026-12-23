// Only granted files enter a snapshot. Only selected, current evidence enters the search index.
// Pure rules, shared with a future plugin: the host reads files, hashes and tells the time.
import { expired, firstIdOf, passageHolds, type ActiveRecord, type Citation, type Head } from "./decision.ts";
import { parseNote, linkTarget } from "./markdown.ts";
import { noteSignals, type NoteSignals } from "./note-signals.ts";
import { matchesPath, matchesTopic, type Profile, type ReadingPolicy, type Topic } from "./reading-policy.ts";
import { isExcluded, MEMORY_FOLDER, sourceKey, type Hash } from "./rules.ts";

export interface Note {
  path: string;
  sourceId: string;
  revision: string;
  mtime: number;
  signals: NoteSignals;
  lines: string[];
  bodyStart: number;
  memory: boolean;
  validIdentity: boolean;
}

export interface VisibleNote extends Note {
  originalLines: string[];
  links: string[];
  sources: Note[];
  record?: ActiveRecord;
  entry?: true; // a hub of the topic
  rank?: number; // its place in the order in which the hubs and their links are to be read
}

// Properties that mark a note as something an agent recorded, wherever the user keeps it.
const RECORDED = ["source_refs", "decision_id"];

export function inspectNote(hash: Hash, vaultId: string, path: string, text: string, mtime: number,
  policy?: ReadingPolicy): Note {
  const idProperty = policy?.idProperty ?? "contextbase_id";
  const signals = noteSignals(text, idProperty);
  const { lines, bodyStart } = parseNote(text);
  const memory = path.startsWith(MEMORY_FOLDER + "/") || matchesPath(path, policy?.memoryFolders) ||
    RECORDED.some(key => Object.hasOwn(signals.properties, key));
  return {
    path, sourceId: sourceKey(hash, vaultId, path, signals.id), revision: hash(text), mtime,
    signals, lines, bodyStart, memory, validIdentity: !Object.hasOwn(signals.properties, idProperty) || !!signals.id,
  };
}

function baseName(path: string): string {
  return path.split("/").at(-1)!;
}

// Undefined when the link would climb out of the vault.
function resolvePath(from: string[], link: string): string | undefined {
  const parts = [...from];
  for (const part of link.split("/")) {
    if (part === "..") {
      if (!parts.length) return;
      parts.pop();
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

function uniqueIndex(notes: Note[], key: (note: Note) => string) {
  const map = new Map<string, Note | null>();
  for (const note of notes) {
    const k = key(note);
    map.set(k, map.has(k) ? null : note);
  }
  return map;
}

// Resolve using the entire admitted namespace, so a duplicate isn't silently resolved
// merely because the other candidate is absent from a particular topic.
export function catalog(notes: Note[]) {
  const paths = uniqueIndex(notes, n => n.path.normalize("NFC"));
  const names = uniqueIndex(notes, n => baseName(n.path).normalize("NFC"));
  const ids = uniqueIndex(notes, n => n.sourceId);
  const valid = (note: Note) => !!ids.get(note.sourceId) && !!paths.get(note.path.normalize("NFC")) &&
    note.validIdentity;
  function resolve(from: Note, target: string): Note | undefined {
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target) || /[\\\u0000-\u001f]/.test(target)) return;
    const link = target.normalize("NFC").replace(/\.md$/i, "") + ".md";
    if (!link.includes("/")) return names.get(link) ?? undefined;
    const relative = link.startsWith("./") || link.startsWith("../");
    const path = resolvePath(relative ? from.path.split("/").slice(0, -1) : [], link);
    return path === undefined ? undefined : paths.get(path) ?? undefined;
  }
  return { paths, ids, valid, resolve, notes };
}

// Never return raw frontmatter, attachment names or arbitrary link labels. Rebuild
// navigable links from admitted targets. Keep line numbers relative to the original.
function safeLine(line: string): string {
  if (/^\s*\[[^\]]+\]:/.test(line)) return "[link]";
  return line.replace(/!?\[\[.*?\]\]/g, "[link]")
    .replace(/!?\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, "[link]")
    .replace(/!?\[[^\]]*\]\[[^\]]*\]/g, "[link]");
}

export function safeText(text: string): string {
  return text.split("\n").map(safeLine).join("\n");
}

export interface Governance {
  heads: ReadonlyMap<string, Head>;
  now: number;
  hash: Hash;
}

// Why a recorded decision is held back. "source" means a cited note is gone or out of reach, which
// must not be reported to an agent: it would reveal that a hidden note exists.
export type Doubt = "source" | "changed" | "expired" | "missing" | "conflict" | "unrecorded";

export interface Selection {
  notes: Map<Note, ActiveRecord | undefined>;
  doubts: Array<{ decisionId: string; reason: Doubt }>;
  hubs: Set<Note>;
  chain: Note[]; // each hub, and after it the notes it links to, in the order of the links
}

export type Catalog = ReturnType<typeof catalog>;

export function select(index: Catalog, topic: Topic, { heads, now, hash }: Governance): Selection {
  const notes: Selection["notes"] = new Map();
  const doubts: Selection["doubts"] = [];
  const eligible = (n: Note) => index.valid(n) && !isExcluded(n.path, topic.exclude ?? []);
  const ordinary = (n: Note) => !n.memory && eligible(n);
  for (const n of index.notes) {
    if (ordinary(n) && matchesTopic(topic, n.path, n.signals)) notes.set(n, undefined);
  }
  // Single hop from explicitly configured hubs. A linked note cannot widen the grant.
  const hubs = new Set<Note>();
  const chain = new Set<Note>();
  for (const hub of topic.hubs ?? []) {
    const root = index.paths.get(hub.normalize("NFC"));
    if (!root || !ordinary(root)) continue;
    notes.set(root, undefined);
    hubs.add(root);
    chain.add(root);
    for (const target of root.signals.links) {
      const linked = index.resolve(root, target);
      if (!linked || !ordinary(linked)) continue;
      notes.set(linked, undefined);
      chain.add(linked);
    }
  }
  const sources = new Set(notes.keys());

  // Approval comes from the host's records. A note's own words can only cast doubt on it.
  const copies = new Map<string, Note[]>();
  for (const n of index.notes) {
    const id = n.memory ? n.signals.properties.decision_id?.[0] : undefined;
    if (id) copies.set(id, [...copies.get(id) ?? [], n]);
  }
  for (const [decisionId, head] of heads) {
    // Approved wording may draw on anything in its topic, so it does not follow a source elsewhere.
    if (head.state !== "active" || head.record.topic !== topic.id) continue;
    const { record } = head;
    const doubt = (reason: Doubt) => doubts.push({ decisionId, reason });
    const cited = record.sources.map(c => index.ids.get(c.sourceId));
    if (cited.some(n => !n || !sources.has(n))) { doubt("source"); continue; }
    const found = copies.get(decisionId) ?? [];
    // A note newer than the newest record means that records were lost, not that the older one is back.
    if (found.some(n => Number(n.signals.properties.decision_revision?.[0]) > record.revision)) { doubt("conflict"); continue; }
    if (expired(record.expires, now)) { doubt("expired"); continue; }
    if (record.sources.some((c, i) => cited[i]!.revision !== c.revision && !passageHolds(hash, cited[i]!.lines, c))) {
      doubt("changed");
      continue;
    }
    const approved = found.filter(n => n.revision === record.note && eligible(n));
    if (approved.length === 1) notes.set(approved[0]!, record);
    else doubt(approved.length ? "conflict" : "missing");
  }
  for (const [decisionId, found] of copies) {
    const head = heads.get(decisionId);
    if (head && head.state !== "conflict") continue;
    const here = found.some(n => n.signals.properties.topic?.[0] === topic.id && n.signals.properties.about?.length &&
      n.signals.properties.about.every(link => sources.has(index.resolve(n, linkTarget(link))!)));
    if (here) doubts.push({ decisionId, reason: head ? "conflict" : "unrecorded" });
  }
  return { notes, doubts, hubs, chain: [...chain] };
}

// What keeps something out of agent memory for a profile: a word the vault bars, or a memory folder
// it can't read. `folder` is where a memory written now would go. Sending, approving and showing
// all use this rule.
export function keptOut({ config, profile, topic }: { config: { saveDeny: string[] }; profile: Profile; topic: Topic },
  folder: string, texts: string[]): "word" | "folder" | undefined {
  if (config.saveDeny.some(word => texts.some(text => text.includes(word)))) return "word";
  if (isExcluded(folder, topic.exclude ?? []) || !matchesPath(folder, profile.allow)) return "folder";
}

// What an agent says it did, on its own word. The host keeps it, checks that the file is intact and
// drops it when it runs out.
export interface Report {
  operation: string;
  topic: string;
  profile: string;
  summary: string;
  body: string;
  sources: Citation[];
}

// The notes a report cites, if it may be shown to this profile in this topic now. A report that
// fails any check is left out without a word, because the reason could reveal a hidden note.
export function backing(report: Report, index: Catalog, { notes }: Selection, { heads, hash }: Governance,
  rules: Parameters<typeof keptOut>[0], folder: string): Note[] | undefined {
  // Nobody has compared the text with what other profiles may read, so only its own sees it.
  if (report.topic !== rules.topic.id || report.profile !== rules.profile.id) return;
  // The user has decided about it, even if its file is still there.
  if (heads.has(firstIdOf(report.operation))) return;
  const cited: Note[] = [];
  for (const source of report.sources) {
    const note = index.ids.get(source.sourceId);
    // The file's own `revision` proves nothing here, so look for the passage even if it matches.
    if (!note || note.memory || !notes.has(note) || !passageHolds(hash, note.lines, source)) return;
    cited.push(note);
  }
  if (keptOut(rules, folder, [report.topic, report.summary, report.body, ...cited.map(n => n.path)])) return;
  return cited;
}

export function present(index: Catalog, { notes, hubs, chain }: Selection): VisibleNote[] {
  const ranks = new Map(chain.map((note, i) => [note, i]));
  return [...notes].map(([n, record]) => {
    const links = new Set<string>();
    for (const target of n.signals.links) {
      const linked = index.resolve(n, target);
      if (linked && notes.has(linked)) links.add(linked.path);
    }
    const lines = n.lines.map((line, i) => i < n.bodyStart ? "" : safeLine(line));
    return {
      ...n, originalLines: n.lines, lines,
      links: [...links], // in the order of the note, which may be the order to read them in
      sources: record?.sources.map(c => index.ids.get(c.sourceId)!) ?? [], ...(record ? { record } : {}),
      ...(hubs.has(n) ? { entry: true as const } : {}), ...(ranks.has(n) ? { rank: ranks.get(n)! } : {}),
    };
  });
}
