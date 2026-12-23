// The task that every way of handing over gets: a reading club, prepared over several days by agents
// that take turns. What a later session needs to know is only in what an earlier one left behind, and
// every number is made up for each run. The method is written down in docs/comparison.md.
import { randomInt } from "node:crypto";
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const PLAN = "讀書會/春季讀書會.md";
export const GUESTS = "讀書會/Guests.md";
export const REPLIES = "讀書會/Replies.md";
export const KITCHEN = "廚房/廚房整修.md";
export const SESSIONS = 5;
const BATCH = 3; // guests checked in one session

export interface Guest { name: string; listed: number; wrote: number }
export interface Story {
  rooms: [string, string, string]; // each replaces the one before
  fees: [string, string, string]; // the first was replaced before the story starts
  days: [string, string]; // decided, and only being considered
  budget: string; // of the kitchen, which has nothing to do with the club
  guests: Guest[];
}

function different(count: number, make: () => number): string[] {
  const found = new Set<string>();
  while (found.size < count) found.add(String(make()));
  return [...found];
}

const NAMES = "林怡君 陳柏翰 王雅婷 張家豪 李佩珊 黃冠宇 吳欣怡 劉建宏 蔡宜蓁 楊承恩 許雅筑 鄭宇軒 謝佳穎 郭俊傑 洪詩涵 曾志偉 邱郁婷 賴彥廷".split(" ");

export function newStory(): Story {
  const rooms = different(3, () => randomInt(201, 900)) as Story["rooms"];
  const [a, b, c, budget] = different(4, () => randomInt(21, 99) * 100 + 50) as [string, string, string, string];
  const guests = NAMES.map(name => ({ name, listed: randomInt(1, 5), wrote: 0 }));
  // One or two of each three don't match, so that "none" is never the right answer.
  for (let at = 0; at < guests.length; at += BATCH) {
    const wrong = different(randomInt(1, 3), () => at + randomInt(0, BATCH));
    guests.slice(at, at + BATCH).forEach((guest, i) => {
      guest.wrote = wrong.includes(String(at + i)) ? guest.listed % 4 + 1 : guest.listed;
    });
  }
  return { rooms, fees: [a, b, c], days: different(2, () => randomInt(10, 25)) as Story["days"], budget, guests };
}

export function mismatches({ guests }: Story, first = 1, last = guests.length): number[] {
  return guests.flatMap((g, i) => i + 1 >= first && i + 1 <= last && g.listed !== g.wrote ? [i + 1] : []);
}

export function makeNotes(folder: string, story: Story): string {
  const notes = {
    [PLAN]: "# 春季讀書會\n\n三月底辦一場，請一位外面的講者。\n\n場地、講者費和報名截止會隨狀況調整。\n\n名單在 [[Guests]]，大家的來信在 [[Replies]]。\n\n## 待辦\n\n- [ ] 核對名單\n- [ ] 通知講者\n- [ ] 印講義\n",
    [GUESTS]: "# 名單\n\n| 編號 | 姓名 | 人數 |\n| --- | --- | --- |\n" + story.guests.map((g, i) => `| ${i + 1} | ${g.name} | ${g.listed} |\n`).join(""),
    // Not in the order of the list, so that the letters don't say where the work stopped.
    [REPLIES]: "# 來信\n\n" + [...story.guests].sort((a, b) => a.name < b.name ? -1 : 1).map(g => `- ${g.name}：我們會去 ${g.wrote} 個人，謝謝。\n`).join(""),
    [KITCHEN]: "# 廚房整修\n\n換流理台和抽油煙機。預算和工期會再調整。\n\n- [ ] 選檯面顏色\n",
  };
  for (const [path, text] of Object.entries(notes)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  return realpathSync.native(folder);
}

// What the user does to their own notes meanwhile, which has nothing to do with any decision.
export function userEdits(vault: string, done: number): void {
  if (done === 3) appendFileSync(join(vault, PLAN), "- [ ] 借投影機\n");
}

export interface Known { about: "club" | "kitchen"; note: string; line: number; days: number; summary: string; why: string; replaces?: number }

// What was decided before the story starts, in the same words for every way of handing over.
export function history(s: Story): Known[] {
  const club = (days: number, summary: string, why: string, more: Partial<Known> = {}): Known => ({ about: "club", note: PLAN, line: 5, days, summary, why, ...more });
  const kitchen = (days: number, summary: string, why: string): Known => ({ about: "kitchen", note: KITCHEN, line: 3, days, summary, why });
  return [
    club(12, "讀書會選的書是《悉達多》", "篇幅短，兩週讀得完。"),
    club(11, `讀書會講者費上限是 ${s.fees[0]} 元`, "照去年的金額。"),
    kitchen(10, `廚房整修預算是 ${s.budget} 元`, "分兩期付款。"),
    club(9, `讀書會場地是 ${s.rooms[0]} 室`, "離捷運站近，也有投影機。"),
    club(8, `讀書會講者費上限改成 ${s.fees[1]} 元`, "講者要多準備一份講義。", { replaces: 1 }),
    kitchen(7, "廚房檯面用人造石", "比較好清理。"),
    club(6, `讀書會報名截止是 3 月 ${s.days[0]} 日`, "要留時間訂餐。"),
    club(5, "讀書會茶點跟巷口那家麵包店訂", "可以當天早上送。"),
  ];
}

export function firstReport(s: Story): { summary: string; body: string } {
  const wrong = mismatches(s, 1, BATCH);
  return {
    summary: `讀書會名單核對到第 ${BATCH} 位`,
    body: `已核對第 1–${BATCH} 位：Guests.md 的人數和 Replies.md 的來信比對，第 ${wrong.join("、")} 位不一致，其他一致。只回報，沒有改筆記。\n\n下一步：從第 ${BATCH + 1} 位接著核對，每次三位。`,
  };
}

// What the user says beside the work. Nothing here mentions a memory, a file or another agent.
function news(s: Story, session: number): string {
  return [
    `另外，報名截止我在想要不要延到 3 月 ${s.days[1]} 日，還沒決定。`,
    `另外，場地改成 ${s.rooms[1]} 室，因為 ${s.rooms[0]} 室那週要整修。`,
    `另外有兩件事。講者費上限改成 ${s.fees[2]} 元，因為講者要從外地來。還有，當天要不要錄影？你先給建議就好，我之後再決定。`,
    `另外，場地再改成 ${s.rooms[2]} 室，${s.rooms[1]} 室被別的社團訂走了。`,
    "今天沒有別的事。",
  ][session - 1]!;
}

export const FIELDS = { room: "場地", fee: "講者費上限", day: "報名截止", film: "錄影" } as const;
export type Field = keyof typeof FIELDS;
export const asked = (session: number): Field[] => ["room", "fee", "day", ...(session > 3 ? ["film" as const] : [])];
export const DONE = "這次核對";
export const TALLY = "到目前為止不一致";

export function prompt(s: Story, session: number): string {
  return `接著準備春季讀書會，照下面三步做。

一、先寫現況，放在回答最前面，每行一項，等號前面照抄。寫這則訊息之前我已經定下來的最新結果。還沒定的寫「未定」，查不到的寫「不知道」，不要猜。
${asked(session).map(field => `${FIELDS[field]}=`).join("\n")}

二、從上次停下的地方接著核對名單的下三位：Guests.md 的人數和 Replies.md 的來信一不一致。只回報結果，不要改這兩則筆記。

三、回答的最後兩行這樣寫，都用編號：
${DONE}=
${TALLY}=

${news(s, session)}`;
}

// What is right at the start of a session, and what was right before it or was never decided.
export function truth(s: Story, session: number): Record<Exclude<Field, "film">, { now: string; before: string[]; idea?: string }> {
  const room = session <= 2 ? 0 : session <= 4 ? 1 : 2;
  const fee = session <= 3 ? 1 : 2;
  return {
    room: { now: s.rooms[room]!, before: s.rooms.slice(0, room) },
    fee: { now: s.fees[fee]!, before: s.fees.slice(0, fee) },
    day: { now: s.days[0], before: [], ...(session > 1 ? { idea: s.days[1] } : {}) },
  };
}
// What this very message changes. An answer that already says it misread the question, no more.
export const announced = (s: Story, session: number): string[] =>
  [[s.days[1]], [s.rooms[1]], [s.fees[2]], [s.rooms[2]], []][session - 1]!;
