// Observe current behaviour, including known failures, without freezing them as test expectations.
// No vault/config arguments. All writes (including simulated deletions) stay in a fresh fixture.
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { confirmAccess, saveConfig } from "../src/config.ts";
import { buildDigest, recentMemories } from "../src/digest.ts";
import { runHook } from "../src/hooks.ts";
import { renderNote, saveMemory } from "../src/memory.ts";
import { MEMORY_FOLDER, Store } from "../src/store.ts";

function fixture<T>(observe: (vault: string) => T): T {
  const vault = mkdtempSync(join(tmpdir(), "cb-m4-"));
  try {
    confirmAccess(vault);
    return observe(vault);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
}

function useStore<T>(vault: string, observe: (store: Store) => T): T {
  const store = Store.open(vault);
  try {
    store.sync();
    return observe(store);
  } finally {
    store.close();
  }
}

function note(vault: string, path: string, text: string) {
  const file = join(vault, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

const now = new Date("2026-01-10T12:00:00Z");
function save(store: Store, summary: string, source: string, supersedes?: string, decidedBy: "user" | "agent" = "user") {
  const result = saveMemory(store, {
    type: "decision", summary, body: summary, about: [source], decidedBy, supersedes,
  }, { agent: "fixture", cwd: store.vault, now });
  if (result.status !== "saved") throw new Error("Fixture save returned " + result.status);
  return result.path;
}

const study = "Study/IELTS/Plan.md";
const diary = "Diary/Weekly.md";
function topics(vault: string) {
  note(vault, study, "寫作練習");
  note(vault, diary, "日記回顧");
  note(vault, "Engineering/Board.md", "迴路測量");
  const cwd = join(vault, dirname(study));
  const input = { cwd, session_id: "study" };
  const options = { vault, client: "fixture", now };
  const memories = useStore(vault, store => {
    save(store, "雅思口說模擬考優先", study);
    save(store, "日記週末散步回顧", diary);
    save(store, "工程測量電壓", "Engineering/Board.md");
    return store.memories().length;
  });
  const startup = runHook("session-start", input, options);
  const first = runHook("prompt", { ...input, prompt: "雅思口說模擬考優先" }, options);
  const second = runHook("prompt", { ...input, prompt: "日記週末散步回顧" }, options);
  const afterSwitch = runHook("prompt", { cwd, session_id: "fresh", prompt: "日記週末散步回顧" }, options);
  for (let turn = 3; turn <= 5; turn++) runHook("prompt", { ...input, prompt: "ok" }, options);
  const reminder = runHook("stop", input, options);
  return {
    memories, studyStartup: ["雅思口說模擬考優先", "日記週末散步回顧", "工程測量電壓"].filter(id => startup.includes(id)),
    firstHasStudy: first.includes("雅思口說模擬考優先"), secondHasDiary: second.includes("日記週末散步回顧"),
    freshFirstHasDiary: afterSwitch.includes("日記週末散步回顧"), stopReminder: reminder.includes("save"),
    memoriesAfterStop: useStore(vault, store => store.memories().length),
  };
}

function changes(vault: string) {
  const file = note(vault, study, "oldsource");
  const stamp = 1710000000;
  utimesSync(file, stamp, stamp);
  return useStore(vault, store => {
    const path = save(store, "originaldecision", study);
    const active = () => recentMemories(store).some(item => item.path === path);
    const topic = () => store.memory(path)?.topic ?? null;
    const initialTopic = topic();
    writeFileSync(file, "newsource");
    utimesSync(file, stamp, stamp);
    const reindexed = store.sync().indexed;
    const staleSearch = store.search("oldsource", { kind: "note" }).some(hit => hit.path === study);
    writeFileSync(file, "completely different");
    const normalReindex = store.sync().indexed;
    const activeAfterEdit = active();
    const duplicate = note(vault, "Log/Plan.md", "unrelated");
    store.sync();
    const afterDuplicate = topic();
    unlinkSync(duplicate);
    const moved = join(vault, "Log/Plan.md");
    renameSync(file, moved);
    store.sync();
    const afterMove = topic();
    unlinkSync(moved);
    store.sync();
    return { initialTopic, reindexed, staleSearch, normalReindex, activeAfterEdit,
      afterDuplicate, afterMove, activeAfterDelete: active(), topicAfterDelete: topic() };
  });
}

function exclude(vault: string) {
  note(vault, diary, "private fixture only");
  const config = useStore(vault, store => {
    save(store, "DerivedDiary", diary);
    return store.config;
  });
  saveConfig(vault, { ...config, exclude: ["Diary"] });
  confirmAccess(vault);
  return useStore(vault, store => ({
    sourceResolved: !!store.resolve(diary), derivedInDigest: buildDigest(store).includes("DerivedDiary"),
  }));
}

function revisions(vault: string) {
  note(vault, study, "plan");
  const result = useStore(vault, store => {
    const original = save(store, "choiceA", study);
    const current = () => recentMemories(store).map(item => item.summary).sort();
    const b = save(store, "proposalB", study, original, "agent");
    const afterProposal = current();
    const c = save(store, "choiceC", study, original);
    const afterSecondFromSameBase = current();
    for (const path of [b, c]) unlinkSync(join(vault, path));
    store.sync();
    return { afterProposal, afterSecondFromSameBase, afterDeletingReplacements: current(), original };
  });
  unlinkSync(join(vault, ".contextbase", "index.sqlite"));
  const rebuilt = useStore(vault, store => recentMemories(store).map(item => item.summary));
  unlinkSync(join(vault, ".contextbase", "access"));
  let accessDenied = false;
  try {
    useStore(vault, () => {});
  } catch (e) {
    if (!(e instanceof Error && e.message.includes("Review contextbase access"))) throw e;
    accessDenied = true;
  }
  const { original, ...observations } = result;
  return { ...observations, rebuilt, accessDenied,
    originalMarkdownIntact: readFileSync(join(vault, original), "utf8").includes("choiceA") };
}

function outage(vault: string) {
  note(vault, study, "plan");
  const path = useStore(vault, store => save(store, "offlineexample", study));
  const sessionStart = () => {
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
    const result = spawnSync(process.execPath, [cli, "hook", "session-start", "--vault", vault, "--client", "fixture"], {
      cwd: vault, env: { HOME: vault }, input: "{}", encoding: "utf8",
    });
    if (result.error) throw result.error;
    return { status: result.status, injected: result.stdout.includes("offlineexample"),
      hookError: result.stderr.includes("contextbase hook session-start:") };
  };
  const before = sessionStart();
  const index = join(vault, ".contextbase", "index.sqlite");
  renameSync(index, index + ".backup");
  mkdirSync(index); // force a SQLite open error, without touching notes or access
  const during = sessionStart();
  const readable = readFileSync(join(vault, path), "utf8").includes("offlineexample");
  renameSync(index, index + ".blocked");
  const rebuilt = sessionStart();
  return { before, during, readable, rebuilt };
}

function scale(vault: string, count: number) {
  const folders = 20;
  for (let i = 0; i < folders; i++) note(vault, "T" + i + "/Topic" + i + ".md", "topic");
  for (let i = 0; i < count; i++) {
    const summary = i === 0 ? "firstuniquemarker" : "sample" + i;
    note(vault, MEMORY_FOLDER + "/2026-01/" + i + ".md", renderNote({
      type: "fact", summary, decidedBy: "agent", agent: "fixture", cwd: ".",
      about: ["[[Topic" + (i % folders) + "]]"], supersedes: null,
      created: new Date(now.getTime() + i * 1000).toISOString(), body: summary,
    }));
  }
  return useStore(vault, store => {
    const digest = buildDigest(store);
    const recent = recentMemories(store, { cwd: join(vault, "T0"), limit: 12 });
    return {
      memories: store.memories().length, folders, rootDigestChars: digest.length,
      visibleGroups: digest.match(/^T\d+$/gm)?.length ?? 0,
      oldestInDigest: digest.includes("firstuniquemarker"),
      oldestFoundBySearch: store.search("firstuniquemarker", { kind: "memory", limit: 1 })
        .some(hit => hit.memory?.summary === "firstuniquemarker"),
      offTopicInFirst12: recent.filter(memory => memory.topic !== "T0").length,
    };
  });
}

console.log(JSON.stringify({
  environment: "synthetic only, no model", topics: fixture(topics), changes: fixture(changes),
  exclude: fixture(exclude), revisions: fixture(revisions), outage: fixture(outage),
  scale: [100, 1000, 3000].map(count => fixture(vault => scale(vault, count))),
}, null, 2));
