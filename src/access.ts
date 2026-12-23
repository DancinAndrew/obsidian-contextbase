// Who may see what, and whether a change of the rules needs a person (docs/responsibilities.md, R2).
//
// Tightening the rules applies directly. The first confirmation, and anything that is not
// certainly tighter, has to be confirmed by a person: in a terminal, or in the plugin.
import { existsSync, readFileSync } from "node:fs";
import {
  configuredTools, confirmAccess, confirmedConfig, loadConfig, localFile, parseConfig, profileTools, requirePersistentTools, severalRoles,
  saveConfig, TOOLS, type VaultConfig,
} from "./config.ts";
import { olderMemories, type OlderMemory } from "./older.ts";
import { matchesPath, under, type Profile, type ReadingPolicy, type Topic } from "./reading-policy.ts";
import { isExcluded, MEMORY_FOLDER } from "./rules.ts";
import { scanGrant } from "./scope.ts";
import { digest } from "./source.ts";
import { scanVault } from "./vault.ts";

export type AccessChange = "first" | "same" | "tighter" | "wider";

export interface AccessPreview {
  change: AccessChange;
  reasons: string[]; // what became wider, in plain English, one per finding. Empty unless "wider"
  mode: "scoped" | "compatible"; // with or without a reading policy
  tools: string[];
  exclude: string[];
  profiles: Array<{ id: string; topics: string[]; tools: string[]; files: string[] }>; // scoped: what each may do and read now
  files: string[]; // compatible: every visible note
  older: OlderMemory[]; // scoped: what agents saved without approval, which no agent gets any more
  onDisk: string; // identifies the config file as it was when this preview was made
}

const quote = (text: string) => JSON.stringify(text);
const same = (a: string, b: string) => a.normalize("NFC") === b.normalize("NFC");
const tagKey = (tag: string) => tag.normalize("NFC").toLowerCase().replace(/^#/, "");
// The folders that `before` keeps out and `after` lets in. A parent folder covers its children.
const released = (before: string[], after: string[]) => before.filter(folder => !isExcluded(folder, after));
const outside = (paths: string[], roots: string[]) => paths.filter(path => !matchesPath(path, roots));
const keptFrom = (config: VaultConfig, profile: Profile) => [...config.exclude, ...(profile.deny ?? [])];
const place = (path: string) => path === "." ? "every folder" : quote(path);

// Pure: compares the rules confirmed last with the ones proposed now.
export function compareRules(confirmed: VaultConfig | undefined, next: VaultConfig): { change: AccessChange; reasons: string[] } {
  if (!confirmed) return { change: "first", reasons: [] };
  const reasons = widened(confirmed, next);
  return { change: reasons.length ? "wider" : widened(next, confirmed).length ? "tighter" : "same", reasons };
}

// Everything that `b` allows and `a` did not, as far as the rules alone can tell. Each rule is
// compared on its own, even one without effect right now. Otherwise it could be dropped unnoticed
// first and be missing later. The tokenizer decides how words match, not what may be read.
function widened(a: VaultConfig, b: VaultConfig): string[] {
  if (a.reading && !b.reading) return ["Every agent may read all notes outside the exclusions, without topics or profiles"];
  if (!a.reading && b.reading) return ["Access by topic and profile replaces the old rules, and the two can't be compared"];
  const had = configuredTools(a);
  return [
    ...released(a.exclude, b.exclude).map(folder => `${quote(folder)} is no longer excluded`),
    ...a.saveDeny.filter(word => !b.saveDeny.some(part => word.includes(part))).map(word => `Agents may record what mentions ${quote(word)}`),
    ...configuredTools(b).filter(tool => !had.includes(tool)).map(tool => `Agents may use the tool ${quote(tool)}`),
    ...(a.reading && b.reading ? widenedPolicy(a, a.reading, b, b.reading) : []),
  ];
}

function widenedPolicy(a: VaultConfig, from: ReadingPolicy, b: VaultConfig, to: ReadingPolicy): string[] {
  const reasons: string[] = [];
  const [oldId, newId] = [from, to].map(policy => policy.idProperty ?? "contextbase_id");
  // Notes with a missing or shared id are withheld, so another property can bring notes back.
  if (oldId !== newId) reasons.push(`Notes are identified by ${quote(newId!)} instead of ${quote(oldId!)}`);
  for (const folder of outside(from.memoryFolders ?? [], [MEMORY_FOLDER, ...(to.memoryFolders ?? [])]))
    reasons.push(`What agents recorded in ${quote(folder)} counts as ordinary notes`);
  for (const topic of to.topics) {
    const old = from.topics.find(t => t.id === topic.id);
    const wider = old ? widenedTopic(old, topic, b) : ["is new"];
    reasons.push(...wider.map(what => `Topic ${quote(topic.id)} ${what}`));
  }
  for (const profile of to.profiles) {
    const old = from.profiles.find(p => p.id === profile.id);
    const wider = old ? widenedProfile(a, old, b, profile, to.topics) : ["is new"];
    const who = old && !severalRoles(a) && !severalRoles(b) ? "Agents" : `Profile ${quote(profile.id)}`;
    reasons.push(...wider.map(what => `${who} ${what}`));
  }
  return reasons;
}

// A note belongs to a topic when any one selector picks it, so each new selector has to be covered
// by an old one. Only the properties are a single selector: more of them pick fewer notes.
function widenedTopic(a: Topic, b: Topic, config: VaultConfig): string[] {
  const folders = a.folders ?? [];
  const trees = (a.tagTrees ?? []).map(tagKey);
  const tags = (a.tags ?? []).map(tagKey);
  const inTree = (tag: string) => trees.some(tree => under(tagKey(tag), tree));
  const wanted = Object.entries(b.properties ?? {});
  const before = Object.entries(a.properties ?? {});
  const covered = before.length > 0 && before.every(([key, value]) => wanted.some(([k, v]) => k === key && v === value));
  return [
    ...outside(b.folders ?? [], folders).map(folder => `also picks notes in ${quote(folder)}`),
    ...outside(b.files ?? [], folders).filter(file => ![...(a.files ?? []), ...(a.hubs ?? [])].some(f => same(f, file)))
      .map(file => `also picks ${quote(file)}`),
    ...(b.tags ?? []).filter(tag => !tags.includes(tagKey(tag)) && !inTree(tag)).map(tag => `also picks notes with the tag ${quote(tag)}`),
    ...(b.tagTrees ?? []).filter(tag => !inTree(tag)).map(tag => `also picks notes with the tag ${quote(tag)} or a tag below it`),
    ...(wanted.length && !covered ? [`also picks notes with ${wanted.map(([key, value]) => quote(`${key}: ${value}`)).join(" and ")}`] : []),
    ...(b.hubs ?? []).filter(hub => !a.hubs?.some(h => same(h, hub))).map(hub => `also picks ${quote(hub)} and the notes it links to`),
    ...released(a.exclude ?? [], [...config.exclude, ...(b.exclude ?? [])]).map(folder => `no longer leaves out ${quote(folder)}`),
  ];
}

function widenedProfile(a: VaultConfig, old: Profile, b: VaultConfig, profile: Profile, topics: Topic[]): string[] {
  const reasons = [
    ...outside(profile.allow, old.allow).map(path => `may also read ${place(path)}`),
    ...released(old.deny ?? [], keptFrom(b, profile)).map(path => `may also read ${place(path)}`),
    ...profile.topics.filter(id => !old.topics.includes(id)).map(id => `may also read the topic ${quote(id)}`),
    ...TOOLS.filter(tool => tool !== "save" && old.tools && !old.tools.some(t => t === tool) && (!profile.tools || profile.tools.some(t => t === tool)))
      .map(tool => `may use the tool ${quote(tool)}`),
  ];
  if (old.delivery === "references" && profile.delivery !== "references")
    reasons.push("may also read the text of notes, not only references to them");
  // Taking notes out of reach can bring others in. Notes that share a file name, an id or a
  // decision are all held back, until only one of them is left in reach.
  // For an id or a decision that is still tighter: the rules confirmed before had already picked
  // the note that comes back, and deleting its double would do the same. A hub is different. Its
  // [[link]] to the shared name now leads to a note that nothing else may pick, and that its
  // author perhaps never meant. The rules alone can't rule that out, so a person has to look.
  const fewer = released(keptFrom(b, profile), keptFrom(a, old)).length || outside(old.allow, profile.allow).length;
  if (fewer) for (const id of profile.topics) {
    if (topics.find(topic => topic.id === id)?.hubs?.length)
      reasons.push(`may reach fewer notes, so an ambiguous link in a hub of ${quote(id)} could now lead to another note`);
  }
  return reasons;
}

function configKey(vault: string): string {
  const file = localFile(vault, "config.json");
  return existsSync(file) ? digest(readFileSync(file, "utf8")) : "none";
}

// `config` defaults to the file on disk. Pass another one to preview rules that are not saved yet.
export function previewAccess(vault: string, config?: VaultConfig): AccessPreview {
  const onDisk = configKey(vault); // before the rules, so that an edit in between is noticed later
  const rules = config ? parseConfig(config) : loadConfig(vault);
  const { reading, exclude } = rules;
  return {
    ...compareRules(confirmedConfig(vault), rules),
    mode: reading ? "scoped" : "compatible",
    tools: configuredTools(rules),
    exclude,
    profiles: (reading?.profiles ?? []).map(profile => (
      { id: profile.id, topics: profile.topics, tools: profileTools(rules, profile), files: scanGrant(vault, rules, profile).map(file => file.path) })),
    files: reading ? [] : scanVault(vault, exclude).map(file => file.path),
    older: olderMemories(vault, rules),
    onDisk,
  };
}

// For the user's own interface, after it has shown previewAccess(vault, config). Saves the rules
// and confirms them. Throws when the file on disk changed since that preview.
export function applyAccess(vault: string, config: VaultConfig, onDisk: string): void {
  const rules = parseConfig(config);
  requirePersistentTools(rules);
  if (configKey(vault) !== onDisk) throw new Error("The access rules changed after they were shown. Nothing was confirmed. Review them again.");
  // If it stops after this line the new rules are saved but not confirmed, and nothing is served.
  if (!isSaved(vault, rules)) saveConfig(vault, rules);
  confirmAccess(vault, rules);
}

// The user's own layout of the file is kept when it already says the same.
function isSaved(vault: string, rules: VaultConfig): boolean {
  try {
    return JSON.stringify(loadConfig(vault)) === JSON.stringify(rules);
  } catch {
    return false;
  }
}
