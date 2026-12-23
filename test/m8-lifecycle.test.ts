// The life of an installation: put in place, updated, interrupted, moved and taken away again. The
// settings belong to the user, so what matters most is what these commands leave alone.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { overview } from "../plugin/model.ts";
import { previewAccess } from "../src/access.ts";
import { approvedConfig, confirmAccess, loadConfig, saveConfig, type VaultConfig } from "../src/config.ts";
import { runHook } from "../src/hooks.ts";
import { doctor, planInstall, planUninstall, type InstallContext, type Plan } from "../src/install.ts";
import { olderMemories } from "../src/older.ts";
import { approve } from "../src/approvals.ts";
import { propose } from "../src/proposals.ts";
import { readOnce } from "../src/reader.ts";
import { TopicScope } from "../src/scope.ts";
import { digest } from "../src/source.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const OLD = { node: "/opt/old/bin/node", cli: "/opt/old/lib/node_modules/obsidian-contextbase/dist/cli.js" };
const OLDER_MODE: VaultConfig = { tokenizer: "bigram", exclude: [], saveDeny: [] };
const TOPICS: VaultConfig = {
  ...OLDER_MODE, tools: ["search", "fetch", "recent", "propose"],
  reading: {
    topics: [{ id: "study", folders: ["Study"] }],
    profiles: [{ id: "default", topics: ["study"], allow: ["."] }, { id: "limited", topics: ["study"], allow: ["Study"], tools: ["search", "recent"] }],
  },
};
// What `claude mcp add|get|remove` do and print, as seen with 2.1.341.
const FAKE_CLAUDE = `#!${process.execPath}
const { existsSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const [, , , action, , , scope, , ...command] = process.argv, file = __filename + ".json";
require("node:fs").appendFileSync(__filename + ".log", process.argv.slice(2).join(" ") + "\\n");
const now = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
if (action === "get") {
  if (!now) process.exit(1);
  console.log(["contextbase:", "  Scope: " + (now.scope === "local" ? "Local config (private to you in this project)" : "User config (available in all your projects)"),
    "  Status: ✔ Connected", "  Type: stdio", "  Command: " + now.command[0], "  Args: " + now.command.slice(1).join(" "),
    ...(now.env ? ["  Environment:", "    " + now.env] : [])].join("\\n"));
} else if (action === "add") {
  if (now || existsSync(__filename + ".broken")) { console.error("cannot add"); process.exit(1); }
  writeFileSync(file, JSON.stringify({ scope, command }));
} else rmSync(file);
`;

function fixture(t: TestContext, { scope = "vault", rules = OLDER_MODE, name = "my vault" }: { scope?: "vault" | "user"; rules?: VaultConfig; name?: string } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "cb-life-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const vault = join(root, name), home = join(root, "home"), claude = join(root, "claude.cjs");
  for (const [path, text] of [["Study/Plan.md", "# Plan\nThe exam is in March.\n"], ["Diary.md", "Nervous.\n"]] as const) {
    mkdirSync(dirname(join(vault, path)), { recursive: true });
    writeFileSync(join(vault, path), text);
  }
  mkdirSync(home);
  writeFileSync(claude, FAKE_CLAUDE);
  chmodSync(claude, 0o755);
  saveConfig(vault, rules);
  confirmAccess(vault);
  const ctx: InstallContext = { vault, scope, home, node: process.execPath, cli, claude };
  const base = scope === "vault" ? vault : home;
  const settings = {
    claude: join(base, ".claude", scope === "vault" ? "settings.local.json" : "settings.json"),
    codex: join(base, ".codex", "config.toml"), hooks: join(base, ".codex", "hooks.json"),
  };
  return {
    root, vault, home, claude, ctx, settings,
    registered: () => existsSync(`${claude}.json`) ? JSON.parse(readFileSync(`${claude}.json`, "utf8")).command as string[] : undefined,
    // Everything that init may touch, to compare before and after.
    all: () => JSON.stringify([...Object.values(settings).flatMap(file => [file, `${file}.before-contextbase`]), `${claude}.json`, join(vault, ".gitignore")]
      .map(file => existsSync(file) ? readFileSync(file, "utf8") : null)),
    put(file: string, text: string) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    },
  };
}

const read = (file: string) => readFileSync(file, "utf8");
const run = (plan: Plan, steps = plan.changes.length) => plan.changes.slice(0, steps).forEach(change => change.apply());
const told = (plan: Plan) => plan.changes.map(({ what }) => what).join("\n");
const count = (text: string, part: string) => text.split(part).length - 1;

function remember(vault: string, name: string, text: string) {
  mkdirSync(join(vault, "Agent Memory"), { recursive: true });
  writeFileSync(join(vault, "Agent Memory", name), text);
}

function decide(vault: string): string {
  const scope = new TopicScope(vault, "default");
  try {
    const sent = propose(vault, scope, {
      topic: "study", type: "decision", summary: "Speaking first", body: "Speaking first, because the slot moved.",
      sources: [{ path: "Study/Plan.md", revision: digest(read(join(vault, "Study/Plan.md"))), startLine: 2, endLine: 2 }],
    }, "fixture");
    assert.ok("operation" in sent, JSON.stringify(sent));
    assert.equal(approve(vault, sent.operation!, { channel: "terminal" }).status, "approved");
    return sent.operation!;
  } finally {
    scope.close();
  }
}
const decisions = (vault: string) => readOnce(vault, { tool: "search", query: "speaking slot", topic: "study" }).items.map(item => item.path);

test("after the program moved, init replaces every entry and says what it ran before", t => {
  for (const scope of ["vault", "user"] as const) for (const name of ["my vault", "it's 我的庫"]) {
    const { ctx, settings, registered } = fixture(t, { scope, name });
    run(planInstall({ ...ctx, ...OLD }));
    assert.deepEqual(registered()?.slice(0, 2), [OLD.node, OLD.cli]);

    const update = planInstall(ctx);
    assert.equal(count(told(update), `it ran ${OLD.node} ${OLD.cli}`), 4, told(update));
    run(update);
    assert.deepEqual(registered(), [process.execPath, cli, "serve", "--vault", ctx.vault]);
    for (const [file, entries] of [[settings.claude, 3], [settings.hooks, 3], [settings.codex, 1]] as const) {
      assert.ok(!read(file).includes("/opt/old"), file);
      assert.equal(count(read(file), "cli.ts"), entries, file);
    }
    // Now there is nothing left to do, apart from looking at the rules.
    assert.equal(planInstall(ctx).changes.length, 1, told(planInstall(ctx)));
    assert.ok(!planInstall(ctx).notes.some(note => note.includes("/hooks")));
  }
});

test("what an earlier version installed can be taken away by a later one, without a trace", t => {
  for (const scope of ["vault", "user"] as const) {
    const { ctx, settings, registered, root, vault } = fixture(t, { scope });
    run(planInstall({ ...ctx, ...OLD }));
    run(planUninstall(ctx));
    assert.equal(registered(), undefined);
    for (const file of Object.values(settings)) assert.ok(!existsSync(file), file);
    if (scope === "vault") assert.deepEqual(readdirSync(vault).sort(), [".contextbase", "Diary.md", "Study"]);
    assert.deepEqual(readdirSync(root, { recursive: true }).map(String).filter(name => /\.tmp$|before-contextbase/.test(name)), []);
    assert.equal(planUninstall(ctx).changes.length, 0);
  }
});

test("Codex is told to wait for the server, unless the user has said how long", t => {
  const key = "mcp_optional_startup_grace_ms";
  for (const scope of ["vault", "user"] as const) {
    const { ctx, settings, put, all } = fixture(t, { scope, name: "vault" });
    const mine = '# mine\nmodel = "x"\n\n[tui]\ntheme = "y"\n';
    put(settings.codex, mine);
    const before = all();
    const plan = planInstall(ctx);
    assert.match(told(plan), /Codex will wait up to 10 seconds/);
    run(plan);
    const text = read(settings.codex);
    assert.ok(text.indexOf(key) < text.search(/^\[/m) && count(text, key) === 1, `before every table:\n${text}`);
    assert.ok(text.includes(mine.trimEnd()));
    assert.ok(!told(planInstall(ctx)).includes(settings.codex), "nothing left to do");
    assert.ok(!doctor(ctx).join("\n").includes("waits only 1 second"));

    // As an earlier version left it. The hooks stay as they are, so Codex keeps its trust in them.
    const earlier = text.slice(text.indexOf("# mine"));
    put(settings.codex, earlier);
    assert.match(doctor(ctx).join("\n"), /^\? Codex waits only 1 second.*Run init again$/m);
    const hooks = read(settings.hooks), update = planInstall(ctx);
    assert.match(told(update), /^Update .*config\.toml\. Codex will wait/m);
    assert.ok(!told(update).includes("hooks.json"));
    run(update);
    assert.equal(read(settings.codex), text);
    assert.equal(read(settings.hooks), hooks);

    // Even without the block, the line is ours to take away.
    put(settings.codex, text.slice(0, text.indexOf("# >>>")));
    run(planUninstall({ ...ctx, clients: ["codex"] }));
    assert.equal(read(settings.codex), mine);
    run(planUninstall(ctx));
    assert.equal(all(), before);
  }

  const { ctx, settings, home, put } = fixture(t, { scope: "vault", name: "vault" });
  for (const file of [settings.codex, join(home, ".codex/config.toml")]) {
    put(file, `${key} = 2500\n`);
    const plan = planInstall(ctx);
    assert.doesNotMatch(told(plan), /will wait/);
    run(plan);
    assert.ok(!read(settings.codex).includes("10000"));
    assert.ok(!doctor(ctx).join("\n").includes("waits only 1 second"));
    run(planUninstall(ctx));
    assert.equal(read(file), `${key} = 2500\n`, "the user's own value stays");
    rmSync(file);
  }
});

test("stopped after any step, init can be finished or taken back", t => {
  const own = '{ "theme": "dark", "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "say done" }] }] } }\n';
  const prepare = () => {
    const made = fixture(t);
    made.put(made.settings.claude, own);
    chmodSync(made.settings.claude, 0o600);
    made.put(made.settings.codex, 'model = "m"\n');
    return made;
  };
  const whole = prepare();
  run(planInstall(whole.ctx));
  const goal = whole.all().replaceAll(whole.root, "");
  assert.equal(statSync(whole.settings.claude).mode & 0o777, 0o600);
  const steps = planInstall(prepare().ctx).changes.length;
  assert.equal(steps, 5);
  for (let step = 0; step <= steps; step++) {
    const again = prepare();
    run(planInstall(again.ctx), step);
    run(planInstall(again.ctx));
    assert.equal(again.all().replaceAll(again.root, ""), goal, `finished after step ${step}`);

    const back = prepare();
    const before = back.all();
    run(planInstall(back.ctx), step);
    run(planUninstall(back.ctx));
    assert.equal(back.all(), before, `taken back after step ${step}`);
  }
});

test("an update stopped between removing and adding Claude Code's registration says how to finish, and can", t => {
  const { ctx, claude, registered } = fixture(t);
  run(planInstall({ ...ctx, ...OLD }));
  writeFileSync(`${claude}.broken`, "");
  assert.throws(() => run(planInstall(ctx)), /cannot add[^]*Run init again/);
  assert.equal(registered(), undefined);
  rmSync(`${claude}.broken`);
  run(planInstall(ctx));
  assert.equal(registered()?.[1], cli);
});

test("settings that connect every project to another vault are not taken over", t => {
  const { ctx, all, root } = fixture(t, { scope: "user" });
  run(planInstall(ctx));
  const before = all();
  const other = join(root, "other vault");
  cpSync(ctx.vault, other, { recursive: true });
  confirmAccess(other);
  for (const clients of [undefined, ["claude"], ["codex"]] as const) {
    const theirs = { ...ctx, vault: other, ...(clients ? { clients: [...clients] } : {}) };
    assert.throws(() => planInstall(theirs), /another vault: .*my vault/);
    assert.throws(() => planUninstall(theirs), /another vault: .*my vault/);
  }
  assert.equal(all(), before);
});

test("a vault that was moved gets its own settings back, and the plan names the old place", t => {
  const { ctx, settings, root, claude } = fixture(t);
  run(planInstall(ctx));
  const moved = join(root, "moved");
  renameSync(ctx.vault, moved);
  rmSync(`${claude}.json`); // Claude Code keeps a local registration under the folder's path
  confirmAccess(moved); // a confirmation holds for one place
  const there = { ...ctx, vault: moved };
  assert.match(doctor(there).join("\n"), /✗ Codex MCP server in .*it serves another vault, .*my vault/);
  const plan = planInstall(there);
  assert.equal(count(told(plan), `it served another vault, ${ctx.vault}`), 3, told(plan));
  run(plan);
  for (const file of Object.values(settings)) assert.ok(!read(file.replace(ctx.vault, moved)).includes(ctx.vault), file);
  assert.doesNotMatch(doctor(there).join("\n"), /another vault/);
});

test("an entry of ours that somebody edited stops both commands before anything is touched", t => {
  const edits: Array<[file: "claude" | "codex" | "hooks", from: string, to: string]> = [
    ["codex", "default_tools", "startup_timeout_sec = 30\ndefault_tools"], ["codex", '"serve"', '"serve", "--topic", "study"'],
    ["codex", "# <<< obsidian-contextbase", ""], ["claude", '"--client",', '"--topic", "study", "--client",'], ["hooks", "--client codex", "--client codex --topic study"],
  ];
  for (const [file, from, to] of edits) {
    const { ctx, settings, all } = fixture(t);
    run(planInstall(ctx));
    assert.ok(read(settings[file]).includes(from));
    writeFileSync(settings[file], read(settings[file]).replace(from, to));
    const before = all();
    assert.throws(() => planInstall({ ...ctx, ...OLD }), /somebody changed it. Nothing was touched/, to);
    assert.throws(() => planUninstall(ctx), /somebody changed it. Nothing was touched/, to);
    assert.equal(all(), before);
    if (!to.includes("startup")) assert.match(doctor(ctx).join("\n"), /✗ .*somebody changed Contextbase's entry/);
  }
});

test("a registration that init did not write is left alone", t => {
  const { ctx, claude, registered } = fixture(t);
  const ours = [process.execPath, cli, "serve", "--vault", ctx.vault];
  for (const [what, record] of Object.entries({
    program: { scope: "local", command: ["node", "server.js"] },
    scope: { scope: "user", command: ours },
    environment: { scope: "local", command: ours, env: "CONTEXTBASE_TOOLS=save" },
    argument: { scope: "local", command: [...ours, "--topic", "study"] },
    vault: { scope: "local", command: [process.execPath, cli, "serve", "--vault", `${ctx.vault} 2`] },
  })) {
    writeFileSync(`${claude}.json`, JSON.stringify(record));
    assert.throws(() => planInstall(ctx), /unverified contextbase/, what);
    const plan = planUninstall(ctx);
    assert.match(plan.notes.join("\n"), /left alone/, what);
    run(plan);
    assert.deepEqual(registered(), record.command, what);
  }
});

test("a Claude Code that doesn't answer is not taken for one without a registration", t => {
  const { ctx, claude, settings } = fixture(t);
  run(planInstall(ctx));
  writeFileSync(claude, "#!/bin/sh\nkill -9 $$\n");
  const plan = planUninstall(ctx);
  assert.match(plan.notes.join("\n"), /did not answer, so its registration was not checked.*claude mcp remove contextbase --scope local/);
  run(plan);
  assert.ok(!existsSync(settings.claude));
  assert.match(planInstall(ctx).notes.join("\n"), /did not answer. To register/);
});

test("other people's hooks, rules and comments survive an update and an uninstall", t => {
  const { ctx, settings, put } = fixture(t);
  const theirs = {
    permissions: { allow: ["Bash(ls)"], deny: [] },
    hooks: {
      PreToolUse: [], Stop: [{ matcher: "", hooks: [{ type: "command", command: "node /x/cli.js hook stop" }] }],
      SessionStart: [{ hooks: [{ type: "command", command: "node", args: ["/x/cli.js", "hook", "session-start"] }] }],
    },
  };
  put(settings.claude, JSON.stringify(theirs));
  put(settings.hooks, JSON.stringify({ hooks: theirs.hooks }));
  put(settings.codex, '# mine\nmodel = "m" # fast\n\n[mcp_servers.other]\ncommand = "x"\n');
  const before = Object.values(settings).map(read);
  run(planInstall({ ...ctx, ...OLD }));
  run(planInstall(ctx));
  for (const file of [settings.claude, settings.hooks]) {
    const { hooks } = JSON.parse(read(file));
    assert.deepEqual([hooks.PreToolUse, hooks.Stop[0], hooks.SessionStart[0], hooks.Stop.length], [[], theirs.hooks.Stop[0], theirs.hooks.SessionStart[0], 2]);
  }
  // Something new in between must survive too, so the file can't simply go back to the copy.
  const changed = JSON.parse(read(settings.claude));
  changed.permissions.allow.push("Bash(pwd)");
  writeFileSync(settings.claude, JSON.stringify(changed));
  const plan = planUninstall(ctx);
  run(plan);
  assert.deepEqual(JSON.parse(read(settings.claude)), { ...theirs, permissions: { allow: ["Bash(ls)", "Bash(pwd)"], deny: [] } });
  assert.deepEqual([read(settings.codex), read(settings.hooks)], before.slice(1));
  assert.ok(plan.notes.some(note => note.includes(`${settings.claude}.before-contextbase`) && !note.includes("hooks.json")));
  assert.equal(read(`${settings.claude}.before-contextbase`), before[0]);
});

test("what the user added to a file that init made is still there after an uninstall", t => {
  const { ctx, settings } = fixture(t);
  run(planInstall(ctx));
  for (const file of [settings.claude, settings.hooks]) writeFileSync(file, JSON.stringify({ ...JSON.parse(read(file)), mine: true }));
  writeFileSync(settings.codex, `model = "m"\n\n${read(settings.codex)}\n[tui]\ntheme = "dark"\n`);
  run(planUninstall(ctx));
  assert.deepEqual([settings.claude, settings.hooks].map(file => JSON.parse(read(file))), [{ mine: true }, { mine: true }]);
  assert.equal(read(settings.codex), 'model = "m"\n\n[tui]\ntheme = "dark"\n');
});

test("an edit after the preview is kept, and a second init makes no copy that holds our entries", t => {
  const { ctx, settings, put } = fixture(t);
  for (const file of Object.values(settings)) {
    const plan = planInstall(ctx);
    put(file, file.endsWith("json") ? '{"mine":1}' : "mine = 1\n");
    assert.throws(() => run(plan), /changed after the preview/);
    assert.match(read(file), /mine/);
    assert.doesNotMatch(read(file), /cli\.ts/);
    rmSync(file);
    run(planUninstall(ctx));
  }
  run(planInstall({ ...ctx, ...OLD }));
  run(planInstall(ctx));
  for (const file of Object.values(settings)) assert.ok(!existsSync(`${file}.before-contextbase`), file);
});

test("Git ignores the settings, their copies and a file that is being written", t => {
  const { ctx, vault, settings, put } = fixture(t);
  assert.equal(spawnSync("git", ["init", "-q", vault]).status, 0);
  put(settings.claude, "{}");
  put(join(vault, ".gitignore"), "*.log"); // without a line end
  run(planInstall({ ...ctx, clients: ["claude"] }));
  assert.equal(read(join(vault, ".gitignore")), "*.log\n.claude/settings.local.json*\n");
  run(planInstall(ctx));
  assert.equal(read(join(vault, ".gitignore")), "*.log\n.claude/settings.local.json*\n.codex/\n");
  const { stdout } = spawnSync("git", ["-C", vault, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" });
  assert.deepEqual(stdout.trim().split("\n").sort(), ["?? .gitignore", "?? Diary.md", "?? Study/Plan.md"]);
  assert.equal(spawnSync("git", ["-C", vault, "check-ignore", "-q", ".claude/settings.local.json.1234.tmp"]).status, 0);
});

test("each client can have its own role, and an update keeps it", t => {
  const { ctx, settings, registered } = fixture(t, { rules: TOPICS });
  run(planInstall({ ...ctx, ...OLD, clients: ["codex"], profile: "limited" }));
  assert.ok(!existsSync(settings.claude));
  run(planInstall({ ...ctx, ...OLD, clients: ["claude"] }));

  const plan = planInstall(ctx);
  assert.doesNotMatch(told(plan), /its role was/);
  run(plan);
  assert.equal(count(read(settings.hooks), "--profile limited"), 3);
  assert.match(read(settings.codex), /"--profile", "limited"\]/);
  assert.ok(!read(settings.claude).includes("--profile") && !registered()?.includes("--profile"));
  const report = doctor(ctx).join("\n");
  assert.match(report, /✓ Codex has the role "limited" and may use: search, recent$/m);
  assert.match(report, /✓ Claude Code has the role "default" and may use: search, fetch, recent, propose$/m);
  const shared = fixture(t, { rules: { ...TOPICS, reading: { ...TOPICS.reading!, profiles: TOPICS.reading!.profiles.slice(0, 1) } } });
  run(planInstall(shared.ctx));
  assert.match(doctor(shared.ctx).join("\n"), /✓ Codex may use: search, fetch, recent, propose$/m);

  // The hook as Codex runs it is bound to the role as well.
  const { command } = JSON.parse(read(settings.hooks)).hooks.SessionStart[0].hooks[0];
  const { stdout, stderr } = spawnSync("/bin/sh", ["-c", command], { input: JSON.stringify({ session_id: "x", source: "startup", cwd: join(ctx.vault, "Study") }), encoding: "utf8" });
  assert.match(stdout, /on the topic "study"/, stderr);
  assert.doesNotMatch(stdout, /propose/);

  // Another role only when the user names one, and the plan says that it changes.
  const wider = planInstall({ ...ctx, clients: ["codex"], profile: "default" });
  assert.equal(count(told(wider), 'its role was "limited" and becomes "default"'), 2);
  // Interrupted there, the entries disagree. Nothing may choose between them but the user.
  run(wider, 2);
  assert.throws(() => planInstall(ctx), /different roles: "default" and "limited"/);
  assert.match(doctor(ctx).join("\n"), /✗ Codex's entries name different roles/);
  run(planInstall({ ...ctx, clients: ["codex"], profile: "limited" }));
  assert.equal(count(read(settings.hooks) + read(settings.codex), "limited"), 4);
  run(planUninstall({ ...ctx, clients: ["codex"] }));
  assert.ok(!existsSync(settings.codex) && existsSync(settings.claude) && registered());
});

test("the preview says first that a person has to confirm the rules", t => {
  const { ctx, vault, all, registered } = fixture(t, { rules: TOPICS });
  const before = all();
  const env = { HOME: ctx.home, PATH: process.env.PATH, CONTEXTBASE_CLAUDE: ctx.claude! };
  const init = (...args: string[]) => {
    const { status, stdout } = spawnSync(process.execPath, [cli, "init", "--vault", vault, ...args], { env, encoding: "utf8", input: "" });
    return { status, stdout };
  };
  assert.doesNotMatch(init().stdout, /Before any of this/);
  // New rules, and rules that changed after they were confirmed.
  for (const unconfirmed of [() => rmSync(join(vault, ".contextbase/access")), () => { confirmAccess(vault); saveConfig(vault, { ...TOPICS, exclude: ["Elsewhere"] }); }]) {
    unconfirmed();
    for (const [args, status] of [[[], 0], [["--yes"], 1]] as const) {
      const said = init(...args);
      assert.equal(said.status, status);
      assert.match(said.stdout, /Before any of this, by hand:\n  - Confirm what agents may read, .*contextbase access --vault \S+/);
      assert.match(said.stdout, /Nothing was changed\. Run the same command again after that\.\n$/);
    }
    assert.throws(() => run(planInstall(ctx)), /confirm these rules/); // the preview is not what stops it
  }
  assert.deepEqual([all(), registered()], [before, undefined]);
  confirmAccess(vault);
  assert.equal(init("--yes").status, 0);
  assert.ok(registered());
});

test("init refuses a role that would get nothing", t => {
  const { ctx, vault, all } = fixture(t, { rules: TOPICS });
  const before = all();
  assert.throws(() => planInstall({ ...ctx, profile: "limted" }), /no role "limted".*"default", "limited"/);
  const { reading, ...rest } = TOPICS;
  saveConfig(vault, { ...rest, reading: { ...reading!, profiles: reading!.profiles.slice(1) } });
  confirmAccess(vault);
  assert.throws(() => planInstall(ctx), /no role "default".*"limited"/);
  assert.equal(all(), before);
  saveConfig(vault, OLDER_MODE);
  confirmAccess(vault);
  assert.throws(() => planInstall({ ...ctx, profile: "default" }), /Roles need a reading policy/);

  const { home, claude } = ctx;
  const env = { HOME: home, PATH: process.env.PATH, CONTEXTBASE_CLAUDE: claude! };
  const command = (...args: string[]) => spawnSync(process.execPath, [cli, ...args, "--vault", vault], { env, encoding: "utf8", input: "" });
  assert.match(command("init", "--client", "antigravity").stderr, /--client must be claude or codex/);
  assert.match(command("init", "--profile", "limited").stderr, /reading policy/);
  assert.match(command("uninstall", "--profile", "limited").stderr, /no meaning/);
  saveConfig(vault, TOPICS);
  confirmAccess(vault);
  assert.equal(command("init", "--client", "codex", "--profile", "limited", "--yes").status, 0);
  assert.match(read(join(vault, ".codex/config.toml")), /"limited"/);
  assert.ok(!existsSync(join(vault, ".claude")));
});

test("doctor notices a program that is gone, and hooks that have not run since they changed", t => {
  const { ctx, settings } = fixture(t);
  run(planInstall(ctx));
  runHook("session-start", { session_id: "s", source: "startup", cwd: ctx.vault }, { vault: ctx.vault, client: "codex" });
  const past = new Date(Date.now() - 60_000), future = new Date(Date.now() + 60_000);
  utimesSync(settings.hooks, past, past);
  assert.match(doctor(ctx).join("\n"), /✓ codex hooks last ran at \S+$/m);
  utimesSync(settings.hooks, future, future);
  assert.match(doctor(ctx).join("\n"), /✗ codex hooks last ran at \S+, before their settings last changed/);
  run(planInstall({ ...ctx, ...OLD }));
  const report = doctor(ctx).join("\n");
  for (const what of ["Claude Code MCP server", "Claude Code hooks", "Codex MCP server", "Codex hooks in"])
    assert.match(report, new RegExp(`✗ ${what}.*${OLD.cli.replaceAll("/", "\\/")} is gone. Run init again`), what);
});

test("approved decisions outlive an uninstall and count again after the next init", t => {
  const { ctx, vault } = fixture(t, { rules: TOPICS });
  run(planInstall(ctx));
  decide(vault);
  const [path, ...others] = decisions(vault);
  assert.match(path!, /^Agent Memory\//);
  assert.equal(others.length, 0);
  const records = () => readdirSync(join(vault, ".contextbase"), { recursive: true }).map(String).sort();
  const before = records();
  const plan = planUninstall(ctx);
  run(plan);
  assert.deepEqual(records(), before);
  assert.match(plan.notes.join("\n"), /approvals .* stay in .*Keep that folder: without it no approved decision counts/);
  assert.doesNotMatch(plan.notes.join("\n"), /delet/i, "there is no index to delete in this mode");
  run(planInstall(ctx));
  assert.deepEqual(decisions(vault), [path]);
});

test("switching to topics tells the user, and no agent, which older memories stay behind", t => {
  const { vault, ctx } = fixture(t);
  assert.deepEqual(olderMemories(vault, loadConfig(vault)), []);
  remember(vault, "room.md", '---\ntype: decision\nsummary: "Room 101"\nabout:\n  - "[[Study/Plan]]"\n---\nBecause of the projector.\n');
  remember(vault, "loose.md", "projector, too\n");
  const preview = previewAccess(vault, TOPICS);
  assert.deepEqual(preview.older, [{ path: "Agent Memory/loose.md" }, { path: "Agent Memory/room.md", type: "decision", summary: "Room 101" }]);
  assert.deepEqual(previewAccess(vault).older, [], "the older mode still gives them to agents");

  saveConfig(vault, TOPICS);
  const { stdout } = spawnSync(process.execPath, [cli, "access", "--vault", vault], { encoding: "utf8", input: "" });
  assert.match(stdout, /2 in "Agent Memory" that agents saved without your approval\. No agent gets these/);
  assert.match(stdout, /"Agent Memory\/room\.md": decision, Room 101/);
  confirmAccess(vault);
  assert.match(doctor(ctx).join("\n"), /\? 2 older memories .* no agent gets/);

  decide(vault); // an approved one is not older
  assert.equal(olderMemories(vault, TOPICS).length, 2);
  for (const request of [{ tool: "search", query: "projector" }, { tool: "recent" }, { tool: "fetch", path: "Agent Memory/room.md" }] as const)
    assert.doesNotMatch(JSON.stringify(readOnce(vault, { ...request, topic: "study" })), /Room 101|room\.md|loose|older/i, request.tool);
  assert.doesNotMatch(runHook("session-start", { session_id: "s", source: "startup", cwd: join(vault, "Study") }, { vault, client: "claude" }), /Room 101|older/i);

  // Excluding the folder must not make them vanish from the list. They are not opened then.
  assert.deepEqual(olderMemories(vault, { ...TOPICS, exclude: ["Agent Memory"] }).slice(-2), [{ path: "Agent Memory/loose.md" }, { path: "Agent Memory/room.md" }]);
});

test("rules from a newer version stop everything and say what to do", t => {
  const { vault } = fixture(t, { rules: TOPICS });
  const file = join(vault, ".contextbase/config.json");
  const rules = JSON.parse(read(file));
  for (const newer of [{ ...rules, retention: 3 }, { ...rules, reading: { ...rules.reading, retention: 3 } },
    { ...rules, reading: { ...rules.reading, profiles: [{ ...rules.reading.profiles[0], retention: 3 }] } }]) {
    writeFileSync(file, JSON.stringify(newer));
    assert.throws(() => approvedConfig(vault), /"retention"\. If a newer version of Contextbase wrote it, update this one/);
    assert.equal(readOnce(vault, { tool: "recent", topic: "study" }).status, "unavailable");
    const shown = overview(vault);
    assert.ok(shown.kind === "error" && shown.message.includes("update this one"));
  }
});
