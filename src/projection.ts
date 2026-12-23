// Only granted files enter a snapshot. Only selected, current evidence enters the search index.
import { posix } from "node:path";
import { parseNote, linkTarget } from "./markdown.ts";
import { noteSignals, type NoteSignals } from "./note-signals.ts";
import { matchesPath, matchesTopic, type ReadingPolicy, type Topic } from "./reading-policy.ts";
import { digest, sourceKey } from "./source.ts";
import { MEMORY_FOLDER, MEMORY_TYPES } from "./store.ts";
import { isExcluded } from "./vault.ts";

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
}

export function inspectNote(vaultId: string, path: string, text: string, mtime: number, policy?: ReadingPolicy): Note {
  const idProperty = policy?.idProperty ?? "contextbase_id";
  const signals = noteSignals(text, idProperty);
  const { lines, bodyStart } = parseNote(text);
  const memory = path.startsWith(MEMORY_FOLDER + "/") || matchesPath(path, policy?.memoryFolders) ||
    Object.hasOwn(signals.properties, "source_refs");
  return {
    path, sourceId: sourceKey(vaultId, path, signals.id), revision: digest(text), mtime,
    signals, lines, bodyStart, memory, validIdentity: !Object.hasOwn(signals.properties, idProperty) || !!signals.id,
  };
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
  const names = uniqueIndex(notes, n => posix.basename(n.path).normalize("NFC"));
  const ids = uniqueIndex(notes, n => n.sourceId);
  const valid = (note: Note) => !!ids.get(note.sourceId) && !!paths.get(note.path.normalize("NFC")) &&
    note.validIdentity;
  function resolve(from: Note, target: string): Note | undefined {
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target) || /[\\\u0000-\u001f]/.test(target)) return;
    const link = target.normalize("NFC").replace(/\.md$/i, "") + ".md";
    if (!link.includes("/")) return names.get(link) ?? undefined;
    const path = link.startsWith("./") || link.startsWith("../")
      ? posix.join(posix.dirname(from.path), link)
      : posix.normalize(link.replace(/^\//, ""));
    return paths.get(path) ?? undefined;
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

export function project(index: ReturnType<typeof catalog>, topic: Topic): VisibleNote[] {
  const selected = new Set<Note>();
  const eligible = (n: Note) => index.valid(n) && !isExcluded(n.path, topic.exclude ?? []);
  const ordinary = (n: Note) => !n.memory && eligible(n);
  for (const n of index.notes) {
    if (ordinary(n) && matchesTopic(topic, n.path, n.signals)) selected.add(n);
  }
  // Single hop from explicitly configured hubs. A linked note cannot widen the grant.
  for (const hub of topic.hubs ?? []) {
    const root = index.paths.get(hub.normalize("NFC"));
    if (!root || !ordinary(root)) continue;
    selected.add(root);
    for (const target of root.signals.links) {
      const linked = index.resolve(root, target);
      if (linked && ordinary(linked)) selected.add(linked);
    }
  }

  const dependencies = new Map<Note, Note[]>();
  const replaced = new Set<Note>();
  const previous = new Map<Note, Note>();
  const competing = new Set<Note>();
  for (const n of index.notes) {
    if (!n.memory) continue;
    const p = n.signals.properties;
    const priorName = p.supersedes?.[0];
    if (priorName) {
      const prior = index.resolve(n, linkTarget(priorName));
      if (!prior?.memory) continue;
      if (replaced.has(prior)) competing.add(prior);
      replaced.add(prior);
      previous.set(n, prior);
    }
    if (!eligible(n) || !MEMORY_TYPES.some(t => t === p.type?.[0])) continue;
    if (p.cwd?.some(path => path !== "." && isExcluded(path, topic.exclude ?? []))) continue;
    // Untethered legacy summaries cannot establish freshness. Never guess from cwd,
    // topic tags or the current meaning of a short wiki link.
    const refs = p.source_refs ?? [];
    if (!refs.length || refs.length !== p.about?.length) continue;
    const sources: Note[] = [];
    for (const [i, ref] of refs.entries()) {
      const [id, revision] = ref.split("@");
      const source = id ? index.ids.get(id) : undefined;
      const target = index.resolve(n, linkTarget(p.about[i]!));
      if (!source || target !== source || !selected.has(source) ||
          source.revision !== revision || ref !== source.sourceId + "@" + revision) break;
      sources.push(source);
    }
    if (sources.length === refs.length) dependencies.set(n, sources);
  }

  // A fork, unresolved predecessor or cycle cannot produce a single current decision.
  for (const n of dependencies.keys()) {
    if (replaced.has(n)) continue;
    const visited = new Set<Note>();
    let prior = previous.get(n);
    while (prior && !visited.has(prior) && dependencies.has(prior) && !competing.has(prior)) {
      visited.add(prior);
      prior = previous.get(prior);
    }
    if (!prior) selected.add(n);
  }

  return [...selected].map(n => {
    const links = new Set<string>();
    for (const target of n.signals.links) {
      const linked = index.resolve(n, target);
      if (linked && selected.has(linked)) links.add(linked.path);
    }
    const lines = n.lines.map((line, i) => i < n.bodyStart ? "" : safeLine(line));
    return { ...n, originalLines: n.lines, lines, links: [...links].sort(), sources: dependencies.get(n) ?? [] };
  });
}
