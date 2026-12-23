// Between .contextbase/config.json and the form in the settings. The form edits one profile, its
// topics' folders, tags and notes to read first, the excluded folders and whether agents may send
// proposals. Everything else in the file goes through unchanged, and src/ decides whether the result
// is valid.
import { configuredTools, DEFAULT_TOKENIZER, profileTools, parseConfig, type VaultConfig } from "../src/config.ts";
import { matchesPath, readingSchema, type Profile, type ReadingPolicy, type Topic } from "../src/reading-policy.ts";
import { isExcluded, MEMORY_FOLDER } from "../src/rules.ts";

export interface TopicForm { id: string; folders: string[]; tags: string[]; hubs: string[] }

export interface Form {
  topics: TopicForm[];
  exclude: string[];
  everywhere: boolean; // the profile may read the whole vault, as far as a topic matches
  propose: boolean;
}

export type Problem = "noTopic" | "topicName" | "sameName" | "emptyTopic" | "tag" | "noPlace" | "memory" | "other";
export type Hidden = "profile" | "topic" | "files" | "tagTrees" | "properties" | "exclude" | "deny" | "delivery" | "tools"
  | "saveDeny" | "memoryFolders" | "idProperty" | "tokenizer";

const READ = ["search", "fetch", "recent"];

// The one that is used when a client doesn't name any.
export function editedProfile(config: VaultConfig | undefined): Profile | undefined {
  const profiles = config?.reading?.profiles;
  return profiles?.find(p => p.id === "default") ?? profiles?.[0];
}

export function formOf(config?: VaultConfig): Form {
  const profile = editedProfile(config);
  return {
    topics: profile?.topics.map(id => {
      const topic = config!.reading!.topics.find(t => t.id === id)!;
      return { id, folders: [...topic.folders ?? []], tags: [...topic.tags ?? []], hubs: [...topic.hubs ?? []] };
    }) ?? [],
    exclude: [...config?.exclude ?? []],
    everywhere: profile?.allow.includes(".") ?? false,
    propose: profile ? profileTools(config!, profile).includes("propose") : true,
  };
}

// The config that the form stands for, exactly as loadConfig would return it once it is saved.
export function configOf(form: Form, base?: VaultConfig): { config: VaultConfig } | { problem: Problem; topic: string } {
  const before = editedProfile(base);
  const known = new Map(base?.reading?.topics.map(t => [t.id, t]));
  const problem = (kind: Problem, topic = "") => ({ problem: kind, topic });
  const topics = form.topics.map(topic => ({ ...topic, id: topic.id.trim() }));
  // Without this, a new topic could silently change one that only another profile has.
  if (before && topics.some(t => known.has(t.id) && !before.topics.includes(t.id))) return problem("sameName");
  const edited = new Map(topics.map(t => [t.id, edit(known.get(t.id), t)]));
  if (edited.size < topics.length) return problem(topics.some(t => !t.id) ? "topicName" : "sameName");
  if (form.propose && isExcluded(MEMORY_FOLDER, [...form.exclude, ...before?.deny ?? []])) return problem("memory");

  const allow = allowed(form, topics, base);
  // A note to read first is within reach by itself, which is no place to look for tags.
  const hubs = new Set(topics.flatMap(t => t.hubs));
  if (topics.some(t => t.tags.length) && !allow.some(path => path !== MEMORY_FOLDER && !hubs.has(path))) return problem("noPlace");
  const profile: Profile = { ...before ?? { id: "default" }, topics: topics.map(t => t.id), allow };
  const switched = !before || form.propose !== formOf(base).propose;
  // Fewer tools than the vault allows stay fewer: only the one that the form is about changes.
  if (switched && profile.tools) {
    const reads = profile.tools.filter(name => name !== "propose");
    if (form.propose) profile.tools = [...reads, "propose"];
    else if (reads.length) profile.tools = reads;
  }
  const elsewhere = (id: string) => !before?.topics.includes(id) ||
    base!.reading!.profiles.some(p => p !== before && p.topics.includes(id));
  const reading: ReadingPolicy = {
    ...base?.reading,
    topics: [
      ...(base?.reading?.topics ?? []).flatMap(t => edited.get(t.id) ?? (elsewhere(t.id) ? [t] : [])),
      ...[...edited].flatMap(([id, t]) => known.has(id) ? [] : [t]),
    ],
    profiles: before ? base!.reading!.profiles.map(p => p === before ? profile : p) : [profile],
  };
  const parsed = readingSchema.safeParse(reading);
  if (!parsed.success) {
    const [field, index, part] = parsed.error.issues[0]!.path;
    const topic = field === "topics" ? reading.topics[Number(index)]?.id ?? "" : "";
    if (!topics.length) return problem("noTopic");
    if (field !== "topics") return problem("other");
    return problem(part === "tags" ? "tag" : part === "id" ? "topicName" : part === undefined ? "emptyTopic" : "other", topic);
  }

  let tools = base?.tools;
  if (switched) {
    const reads = (tools ?? READ).filter(name => READ.includes(name));
    tools = [...(reads.length ? reads : READ), ...(form.propose ? ["propose"] : [])];
  }
  try {
    return { config: parseConfig({ ...base, exclude: form.exclude, ...(tools ? { tools } : {}), reading }) };
  } catch {
    return problem("other");
  }
}

// Only the fields that the form changed are touched, so that an unchanged form gives the same file.
function edit(topic: Topic | undefined, form: TopicForm): Topic {
  const result: Topic = { ...topic, id: form.id };
  for (const key of ["folders", "tags", "hubs"] as const) {
    if (JSON.stringify(form[key]) === JSON.stringify(topic?.[key] ?? [])) continue;
    if (form[key].length) result[key] = form[key];
    else delete result[key];
  }
  return result;
}

// What the profile may read at most. It follows the folders and notes that were added or removed in
// the form, and never gets wider for any other reason: not for the links of a note either.
function allowed(form: Form, topics: TopicForm[], base: VaultConfig | undefined): string[] {
  const old = editedProfile(base)?.allow ?? [];
  if (form.everywhere) return old.includes(".") ? old : ["."];
  const chosen = (list: TopicForm[]) => list.flatMap(t => [...t.folders, ...t.hubs]);
  const kept = topics.flatMap(({ id }) => base?.reading?.topics.find(t => t.id === id)?.files ?? []);
  const needed = [...chosen(topics), ...kept, ...(form.propose ? [MEMORY_FOLDER] : [])];
  const was = new Set(base ? chosen(formOf(base).topics) : []);
  const allow = old.filter(path => path !== "." && (needed.includes(path) || !was.has(path)));
  for (const path of needed) {
    // Something that was out of reach before stays so, unless the form has just added it.
    const wanted = matchesPath(path, old) || !(was.has(path) || kept.includes(path));
    if (wanted && !matchesPath(path, allow)) allow.push(path);
  }
  return allow;
}

// What the file says and the form does not show.
export function hiddenRules(config: VaultConfig): Array<{ kind: Hidden; topic?: string; value: string }> {
  const mine = editedProfile(config);
  if (!config.reading || !mine) return [];
  const { topics, profiles, memoryFolders, idProperty } = config.reading;
  const found: Array<{ kind: Hidden; topic?: string; value: string }> = [];
  const add = (kind: Hidden, value: string | string[] | undefined, topic?: string) => {
    if (value?.length) found.push({ kind, value: typeof value === "string" ? value : value.join(", "), ...(topic ? { topic } : {}) });
  };
  for (const t of topics) {
    if (!mine.topics.includes(t.id)) add("topic", t.id);
    else {
      for (const kind of ["files", "tagTrees", "exclude"] as const) add(kind, t[kind], t.id);
      add("properties", Object.entries(t.properties ?? {}).map(([key, value]) => `${key}: ${value}`), t.id);
    }
  }
  add("deny", mine.deny);
  add("delivery", mine.delivery);
  add("tools", mine.tools);
  for (const p of profiles) if (p !== mine) add("profile", `${p.id} (${p.topics.join(", ")})`);
  add("saveDeny", config.saveDeny);
  add("memoryFolders", memoryFolders);
  add("idProperty", idProperty);
  if (config.tokenizer !== DEFAULT_TOKENIZER) add("tokenizer", config.tokenizer);
  return found;
}

export function tagList(text: string): string[] {
  return [...new Set(text.split(/[\s,，、]+/).map(tag => tag.replace(/^#/, "")).filter(Boolean))];
}
