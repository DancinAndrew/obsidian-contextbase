import assert from "node:assert/strict";
import fs, {
  appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { recover, standings, withdraw } from "../src/approvals.ts";
import { confirmAccess, loadConfig, saveConfig, type VaultConfig } from "../src/config.ts";
import { keep, kept } from "../src/ledger.ts";
import { amendment, reconfirm, restore, shownOf } from "../src/reconfirm.ts";
import { digest } from "../src/source.ts";
import { atOnce, during, PLAN, setup } from "./decision-vault.ts";
import { inTerminal, noTerminal } from "./terminal.ts";

const MONDAYS = "Practice speaking on Mondays.";
const FRIDAYS = MONDAYS.replace("Mondays", "Fridays");
const by = { channel: "terminal" } as const;

// One approved decision that cites line 3 of the plan, and what the user does about it later.
function decided(t: TestContext, config?: Partial<VaultConfig>) {
  const s = setup(t, config);
  const { decisionId, path } = s.accept(s.send().operation);
  const id = decisionId!;
  const { vault, at } = s;
  const text = (p = path!) => readFileSync(at(p), "utf8");
  const look = () => amendment(vault, id)!;
  return {
    ...s, id, path: path!, text, look, original: text(),
    records: () => readdirSync(at(".contextbase/decisions/" + id)).length,
    copies: () => readdirSync(at(".contextbase/kept")).map(name => name.replace(".txt", "")).sort(),
    edit: (from: string | RegExp, to: string, p = path!) => writeFileSync(at(p), text(p).replace(from, to)),
    change: () => s.write("Study/Plan.md", PLAN.replace(MONDAYS, FRIDAYS)),
    confirm: (shown = shownOf(look())) => reconfirm(vault, shown, by),
    replace: (revision: number, body: string) =>
      s.send({ summary: "Writing first", body, replaces: { decisionId: id, revision } }).operation!,
    lose: (revision: number) => rmSync(at(`.contextbase/decisions/${id}/${String(revision).padStart(6, "0")}.json`)),
  };
}

test("a changed passage is shown next to the approved one, and the decision counts again once confirmed", t => {
  const { vault, id, path, text, look, original, records, change, confirm, current, write } = decided(t);
  assert.deepEqual([look().canReconfirm, look().canRestore, look().obstacle], [false, false, undefined]);
  assert.match(confirm().reason!, /nothing changed/);
  change();
  const seen = look();
  assert.deepEqual(seen.sources.map(({ sourceId: _, ...rest }) => rest),
    [{ path: "Study/Plan.md", changed: true, approved: MONDAYS, now: { startLine: 3, lines: 1, text: FRIDAYS } }]);
  assert.deepEqual([seen.note.changed, seen.canReconfirm, seen.canRestore], [false, true, false]);
  assert.deepEqual(current(), []);

  const shown = shownOf(seen);
  // Lines above it don't change what it says.
  write("Study/Plan.md", "A new line.\n" + PLAN.replace(MONDAYS, FRIDAYS));
  const done = confirm(shown);
  assert.deepEqual([done.status, done.revision, done.path], ["approved", 2, path]);
  assert.deepEqual(current(), [[id, 2]]);
  assert.equal(text(), original);
  assert.deepEqual(confirm(shown), done);
  assert.equal(records(), 2);
  assert.match(confirm().reason!, /nothing changed/);
  assert.equal(reconfirm(vault, { ...shown, decisionId: "../decisions/" + id }, by).status, "missing");
});

test("a passage is suggested only when it is close and the approved one was kept", t => {
  const { vault, write, look, confirm, accept, send, cite } = decided(t);
  write("Study/Plan.md", "# Plan\nThe exam is in March.\nBuy a bicycle on the way home.\n");
  assert.deepEqual([look().sources[0]!.approved, look().sources[0]!.now, look().canReconfirm, look().obstacle], [MONDAYS, undefined, false, "passage"]);
  assert.equal(confirm().status, "refused");
  // Of several candidates the closest, also when it was wrapped onto another line.
  write("Study/Plan.md", "# Plan\nPractice at home.\n\nPractice speaking\non Fridays.\n\nPractice writing on Sundays.\n");
  assert.deepEqual(look().sources[0]!.now, { startLine: 4, lines: 2, text: "Practice speaking\non Fridays." });

  write("Study/Log.md", "第一週照計畫完成。\n第二天改去宇治，因為下雨。\n");
  const other = accept(send({ summary: "x", body: "Uji.", sources: [cite("Study/Log.md", 2)] }).operation).decisionId!;
  write("Study/Log.md", "第一週照計畫完成。\n今天休息。\n第二天改去嵐山，因為下雨。\n");
  assert.equal(amendment(vault, other)!.sources[0]!.now?.startLine, 3);
});

test("after the note was edited nobody gets the old or the new wording until the user confirms what they saw", t => {
  const { using, id, path, look, edit, confirm, current, records, at } = decided(t);
  using(reader => {
    const said = () => ["recent", "search"].map(tool =>
      JSON.stringify(reader.read({ tool: tool as "recent", topic: "study", query: "examiner partner teacher", kind: "memory" })));
    assert.ok(said().every(s => s.includes("book a partner")));
    edit("book a partner", "ask the teacher");
    const seen = look();
    assert.match(seen.note.approved!, /book a partner/);
    assert.match(seen.note.now!, /ask the teacher/);
    assert.deepEqual([seen.canReconfirm, seen.canRestore], [true, true]);
    assert.ok(said().every(s => !/partner|teacher/.test(s) && s.includes('"needsReview":1')));

    edit("ask the teacher", "ask the teacher twice");
    assert.equal(confirm(shownOf(seen)).status, "stale");
    assert.equal(records(), 1);
    assert.ok(said().every(s => !/partner|teacher/.test(s)));
    const edited = readFileSync(at(path));
    assert.equal(confirm().status, "approved");
    assert.deepEqual(readFileSync(at(path)), edited);
    assert.ok(said().every(s => s.includes("ask the teacher twice") && !s.includes("partner")));
    // Going back to the first wording is one more change, not a return of the first approval.
    edit("ask the teacher twice", "book a partner");
    assert.ok(said().every(s => !/partner|teacher/.test(s)));
  });
  assert.deepEqual(current(), []);
  assert.equal(look().revision, 2);
  assert.equal(confirm().revision, 3);
  assert.deepEqual(current(), [[id, 3]]);
});

test("a passage that changes between the screen and the answer is not confirmed", t => {
  const { change, write, look, confirm, records, vault } = decided(t);
  change();
  const shown = shownOf(look());
  write("Study/Plan.md", PLAN.replace(MONDAYS, "Practice speaking on Sundays."));
  assert.equal(confirm(shown).status, "stale");
  write("Study/Plan.md", PLAN); // even back to the approved one: this is not what was shown
  assert.equal(confirm(shown).status, "stale");
  change();
  const config = loadConfig(vault);
  saveConfig(vault, { ...config, exclude: ["Study/Plan.md"] });
  assert.throws(() => confirm(shown), /access/); // new rules that nobody confirmed
  confirmAccess(vault);
  assert.equal(confirm(shown).status, "stale");
  const seen = look();
  assert.deepEqual([seen.obstacle, seen.canReconfirm], ["source", false]);
  assert.doesNotMatch(JSON.stringify(seen.sources), /Practice/);
  // The same when the note may be read, but no longer belongs to the topic.
  const { topics, ...reading } = config.reading!;
  saveConfig(vault, { ...config, reading: { ...reading, topics: topics.map(topic => ({ ...topic, exclude: ["Study/Plan.md"] })) } });
  confirmAccess(vault);
  assert.deepEqual([look().obstacle, look().sources[0]!.now, look().sources[0]!.approved], ["source", undefined, undefined]);
  assert.equal(records(), 1);
  assert.equal(confirm({ ...shown, revision: 4 }).status, "conflict");
});

test("one profile has to reach every source, and what none reaches is not shown", t => {
  const { vault, send, accept, write } = setup(t);
  const config = loadConfig(vault);
  const allow = (paths: string[]) => {
    saveConfig(vault, { ...config, reading: {
      topics: [{ id: "study", folders: ["Study"], files: ["Diary/Today.md"] }],
      profiles: [{ id: "narrow", allow: ["Study", "Agent Memory"], topics: ["study"] }, { id: "owner", allow: paths, topics: ["study"] }],
    } });
    confirmAccess(vault);
  };
  allow(["."]);
  const sources = [["Study/Plan.md", 3], ["Diary/Today.md", 1]].map(([path, line]) =>
    ({ path: String(path), revision: digest(readFileSync(join(vault, String(path)), "utf8")), startLine: Number(line), endLine: Number(line) }));
  const id = accept(send({ sources }, "owner").operation).decisionId!;
  write("Diary/Today.md", "The exam makes me quite nervous. diarymarker\n");
  assert.equal(amendment(vault, id)!.canReconfirm, true);
  assert.match(JSON.stringify(amendment(vault, id)!.sources), /quite nervous/);
  allow(["Study", "Agent Memory"]);
  assert.equal(amendment(vault, id)!.obstacle, "source");
  assert.doesNotMatch(JSON.stringify(amendment(vault, id)!.sources), /nervous/);
});

test("the note is found where the user moved it, and several copies have to be sorted out first", t => {
  const { id, path, at, look, edit, confirm, current, original, vault, write } = decided(t);
  renameSync(at(path), at("Study/Moved.md"));
  assert.deepEqual([current(), look().path, look().note.changed], [[[id, 1]], "Study/Moved.md", false]);
  edit("book a partner", "ask the teacher", "Study/Moved.md");
  // Two untouched copies are held back as well, and there is nothing to put back.
  const edited = readFileSync(at("Study/Moved.md"), "utf8");
  for (const name of ["Moved", "Copy"]) write(`Study/${name}.md`, original);
  assert.deepEqual([current(), look().note.changed, restore(vault, id, 1).status], [[], false, "refused"]);
  for (const name of ["Moved", "Copy"]) write(`Study/${name}.md`, edited);
  assert.deepEqual([look().obstacle, look().canReconfirm, look().canRestore, look().copies?.sort()],
    ["copies", false, false, ["Study/Copy.md", "Study/Moved.md"]]);
  assert.equal(confirm().status, "refused");
  assert.equal(restore(vault, id, 1).status, "refused");
  rmSync(at("Study/Copy.md"));
  assert.equal(confirm().path, "Study/Moved.md");
  assert.deepEqual(current(), [[id, 2]]);
  assert.ok(!existsSync(at(path)));

  // Where no profile with this topic may read it, confirming would not bring it back.
  edit("ask the teacher", "ask her", "Study/Moved.md");
  const config = loadConfig(vault);
  saveConfig(vault, { ...config, reading: { ...config.reading!, profiles: [config.reading!.profiles[0]!] } });
  confirmAccess(vault);
  renameSync(at("Study/Moved.md"), at("Diary/Moved.md"));
  assert.deepEqual([look().path, look().obstacle, look().canReconfirm], ["Diary/Moved.md", "note", false]);
  // Nor does anything look into a folder that the user excluded.
  saveConfig(vault, { ...config, exclude: ["Diary"] });
  confirmAccess(vault);
  assert.deepEqual([look().path, look().note.now, look().obstacle], ["Study/Moved.md", undefined, "note"]);
  renameSync(at("Diary/Moved.md"), at(path));
  assert.equal(look().canReconfirm, true);

  // Without its decision_id no reader would find it. The approved text can take its place again.
  renameSync(at(path), at("Study/Moved.md"));
  write("Study/Moved.md", original.replace(/^decision_id.*\n/m, ""));
  assert.deepEqual([look().obstacle, look().canReconfirm, look().canRestore], ["note", false, true]);
  assert.match(look().note.now!, /book a partner/);
});

test("rules for what may be in effect hold for a note that the user edited, too", t => {
  const { vault, id, look, edit, confirm, original, path, write, at } = decided(t, { saveDeny: ["secretproject"] });
  const refused = (from: string | RegExp, to: string) => {
    write(path, original);
    edit(from, to);
    return confirm();
  };
  assert.match(refused("book a partner", "book the secretproject").reason!, /out of agent memory/);
  assert.match(refused('topic: "study"', "topic: exam").reason!, /topic, type or expiry/);
  assert.match(refused("type: decision", "type: decision\nexpires: 2030-01-01T00:00:00Z").reason!, /topic, type or expiry/);
  assert.match(refused("decision_revision: 1", "decision_revision: 7").reason!, /missing from the records/);
  assert.match(refused("type: decision", "type: decision\nstatus: withdrawn").reason!, /missing from the records/);
  // A word that was barred after the approval keeps the old text from being written again.
  edit(/^status.*\n/m, "");
  edit("book a partner", "ask her");
  saveConfig(vault, { ...loadConfig(vault), saveDeny: ["partner"] });
  confirmAccess(vault);
  assert.equal(look().canRestore, true);
  assert.match(restore(vault, id, 1).reason!, /out of agent memory/);
  assert.match(readFileSync(at(path), "utf8"), /ask her/);
  assert.equal(confirm().status, "approved");
});

test("an expired decision can only be withdrawn", t => {
  const { vault, send, accept, at } = setup(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-23T08:00:00Z") });
  const { decisionId, path } = accept(send({ expires: "2026-12-24T08:00:00Z" }).operation);
  appendFileSync(at(path!), "more\n");
  const look = () => amendment(vault, decisionId!)!;
  assert.deepEqual([look().canReconfirm, look().canRestore], [true, true]);
  t.mock.timers.setTime(Date.parse("2026-12-24T08:00:00Z"));
  assert.deepEqual([look().canReconfirm, look().canRestore, look().obstacle], [false, false, "expired"]);
  assert.equal(reconfirm(vault, shownOf(look()), by).status, "refused");
  assert.equal(restore(vault, decisionId!, 1).status, "refused");
  assert.equal(withdraw(vault, decisionId!, 1, by).status, "withdrawn");
  assert.equal(amendment(vault, decisionId!), undefined);
});

test("in separate processes, either the reconfirmation or one replacement wins", async t => {
  const { vault, id, change, look, replace, current, records } = decided(t);
  change();
  const shown = shownOf(look());
  const rivals = Array.from({ length: 4 }, (_, i) => replace(1, `Rival plan number ${i} with its own reason.`));
  const results = await atOnce(vault, [shown, ...rivals, shown]);
  const wins = results.map(status => status === "approved");
  // Both reconfirmations are the same request, so they win or lose together.
  assert.equal(wins[0], wins[5], results.join());
  assert.equal(wins.slice(0, 5).filter(Boolean).length, 1, results.join());
  assert.ok(results.every(status => ["approved", "conflict"].includes(status)), results.join());
  assert.equal(records(), 2);
  assert.deepEqual(current(), [[id, 2]]);
});

test("whoever comes second is told what happened, wherever the two meet", async t => {
  // While the rules are read again, while the notes are, and at the last moment.
  for (const place of ["config.json", "Study/Plan.md", "Speaking before writing.md"]) {
    await t.test(`the same confirmation, ${place}`, t => {
      const { change, look, confirm, records } = decided(t);
      change();
      const shown = shownOf(look());
      const rival = () => assert.equal(confirm(shown).status, "approved");
      const { status, revision } = during(t, place, rival, () => confirm(shown));
      assert.deepEqual([status, revision, records()], ["approved", 2, 2]);
    });
    await t.test(`a replacement, ${place}`, t => {
      const { change, look, confirm, replace, accept, records } = decided(t);
      change();
      const shown = shownOf(look());
      const operation = replace(1, "Swapped: the partner is away until February.");
      const rival = () => assert.equal(accept(operation).status, "approved");
      assert.equal(during(t, place, rival, () => confirm(shown)).status, "conflict");
      assert.equal(records(), 2);
    });
  }
  // Without a rival it is the user's own edit, and that has to be looked at again.
  await t.test("an edit", t => {
    const { change, look, confirm, write } = decided(t);
    change();
    const shown = shownOf(look());
    const edit = () => write("Study/Plan.md", PLAN.replace(MONDAYS, FRIDAYS + " And later."));
    assert.equal(during(t, "config.json", edit, () => confirm(shown)).status, "stale");
  });
});

test("stopping right after the record leaves nothing that a later run doesn't finish, however often", t => {
  const { vault, at, id, path, text, original, change, edit, look, confirm, current, copies, replace, accept } = decided(t);
  const state = (name: string) => at("../" + vault.split("/").at(-1) + "-" + name);
  t.after(() => ["kept", "note"].forEach(name => rmSync(state(name), { recursive: true, force: true })));
  // Puts the copies and the note back as they were before the step, so only its record remains.
  const interrupted = (step: () => { status: string }) => {
    cpSync(at(".contextbase/kept"), state("kept"), { recursive: true });
    copyFileSync(at(path), state("note"));
    assert.equal(step().status === "approved" || step().status === "withdrawn", true);
    const finished = { copies: copies(), text: text() };
    cpSync(state("kept"), at(".contextbase/kept"), { recursive: true });
    copyFileSync(state("note"), at(path));
    return finished;
  };
  const settled = (finished: { copies: string[]; text: string }) => {
    for (let i = 0; i < 2; i++) {
      recover(vault);
      assert.deepEqual({ copies: copies(), text: text() }, finished);
    }
  };
  change();
  const first = shownOf(look());
  const passageOnly = interrupted(() => confirm(first));
  assert.deepEqual(current(), [[id, 2]]);
  settled(passageOnly);
  // The first record names this very note, and must not get it marked as ended.
  assert.equal(text(), original);
  assert.deepEqual(copies(), [digest(original), digest(FRIDAYS)].sort());

  edit("book a partner", "ask the teacher");
  const second = shownOf(look());
  settled(interrupted(() => confirm(second)));
  assert.deepEqual(current(), [[id, 3]]);
  // Not even when the user puts the first wording back by hand.
  const edited = text();
  writeFileSync(at(path), original);
  recover(vault);
  assert.equal(text(), original);
  assert.deepEqual(current(), []);
  writeFileSync(at(path), edited);

  const operation = replace(3, "Swapped: the partner is away until February.");
  const replaced = interrupted(() => accept(operation));
  assert.match(replaced.text, /^status: superseded$/m);
  assert.deepEqual(current(), [[id, 4]]);
  settled(replaced);
});

test("ending a reconfirmed decision marks its note where it is now, and losing the last record brings nothing back", async t => {
  const endings: Record<string, (d: ReturnType<typeof decided>) => string> = {
    replace: d => {
      const last = d.accept(d.replace(2, "Swapped: the partner is away until February."));
      assert.equal(last.revision, 3);
      return "superseded";
    },
    withdraw: d => {
      assert.equal(withdraw(d.vault, d.id, 2, by).status, "withdrawn");
      return "withdrawn";
    },
  };
  const edits: Record<string, (d: ReturnType<typeof decided>) => string> = {
    "unchanged note": d => { d.change(); return d.path; },
    // Written by another editor, with a property that means something else to the user.
    "edited note": d => {
      writeFileSync(d.at(d.path), d.original.replace("type: decision", "type: decision\nstatus: done").replaceAll("\n", "\r\n"));
      return d.path;
    },
    "note moved before": d => { d.change(); renameSync(d.at(d.path), d.at("Study/Moved.md")); return "Study/Moved.md"; },
    "note moved after": d => { d.change(); return "Study/Moved.md"; },
  };
  for (const [name, prepare] of Object.entries(edits)) for (const [ending, end] of Object.entries(endings)) {
    await t.test(`${name}, ${ending}`, t => {
      const d = decided(t);
      const where = prepare(d);
      assert.equal(d.confirm().status, "approved");
      if (!existsSync(d.at(where))) renameSync(d.at(d.path), d.at(where));
      const before = d.text(where);
      const status = end(d);
      const after = d.text(where);
      assert.match(after, new RegExp(`^${name === "edited note" ? "decision_status" : "status"}: ${status}\\r?$`, "m"));
      // The text itself starts by saying so, set apart from what was approved.
      const notice = ending === "replace" ? "Replaced by \\[\\[Agent Memory/[^\\]]+ Writing first\\]\\]\\." : "The user withdrew it\\.";
      assert.match(after, new RegExp(`\\n---\\r?\\n> \\[!warning\\] No longer in effect\\. ${notice}\\r?\\n\\r?\\nSpeaking first`));
      assert.match(after, /^---\r?\n(?:decision_)?status: /); // and it is the first of the properties
      const added = /^(?:(?:decision_)?status: (?:superseded|withdrawn)|superseded_by: .*|> \[!warning\] .*\r?\n)\r?\n/gm;
      assert.equal(after.replace(added, ""), before);
      if (name === "edited note") assert.doesNotMatch(after, /[^\r]\n/);
      assert.equal(after.match(added)!.length, ending === "replace" ? 3 : 2);
      recover(d.vault);
      assert.equal(d.text(where), after);
      d.lose(3);
      assert.deepEqual(d.current(), []);
      assert.deepEqual([d.look().canReconfirm, d.look().canRestore, d.look().obstacle], [false, false, "records"]);
    });
  }
});

test("a lost reconfirmation never brings back an older wording, only what the user approved word for word", t => {
  const { id, path, text, look, change, edit, confirm, current, lose, write, original } = decided(t);
  change();
  assert.equal(confirm().revision, 2);
  // The note is unchanged and the chain before it is whole, so only the passage tells.
  lose(2);
  assert.deepEqual(current(), []);
  assert.deepEqual([look().revision, look().obstacle], [1, "passage"]); // its copy is gone, so nothing is suggested
  // With the first passage back as well, note and evidence are exactly what revision 1 approved.
  write("Study/Plan.md", PLAN);
  assert.deepEqual([current(), text()], [[[id, 1]], original]);

  // With an edited note no source can bring the earlier wording back.
  edit("book a partner", "ask the teacher");
  assert.equal(confirm().revision, 2);
  lose(2);
  assert.deepEqual(current(), []);
  assert.equal(look().canRestore, false); // the copy went when the edit was confirmed
  assert.match(text(path), /ask the teacher/);
});

test("lost records are never repaired from a copy or from an older note", t => {
  const { vault, id, original, at, look, replace, accept, lose, text } = decided(t);
  const second = accept(replace(1, "Swapped: the partner is away until February."));
  keep(vault, original); // as if the replacement had been interrupted before it was dropped
  lose(2);
  assert.deepEqual([look().obstacle, look().canReconfirm, look().canRestore], ["records", false, false]);
  rmSync(at(second.path!));
  assert.match(text(), /^status: superseded$/m);
  assert.deepEqual([look().obstacle, look().canReconfirm, look().canRestore], ["records", false, false]);
  assert.equal(restore(vault, id, 1).status, "refused");
});

test("an edited current note is told apart from the notes of revisions it replaced", t => {
  const { vault, look, edit, replace, accept, text, at, confirm, current, id } = decided(t);
  edit("book a partner", "ask the teacher");
  const mine = text();
  const second = accept(replace(1, "Swapped: the partner is away until February.")).path!;
  // It would look as if it still held, so it is marked too. The user's own words stay.
  const [notice] = /> \[!warning\] No longer in effect\. Replaced by .*\n\n/.exec(text())!;
  assert.equal(text().replace(notice, "").replace(/^(?:status|superseded_by): .*\n/gm, ""), mine);
  assert.doesNotMatch(text(second), /No longer in effect/);
  const marked = text();
  assert.deepEqual([look().path, look().copies, look().note.changed], [second, undefined, false]);
  edit("until February", "until March", second);
  assert.equal(confirm().status, "approved");
  assert.deepEqual(current(), [[id, 3]]);
  edit("until March", "until May", second);
  assert.deepEqual([look().path, look().canReconfirm], [second, true]);
  assert.equal(standings(vault)[0]!.revision, 3);
  // Marked once, however many versions follow. One that claims to be newer is for the user to judge.
  const newer = text(second).replace("decision_revision: 2", "decision_revision: 9");
  writeFileSync(at("Study/Newer.md"), newer);
  accept(replace(3, "Swapped back: the partner returned."));
  assert.deepEqual([text(), text("Study/Newer.md")], [marked, newer]);
  assert.match(text(second), /No longer in effect[\s\S]*until May/);
});

test("copies of approved wording go when no decision needs them, and nothing depends on them", t => {
  const { vault, id, original, at, copies, send, accept, change, look, confirm, current, edit, path } = decided(t);
  assert.deepEqual(copies(), [digest(original), digest(MONDAYS)].sort());
  assert.equal(kept(vault, digest(original)), original);
  const other = accept(send({ summary: "Keep the log", body: "It shows which week slipped." }).operation);
  assert.equal(copies().length, 3); // both cite the same passage
  assert.equal(withdraw(vault, other.decisionId!, 1, by).status, "withdrawn");
  assert.deepEqual(copies(), [digest(original), digest(MONDAYS)].sort());

  // Damaged, missing, or with no place to be: only the comparison suffers.
  const shelf = at(".contextbase/kept");
  writeFileSync(join(shelf, digest(MONDAYS) + ".txt"), "something else");
  assert.deepEqual(current(), [[id, 1]]);
  change();
  assert.deepEqual([look().sources[0]!.approved, look().sources[0]!.now, look().obstacle], [undefined, undefined, "passage"]);
  keep(vault, MONDAYS);
  assert.equal(look().sources[0]!.approved, MONDAYS);
  assert.equal(confirm().status, "approved");
  rmSync(shelf, { recursive: true });
  assert.deepEqual(current(), [[id, 2]]);
  edit("book a partner", "ask the teacher");
  assert.deepEqual([look().note.approved, look().canRestore, look().canReconfirm], [undefined, false, true]);
  assert.match(restore(vault, id, 2).reason!, /no copy/);
  writeFileSync(shelf, "in the way");
  assert.equal(confirm().status, "approved");
  assert.deepEqual(current(), [[id, 3]]);
  const last = accept(send({ summary: "Another", body: "Approved without a place for copies.", replaces: { decisionId: id, revision: 3 } }).operation);
  assert.equal(last.status, "approved");
  assert.equal(withdraw(vault, id, 4, by).status, "withdrawn");
  assert.ok(existsSync(at(path)));
});

test("no record appears before the copies of what it approves", t => {
  const { vault, id, original, change, look, confirm, replace, accept, text } = decided(t);
  const seen: string[] = [];
  const link = fs.linkSync;
  const mock = t.mock.method(fs, "linkSync", (from: string, to: string) => {
    if (to.includes("/decisions/")) {
      const { note, sources } = JSON.parse(readFileSync(from, "utf8"));
      seen.push(kept(vault, note) ?? "none", ...sources.map((s: { passage: string }) => kept(vault, s.passage) ?? "none"));
    }
    link(from, to);
  });
  syncBuiltinESMExports();
  try {
    change();
    confirm(shownOf(look()));
    const second = accept(replace(2, "Swapped: the partner is away until February."));
    assert.deepEqual(seen, [original, FRIDAYS, text(second.path!), FRIDAYS]);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(look().decisionId, id);
});

test("whoever loses the race leaves no copies behind", t => {
  const { vault, change, look, confirm, copies, edit, text } = decided(t);
  change();
  edit("book a partner", "ask the teacher");
  const shown = shownOf(look());
  const before = copies();
  const link = fs.linkSync;
  // Another writer takes the next revision at the last moment.
  const mock = t.mock.method(fs, "linkSync", (from: string, to: string) => {
    if (to.endsWith("000002.json")) writeFileSync(to, "{}");
    link(from, to);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(confirm(shown).status, "conflict");
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(kept(vault, digest(text())), undefined);
  assert.ok(copies().length <= before.length);
});

test("restoring puts the approved note back and never loses the edited one", t => {
  const { vault, at, id, path, text, edit, original, current, records, look } = decided(t);
  assert.deepEqual(restore(vault, id, 1), { status: "approved", decisionId: id, revision: 1, path });
  const versions = ["ask the teacher", "ask her"].map(words => {
    edit("book a partner", words);
    const edited = text();
    const done = restore(vault, id, 1);
    assert.equal(done.status, "approved");
    assert.match(done.kept!, /^\.contextbase\/replaced\/.*Speaking before writing.*\.md$/);
    assert.deepEqual([readFileSync(at(done.kept!), "utf8"), text(), current()], [edited, original, [[id, 1]]]);
    return done.kept;
  });
  assert.notEqual(versions[0], versions[1]);
  assert.equal(records(), 1);

  rmSync(at(path));
  assert.deepEqual([look().note.now, look().canReconfirm, look().canRestore], [undefined, false, true]);
  assert.deepEqual(restore(vault, id, 1), { status: "approved", decisionId: id, revision: 1, path });
  assert.equal(text(), original);

  // Where the user moved it, not where it was approved.
  mkdirSync(at("Study/Sub"));
  renameSync(at(path), at("Study/Sub/Moved.md"));
  appendFileSync(at("Study/Sub/Moved.md"), "more\n");
  assert.equal(restore(vault, id, 1).path, "Study/Sub/Moved.md");
  assert.deepEqual([existsSync(at(path)), text("Study/Sub/Moved.md"), current()], [false, original, [[id, 1]]]);
  assert.equal(restore(vault, id, 2).status, "conflict");
  assert.equal(restore(vault, "0".repeat(32), 1).status, "missing");
});

test("a restore that fails halfway leaves the edited text somewhere and says where", t => {
  const { vault, at, id, path, text, edit, original } = decided(t);
  edit("book a partner", "ask the teacher");
  const edited = text();
  const failing = (name: "linkSync" | "renameSync", work: () => void) => {
    const mock = t.mock.method(fs, name, () => { throw new Error("disk trouble"); });
    syncBuiltinESMExports();
    try {
      work();
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
    }
  };
  failing("renameSync", () => {
    const result = restore(vault, id, 1);
    assert.deepEqual([result.status, result.kept, text()], ["incomplete", undefined, edited]);
    assert.match(result.reason!, /disk trouble.*not touched/);
    assert.deepEqual(readdirSync(at(".contextbase/replaced")), []);
  });
  failing("linkSync", () => {
    const result = restore(vault, id, 1);
    assert.equal(result.status, "incomplete");
    assert.match(result.reason!, new RegExp(`disk trouble.*safe in ${result.kept!.replaceAll(".", "\\.")}`));
    assert.equal(readFileSync(at(result.kept!), "utf8"), edited);
    assert.ok(!existsSync(at(path)));
  });
  assert.equal(restore(vault, id, 1).status, "approved");
  assert.equal(text(), original);
  assert.equal(readdirSync(at(".contextbase/replaced")).length, 1);

  // A folder in the way is not a version of the note.
  rmSync(at(path));
  mkdirSync(at(path));
  assert.deepEqual([restore(vault, id, 1).status, existsSync(at(path))], ["incomplete", true]);
});

test("the commands show both versions and take only the code for what they showed", { skip: noTerminal }, t => {
  const { vault, id, path, text, change, edit, current, original, at, records } = decided(t);
  const run = (command: string, answer: string | ((screen: string) => string)) =>
    inTerminal([command, ...(command === "decisions" ? [] : [id.slice(0, 12)]), "--vault", vault], { answer });
  const code = (screen: string) => /Type ([a-f0-9]{6}) to confirm/.exec(screen)![1]!;
  assert.match(run("reconfirm", "").output, /nothing changed/);
  assert.match(run("restore-note", "").output, /as you approved it/);

  change();
  assert.match(run("decisions", "").output, new RegExp(`Speaking before writing[\\s\\S]*held back from default[\\s\\S]*reconfirm ${id.slice(0, 12)}`));
  const wrong = run("reconfirm", id.slice(0, 6));
  assert.equal(wrong.code, 1);
  assert.match(wrong.output, /book a partner[\s\S]*\| Practice speaking on Mondays[\s\S]*line 3:\n {2}\| Practice speaking on Fridays[\s\S]*Nothing was changed/);
  assert.deepEqual([current(), records()], [[], 1]);
  let first = "";
  const late = run("reconfirm", screen => {
    first = code(screen);
    edit("book a partner", "ask the \u001b[2Kteacher");
    return first;
  });
  assert.deepEqual([late.code, records()], [1, 1]);
  assert.match(late.output, /^stale/m);
  const done = run("reconfirm", screen => {
    assert.notEqual(code(screen), first);
    assert.ok(screen.includes("| Speaking first, because the examiner slot was moved forward. Next: ask the \ufffd[2Kteacher"));
    return code(screen);
  });
  assert.deepEqual([done.code, current()], [0, [[id, 2]]]);

  const confirmed = text();
  edit("teacher", "tutor");
  assert.match(run("decisions", "").output, new RegExp(`reconfirm ${id.slice(0, 12)}[\\s\\S]*restore-note ${id.slice(0, 12)}[\\s\\S]*withdraw ${id.slice(0, 12)}`));
  assert.equal(run("restore-note", "yes").code, 1);
  assert.match(text(), /tutor/);
  const back = run("restore-note", code);
  assert.equal(back.code, 0);
  assert.match(back.output, /teacher[\s\S]*moves to \.contextbase\/replaced\/[\s\S]*tutor[\s\S]*restored: .*\nYour version is now \.contextbase\/replaced\//);
  assert.deepEqual([text(), current()], [confirmed, [[id, 2]]]);
  assert.notEqual(confirmed, original);
  assert.equal(inTerminal(["reconfirm", id, "--yes", "--vault", vault], { answer: "" }).code, 2);
  assert.ok(existsSync(at(path)));
});
