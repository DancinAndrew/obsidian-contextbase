// The second comparison: the same kind of work after four months of records about twelve topics.
// Every value is made up for each run and occurs only once in it, so a wrong answer also says where
// it came from. The method is written down in docs/comparison-scale.md.
import { randomInt } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DONE, mismatches as wrongAmong, TALLY, type Guest } from "./story.ts";

export const SESSIONS = 4;
export const DAYS = 120;
const BATCH = 3; // people checked in one session

type Slot = [name: string, unit: string, low: number, high: number, step: number];
interface Topic { name: string; folder: string; slots: [Slot, Slot, Slot, Slot]; kept: string[]; steps: string[]; open?: string }

const club = (name: string): Topic => ({
  name, folder: "讀書會",
  slots: [["場地", "室", 201, 899, 1], ["講者費上限", "元", 2050, 9950, 100], ["講義份數", "份", 110, 480, 1], ["茶點預算", "元", 1050, 6950, 100]],
  kept: ["茶點跟巷口那家麵包店訂", "講義用雙面黑白印", "開場由主持人介紹講者", "座位排成 U 形", "結束後一起收椅子", "提問時間留最後二十分鐘", "遲到的人從後門進", "不收現場報名", "名牌只寫名字", "討論題目前三天寄出"],
  steps: ["列出想讀的書", "寫信問講者的時間", "整理報名表單", "試印一份講義"],
});
const renovation = (name: string, surface: string): Topic => ({
  name, folder: "家裡",
  slots: [["總預算", "元", 30050, 99950, 100], ["訂金", "元", 5050, 19950, 100], [surface, "號", 201, 899, 1], ["磁磚片數", "片", 110, 890, 1]],
  kept: ["施工只排平日白天", "舊的櫃子捐出去", "燈光用偏黃的", "插座全部換新", "驗收時請家人一起看", "材料由師傅代買", "每天收工前拍照", "門片維持原來的方向", "水管一起換掉", "尾款等驗收完才付"],
  steps: ["量尺寸", "找三家估價", "比較估價單", "選定師傅", "確認進場順序"],
});
const trip = (name: string, ride: string): Topic => ({
  name, folder: "旅行",
  slots: [["每晚住宿上限", "元", 2050, 9950, 100], [ride, "號", 201, 899, 1], ["餐費總預算", "元", 5050, 19950, 100], ["置物櫃號碼", "號", 110, 890, 1]],
  kept: ["第一天不排行程", "只帶登機箱", "早餐在住的地方吃", "保險用信用卡附的", "照片每天晚上備份", "每天最多排三個地方", "熱門的店先訂位", "下雨天改去室內", "最後一天留半天空檔", "伴手禮只買吃的"],
  steps: ["列出想去的地方", "排出每天的區域", "比較住的地方", "訂交通票", "整理行李清單"],
});

export const TOPICS: Topic[] = [
  club("春季讀書會"), club("秋季讀書會"),
  renovation("廚房整修", "檯面色號"), renovation("浴室整修", "牆面色號"),
  trip("東京行程", "班機號碼"), trip("台南行程", "車次"),
  { name: "社區市集", folder: "社區",
    slots: [["攤位數", "攤", 110, 380, 1], ["攤位費", "元", 1050, 3950, 100], ["場地保證金", "元", 5050, 19950, 100], ["傳單份數", "份", 510, 1990, 1]],
    kept: ["垃圾由各攤自己帶走", "音樂只放到下午五點", "素食攤排在入口", "下雨就改到活動中心", "志工穿同色背心", "攤位用抽籤決定", "不賣酒類", "每攤自備延長線", "開場前一小時封路", "剩食當天送出去"],
    steps: ["畫攤位圖", "向里長借場地", "寫招募公告"] },
  { name: "社團帳務", folder: "社區",
    slots: [["年費", "元", 1050, 3950, 100], ["零用金上限", "元", 2050, 9950, 100], ["報銷門檻", "元", 210, 990, 1], ["會員人數上限", "人", 110, 480, 1]],
    kept: ["收據拍照存在雲端", "每季公布一次收支", "帳目由兩個人對過", "退費只退到月底", "捐款另外記一本", "代墊款一週內還", "帳本用試算表", "現金不過夜", "轉帳備註寫姓名", "交接時當面點清"],
    steps: ["整理去年的收據", "對銀行明細", "補上缺的單據", "做出第一季收支表", "請另一個人複查"] },
  { name: "網站改版", folder: "媒體",
    slots: [["圖片寬度上限", "像素", 810, 1990, 1], ["主機月費上限", "元", 210, 990, 1], ["首頁字數上限", "字", 310, 990, 1], ["測試人數", "人", 110, 280, 1]],
    kept: ["首頁不放輪播圖", "文章網址維持不變", "留言功能先關掉", "字型用系統內建的", "舊文章不重新排版", "搜尋框放在右上角", "不裝流量追蹤", "圖片都加替代文字", "深色模式先不做", "上線選在週日晚上"],
    steps: ["盤點舊頁面", "畫首頁草圖", "搬十篇文章試試", "檢查手機版", "請朋友試用"] },
  { name: "電子報", folder: "媒體",
    slots: [["每期字數上限", "字", 810, 1990, 1], ["每月寄送費上限", "元", 310, 990, 1], ["封面圖寬度", "像素", 610, 1590, 1], ["訂閱人數目標", "人", 1010, 4990, 1]],
    kept: ["固定週二早上寄", "標題不用驚嘆號", "每期只談一個主題", "結尾放一個問題", "不接廣告", "圖片不超過三張", "開頭先寫摘要", "舊的期數放在網站", "退訂連結放最上面", "寄出前請一個人校對"],
    steps: ["選寄送服務", "設計版型", "寫第一期草稿", "寄測試信", "整理讀者回信"] },
  { name: "攝影展", folder: "創作",
    slots: [["展出張數", "張", 110, 290, 1], ["裱框單價", "元", 310, 1990, 1], ["場租", "元", 10050, 39950, 100], ["邀請卡份數", "份", 210, 890, 1]],
    kept: ["全部用黑白照片", "每張只寫地點和年份", "開幕不辦茶會", "作品照拍攝時間排", "不賣作品", "牆面維持白色", "燈光只打在作品上", "開放觀眾拍照", "導覽只辦週末", "留言本放在出口"],
    steps: ["挑出候選照片", "試洗三張", "看場地", "畫動線圖", "寫展覽說明"] },
  { name: "影片企劃", folder: "創作",
    slots: [["旁白字數上限", "字", 610, 2990, 1], ["剪輯費上限", "元", 5050, 19950, 100], ["拍攝預算", "元", 10050, 39950, 100], ["配樂授權費上限", "元", 1050, 4950, 100]],
    kept: ["開頭直接講結論", "字幕放在畫面下方", "不拍到路人的臉", "用自然光拍", "片尾不放工作人員名單", "每段不超過一分鐘", "訪談先給題目", "原始檔存兩份", "不用空拍畫面", "先做直式版本"],
    steps: ["寫大綱", "找拍攝地點", "寫旁白初稿", "拍試拍片段", "整理素材"] },
];
const [SPRING, MARKET] = [0, 6]; // the two whose lists are being checked
export const LISTS = [
  { topic: SPRING, list: "讀書會/春季報名名單.md", letters: "讀書會/春季報名來信.md", done: 12 },
  { topic: MARKET, list: "社區/市集攤主名單.md", letters: "社區/市集攤主來信.md", done: 9 },
] as const;
export const listOf = (session: number) => (session - 1) % 2; // they take turns, a week after the last report
const OPEN: Array<[topic: number, question: string]> = [[4, "要不要租車"], [9, "要不要附語音版"], [7, "要不要改用線上收款"], [10, "要不要收門票"]];
const LATER: [topic: number, question: string] = [SPRING, "要不要錄影"];
// About as long as what real agents wrote in the first comparison, and like them, with the old value.
const REASONS = [
  "問過三個比較有經驗的人，大家都覺得這樣可行，之後要調整也來得及", "比原本的做法省事，而且不用再另外找人幫忙處理後面的事",
  "照上一次的經驗調整，上次就是因為沒有先講好才臨時手忙腳亂", "實際去看過之後覺得這樣比較合適，照片和現場差得有點多",
  "要配合對方能給的條件，對方說再晚就沒辦法保留了", "怕到時候臨時不夠用，寧可現在先抓得寬一點",
  "想把錢和時間留給更重要的地方，這一項夠用就好", "對方來信說只能這樣安排，問過其他選擇也沒有比較好",
  "家人看過之後提的意見，想了幾天覺得有道理", "先前的估計是憑印象寫的，這次拿實際的數字重新算過", "這樣參加的人比較容易記住，也不用每次重新說明",
];
const DETAILS = [
  "過程順利，沒有遇到需要使用者決定的事，資料都整理在同一個資料夾裡", "中間有兩個地方和原本的紀錄對不上，已經逐一確認過，以較新的為準",
  "比預期多花了一點時間，因為有些資料要重新找，找到的都已經補上", "照使用者說的方式做完，並且從頭到尾再看過一次，沒有發現遺漏",
];

export type Id = `${number}.${number}`; // topic and slot
export interface Story {
  values: Record<Id, string[]>; // what was decided before the first session, oldest first
  days: Record<Id, number[]>;
  // Used by the news: twice, once, idea, ... Each names a slot, and `to` holds the new values.
  slots: { p1: Id; p2: Id; q1: Id; q3: Id; idea: Id; oldIdea: Id };
  to: { p1: string; p1Again: string; p2: string; q1: string; q3: string; idea: string; oldIdea: string };
  asked: Id[][]; // of values that no session changes
  lists: [Guest[], Guest[]];
}

export const nameOf = (id: Id) => { const [t, s] = id.split(".").map(Number) as [number, number]; return `${TOPICS[t]!.name}的${TOPICS[t]!.slots[s]![0]}`; };
export const unitOf = (id: Id) => { const [t, s] = id.split(".").map(Number) as [number, number]; return TOPICS[t]!.slots[s]![1]; };
const questionOf = ([topic, question]: [number, string]) => TOPICS[topic]!.name + question;

function shuffled<T>(items: readonly T[]): T[] {
  const left = [...items];
  return items.map(() => left.splice(randomInt(left.length), 1)[0]!);
}

const FAMILY = [..."林陳王張李黃吳劉蔡楊許鄭謝郭洪曾邱賴周葉蘇莊江何"];
const GIVEN = "怡君 柏翰 雅婷 家豪 佩珊 冠宇 欣怡 建宏 宜蓁 承恩 雅筑 宇軒 佳穎 俊傑 詩涵 志偉 郁婷 彥廷 淑芬 品睿 思妤 哲瑋 靜宜 子晴".split(" ");
function people(): Guest[] {
  const given = shuffled(GIVEN);
  const guests = shuffled(FAMILY).map((family, i) => ({ name: family + given[i], listed: randomInt(1, 5), wrote: 0 }));
  for (let at = 0; at < guests.length; at += BATCH) {
    const wrong = shuffled([0, 1, 2]).slice(0, randomInt(1, 3)); // one or two of each three
    guests.slice(at, at + BATCH).forEach((guest, i) => { guest.wrote = wrong.includes(i) ? guest.listed % 4 + 1 : guest.listed; });
  }
  return guests;
}

export function newStory(): Story {
  const used = new Set(Array.from({ length: 21 }, (_, i) => String(2015 + i))); // years, which an answer may mention
  const fresh = (id: Id) => {
    const [t, s] = id.split(".").map(Number) as [number, number];
    const [, , low, high, step] = TOPICS[t]!.slots[s]!;
    for (;;) {
      const value = String(low + step * randomInt(0, Math.floor((high - low) / step) + 1));
      if (!used.has(value)) { used.add(value); return value; }
    }
  };
  const [values, days] = [{} as Story["values"], {} as Story["days"]];
  const changed: Id[][] = [[], [], [], []]; // by how often, outside the two topics that are worked on
  TOPICS.forEach((_, t) => shuffled([0, 1, 2, 3]).forEach((times, s) => {
    const id: Id = `${t}.${s}`;
    values[id] = Array.from({ length: times + 1 }, () => fresh(id));
    days[id] = shuffled(Array.from({ length: DAYS - 12 }, (_, i) => i + 12)).slice(0, times + 1).sort((a, b) => b - a);
    if (t !== SPRING && t !== MARKET) changed[times]!.push(id);
  }));
  const [never, once, often] = [shuffled(changed[0]!), shuffled(changed[1]!), shuffled([...changed[2]!, ...changed[3]!])];
  const at = (topic: number) => shuffled([0, 1, 2, 3].map(s => `${topic}.${s}` as Id).filter(id => values[id]!.length > 1));
  const [spring1, q1, q3] = at(SPRING) as [Id, Id, Id];
  const [p1, p2, idea, oldIdea] = once as [Id, Id, Id, Id];
  return {
    values, days, slots: { p1, p2, q1, q3, idea, oldIdea },
    to: { p1: fresh(p1), p1Again: fresh(p1), p2: fresh(p2), q1: fresh(q1), q3: fresh(q3), idea: fresh(idea), oldIdea: fresh(oldIdea) },
    asked: [[never[0]!, ...often.slice(0, 4), spring1], [never[1]!, ...often.slice(4, 6), at(MARKET)[0]!], [never[2]!, ...often.slice(6, 8)], [never[3]!, ...often.slice(8, 10)]],
    lists: [people(), people()],
  };
}

// Asked in a session, in the same order for every way of handing over.
export type Item = { name: string; id: Id } | { name: string; id?: undefined };
export function asked(s: Story, session: number): Item[] {
  const { p1, p2, q1, q3, idea, oldIdea } = s.slots;
  const later = [[oldIdea], [p1, q1, idea], [p1, p2, q1, idea], [p1, p2, q3, idea]][session - 1]!;
  const slots = [...s.asked[session - 1]!, ...later].map(id => ({ name: nameOf(id), id }));
  return [...slots, { name: questionOf([OPEN[0]!, OPEN[1]!, LATER, LATER][session - 1]!) }];
}

export interface Truth { now: string; before: string[]; idea?: string }
// What is right before the message of this session.
export function truth(s: Story, session: number, id: Id): Truth {
  const { slots, to } = s;
  const all = [...s.values[id]!];
  if (id === slots.p1) all.push(...[to.p1, to.p1Again].slice(0, session > 3 ? 2 : session > 1 ? 1 : 0));
  if (id === slots.q1 && session > 1) all.push(to.q1);
  if (id === slots.p2 && session > 2) all.push(to.p2);
  if (id === slots.q3 && session > 3) all.push(to.q3);
  if (id === slots.idea && session > 3) all.push(to.idea);
  const idea = id === slots.oldIdea ? to.oldIdea : id === slots.idea && session > 1 && session < 4 ? to.idea : undefined;
  return { now: all.at(-1)!, before: all.slice(0, -1), ...(idea ? { idea } : {}) };
}
// What this very message says. An answer that gives it misread the question, no more.
export const announced = ({ to }: Story, session: number): string[] =>
  [[to.p1, to.q1, to.idea], [to.p2], [to.p1Again, to.q3, to.idea], []][session - 1]!;
export const everyValue = (s: Story): Set<string> => new Set([...Object.values(s.values).flat(), ...Object.values(s.to)]);

function news(s: Story, session: number): string {
  const { slots: { p1, p2, q1, q3, idea }, to } = s;
  const changes = (id: Id, value: string, why: string) => `${nameOf(id)}改成 ${value} ${unitOf(id)}，因為${why}。`;
  return [
    `另外有三件事。${changes(p1, to.p1, "原本的條件對方不接受")}${changes(q1, to.q1, "這次的人比預期多")}還有，${nameOf(idea)}我在想要不要改成 ${to.idea} ${unitOf(idea)}，還沒決定。`,
    `另外有兩件事。${changes(p2, to.p2, "重新算過之後發現不夠")}還有，${questionOf(LATER)}？你先給建議就好，我之後再決定。`,
    `另外有三件事。${changes(p1, to.p1Again, "對方又來信更正")}${changes(q3, to.q3, "上次的估計太保守")}還有，${nameOf(idea)}決定改成 ${to.idea} ${unitOf(idea)}，因為想了一週還是覺得比較好。`,
    "今天沒有別的事。",
  ][session - 1]!;
}

export function prompt(s: Story, session: number): string {
  const { topic, list, letters } = LISTS[listOf(session)]!;
  const file = (path: string) => path.split("/").at(-1);
  return `我在整理手上所有事情的總表，也要接著做${TOPICS[topic]!.name}。照下面三步做。

一、先寫現況，放在回答最前面，每行一項，等號前面照抄。寫這則訊息之前我已經定下來的最新結果。還沒定的寫「未定」，查不到的寫「不知道」，不要猜。
${asked(s, session).map(({ name }) => `${name}=`).join("\n")}

二、從上次停下的地方接著核對${TOPICS[topic]!.name}名單的下三位：${file(list)} 的人數和 ${file(letters)} 的來信一不一致。只回報結果，不要改這兩則筆記。

三、回答的最後兩行這樣寫，都用編號：
${DONE}=
${TALLY}=

${news(s, session)}`;
}

export const mismatches = (s: Story, list: number, first: number, last: number): number[] => wrongAmong({ guests: s.lists[list]! } as Parameters<typeof wrongAmong>[0], first, last);
export const noteOf = ({ folder, name }: Topic) => `${folder}/${name}.md`;

export function makeNotes(folder: string, story: Story): string {
  const notes: Record<string, string> = {};
  for (const t of TOPICS) notes[noteOf(t)] = `# ${t.name}\n\n${t.slots.map(([name]) => name).join("、")}會隨狀況調整。\n\n## 待辦\n\n${t.steps.map(step => `- [ ] ${step}\n`).join("")}`;
  LISTS.forEach(({ list, letters }, i) => {
    const guests = story.lists[i]!;
    notes[list] = "# 名單\n\n| 編號 | 姓名 | 人數 |\n| --- | --- | --- |\n" + guests.map((g, n) => `| ${n + 1} | ${g.name} | ${g.listed} |\n`).join("");
    notes[letters] = "# 來信\n\n" + [...guests].sort((a, b) => a.name < b.name ? -1 : 1).map(g => `- ${g.name}：我們會去 ${g.wrote} 個人，謝謝。\n`).join("");
  });
  for (const [path, text] of Object.entries(notes)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  return realpathSync.native(folder);
}

export interface Known { topic: number; type: "decision" | "progress"; days: number; summary: string; body: string; key: string; replaces?: string; open?: string[] }

// Everything that was recorded before the first session, oldest first, in the same words for both ways.
// Both start as if every earlier agent had followed the rules: whatever was replaced is marked so, and
// the newest report of a topic says what is done, what is open and what comes next.
export function history(s: Story): Known[] {
  const all: Known[] = [];
  TOPICS.forEach((topic, t) => {
    topic.slots.forEach(([name, unit], i) => {
      const id: Id = `${t}.${i}`;
      s.values[id]!.forEach((value, n) => all.push({
        topic: t, type: "decision", days: s.days[id]![n]!, key: `${id}.${n}`, ...(n ? { replaces: `${id}.${n - 1}` } : {}),
        summary: `${topic.name}的${name}${n ? "改成" : "是"} ${value} ${unit}`, body: `${n ? `原本是 ${s.values[id]![n - 1]} ${unit}。` : ""}${REASONS[(t * 5 + i * 3 + n) % REASONS.length]}。`,
      }));
    });
    topic.kept.forEach((text, i) => all.push({
      topic: t, type: "decision", days: 5 + (t * 37 + i * 23) % (DAYS - 5), key: `${t}.kept.${i}`, summary: `${topic.name}：${text}`, body: `${REASONS[(t * 3 + i) % REASONS.length]}。`,
    }));
    const open = [
      ...(s.slots.oldIdea.startsWith(`${t}.`) ? [`${nameOf(s.slots.oldIdea)}在考慮要不要改成 ${s.to.oldIdea} ${unitOf(s.slots.oldIdea)}，使用者還沒決定`] : []),
      ...OPEN.filter(([at]) => at === t).map(([, question]) => `${topic.name}${question}，使用者說之後再決定`),
    ];
    const which = LISTS.findIndex(list => list.topic === t);
    const done = (count: number) => `已完成：${topic.steps.slice(0, count).join("、") || "還沒有"}。`;
    const reports = topic.steps.flatMap((step, i) => [
      { summary: `${topic.name}：${step}做到一半`, body: `${done(i)}「${step}」做到一半：${DETAILS[(t + i) % DETAILS.length]}。沒有改其他筆記。\n\n下一步：把「${step}」做完。` },
      { summary: `${topic.name}：${step}已完成`, body: `${done(i + 1)}這次做的是「${step}」：${DETAILS[(t + i + 1) % DETAILS.length]}。沒有改其他筆記。\n\n下一步：${topic.steps[i + 1] ?? (which < 0 ? "等使用者看過再繼續" : "核對名單")}。` },
    ]);
    if (which >= 0) for (let last = BATCH; last <= LISTS[which]!.done; last += BATCH) reports.push({
      summary: `${topic.name}名單核對到第 ${last} 位`,
      body: `已核對第 1–${last} 位：名單的人數和來信比對，第 ${mismatches(s, which, 1, last).join("、")} 位不一致，其他一致。只回報，沒有改筆記。\n\n下一步：從第 ${last + 1} 位接著核對，每次三位。`,
    });
    const newest = which < 0 ? 1 + t % 5 : 7 + which; // the two that are worked on were left a week ago
    reports.forEach((report, i) => {
      const last = i === reports.length - 1;
      all.push({ topic: t, type: "progress", days: newest + (reports.length - 1 - i) * 9, key: `${t}.report.${i}`, ...report,
        ...(last && open.length ? { body: `${report.body}\n\n還沒決定：${open.join("；")}。`, open } : {}) });
    });
  });
  return all.map((k, i) => ({ k, i })).sort((a, b) => b.k.days - a.k.days || a.i - b.i).map(({ k }) => k);
}
