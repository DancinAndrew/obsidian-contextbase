// R2: the first confirmation and every widening need a person. Tightening applies directly.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { applyAccess, compareRules, previewAccess } from "../src/access.ts";
import { approvedConfig, configuredTools, confirmAccess, confirmedConfig, loadConfig, parseConfig, saveConfig, type VaultConfig } from "../src/config.ts";
import type { ActiveRecord, Head } from "../src/decision.ts";
import { catalog, inspectNote, select, type Note } from "../src/projection.ts";
import { matchesPath } from "../src/reading-policy.ts";
import { readOnce } from "../src/reader.ts";
import { isExcluded, sourceKey } from "../src/rules.ts";
import { digest } from "../src/source.ts";
import { inTerminal, noTerminal } from "./terminal.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

// ---- comparing rules ---------------------------------------------------------------------------

type Raw = { exclude: string[]; saveDeny: string[]; tokenizer?: string; tools?: string[]; reading: { topics: any[]; profiles: any[]; [key: string]: any } };
const raw = (): Raw => ({
  exclude: ["Diary"], saveDeny: ["salary"], tools: ["search", "fetch"],
  reading: {
    topics: [
      { id: "work", folders: ["Work"], tags: ["project/alpha"], properties: { phase: "proof", edition: "2026" }, exclude: ["Work/Old"] },
      { id: "music", tagTrees: ["song"], files: ["Set.md"] },
      { id: "list", hubs: ["Hub.md"] },
    ],
    profiles: [
      { id: "default", topics: ["work", "music"], allow: ["."], deny: ["Private"] },
      { id: "guest", topics: ["music"], allow: ["Music", "Set.md"], delivery: "references" },
      { id: "hubs", topics: ["list"], allow: ["."] },
    ],
  },
});
function changed(edit: (config: Raw) => void): VaultConfig {
  const config = raw();
  edit(config);
  return parseConfig(config);
}
const [work, music] = [0, 1];
const [desk, guest, hubs] = [0, 1, 2];

test("each rule is tighter in one direction and wider, with a reason, in the other", () => {
  const base = changed(() => {});
  const rows: Array<[string, (config: Raw) => void, RegExp]> = [
    ["a denied word replaced by a part of it", c => { c.saveDeny = ["sal"]; }, /record what mentions "sal"/],
    ["one more denied word", c => { c.saveDeny.push("rent"); }, /record what mentions "rent"/],
    ["one tool less", c => { c.tools = ["fetch"]; }, /tool "search"/],
    ["one profile less", c => { c.reading.profiles.splice(guest, 1); }, /Profile "guest" is new/],
    ["a profile that may only read", c => { c.reading.profiles[desk].tools = ["search"]; }, /"default" may use the tool "fetch"/],
    ["one topic less for a profile", c => { c.reading.profiles[desk].topics = ["work"]; }, /"default" may also read the topic "music"/],
    ["a child instead of everything", c => { c.reading.profiles[desk].allow = ["Work"]; }, /"default" may also read every folder/],
    ["a child instead of a folder", c => { c.reading.profiles[guest].allow = ["Music/Live", "Set.md"]; }, /"guest" may also read "Music"/],
    ["one more denied folder", c => { c.reading.profiles[desk].deny.push("Drafts"); }, /"default" may also read "Drafts"/],
    ["a parent denied instead of a folder", c => { c.reading.profiles[guest].deny = ["Music"]; }, /"guest" may also read "Music"/],
    ["references only", c => { c.reading.profiles[desk].delivery = "references"; }, /"default" may also read the text of notes/],
    ["a child instead of a topic folder", c => { c.reading.topics[work].folders = ["Work/Now"]; }, /Topic "work" also picks notes in "Work"/],
    ["a file instead of its folder", c => { c.reading.topics[work].folders = []; c.reading.topics[work].files = ["Work/a.md"]; }, /notes in "Work"/],
    ["one property more to match", c => { c.reading.topics[work].properties.owner = "me"; }, /notes with "phase: proof" and "edition: 2026"/],
    ["one selector less", c => { delete c.reading.topics[work].properties; }, /notes with "phase: proof"/],
    ["a tag instead of its tree", c => { c.reading.topics[music].tagTrees = []; c.reading.topics[music].tags = ["Song/live"]; }, /tag "song" or a tag below it/],
    ["a tag without the ones below it", c => { c.reading.topics[music].tagTrees = []; c.reading.topics[music].tags = ["song"]; }, /tag "song" or a tag below it/],
    ["a branch instead of its tree", c => { c.reading.topics[music].tagTrees = ["#song/live"]; }, /tag "song" or a tag below it/],
    ["a topic exclusion for the parent", c => { c.reading.topics[work].exclude = ["Work"]; }, /"work" no longer leaves out "Work"/],
    ["one more memory folder", c => { c.reading.memoryFolders = ["Log"]; }, /recorded in "Log" counts as ordinary/],
    ["a hub read only as a file", c => { delete c.reading.topics[2].hubs; c.reading.topics[2].files = ["Hub.md"]; }, /"Hub.md" and the notes it links to/],
  ];
  for (const [name, edit, reason] of rows) {
    const tighter = changed(edit);
    assert.deepEqual(compareRules(base, tighter), { change: "tighter", reasons: [] }, name);
    const back = compareRules(tighter, base);
    assert.equal(back.change, "wider", name);
    assert.ok(back.reasons.some(text => reason.test(text)), `${name}: ${back.reasons}`);
  }
  // Without a hub, taking folders out of everyone's reach is tighter too. The next test has the hub.
  const flat = (exclude: string[]) => changed(c => { c.exclude = exclude; c.reading.profiles.splice(hubs, 1); });
  assert.equal(compareRules(flat(["Diary/2026"]), flat(["diary"])).change, "tighter");
  assert.equal(compareRules(flat(["Diary"]), flat(["Diary", "Work"])).change, "tighter");
  assert.deepEqual(compareRules(flat(["Diary"]), flat(["Diary/2026"])).reasons, ['"Diary" is no longer excluded']);
});

test("what cannot be compared counts as wider, and another spelling of the same rules as no change", () => {
  const base = changed(() => {});
  assert.deepEqual(compareRules(undefined, base), { change: "first", reasons: [] });
  const compatible = parseConfig({ ...raw(), reading: undefined });
  const swap = (a: VaultConfig, b: VaultConfig) => [compareRules(a, b).change, compareRules(b, a).change];
  assert.deepEqual(swap(base, compatible), ["wider", "wider"]);
  assert.deepEqual(swap(base, changed(c => { c.reading.idProperty = "uid"; })), ["wider", "wider"]);
  assert.deepEqual(swap(base, changed(c => { c.reading.topics[work].folders = ["work"]; })), ["wider", "wider"]); // paths are case-sensitive
  assert.equal(compareRules(base, changed(c => { c.reading.topics.push({ id: "new", files: ["Set.md"] }); })).change, "wider");
  // Dropping a rule while it has no effect would make a later step look harmless.
  assert.equal(compareRules(base, changed(c => { c.saveDeny = []; })).change, "wider");
  // A hub link to a name that two notes share leads nowhere, until one of them is out of reach.
  for (const edit of [
    (c: Raw) => { c.exclude.push("Work"); },
    (c: Raw) => { c.reading.profiles[hubs].deny = ["Work"]; },
    (c: Raw) => { c.reading.profiles[hubs].allow = ["Music", "Hub.md"]; },
  ]) assert.match(compareRules(base, changed(edit)).reasons.join(), /ambiguous link in a hub of "list"/);

  for (const edit of [
    (c: Raw) => { c.reading.topics.reverse(); c.reading.profiles.reverse(); c.tools!.reverse(); c.reading.profiles[2].topics.reverse(); },
    (c: Raw) => { c.reading.idProperty = "contextbase_id"; c.reading.profiles[desk].delivery = "passages"; c.tokenizer = "segmenter"; },
    (c: Raw) => { c.exclude = ["diary", "Diary/2026"]; c.reading.topics[music].tagTrees = ["#SONG", "song/live"]; },
    (c: Raw) => { c.reading.memoryFolders = ["Agent Memory/2026-12"]; },
  ]) assert.deepEqual(compareRules(base, changed(edit)), { change: "same", reasons: [] });
});

// ---- the same question, asked of the code that selects notes ------------------------------------

const SEED = 20261223;
const PAIRS = 6000;

function generator(seed: number) {
  const next = () => { // mulberry32
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const chance = (p: number) => next() < p;
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const some = <T>(list: readonly T[], most: number) => Array.from({ length: Math.floor(next() * (most + 1)) }, () => pick(list));
  return { chance, pick, some };
}
type Dice = ReturnType<typeof generator>;

// Few names, so that parents, children, other spellings, shared names and shared ids meet often.
const FOLDERS = ["A", "A/B", "a", "B", "Caf\u00e9", "Cafe\u0301", "Log"];
const FILES = ["hub.md", "A/hub.md", "A/x.md", "A/B/x.md", "B/x.md", "B/y.md"];
const TAGS = ["song", "Song/live", "song/live/late", "r\u00e9e", "re\u0301e"];
const PROPERTIES = [["kind", "a"], ["kind", "b"], ["phase", "p"]] as const;
const WORDS = ["pay", "payment", "rent"];
const SCOPED_TOOLS = ["search", "fetch", "recent", "propose"];
const TOPICS = ["t1", "t2", "t3"];

function randomTopic(dice: Dice, id: string) {
  const topic = {
    id, folders: dice.some(FOLDERS, 2), files: dice.some(FILES, 1), tags: dice.some(TAGS, 1), tagTrees: dice.some(TAGS, 1),
    properties: Object.fromEntries(dice.some(PROPERTIES, 2)), hubs: dice.chance(0.3) ? dice.some(FILES, 1) : [], exclude: dice.some(FOLDERS, 1),
  };
  return [topic.folders, topic.files, topic.tags, topic.tagTrees, topic.hubs, Object.keys(topic.properties)].some(l => l.length)
    ? topic : { ...topic, folders: ["A"] };
}
function randomProfile(dice: Dice, id: string) {
  return {
    id, topics: [dice.pick(["t1", "t2"]), ...dice.some(["t1", "t2"], 1)], allow: [dice.pick([".", ".", ...FOLDERS]), ...dice.some(FOLDERS, 2)],
    deny: dice.some(FOLDERS, 1), ...(dice.chance(0.3) ? { delivery: dice.pick(["passages", "references"]) } : {}),
  };
}
function randomRules(dice: Dice): any {
  const common = { exclude: dice.some([...FOLDERS, "Agent Memory"], 1), saveDeny: dice.some(WORDS, 2) };
  if (dice.chance(0.1)) return { ...common, tools: [dice.pick(["search", "save"]), ...dice.some(["search", "fetch", "recent", "save"], 3)] };
  return {
    ...common, tools: [dice.pick(SCOPED_TOOLS), ...dice.some(SCOPED_TOOLS, 3)],
    reading: {
      topics: [randomTopic(dice, "t1"), randomTopic(dice, "t2")], profiles: [randomProfile(dice, "p1"), randomProfile(dice, "p2")],
      memoryFolders: dice.some(["Log", "B", "A/B"], 1), ...(dice.chance(0.5) ? { idProperty: dice.pick(["uid", "contextbase_id"]) } : {}),
    },
  };
}

// One edit, meant to take something away or not. Returns false when it doesn't apply here.
function edit(dice: Dice, config: any, narrow: boolean): boolean {
  const { reading } = config;
  const topic = reading && dice.pick(reading.topics as any[]);
  const profile = reading && dice.pick(reading.profiles as any[]);
  const list = (values: unknown[], vocabulary: readonly unknown[], permits: boolean) => {
    if (permits !== narrow) values.push(dice.pick(vocabulary));
    else if (values.length) values.splice(Math.floor(values.length * (dice.chance(0.5) ? 0 : 0.99)), 1);
    else return false;
    return true;
  };
  const edits = [
    () => list(config.exclude, FOLDERS, false),
    () => list(config.saveDeny, WORDS, false),
    () => list(config.tools, reading ? SCOPED_TOOLS : ["search", "save"], true),
    ...(reading ? [
      () => list(topic.folders, FOLDERS, true),
      () => list(topic.files, FILES, true),
      () => list(topic.tags, TAGS, true),
      () => list(topic.tagTrees, TAGS, true),
      () => list(topic.hubs, FILES, true),
      () => list(topic.exclude, FOLDERS, false),
      () => list(profile.topics, TOPICS.slice(0, 2), true),
      () => list(profile.allow, [".", ...FOLDERS], true),
      () => list(profile.deny, FOLDERS, false),
      () => list(reading.memoryFolders, ["Log", "B", "A/B"], false),
      () => { // one more property to match, or one less
        const [key, value] = dice.pick(PROPERTIES);
        const known = Object.keys(topic.properties).length;
        if (!known || (narrow ? key in topic.properties : known < 2)) return false;
        if (narrow) topic.properties[key] = value;
        else delete topic.properties[Object.keys(topic.properties)[0]!];
        return true;
      },
      () => { // a tag with those below it, or without
        const [from, to] = narrow ? [topic.tagTrees, topic.tags] : [topic.tags, topic.tagTrees];
        if (!from.length) return false;
        to.push(from.pop());
        return true;
      },
      () => { profile.delivery = narrow ? "references" : "passages"; return true; },
      () => {
        if (narrow && reading.profiles.length < 2) return false;
        if (narrow) reading.profiles.pop();
        else reading.profiles.push(randomProfile(dice, "p" + (reading.profiles.length + 1)));
        return true;
      },
      () => { if (!narrow) reading.idProperty = dice.pick(["uid", "contextbase_id"]); return !narrow; },
      () => { if (!narrow) reading.topics.push(randomTopic(dice, "t3")); return !narrow; },
    ] : []),
  ];
  return dice.pick(edits)();
}

// The same rules in other words.
function respell(dice: Dice, config: any): any {
  const { reading } = config;
  const again = (list: any[] = []) => { list.reverse(); if (list.length && typeof list[0] === "string") list.push(dice.pick(list)); };
  const spelled = (list: string[] = []) => list.forEach((v, i) => { list[i] = dice.chance(0.5) ? v.normalize("NFD") : v.normalize("NFC"); });
  for (const list of [config.exclude, config.saveDeny, config.tools]) again(list);
  config.tokenizer = dice.pick(["bigram", "segmenter"]);
  config.exclude.forEach((v: string, i: number) => { if (dice.chance(0.5)) config.exclude[i] = v.toUpperCase(); });
  if (!reading) return;
  for (const list of [reading.topics, reading.profiles, reading.memoryFolders]) again(list);
  reading.idProperty ??= "contextbase_id";
  for (const topic of reading.topics) {
    for (const list of [topic.folders, topic.files, topic.tags, topic.tagTrees, topic.hubs, topic.exclude]) { again(list); spelled(list); }
    topic.tags.forEach((v: string, i: number) => { topic.tags[i] = "#" + v.toUpperCase(); });
  }
  for (const profile of reading.profiles) {
    for (const list of [profile.topics, profile.allow, profile.deny]) again(list);
    spelled(profile.allow);
    profile.delivery ??= "passages";
  }
}

function randomNotes(dice: Dice, hubs: string[]): Map<string, string> {
  const notes = new Map<string, string>();
  for (const path of [...hubs, ...Array.from({ length: 12 }, () => "")]) {
    const folder = dice.pick(["", "", ...FOLDERS, "Agent Memory"]);
    const properties = [
      `tags: [${dice.some(TAGS, 2).join(", ")}]`,
      ...(dice.chance(0.5) ? [`kind: ${dice.pick(["a", "b"])}`] : []), ...(dice.chance(0.5) ? ["phase: p"] : []),
      ...(dice.chance(0.3) ? [`contextbase_id: ${dice.pick(["i1", "i2"])}`] : []), ...(dice.chance(0.3) ? [`uid: ${dice.pick(["i1", "i2"])}`] : []),
      ...(dice.chance(0.1) ? ["source_refs: [x]"] : []), ...(folder === "Agent Memory" || dice.chance(0.05) ? [`decision_id: ${"d".repeat(32)}`, "decision_revision: 1"] : []),
    ];
    const links = (path ? ["x", "y"] : dice.some(["x", "y", "hub", "A/x", "B/y", "Log/x"], 4)).map(link => `[[${link}]]`);
    notes.set(path || (folder ? folder + "/" : "") + dice.pick(["x.md", "y.md", "hub.md"]), ["---", ...properties, "---", "text", ...links].join("\n"));
  }
  return notes;
}

// Everything the rules let agents have in this vault, one string for each thing.
//
// `later` are the rules this set is compared with. One effect of theirs is meant to be allowed
// (see widenedProfile): a note withheld only because another one shares its id or its decision
// comes back when that other one is out of reach. So out of `later`'s reach, a double doesn't
// count as one. It still counts for the links of a hub.
function reach(config: VaultConfig, vault: Map<string, string>, heads: Map<string, Head>, later = config): Set<string> {
  const found = new Set(configuredTools(config).map(tool => `use ${tool}`));
  for (const text of ["pay", "payment", "rent", "other"]) if (!config.saveDeny.some(word => text.includes(word))) found.add(`record ${text}`);
  const { reading } = config;
  if (!reading) {
    for (const path of vault.keys()) if (!isExcluded(path, config.exclude)) found.add(`read ${path}`);
    return found;
  }
  const notes = [...vault].map(([path, text]) => inspectNote(digest, "vault", path, text, 0, reading));
  const closed = (rules: VaultConfig, profileId: string, topicId?: string) => {
    const profile = rules.reading?.profiles.find(p => p.id === profileId);
    const topic = rules.reading?.topics.find(t => t.id === topicId);
    const exclude = [...rules.exclude, ...(profile?.deny ?? []), ...(topic?.exclude ?? [])];
    return (note: Note) => !profile || isExcluded(note.path, exclude) || !matchesPath(note.path, profile.allow);
  };
  for (const profile of reading.profiles) {
    const admitted = notes.filter(note => !closed(config, profile.id)(note));
    for (const topic of reading.topics.filter(t => profile.topics.includes(t.id))) {
      const gone = closed(later, profile.id, topic.id);
      const index = catalog(admitted.map(note => !gone(note) ? note : {
        ...note, sourceId: note.path, signals: { ...note.signals, properties: { ...note.signals.properties, decision_id: [] } },
      }));
      const exclude = [...config.exclude, ...(profile.deny ?? []), ...(topic.exclude ?? [])];
      for (const note of select(index, { ...topic, exclude }, { heads, now: 0, hash: digest }).notes.keys()) {
        found.add(`${profile.id} finds ${note.path} in ${topic.id}`);
        if (profile.delivery !== "references") found.add(`${profile.id} reads ${note.path} in ${topic.id}`);
      }
    }
  }
  return found;
}

// An approved decision about t1 that rests on one random note.
function randomDecision(dice: Dice, config: VaultConfig, vault: Map<string, string>): Map<string, Head> {
  const note = [...vault].find(([, text]) => text.includes("decision_id"));
  if (!note) return new Map();
  const [path, text] = dice.pick([...vault]);
  const { signals, sourceId, revision } = inspectNote(digest, "vault", path, text, 0, config.reading);
  assert.equal(sourceId, sourceKey(digest, "vault", path, signals.id));
  const record = { decisionId: "d".repeat(32), revision: 1, state: "active", topic: "t1", note: digest(note[1]), sources: [{ sourceId, revision }] };
  return new Map([[record.decisionId, { state: "active", record: record as unknown as ActiveRecord, digest: "" }]]);
}

test("rules called tighter or the same never let agents reach anything new, for thousands of random pairs", t => {
  const pairs = { tighter: 0, same: 0, wider: 0 };
  let [witnessed, decisions, hubOnly, throughHub] = [0, 0, 0, 0];
  for (let i = 0; i < PAIRS; i++) {
    const seed = SEED + i;
    const dice = generator(seed);
    const before = randomRules(dice);
    const after = structuredClone(before);
    const kind = dice.pick(["narrow", "narrow", "respell", "any", "any"] as const);
    if (kind === "respell") respell(dice, after);
    else for (let n = 1 + dice.some([0], 2).length; n > 0;) if (edit(dice, after, kind === "narrow" || dice.chance(0.5))) n--;
    let a: VaultConfig, b: VaultConfig;
    try {
      [a, b] = [parseConfig(before), parseConfig(after)];
    } catch {
      continue; // an edit emptied a list that must not be empty
    }
    const { change, reasons } = compareRules(a, b);
    assert.notEqual(change, "first");
    pairs[change as keyof typeof pairs]++;
    const context = () => `seed ${seed}, called ${change} ${JSON.stringify(reasons)}\n${JSON.stringify(a)}\n${JSON.stringify(b)}`;
    // Not only safe but useful: a change that only takes away isn't called wider, except for hubs.
    if (kind === "respell") assert.equal(change, "same", context());
    const onlyHub = change === "wider" && reasons.every(reason => reason.includes("ambiguous link in a hub"));
    if (kind === "narrow") assert.ok(change !== "wider" || onlyHub, context());
    let grew = false;
    for (let world = 0; world < 3; world++) {
      const vault = randomNotes(dice, a.reading?.topics.flatMap(topic => topic.hubs ?? []) ?? []);
      const heads = randomDecision(dice, a, vault);
      const now = reach(b, vault, heads);
      const old = reach(a, vault, heads, b);
      const gained = [...now].filter(item => !old.has(item));
      if (change !== "wider") assert.deepEqual(gained, [], `${context()}\n${JSON.stringify([...vault])}`);
      grew ||= gained.length > 0;
      decisions += [...now].filter(item => item.includes("finds Agent Memory/")).length;
    }
    if (change === "wider" && grew) witnessed++;
    if (onlyHub) hubOnly++;
    if (onlyHub && grew) throughHub++;
  }
  const total = pairs.tighter + pairs.same + pairs.wider;
  t.diagnostic(`${total} pairs from seed ${SEED}: ${JSON.stringify(pairs)}, 3 vaults each. ${witnessed} wider pairs did reach more. ` +
    `${hubOnly} were wider only for a hub, and ${throughHub} of those did reach more. ${decisions} decisions seen.`);
  for (const count of Object.values(pairs)) assert.ok(count > total * 0.15, JSON.stringify(pairs));
  assert.ok(witnessed > pairs.wider * 0.3 && throughHub && decisions > 100, "the random vaults are too poor to notice a mistake");
});

// ---- receipts ----------------------------------------------------------------------------------

function tempVault(t: TestContext, config: object, notes: Record<string, string> = {}): string {
  const vault = mkdtempSync(join(tmpdir(), "contextbase-m6-access-"));
  t.after(() => rmSync(vault, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(notes)) {
    mkdirSync(dirname(join(vault, path)), { recursive: true });
    writeFileSync(join(vault, path), text);
  }
  saveConfig(vault, parseConfig(config));
  return vault;
}
const local = (vault: string, name: string) => join(vault, ".contextbase", name);
const state = (vault: string) => readdirSync(join(vault, ".contextbase")).sort()
  .map(name => name + "\n" + readFileSync(local(vault, name), "utf8"));

test("the confirmed rules are known only from an intact receipt for this vault, and an old receipt stays valid", t => {
  const vault = tempVault(t, raw());
  assert.equal(confirmedConfig(vault), undefined);
  confirmAccess(vault);
  const rules = loadConfig(vault);
  assert.deepEqual(confirmedConfig(vault), rules);
  const [receipt, stored] = readFileSync(local(vault, "access"), "utf8").split("\n");

  // Known rules survive any change of the config, which itself is no longer accepted.
  saveConfig(vault, { ...rules, exclude: [] });
  assert.throws(() => approvedConfig(vault), /contextbase access/);
  assert.deepEqual(confirmedConfig(vault), rules);
  saveConfig(vault, rules);

  writeFileSync(local(vault, "access"), receipt!); // what earlier versions wrote
  assert.deepEqual(approvedConfig(vault), rules);
  assert.equal(confirmedConfig(vault), undefined);
  assert.equal(previewAccess(vault).change, "first");
  for (const damaged of [stored!.slice(0, 40), stored!.replace('["Diary"]', "[]"), stored!.replace("exclude", "exclud"), "null"]) {
    writeFileSync(local(vault, "access"), `${receipt}\n${damaged}\n`);
    assert.equal(confirmedConfig(vault), undefined, damaged);
  }
  writeFileSync(local(vault, "access"), `${receipt}\n${stored}\n`);
  renameSync(vault, vault + "-moved");
  t.after(() => rmSync(vault + "-moved", { recursive: true, force: true }));
  assert.equal(confirmedConfig(vault + "-moved"), undefined);
});

test("applyAccess confirms the rules that were shown, or changes nothing", t => {
  const vault = tempVault(t, raw());
  const shown = previewAccess(vault);
  assert.deepEqual([shown.change, shown.mode, shown.tools], ["first", "scoped", ["search", "fetch"]]);
  const rules = loadConfig(vault);

  writeFileSync(local(vault, "config.json"), JSON.stringify({ ...rules, exclude: [] }));
  let before = state(vault);
  assert.throws(() => applyAccess(vault, rules, shown.onDisk), /changed after they were shown/);
  assert.deepEqual(state(vault), before);

  // The user's own layout stays when the file already says the same, and is replaced otherwise.
  const layout = `{"saveDeny":["salary"], "exclude":["Diary"]}`;
  writeFileSync(local(vault, "config.json"), layout);
  applyAccess(vault, loadConfig(vault), previewAccess(vault).onDisk);
  assert.equal(readFileSync(local(vault, "config.json"), "utf8"), layout);
  assert.deepEqual(approvedConfig(vault).exclude, ["Diary"]);
  const wanted = { ...loadConfig(vault), exclude: ["Diary", "Work"] };
  const next = previewAccess(vault, wanted);
  assert.deepEqual([next.change, next.exclude], ["tighter", ["Diary", "Work"]]);
  linkSync(local(vault, "config.json"), join(vault, "old.json"));
  applyAccess(vault, wanted, next.onDisk);
  assert.deepEqual(approvedConfig(vault), wanted);
  // A new file took the old one's place. Writing into the old one could stop halfway.
  assert.equal(readFileSync(join(vault, "old.json"), "utf8"), layout);
  assert.deepEqual(readdirSync(join(vault, ".contextbase")).sort(), [".gitignore", "access", "config.json"]);

  before = state(vault);
  assert.throws(() => applyAccess(vault, { ...wanted, exclude: ["../x"] }, previewAccess(vault).onDisk));
  assert.deepEqual(state(vault), before);

  rmSync(join(vault, ".contextbase"), { recursive: true });
  const none = previewAccess(vault);
  assert.ok(!existsSync(join(vault, ".contextbase")));
  applyAccess(vault, loadConfig(vault), none.onDisk);
  approvedConfig(vault);
});

// ---- the command -------------------------------------------------------------------------------

const [secret, plain] = ["zxqvw", "blueprint"]; // no two letters in common, so that no search finds both
function scoped(t: TestContext, exclude = ["Diary"]) {
  const config = { exclude, reading: { topics: [{ id: "all", folders: ["Work", "Diary"] }], profiles: [{ id: "default", topics: ["all"], allow: ["."] }] } };
  const vault = tempVault(t, config, { "Work/plan.md": plain, "Diary/day.md": secret });
  const run = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args, "--vault", vault], { encoding: "utf8", input: "", env: { HOME: vault } });
    return { status, output: stdout + stderr };
  };
  const rewrite = (change: object) => writeFileSync(local(vault, "config.json"), JSON.stringify({ ...config, ...change }));
  const found = (query: string) => readOnce(vault, { tool: "search", topic: "all", query }).items.map(item => item.path);
  return { vault, run, rewrite, found };
}

test("without a terminal nobody can confirm rules for the first time or widen them, with or without --yes", t => {
  const { vault, run, rewrite, found } = scoped(t);
  const refused = (args: string[], reason: RegExp) => {
    const before = state(vault);
    const { status, output } = run(...args);
    assert.notEqual(status, 0, output);
    assert.match(output, reason);
    assert.match(output, /Nothing was changed\. A person has to confirm/);
    assert.deepEqual(state(vault), before);
  };
  for (const args of [["access"], ["access", "--yes"]]) refused(args, /First confirmation/);
  assert.deepEqual(found(plain), []);
  confirmAccess(vault);
  assert.deepEqual([found(plain), found(secret)], [["Work/plan.md"], []]);

  // The attack of gap 1: an agent that may run commands lifts the exclusion and confirms it.
  const attempts = [
    () => rewrite({ exclude: [] }),
    () => { rewrite({}); assert.equal(run("exclude", "remove", "Diary").status, 0); },
  ];
  for (const attempt of attempts) {
    attempt();
    refused(["access", "--yes"], /"Diary" is no longer excluded/);
    assert.deepEqual([found(plain), found(secret)], [[], []]);
    assert.doesNotMatch(run("fetch", "Diary/day.md", "--topic", "all").output, new RegExp(secret));
  }
  rmSync(local(vault, "access")); // forgetting the old rules makes it a first confirmation
  refused(["access", "--yes"], /First confirmation/);
  assert.deepEqual(found(secret), []);
});

test("tightening needs --yes but no terminal, and cannot be used to forget what was excluded", t => {
  const { vault, run, rewrite, found } = scoped(t, []);
  confirmAccess(vault);
  assert.deepEqual(found(secret), ["Diary/day.md"]);
  assert.equal(run("exclude", "add", "Diary").status, 0);
  const before = state(vault);
  const preview = run("access");
  assert.equal(preview.status, 0);
  assert.match(preview.output, /only take access away[\s\S]*Repeat access with --yes/);
  assert.deepEqual(state(vault), before);
  assert.deepEqual(found(plain), []);
  assert.equal(run("access", "--yes").status, 0);
  assert.deepEqual([found(plain), found(secret)], [["Work/plan.md"], []]);
  assert.match(run("access", "--yes").output, /same access[\s\S]*Confirmed/);
  rewrite({ exclude: [] });
  assert.notEqual(run("access", "--yes").status, 0);
  assert.deepEqual(found(secret), []);
});

test("what Node prints late comes before the question, not after it", { skip: noTerminal }, t => {
  const { vault } = scoped(t);
  // As Node 22 does when a command first uses SQLite.
  const late = "const write = process.stdout.write; process.stdout.write = function (...text) { process.stdout.write = write; process.emitWarning('late'); return write.apply(this, text); };";
  let asked = "";
  inTerminal(["access", "--vault", vault], {
    answer: screen => { asked = screen; return ""; }, env: { NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(late).replaceAll("'", "%27") },
  });
  assert.match(asked, /Warning: late[\s\S]*\nType \w{6} to confirm: $/);
});

test("a person confirms in a terminal with the code of the rules on the screen", { skip: noTerminal }, t => {
  const { vault, rewrite, found } = scoped(t);
  const code = (screen: string) => /Type (\w{6}) to confirm: $/.exec(screen)?.[1] ?? "";
  const access = (answer: string | ((screen: string) => string), ...flags: string[]) => inTerminal(["access", "--vault", vault, ...flags], { answer });

  let before = state(vault);
  const wrong = access("yes", "--yes"); // --yes doesn't answer for the person
  assert.equal(wrong.code, 1);
  assert.match(wrong.output, /"Work\/plan\.md"[\s\S]*First confirmation[\s\S]*Nothing was changed/);
  assert.deepEqual(state(vault), before);
  const right = access(code);
  assert.equal(right.code, 0, right.output);
  assert.deepEqual([found(plain), found(secret)], [["Work/plan.md"], []]);

  // Each set of rules has its own code, and only what was on the screen gets confirmed.
  rewrite({ exclude: ["Work"] });
  let shown = "";
  assert.equal(access(screen => { shown = code(screen); return ""; }).code, 1);
  rewrite({ exclude: [] });
  before = state(vault);
  assert.equal(access(shown).code, 1);
  assert.deepEqual(state(vault), before);
  const late = access(screen => { rewrite({ exclude: [], saveDeny: ["x"] }); return code(screen); });
  assert.equal(late.code, 1);
  assert.match(late.output, /changed after they were shown/);
  assert.throws(() => approvedConfig(vault));
  rewrite({ exclude: [] });
  const wider = access(code, "--yes");
  assert.equal(wider.code, 0, wider.output);
  assert.match(wider.output, /may give agents more than the rules confirmed last:\n  - "Diary" is no longer excluded\n/);
  assert.deepEqual(found(secret), ["Diary/day.md"]);

  // Tighter rules and --yes ask nothing, in a terminal too.
  rewrite({});
  assert.equal(access(() => assert.fail("asked"), "--yes").code, 0);
  assert.deepEqual(found(secret), []);
});
