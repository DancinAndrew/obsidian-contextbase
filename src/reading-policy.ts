// Plain configuration and topic selection. A topic can only narrow a host grant.
import { z } from "zod";
import type { NoteSignals } from "./note-signals.ts";

const name = z.string().trim().min(1).max(128).regex(/^[^\p{C}]+$/u);
const path = z.string().min(1).refine(p => !/[\\:\p{C}]/u.test(p) &&
  p.split("/").every(s => s && !s.startsWith(".") && s.toLowerCase() !== "node_modules"));
const entry = path.refine(p => /\.md$/i.test(p));
const paths = z.array(path);
const tag = name.regex(/^#?[\p{L}\p{M}\p{N}_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)*$/u);
const topic = z.strictObject({
  id: name,
  folders: paths.optional(),
  files: z.array(entry).optional(),
  tags: z.array(tag).optional(),
  tagTrees: z.array(tag).optional(),
  properties: z.record(name, name).optional(),
  hubs: z.array(entry).optional(),
  exclude: paths.optional(),
}).refine(t => Boolean(t.folders?.length || t.files?.length || t.tags?.length ||
    t.hubs?.length || t.tagTrees?.length || Object.keys(t.properties ?? {}).length));
const profile = z.strictObject({
  id: name, topics: z.array(name).min(1), allow: z.array(z.union([z.literal("."), path])).min(1),
  deny: paths.optional(),
  tools: z.array(z.enum(["search", "fetch", "recent", "propose"])).min(1).optional(), // fewer than the vault's, never more
  delivery: z.enum(["passages", "references"]).optional(),
});

export const readingSchema = z.strictObject({
  topics: z.array(topic).min(1), profiles: z.array(profile).min(1),
  memoryFolders: paths.optional(),
  idProperty: name.refine(key => !key.includes(":")).optional(),
}).refine(r => {
  const ids = new Set(r.topics.map(t => t.id));
  return ids.size === r.topics.length && new Set(r.profiles.map(p => p.id)).size === r.profiles.length
    && r.profiles.every(p => p.topics.every(id => ids.has(id)));
});
export type ReadingPolicy = z.infer<typeof readingSchema>;
export type Topic = ReadingPolicy["topics"][number];
export type Profile = ReadingPolicy["profiles"][number];

const folded = (s: string) => s.normalize("NFC").toLowerCase();

// Which of these topics an agent means. It often copies the name from a folder, so the case may differ,
// but a name that could be two of them is neither. Pass only the names that this agent may know.
export function topicNamed(names: string[], wanted: string): string | undefined {
  if (names.includes(wanted)) return wanted;
  const hits = new Set(names.filter(name => folded(name) === folded(wanted)));
  return hits.size === 1 ? [...hits][0] : undefined;
}

export function under(file: string, root: string): boolean {
  return root === "." || file === root || file.startsWith(root + "/");
}

export function matchesPath(file: string, roots: string[] = []): boolean {
  return roots.some(root => under(file.normalize("NFC"), root.normalize("NFC")));
}

export function matchesTopic(topic: Topic, file: string, signals: NoteSignals): boolean {
  const properties = Object.entries(topic.properties ?? {});
  return matchesPath(file, topic.folders)
    || !!topic.files?.some(p => p.normalize("NFC") === file.normalize("NFC"))
    || !!topic.tags?.some(t => signals.tags.some(tag => folded(tag) === folded(t.replace(/^#/, ""))))
    || !!topic.tagTrees?.some(t => signals.tags.some(tag => under(folded(tag), folded(t.replace(/^#/, "")))))
    || (properties.length > 0 && properties.every(([k, v]) => signals.properties[k]?.includes(v)));
}
