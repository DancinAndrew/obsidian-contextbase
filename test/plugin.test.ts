// The Obsidian plugin, without Obsidian: its own modules directly, and the built bundle with a
// stand-in for the `obsidian` module (plugin-dom.ts).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { configOf, formOf, hiddenRules, tagList, type Form, type Hidden, type Problem } from "../plugin/form.ts";
import { compareLines, overview, sections, tell, type Reason } from "../plugin/model.ts";
import { languages, textsFor } from "../plugin/strings.ts";
import { previewAccess, type AccessChange } from "../src/access.ts";
import type { Standing } from "../src/approvals.ts";
import { approvedConfig, confirmAccess, loadConfig, saveConfig, type VaultConfig } from "../src/config.ts";
import type { Doubt } from "../src/projection.ts";
import { propose, type Outcome, type ProposeInput } from "../src/proposals.ts";
import type { Obstacle } from "../src/reconfirm.ts";
import { TopicScope } from "../src/scope.ts";
import { digest } from "../src/source.ts";
import { El, start } from "./plugin-dom.ts";

const out = mkdtempSync(join(tmpdir(), "cb-plugin-build-"));
let code = "";
before(() => {
  const built = spawnSync(process.execPath, [fileURLToPath(new URL("../plugin/build.mjs", import.meta.url)), out], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  code = readFileSync(join(out, "main.js"), "utf8");
});
after(() => rmSync(out, { recursive: true, force: true }));

function vaultWith(t: TestContext, notes: Record<string, string>) {
  const vault = mkdtempSync(join(tmpdir(), "cb-plugin-"));
  t.after(() => rmSync(vault, { recursive: true, force: true }));
  const at = (path: string) => join(vault, path);
  for (const [path, text] of Object.entries(notes)) {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), text);
  }
  const send = (more: Partial<ProposeInput> = {}): Outcome => {
    const scope = new TopicScope(vault, "default");
    try {
      return propose(vault, scope, {
        topic: "Studies", type: "decision", summary: "Speaking first", body: "Speaking first, because the slot moved.",
        sources: [{ path: "Study/Plan.md", revision: digest(readFileSync(at("Study/Plan.md"), "utf8")), startLine: 2, endLine: 2 }], ...more,
      }, "fixture <b>");
    } finally {
      scope.close();
    }
  };
  return { vault, at, send };
}

const NOTES = { "Study/Plan.md": "# Plan\nThe exam is in March.\nMondays: speaking.\n", "Diary/Today.md": "Nervous.\n" };
const RULES: VaultConfig = {
  exclude: [], saveDeny: [], tokenizer: "bigram", tools: ["search", "fetch", "recent", "propose"],
  reading: { topics: [{ id: "Studies", folders: ["Study"] }], profiles: [{ id: "default", topics: ["Studies"], allow: ["Study", "Agent Memory"] }] },
};
const COMPLEX: VaultConfig = {
  exclude: ["Off limits"], saveDeny: ["salary"], tokenizer: "segmenter", tools: ["search", "recent", "propose"],
  reading: {
    topics: [
      { id: "mix", folders: ["Sessions/Current"], exclude: ["Sessions/Current/Old"] },
      { id: "songs", tags: ["#song"], tagTrees: ["genre"] },
      { id: "proofs", properties: { phase: "proof", edition: "2026" } },
      { id: "setlist", hubs: ["Set list.md"] },
      { id: "manual", files: ["Intro.md"] },
    ],
    profiles: [
      { id: "review", topics: ["manual", "setlist"], allow: ["Intro.md", "Set list.md"], delivery: "references" },
      { id: "default", topics: ["mix", "songs", "setlist"], allow: ["Sessions", "Set list.md", "Songs", "Agent Memory"], deny: ["Drafts"] },
    ],
    memoryFolders: ["Robot notes"], idProperty: "uid",
  },
};
const made = (form: Form, base?: VaultConfig): VaultConfig => {
  const result = configOf(form, base);
  assert.ok("config" in result, JSON.stringify(result));
  return result.config;
};
const problem = (form: Form, base?: VaultConfig) => {
  const result = configOf(form, base);
  return "problem" in result ? result.problem : "none";
};

test("rules that the form can't show survive it, and it says which ones they are", t => {
  const { vault } = vaultWith(t, NOTES);
  saveConfig(vault, COMPLEX);
  const base = loadConfig(vault);
  assert.equal(JSON.stringify(made(formOf(base), base)), JSON.stringify(base));

  const form = formOf(base);
  assert.deepEqual(form.topics.map(topic => topic.id), ["mix", "songs", "setlist"]);
  form.topics[0]!.folders.push("Live");
  const edited = made(form, base);
  const expected = structuredClone(base);
  expected.reading!.topics[0]!.folders!.push("Live");
  expected.reading!.profiles[1]!.allow.push("Live");
  assert.deepEqual(edited, expected);
  assert.deepEqual(new Set(hiddenRules(base).map(rule => rule.kind)), new Set<Hidden>(["exclude", "tagTrees", "topic",
    "deny", "profile", "saveDeny", "memoryFolders", "idProperty", "tokenizer"]));
  assert.deepEqual(hiddenRules(RULES), []);
});

test("the form gives rules that load, and never more access than it was asked for", t => {
  const { vault } = vaultWith(t, NOTES);
  const form: Form = { topics: [{ id: " Studies ", folders: ["Study"], tags: tagList("#exam, 考試、talk"), hubs: [] }], exclude: ["Diary"], everywhere: false, propose: true };
  const first = made(form);
  assert.deepEqual(first.reading, {
    topics: [{ id: "Studies", folders: ["Study"], tags: ["exam", "考試", "talk"] }],
    profiles: [{ id: "default", topics: ["Studies"], allow: ["Study", "Agent Memory"] }],
  });
  assert.deepEqual(previewAccess(vault, first).profiles[0]!.files, ["Study/Plan.md"]);
  saveConfig(vault, first);
  assert.equal(JSON.stringify(loadConfig(vault)), JSON.stringify(first));

  const edit = (change: (form: Form) => void, base = first) => {
    const copy = formOf(base);
    change(copy);
    return made(copy, base);
  };
  const allow = (config: VaultConfig) => config.reading!.profiles[0]!.allow;
  assert.deepEqual(allow(edit(f => f.topics[0]!.folders.push("Work"))), ["Study", "Agent Memory", "Work"]);
  // A folder that is no longer chosen is out of reach again, but one inside it can stay.
  const wide = edit(f => f.topics.push({ id: "Two", folders: ["Work", "Work/Plans"], tags: [], hubs: [] }));
  assert.deepEqual(allow(edit(f => f.topics[1]!.folders = ["Work/Plans"], wide)), ["Study", "Agent Memory", "Work/Plans"]);
  assert.deepEqual(allow(edit(f => f.topics.pop(), wide)), ["Study", "Agent Memory"]);
  assert.deepEqual(edit(f => f.topics.pop(), wide).reading!.topics, first.reading!.topics);
  const everywhere = edit(f => f.everywhere = true);
  assert.deepEqual([allow(everywhere), allow(edit(f => f.everywhere = false, everywhere))], [["."], ["Study", "Agent Memory"]]);
  assert.deepEqual(edit(f => f.propose = false).tools, ["search", "fetch", "recent"]);
  // The older mode's own tool can't be carried over.
  const older: VaultConfig = { exclude: [], saveDeny: ["salary"], tokenizer: "bigram", tools: ["search", "save"] };
  assert.deepEqual([made(form, older).tools, made(form, older).saveDeny], [["search", "propose"], ["salary"]]);
});

test("a note to read first is within reach, and its links are not", t => {
  const { vault } = vaultWith(t, { ...NOTES, "Home.md": "[[Diary/Today]] [[Study/Plan]]", "Other.md": "[[Diary/Today]]" });
  const edit = (change: (form: Form) => void, base: VaultConfig) => {
    const copy = formOf(base);
    change(copy);
    return made(copy, base);
  };
  const files = (config: VaultConfig) => previewAccess(vault, config).profiles[0]!.files;
  const added = edit(f => f.topics[0]!.hubs.push("Home.md"), RULES);
  assert.deepEqual(added.reading!.topics[0], { id: "Studies", folders: ["Study"], hubs: ["Home.md"] });
  assert.deepEqual(added.reading!.profiles[0]!.allow, ["Study", "Agent Memory", "Home.md"]);
  assert.deepEqual(files(added), ["Home.md", "Study/Plan.md"]);
  // Taken out again, or replaced, it leaves nothing behind.
  assert.equal(JSON.stringify(edit(f => f.topics[0]!.hubs.pop(), added)), JSON.stringify(RULES));
  assert.deepEqual(files(edit(f => f.topics[0]!.hubs = ["Other.md"], added)), ["Other.md", "Study/Plan.md"]);
  // One that lies in a folder of the topic needs no grant of its own.
  assert.deepEqual(edit(f => f.topics[0]!.hubs.push("Study/Plan.md"), RULES).reading!.profiles, RULES.reading!.profiles);
  // One that was put out of reach in the file stays there.
  const kept = structuredClone(added);
  kept.reading!.profiles[0]!.allow = ["Study", "Agent Memory"];
  assert.deepEqual(edit(f => f.topics[0]!.folders.push("Work"), kept).reading!.profiles[0]!.allow, ["Study", "Agent Memory", "Work"]);
});

test("the switch for proposals is about the profile in the form, and says which tools are held back", () => {
  const limited = structuredClone(RULES);
  limited.reading!.profiles[0]!.tools = ["search", "recent"];
  assert.equal(formOf(limited).propose, false);
  assert.deepEqual(hiddenRules(limited), [{ kind: "tools", value: "search, recent" }]);
  assert.equal(JSON.stringify(made(formOf(limited), limited)), JSON.stringify(limited));
  const on = made({ ...formOf(limited), propose: true }, limited);
  assert.deepEqual([on.tools, on.reading!.profiles[0]!.tools], [RULES.tools, ["search", "recent", "propose"]]);
  const off = made({ ...formOf(on), propose: false }, on);
  assert.deepEqual([off.tools, off.reading!.profiles[0]!.tools], [["search", "fetch", "recent"], ["search", "recent"]]);
});

test("a form that can't work says why", () => {
  const form = (...topics: Form["topics"]): Form => ({ topics, exclude: [], everywhere: false, propose: true });
  const topic = (id: string, folders = ["Study"], tags: string[] = [], hubs: string[] = []) => ({ id, folders, tags, hubs });
  assert.equal(problem(form()), "noTopic");
  assert.equal(problem(form(topic(""))), "topicName");
  assert.equal(problem(form(topic("a"), topic("a"))), "sameName");
  assert.equal(problem(form(topic("a", []))), "emptyTopic");
  assert.equal(problem(form(topic("a", ["Study"], ["not!valid"]))), "tag");
  assert.equal(problem(form(topic("a", [], ["exam"]))), "noPlace");
  assert.equal(problem({ ...form(topic("a", [], ["exam"])), everywhere: true }), "none");
  assert.equal(problem(form(topic("a", [], [], ["Home.md"]))), "none");
  assert.equal(problem(form(topic("a", [], ["exam"], ["Home.md"]))), "noPlace");
  assert.equal(problem({ ...form(topic("a")), exclude: ["agent memory"] }), "memory");
  // "manual" belongs to another profile, and this form must not change it.
  const taken = formOf(COMPLEX);
  taken.topics.push(topic("manual"));
  assert.equal(problem(taken, COMPLEX), "sameName");
});

test("decisions are sorted by whether they count, without a second opinion", () => {
  const standing = (id: string, more: Partial<Standing>): Standing => ({ decisionId: id, state: "active", currentFor: [], doubts: [], ...more });
  const several = [
    standing("fine", { currentFor: ["default"], approvedAt: "2026-12-01T08:00:00+08:00" }),
    standing("partly", { currentFor: ["default"], approvedAt: "2026-12-02T08:00:00+08:00", doubts: [{ profile: "review", reason: "source" }] }),
    standing("beyond", { currentFor: ["default"], approvedAt: "2026-12-03T08:00:00+08:00", doubts: [{ profile: "review", reason: "missing" }] }),
    standing("held", { doubts: [{ profile: "default", reason: "changed" }, { profile: "review", reason: "changed" }] }),
    standing("damaged", { state: "conflict", doubts: [{ profile: "default", reason: "conflict" }] }),
    standing("claimed", { state: "unrecorded", doubts: [{ profile: "default", reason: "unrecorded" }] }),
    standing("no topic", {}),
    standing("ended", { state: "withdrawn" }),
  ];
  const { attention, effect } = sections(several, true);
  assert.deepEqual(effect.map(s => s.decisionId), ["beyond", "partly", "fine"]);
  assert.deepEqual(attention.map(a => [a.standing.decisionId, ...a.why.map(w => [w.reason, ...w.profiles].join(" "))]), [
    ["held", "changed default review"], ["damaged", "damaged"], ["claimed", "unrecorded default"], ["no topic", "nowhere"], ["partly", "source review"], ["beyond", "unreadable review"],
  ]);
  // Where all agents share one role, its name says nothing.
  assert.deepEqual(sections(several, false).attention.flatMap(a => a.why.flatMap(w => w.profiles)), []);
});

test("a line comparison gives back both texts and folds what stayed", () => {
  const before = ["a", "b", "c", "d", "e", "f", "old", "same", "gone"].join("\n");
  const after = ["a", "b", "c", "d", "e", "f", "new", "same", "more"].join("\n");
  assert.deepEqual(compareLines(before, after).map(l => l.kind === "folded" ? l.count : l.kind[0] + l.text),
    [4, "se", "sf", "rold", "anew", "ssame", "rgone", "amore"]);
  const side = (kind: string) => compareLines(before, after, 99).flatMap(l => l.kind === "same" || l.kind === kind ? [(l as { text: string }).text] : []).join("\n");
  assert.deepEqual([side("removed"), side("added")], [before, after]);
  assert.deepEqual(compareLines("x", "x"), [{ kind: "same", text: "x" }]);
});

test("every outcome, reason and change has words in both languages", () => {
  // Typed, so that a new status in src/ is an error here until it is listed.
  const all = <K extends string>(keys: Record<K, 1>) => Object.keys(keys) as K[];
  const statuses = all<Outcome["status"]>({ recorded: 1, waiting: 1, approved: 1, rejected: 1, withdrawn: 1, replaced: 1, similar: 1,
    known: 1, stale: 1, conflict: 1, refused: 1, missing: 1, incomplete: 1 });
  const doubts = all<Doubt | Reason>({ source: 1, changed: 1, expired: 1, missing: 1, conflict: 1, unrecorded: 1, damaged: 1, nowhere: 1, unreadable: 1 });
  const changes = all<AccessChange>({ first: 1, same: 1, tighter: 1, wider: 1 });
  const obstacles = all<Obstacle>({ expired: 1, records: 1, copies: 1, source: 1, note: 1, properties: 1, passage: 1 });
  const problems = all<Problem>({ noTopic: 1, topicName: 1, sameName: 1, emptyTopic: 1, tag: 1, noPlace: 1, memory: 1, other: 1 });
  const said = Object.values(languages).map(t => [
    ...statuses.map(s => tell(t, { status: s }).text), ...doubts.flatMap(d => [t.doubts[d].what, t.doubts[d].help]),
    ...changes.map(c => t.settings.change[c]), ...obstacles.map(o => t.obstacles[o]), ...problems.map(p => t.settings.problems[p]("x")),
  ]);
  for (const texts of said) for (const text of texts) assert.ok(text.trim(), "an empty text");
  said[0]!.forEach((text, i) => assert.notEqual(text, said[1]![i]));
  assert.ok(said[1]!.every(text => /\p{Script=Han}/u.test(text)));
  assert.doesNotMatch(readFileSync(new URL("../plugin/strings.ts", import.meta.url), "utf8"), /—/);
  assert.equal(tell(languages.en, { status: "refused", reason: "why" }).detail, "why");
  assert.deepEqual(["zh-TW", "zh", "de", "en"].map(l => textsFor(l) === languages["zh-TW"]), [true, false, false, false]);
});

test("only a vault with several roles has words about them", () => {
  const { heldFrom: _, stillFor: __, doubts, settings, ...rest } = languages["zh-TW"];
  const { profile: ___, hidden, ...shown } = settings;
  const all = (value: unknown): string => typeof value === "function" ? String(value) : typeof value === "object" && value ? Object.values(value).map(all).join("\n") : String(value);
  const text = all([rest, shown, { ...doubts, unreadable: "" }, { ...hidden, profile: "", topic: "" }]);
  assert.match(text, /代理/);
  assert.doesNotMatch(text, /角色/);
});

test("the panel explains a vault that isn't ready instead of showing nothing", t => {
  const { vault, at } = vaultWith(t, NOTES);
  const kind = () => overview(vault).kind;
  assert.equal(kind(), "unset");
  saveConfig(vault, { exclude: [], saveDeny: [], tokenizer: "bigram" });
  confirmAccess(vault);
  assert.equal(kind(), "older");
  saveConfig(vault, RULES);
  assert.equal(kind(), "unconfirmed");
  confirmAccess(vault);
  assert.equal(kind(), "ready");
  writeFileSync(at(".contextbase/config.json"), "{");
  assert.equal(kind(), "error");
});

test("the bundle is complete, and has nothing that Obsidian can't load", () => {
  assert.deepEqual(readdirSync(out).sort(), ["main.js", "manifest.json", "styles.css"]);
  const needed = new Set([...code.matchAll(/\brequire\("([^"]+)"\)/g)].map(match => match[1]));
  assert.deepEqual(needed, new Set(["obsidian", "node:crypto", "node:fs", "node:path"]));
  const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
  assert.deepEqual([manifest.id, manifest.isDesktopOnly], ["contextbase", true]);
  // Text from notes and agents stays text, and nothing leaves this computer.
  const folder = new URL("../plugin/", import.meta.url);
  for (const name of readdirSync(folder).filter(name => name.endsWith(".ts")))
    assert.doesNotMatch(readFileSync(new URL(name, folder), "utf8"), /(?:inner|outer|Adjacent)HTML|MarkdownRenderer|requestUrl|fetch\(|XMLHttp|openLinkText\(/, name);
});

test("setting up: nothing is saved before the list of notes was shown, nor when the file changed since", async t => {
  const { vault, at } = vaultWith(t, NOTES);
  const app = await start(code, vault, "en", ["Study", "Diary", "Agent Memory"]);
  t.after(app.stop);
  assert.match(app.panel.text, /not set up/);
  const el = app.settings();
  el.one("button", "Add topic").click();
  el.querySelectorAll("input")[0]!.fire("change", { value: "Studies" });
  app.choose("Study");
  el.querySelectorAll("button").filter(b => b.text === "Add folder")[0]!.click();
  assert.equal(el.querySelector(".contextbase-save"), undefined);
  el.one("button", "Show what agents could read").click();
  assert.ok(!existsSync(at(".contextbase/config.json")));
  assert.match(el.text, /1 note\b/);
  // What was shown is no longer true after any edit, even of a single tag.
  el.querySelectorAll("input")[1]!.fire("change", { value: "exam" });
  assert.equal(el.querySelector(".contextbase-save"), undefined);
  el.querySelectorAll("input")[1]!.fire("change", { value: "" });
  el.one("button", "Show what agents could read").click();

  // Somebody else writes other rules between the preview and the button.
  saveConfig(vault, { exclude: ["Diary"], saveDeny: ["salary"], tokenizer: "bigram" });
  const theirs = readFileSync(at(".contextbase/config.json"), "utf8");
  el.one("button", "Let agents read this 1 note").click();
  assert.equal(readFileSync(at(".contextbase/config.json"), "utf8"), theirs);
  assert.match(el.text, /changed in the meantime/);
  el.querySelector(".contextbase-save")!.click();
  const saved = approvedConfig(vault);
  assert.deepEqual([saved.saveDeny, saved.reading], [["salary"], RULES.reading]);
  assert.match(app.notices.at(-1)!, /Saved/);
  // All agents share one role here, so the user never hears of roles.
  assert.match(el.text, /Topics: Studies/);
  assert.doesNotMatch(el.text + app.panel.text, /profile|default/i);

  // Any edit takes the button away until the new list was shown.
  el.one("button", "Show what agents could read").click();
  assert.match(el.text, /saved and confirmed already/);
  app.choose("Diary");
  el.querySelectorAll("button").filter(b => b.text === "Add folder")[0]!.click();
  assert.equal(el.querySelector(".contextbase-save"), undefined);
  el.one("button", "Show what agents could read").click();
  assert.match(el.text, /may also read "Diary"/);
  const [added] = el.querySelectorAll("details").filter(d => d.text.startsWith("Not readable until now"));
  added!.open = true;
  added!.fire("toggle");
  assert.deepEqual(added!.querySelectorAll("li").map(li => li.text), ["Diary/Today.md"]);
  // The focus is on the list, so that a second Enter can't confirm what nobody has read.
  assert.equal(app.page.activeElement, el.querySelector(".contextbase-result"));
});

test("what agents saved before there were topics is shown before the switch and stays on the panel", async t => {
  const { vault } = vaultWith(t, {
    ...NOTES, "Agent Memory/room.md": '---\ntype: decision\nsummary: "Room 101 <b>"\n---\nBecause of the projector.\n', "Agent Memory/loose.md": "No properties.\n",
  });
  saveConfig(vault, { exclude: [], saveDeny: [], tokenizer: "bigram" });
  confirmAccess(vault);
  const app = await start(code, vault, "en", ["Study", "Agent Memory"]);
  t.after(app.stop);
  const el = app.settings();
  el.one("button", "Set up topics").click();
  el.one("button", "Add topic").click();
  el.querySelectorAll("input")[0]!.fire("change", { value: "Studies" });
  app.choose("Study");
  el.querySelectorAll("button").filter(b => b.text === "Add folder")[0]!.click();
  assert.doesNotMatch(el.text, /Older memories/);
  el.one("button", "Show what agents could read").click();
  assert.match(el.text, /Older memories that no agent gets:\s+2 notes/);
  el.querySelector(".contextbase-save")!.click();
  assert.equal(overview(vault).kind, "ready");
  const section = app.panel.querySelector(".contextbase-older")!;
  assert.deepEqual(section.querySelectorAll(".contextbase-title").map(title => title.text), ["Agent Memory/loose.md", "Room 101 <b>"]);
  assert.match(section.text, /without your approval/);
  rmSync(join(vault, "Agent Memory"), { recursive: true });
  app.plugin.look();
  assert.equal(app.panel.querySelector(".contextbase-older"), undefined);
});

test("choosing a note to read first: only notes that can be one are offered, and the user sees what it adds", async t => {
  const { vault } = vaultWith(t, { ...NOTES, "Home.md": "[[Diary/Today]] [[Study/Plan]]", "Agent Memory/Old.md": "x", "Private/Key.md": "x" });
  saveConfig(vault, { ...RULES, exclude: ["Private"] });
  confirmAccess(vault);
  const app = await start(code, vault, "en", []);
  t.after(app.stop);
  const el = app.settings();
  for (const path of ["Agent Memory/Old.md", "Private/Key.md", "Home.md"]) {
    app.choose(path);
    el.one("button", "Add note").click();
  }
  assert.deepEqual(el.querySelectorAll(".contextbase-folder").map(chip => chip.text.split("\n")[0]), ["Study", "Home.md", "Private"]);
  el.one("button", "Show what agents could read").click();
  assert.match(el.text, /also picks "Home\.md" and the notes it links to/);
  el.one("button", "Let agents read these 3 notes").click();
  assert.deepEqual(approvedConfig(vault).reading!.topics, [{ id: "Studies", folders: ["Study"], hubs: ["Home.md"] }]);
  assert.doesNotMatch(el.text, /Only in the file/);
});

test("reviewing: the user sees everything first, and each button does what it says", async t => {
  const { vault, at, send } = vaultWith(t, NOTES);
  saveConfig(vault, RULES);
  confirmAccess(vault);
  const app = await start(code, vault, "en", []);
  t.after(app.stop);
  const section = (name: string) => app.panel.one(`.contextbase-${name}`, "").text;
  const later = () => new Promise(resolve => setTimeout(resolve, 5));

  assert.equal(send().status, "waiting");
  assert.equal(send({ type: "progress", summary: "Week one", body: "Finished the first week." }).status, "recorded");
  app.plugin.look();
  assert.deepEqual([app.status.text, app.status.shown], ["1 to approve", true]);
  assert.match(section("reports"), /Unconfirmed[\s\S]*Expires in 14 days/);
  assert.match(section("effect"), /No decisions/);

  // The source changes while the proposal waits: no approval, and the reason next to the button.
  writeFileSync(at("Study/Plan.md"), "# Plan\nThe exam is in May.\n");
  app.panel.one("button", "Speaking first").click();
  let el = app.modal().contentEl as El;
  assert.ok(el.querySelector(".contextbase-approve")!.disabled);
  assert.match(el.text, /can't approve this, because a passage/);
  app.modal().close();
  writeFileSync(at("Study/Plan.md"), NOTES["Study/Plan.md"]);

  app.panel.one("button", "Speaking first").click();
  el = app.modal().contentEl as El;
  await later();
  assert.equal(app.page.activeElement, el);
  for (const text of [/calls itself “fixture <b>”/, /because the slot moved/, /The exam is in March/, /Study\/Plan\.md, line 2/]) assert.match(el.text, text);
  el.querySelector(".contextbase-approve")!.click();
  assert.equal(app.openModals(), 0);
  assert.match(app.notices.at(-1)!, /^Approved/);
  assert.match(section("effect"), /Speaking first[\s\S]*Decision · Studies/);
  assert.equal(app.status.shown, false);
  app.panel.one(".contextbase-effect").one(".contextbase-open").click();
  assert.match(app.opened.at(-1)!, /^Agent Memory\/.*Speaking first\.md$/);

  // A similar one that the agent calls different is shown next to the one in effect.
  assert.equal(send({ body: "Speaking first, because the slot moved again.", distinct: true }).status, "waiting");
  app.plugin.look();
  app.panel.one(".contextbase-waiting").one("button", "Speaking first").click();
  el = app.modal().contentEl as El;
  assert.match(el.text, /claims that this one is different/);
  assert.equal(el.querySelectorAll(".contextbase-card").length, 2);
  el.querySelector(".contextbase-reject")!.click();
  assert.match(app.notices.at(-1)!, /^Rejected/);

  // The approved note is edited by hand: shown as lines, and put back.
  const [note] = overview(vault).kind === "ready" ? (overview(vault) as { effect: Standing[] }).effect : [];
  const approved = readFileSync(at(note!.path!), "utf8");
  appendFileSync(at(note!.path!), "Added by hand.\n");
  app.plugin.look();
  assert.match(section("attention"), /was edited/);
  app.panel.one(".contextbase-attention").one("button", "Speaking first").click();
  el = app.modal().contentEl as El;
  assert.equal(el.one("ins").text, "Added by hand.");
  assert.match(el.text, /The exam is in March\./); // the passage it rests on, though that didn't change
  assert.match(el.text, /\.contextbase\/replaced\//);
  el.querySelector(".contextbase-restore")!.click();
  assert.match(app.notices.at(-1)!, /The approved text is back\. The edited version is in \.contextbase\/replaced\//);
  assert.equal(readFileSync(at(note!.path!), "utf8"), approved);

  // A cited passage is reworded: confirmed again as it is now.
  writeFileSync(at("Study/Plan.md"), "# Plan\nThe exam is in early March.\n");
  app.plugin.look();
  app.panel.one(".contextbase-attention").one("button", "Speaking first").click();
  el = app.modal().contentEl as El;
  assert.deepEqual([el.one("del").text, el.one("ins").text], ["The exam is in March.", "The exam is in early March."]);
  // Confirming it approves the note again too, so all of it has to be there to read.
  assert.ok(el.text.includes(approved.split("---\n")[2]!.trim()), el.text);
  el.querySelector(".contextbase-reconfirm")!.click();
  assert.match(section("attention"), /Nothing needs attention/);

  app.panel.one("button", "Withdraw: Speaking first").click();
  el = app.modal().contentEl as El;
  assert.match(el.text, /No older version takes its place/);
  el.querySelector(".contextbase-withdraw")!.click();
  assert.match(section("effect"), /No decisions/);
  assert.ok(existsSync(at(note!.path!)));
});

test("a proposal that arrives before the system reports changes is found all the same", async t => {
  const { vault, send } = vaultWith(t, NOTES);
  saveConfig(vault, RULES);
  confirmAccess(vault);
  send();
  const app = await start(code, vault, "en", []);
  t.after(app.stop);
  // No event will come from here on, as if this one had been missed.
  for (const watcher of (app.plugin as unknown as { watched: Map<string, { close(): void }> }).watched.values()) watcher.close();
  send({ summary: "Something else", body: "Unrelated words about breakfast." });
  for (let i = 0; i < 100 && !app.status.text.startsWith("2 "); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(app.status.text, "2 to approve");
});

test("a proposal from another process is noticed without looking for it", async t => {
  const { vault, send } = vaultWith(t, NOTES);
  saveConfig(vault, RULES);
  confirmAccess(vault);
  send();
  const app = await start(code, vault, "en", []);
  t.after(app.stop);
  assert.equal(app.status.text, "1 to approve");
  send({ summary: "Something else", body: "Unrelated words about breakfast." });
  const two = () => app.status.text.startsWith("2 ");
  for (let i = 0; i < 100 && !two(); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(two(), app.status.text);
  assert.match(app.panel.text, /Something else/);

  // So is a change to the rules, which stops every agent until the user confirms it.
  const until = async (text: RegExp) => {
    for (let i = 0; i < 50 && !text.test(app.panel.text); i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.match(app.panel.text, text);
  };
  saveConfig(vault, { ...RULES, exclude: ["Elsewhere"] });
  await until(/not confirmed/);
  writeFileSync(join(vault, ".contextbase/config.json"), "{ nope");
  await until(/Try again/);
  saveConfig(vault, RULES);
  await until(/Something else/);

  // A panel that nobody sees isn't worth reading the vault for. It catches up when it is shown.
  app.panel.shown = false;
  send({ summary: "A third", body: "Entirely different sentence concerning trains." });
  app.plugin.look();
  assert.doesNotMatch(app.panel.text, /A third/);
  app.panel.shown = true;
  app.view.catchUp();
  assert.match(app.panel.text, /A third/);
});

test("an action that fails stays on screen with its reason", async t => {
  const { vault, at, send } = vaultWith(t, NOTES);
  saveConfig(vault, RULES);
  confirmAccess(vault);
  writeFileSync(at("Study/Plan.md"), "# Plan\nIn March.\u202e\u001b[2J\n");
  send();
  const app = await start(code, vault, "zh-TW", []);
  t.after(app.stop);
  app.panel.one("button", "Speaking first").click();
  const el = app.modal().contentEl as El;
  assert.match(el.text, /In March\.\ufffd\ufffd\[2J/); // what could change how a line looks is visible
  writeFileSync(at("Study/Plan.md"), "# Plan\nMoved to May.\n");
  el.querySelector(".contextbase-approve")!.click();
  assert.equal(app.openModals(), 1);
  assert.ok(el.text.startsWith(languages["zh-TW"].outcomes.stale), el.text);
  assert.ok(el.querySelector(".contextbase-approve")!.disabled);

  // A link to a note that is gone must not create it, which is what Obsidian does by default.
  rmSync(at("Study/Plan.md"));
  el.one(".contextbase-link").click();
  assert.deepEqual([app.opened, app.notices.at(-1)], [[], languages["zh-TW"].noNote]);
});
