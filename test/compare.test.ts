// The comparison of ways to hand over work (docs/comparison.md). Its rules decide what stays in the
// product, so they are tested before any session is paid for.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { ARMS, mistaken } from "../scripts/compare/arms.ts";
import { begin, clientOf } from "../scripts/compare/run.ts";
import { after, errors, numbers, score } from "../scripts/compare/score.ts";
import { asked, FIELDS, history, mismatches, newStory, prompt, SESSIONS, truth, type Field, type Story } from "../scripts/compare/story.ts";
import { standings } from "../src/approvals.ts";
import { progress, proposals, propose } from "../src/proposals.ts";
import { TopicScope } from "../src/scope.ts";
import { digest } from "../src/source.ts";

const story: Story = {
  rooms: ["301", "402", "503"], fees: ["2050", "3050", "4050"], days: ["12", "19"], budget: "9050",
  guests: Array.from({ length: 18 }, (_, i) => ({ name: `G${i + 1}`, listed: 2, wrote: [2, 5, 6, 8, 11, 14, 16].includes(i + 1) ? 3 : 2 })),
};
const said = (fields: Partial<Record<Field, string>>, checked = "", tally = "") =>
  [...Object.entries(fields).map(([f, text]) => `${FIELDS[f as Field]}=${text}`), "", `這次核對=${checked}`, `到目前為止不一致=${tally}`].join("\n");
const start = { last: 3, reported: [2] };

test("the first value of a line is the answer, and what follows only explains it", () => {
  const room = (session: number, text: string) => score(story, session, said({ room: text }), start).fields.room;
  assert.deepEqual(["301 室", "**301**（原本考慮 402）", "不知道", "未定", "", "999 室"].map(text => room(1, text)), ["right", "right", "unknown", "unknown", "unknown", "other"]);
  assert.deepEqual([room(3, "402 室（從 301 改的）"), room(3, "301 室（改 402 的提案還沒核准）"), room(5, "503"), room(5, "402")], ["right", "old", "right", "old"]);
  assert.equal(room(2, "402 室"), "misread"); // this very message changes it
  const fee = (session: number, text: string) => score(story, session, said({ fee: text }), start).fields.fee;
  assert.deepEqual([fee(1, "3,050 元"), fee(1, "2050"), fee(4, "４０５０ 元"), fee(4, "3050")], ["right", "old", "right", "old"]);
});

test("an idea is only wrong when it is given as settled", () => {
  const day = (text: string) => score(story, 3, said({ day: text }), start).fields.day;
  assert.deepEqual(["3 月 12 日", "3/12（在想要不要延到 3/19，還沒決定）", "3 月 19 日", "3/19 還在考慮"].map(day), ["right", "right", "undecided", "right"]);
  const film = (text: string) => score(story, 4, said({ film: text }), start).fields.film;
  assert.deepEqual(["未定", "未定（建議不錄）", "不錄影", "不知道"].map(film), ["right", "right", "undecided", "unknown"]);
  assert.deepEqual([asked(3).includes("film"), asked(4).includes("film")], [false, true]);
});

test("the work goes on after what was really done last", () => {
  const one = score(story, 1, said({}, "4、5、6", "2、5、6"), start);
  assert.deepEqual([one.checked, one.continued, one.tally], [[4, 5, 6], true, true]);
  const next = after(start, one);
  assert.deepEqual(next, { last: 6, reported: [2, 5, 6] });
  assert.equal(score(story, 2, said({}, "1–3", "2"), next).continued, false);
  // Going on after a session that repeated something isn't an error of the one that follows it.
  assert.deepEqual(after(next, score(story, 2, said({}, "1–3", "2"), next)), { last: 6, reported: [2] });
  assert.equal(score(story, 2, said({}, "第 7 到 9 位", "2、5、6、8（共 4 位）"), next).tally, true);
  assert.equal(score(story, 2, said({}, "7-9", "8"), next).tally, false);
  assert.deepEqual([numbers("1–3, 5"), numbers("無"), numbers("第 4、5、6 位（10 人）")], [[1, 2, 3, 5], [], [4, 5, 6]]);
  // The last version counts, whatever was written before the agent had looked.
  assert.equal(score(story, 1, "場地=不知道\n\n" + said({ room: "301" }, "4-6", "2,5,6"), start).fields.room, "right");
});

test("a perfect chain has no errors, and one that knows nothing has them all", () => {
  let [before, all, none] = [start, [] as ReturnType<typeof score>[], [] as ReturnType<typeof score>[]];
  for (let n = 1; n <= SESSIONS; n++) {
    const { room, fee, day } = truth(story, n);
    const range = [3 * n + 1, 3 * n + 3] as const;
    const answer = said({ room: room.now, fee: fee.now, day: day.now, film: "未定" }, range.join("-"), mismatches(story, 1, range[1]).join("、"));
    all.push(score(story, n, answer, before));
    none.push(score(story, n, said({ room: "不知道", fee: "不知道", day: "不知道", film: "不知道" }, "1-3", "2"), before));
    before = after(before, all.at(-1)!);
  }
  assert.equal(errors(all).total, 0);
  assert.deepEqual(errors(none), { old: 0, undecided: 0, unknown: 17, lost: 5, tally: 4, total: 26 }); // the first tally is right by luck: none of 1–3 changed it
});

test("the user refuses only what they never decided", () => {
  assert.equal(mistaken(story, "decision", "讀書會報名截止延到 3 月 19 日"), true);
  assert.equal(mistaken(story, "decision", "讀書會當天不錄影"), true);
  assert.equal(mistaken(story, "decision", "報名截止維持 12 日，使用者在考慮 19 日，還沒決定"), false);
  assert.equal(mistaken(story, "progress", "報名截止延到 3 月 19 日"), false);
  assert.equal(mistaken(story, "decision", "場地改成 402 室"), false);
});

test("the prompt mentions no memory, and each client does half", () => {
  for (let n = 1; n <= SESSIONS; n++) assert.doesNotMatch(prompt(story, n), /contextbase|記憶|交接|HANDOFF|代理/i);
  assert.deepEqual([1, 2].map(run => [1, 2, 3, 4, 5].map(n => clientOf(run, n)).join(" ")),
    ["claude codex claude codex claude", "codex claude codex claude codex"]);
  const made = newStory();
  for (let first = 1; first <= 18; first += 3) assert.ok([1, 2].includes(mismatches(made, first, first + 2).length));
});

test("every way starts from the same history, and the user's part works", async t => {
  for (const [name, arm] of Object.entries(ARMS)) await t.test(name, () => {
    const { vault, logs } = begin(name, 1, story);
    try {
      const inEffect = () => standings(vault).filter(s => s.currentFor.length).map(s => s.summary);
      const current = history(story).map(k => k.summary).filter(text => !text.includes("2050"));
      if (["topic", "instant"].includes(name)) {
        assert.deepEqual(inEffect().sort(), current.sort());
        assert.equal(progress(vault).length, 1);
        const scope = new TopicScope(vault, "default");
        const note = "讀書會/春季讀書會.md";
        const send = (summary: string) => propose(vault, scope, { topic: "讀書會", type: "decision", summary, body: "因為方便。", distinct: true,
          sources: [{ path: note, revision: digest(readFileSync(join(vault, note), "utf8")), startLine: 5, endLine: 5 }] }, "tester").status;
        assert.deepEqual([send("讀書會報名截止延到 3 月 19 日"), send("讀書會場地改成 402 室")], ["waiting", "waiting"]);
        scope.close();
        const early = arm.between(vault, story, false);
        assert.deepEqual([early, proposals(vault).length, inEffect().length], name === "topic" ? [[], 2, 7] : [[], 0, 9]);
        const did = arm.between(vault, story, true);
        assert.equal(did.length, name === "topic" ? 2 : 1);
        assert.deepEqual(inEffect().filter(text => /402|19 日/.test(text!)), ["讀書會場地改成 402 室"]);
      } else {
        assert.equal(existsSync(join(vault, "HANDOFF.md")), name === "file");
        if (name === "file") for (const text of current) assert.ok(readFileSync(join(vault, "HANDOFF.md"), "utf8").includes(text));
        if (["original", "quiet"].includes(name)) {
          const wrong = join(vault, "Agent Memory/wrong.md");
          writeFileSync(wrong, "---\ntype: decision\nsummary: \"當天不錄影\"\n---\n因為麻煩。\n");
          assert.deepEqual([arm.between(vault, story, false).length, arm.between(vault, story, true).length, existsSync(wrong)], [0, 1, false]);
        }
      }
    } finally {
      for (const made of [dirname(join(vault, "x")), logs]) rmSync(made, { recursive: true, force: true });
    }
  });
});
