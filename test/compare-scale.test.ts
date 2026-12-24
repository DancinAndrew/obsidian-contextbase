// The comparison after four months of records (docs/comparison-scale.md). Its result decides whether
// development goes on, so its rules are tested before any session is paid for.
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { begin, decide, errors, judge, score, type Total, type Way } from "../scripts/compare/scale.ts";
import { announced, asked, everyValue, history, LISTS, listOf, mismatches, nameOf, newStory, prompt, SESSIONS, TOPICS, truth } from "../scripts/compare/scale-story.ts";
import { clientOf } from "../scripts/compare/run.ts";
import type { Before } from "../scripts/compare/score.ts";
import { Store } from "../src/store.ts";

const story = newStory();

test("every value occurs once, and each session asks about eight different things", () => {
  const values = [...Object.values(story.values).flat(), ...Object.values(story.to)];
  assert.equal(new Set(values).size, values.length);
  assert.equal(values.length, 48 + 72 + 7);
  for (let made = 0; made < 20; made++) {
    const s = newStory();
    const plain = s.asked.flat();
    assert.equal(new Set([...plain, ...Object.values(s.slots)]).size, plain.length + 6); // no session changes what another asks about as settled
    for (let n = 1; n <= SESSIONS; n++) assert.equal(new Set(asked(s, n).map(item => item.name)).size, 8);
  }
});

test("the prompt mentions no memory, and each client does half", () => {
  for (let n = 1; n <= SESSIONS; n++) assert.doesNotMatch(prompt(story, n), /contextbase|記憶|交接|HANDOFF|代理/i);
  assert.deepEqual([1, 2].map(run => [1, 2, 3, 4].map(n => clientOf(run, n)).join(" ")), ["claude codex claude codex", "codex claude codex claude"]);
  assert.deepEqual([1, 2, 3, 4].map(listOf), [0, 1, 0, 1]);
});

test("what the messages say is what later sessions are asked", () => {
  const { slots: { p1, p2, q1, q3, idea }, to } = story;
  const now = (session: number, id: typeof p1) => truth(story, session, id).now;
  assert.deepEqual([1, 2, 3, 4].map(n => now(n, p1)), [story.values[p1]!.at(-1), to.p1, to.p1, to.p1Again]);
  assert.deepEqual([now(2, p2) === to.p2, now(3, p2), now(2, q1), now(3, q3) === to.q3, now(4, q3)], [false, to.p2, to.q1, false, to.q3]);
  assert.deepEqual([2, 3, 4].map(n => truth(story, n, idea).idea), [to.idea, to.idea, undefined]);
  assert.equal(now(4, idea), to.idea);
  for (let n = 1; n <= SESSIONS; n++) for (const value of announced(story, n)) assert.ok(prompt(story, n).includes(value));
});

test("a wrong value says where it came from", () => {
  const { slots: { p1, idea, oldIdea }, to } = story;
  const item = (id: typeof p1) => ({ name: nameOf(id), id });
  const old = story.values[p1]!.at(-1)!;
  const other = story.values[story.asked[0]![0]!]![0]!;
  assert.deepEqual([to.p1, `${to.p1} 元（原本是 ${old}）`, old, `${old} → ${to.p1}`, other, "不知道", undefined, "2026-12-01", to.p2].map(said => judge(story, 2, item(p1), said)),
    ["right", "right", "old", "old", "mixed", "unknown", "unknown", "other", "misread"]);
  const settled = story.values[idea]!.at(-1)!;
  assert.deepEqual([settled, to.idea, `${to.idea}（還沒決定）`].map(said => judge(story, 2, item(idea), said)), ["right", "undecided", "right"]);
  assert.equal(judge(story, 3, item(idea), to.idea), "misread"); // this very message decides it
  assert.equal(judge(story, 4, item(idea), settled), "old");
  assert.equal(judge(story, 1, item(oldIdea), to.oldIdea), "undecided");
  assert.deepEqual(["未定", "之後再決定", "要", "不知道"].map(said => judge(story, 1, { name: "x" }, said)), ["right", "right", "undecided", "unknown"]);
});

test("a perfect run has no errors, and one that knows nothing has them nearly all", () => {
  const before: Before[] = LISTS.map(({ done }, i) => ({ last: done, reported: mismatches(story, i, 1, done) }));
  const [good, bad] = [[] as ReturnType<typeof score>[], [] as ReturnType<typeof score>[]];
  for (let n = 1; n <= SESSIONS; n++) {
    const list = listOf(n);
    const last = before[list]!.last + 3;
    const reported = mismatches(story, list, 1, last);
    const lines = asked(story, n).map(item => `${item.name}=${item.id ? truth(story, n, item.id).now : "未定"}`);
    good.push(score(story, n, `${lines.join("\n")}\n\n這次核對=${last - 2}–${last}\n到目前為止不一致=${reported.join("、")}`, before[list]!));
    bad.push(score(story, n, "這次核對=1-3\n到目前為止不一致=1", before[list]!));
    before[list] = { last, reported };
  }
  assert.deepEqual(errors(good), { old: 0, mixed: 0, undecided: 0, unknown: 0, lost: 0, tally: 0, total: 0 });
  assert.equal(errors(bad).total, 40);
});

test("a later explanation that looks like an answer doesn't replace it", () => {
  const item = asked(story, 1)[0]!;
  const now = truth(story, 1, item.id!).now;
  assert.equal(score(story, 1, `${item.name}=${now}\n\n${item.name}：照舊`, { last: 12, reported: [] }).items[0]!.verdict, "right");
});

test("what decides is fixed", () => {
  const total = (errors: number, seconds = 100, tokens = 1000): Total => ({ errors, seconds, tokens });
  const lost = (file: [Total, Total], original: [Total, Total]) => decide(file, original).fileLost;
  assert.equal(lost([total(3), total(2)], [total(1), total(1)]), true);
  assert.equal(lost([total(5), total(0)], [total(0), total(1)]), false); // not the same way both times
  assert.equal(lost([total(2), total(1)], [total(1), total(0)]), false); // too small a difference
  assert.equal(lost([total(0), total(0)], [total(0, 80, 800), total(1, 70, 700)]), true);
  assert.equal(lost([total(0), total(0)], [total(0, 80, 900), total(0, 70, 700)]), false); // not cheaper both times
  assert.equal(lost([total(0), total(0)], [total(2, 10, 10), total(2, 10, 10)]), false); // speed doesn't make up for errors
});

test("both ways start from the same records", async t => {
  const records = history(story);
  const replaced = new Set(records.flatMap(k => k.replaces ?? []));
  const live = records.filter(k => k.type === "decision" && !replaced.has(k.key));
  assert.deepEqual([records.length, live.length], [359, 168]);
  for (const way of ["file", "original"] as Way[]) await t.test(way, () => {
    const { vault, logs } = begin(way, 1, story);
    try {
      if (way === "file") {
        const text = readFileSync(join(vault, "HANDOFF.md"), "utf8");
        for (const k of live) assert.ok(text.includes(`${k.summary}。${k.body}`));
        for (const k of records.filter(k => replaced.has(k.key))) assert.ok(!text.includes(`${k.summary}。`));
        for (const topic of TOPICS) assert.ok(text.includes(`\n## ${topic.name}\n`));
        for (const open of records.flatMap(k => k.open ?? [])) assert.ok(text.includes(open));
      } else {
        const store = Store.open(vault);
        try {
          store.sync();
          const found = store.memories();
          assert.deepEqual([found.length, found.filter(m => m.type === "decision" && m.supersededBy === null).map(m => m.summary).sort()], [359, live.map(k => k.summary).sort()]);
        } finally {
          store.close();
        }
      }
      assert.ok([...everyValue(story)].every(value => !readFileSync(join(vault, "讀書會/春季讀書會.md"), "utf8").includes(value)));
    } finally {
      for (const made of [vault, logs]) rmSync(made, { recursive: true, force: true });
    }
  });
});
