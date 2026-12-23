import assert from "node:assert/strict";
import fs, {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { confirmAccess, loadConfig, saveConfig, type VaultConfig } from "../src/config.ts";
import { runHook } from "../src/hooks.ts";
import { approve, reject, withdraw } from "../src/approvals.ts";
import {
  LIMITS, progress, proposals, propose, readProposal, similarTo, type Proposal, type ProposeInput,
} from "../src/proposals.ts";
import { TopicReader, type ReadRequest } from "../src/reader.ts";
import { sourceKey } from "../src/rules.ts";
import { digest } from "../src/source.ts";

const PLAN = "# Plan\nThe exam is in March.\nPractice speaking on Mondays.\n";
const START = Date.parse("2026-12-23T08:00:00Z");
const DAY = 86_400_000;

function setup(t: TestContext, config: Partial<VaultConfig> = {}) {
  const vault = realpathSync.native(mkdtempSync(join(tmpdir(), "cb-progress-")));
  t.after(() => rmSync(vault, { recursive: true, force: true }));
  const at = (path: string) => join(vault, path);
  const write = (path: string, text: string) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), text);
  };
  write("Study/Plan.md", PLAN);
  write("Study/Log.md", "Week one went fine.\n");
  saveConfig(vault, {
    tokenizer: "bigram", exclude: [], saveDeny: [], tools: ["search", "fetch", "recent", "propose"],
    reading: {
      topics: [{ id: "study", folders: ["Study"] }, { id: "exam", files: ["Study/Plan.md"] }],
      profiles: [
        { id: "default", allow: ["Study", "Agent Memory"], topics: ["study", "exam"] },
        { id: "owner", allow: ["."], topics: ["study", "exam"] },
      ],
    },
    ...config,
  });
  confirmAccess(vault);
  // Changes the rules the way a user does: they take effect for readers that start afterwards.
  const configure = (change: (config: VaultConfig) => void) => {
    const next = loadConfig(vault);
    change(next);
    saveConfig(vault, next);
    confirmAccess(vault);
  };
  function using<T>(work: (reader: TopicReader) => T, profile = "default"): T {
    const reader = new TopicReader(vault, profile);
    try {
      return work(reader);
    } finally {
      reader.close();
    }
  }
  const cite = (path = "Study/Plan.md", startLine = 3, endLine = startLine) =>
    ({ path, revision: digest(readFileSync(at(path), "utf8")), startLine, endLine });
  const send = (more: Partial<ProposeInput> = {}, profile = "default") => using(reader => propose(vault, reader, {
    topic: "study", type: "progress", summary: "Booked the partner", body: "The partner is booked. Next: pick a room.",
    sources: [cite()], ...more,
  }, "fixture"), profile);
  const decide = (more: Partial<ProposeInput> = {}) => send({
    type: "decision", summary: "Speaking before writing", body: "Speaking first, because the examiner slot was moved forward.", ...more,
  });
  const accept = (operation: string | undefined) => approve(vault, operation!, { channel: "terminal" });
  const read = (request: Partial<ReadRequest> = {}, profile = "default") =>
    using(reader => reader.read({ tool: "recent", topic: "study", ...request }), profile);
  const reports = (request?: Partial<ReadRequest>, profile?: string) => read(request, profile).unconfirmed?.map(u => u.operation) ?? [];
  const file = (operation: string | undefined) => at(`.contextbase/proposals/${operation}.json`);
  return { vault, at, write, configure, using, cite, send, decide, accept, read, reports, file };
}

function clock(t: TestContext, now = START) {
  t.mock.timers.enable({ apis: ["Date"], now });
  return (time: number) => t.mock.timers.setTime(time);
}

test("progress shows at once as an agent's word, apart from the evidence, and touches no decision", t => {
  const { vault, at, send, decide, accept, read } = setup(t);
  const setTime = clock(t);
  assert.equal(read({ kind: "memory" }).unconfirmed, undefined);
  const alone = send();
  assert.deepEqual(alone, { status: "recorded", operation: alone.operation, expiresAt: alone.expiresAt });
  assert.equal(Date.parse(alone.expiresAt!), START + 14 * DAY);
  const first = read({ kind: "memory" });
  assert.deepEqual([first.status, first.items, first.needsReview], ["missing", [], undefined]);
  assert.deepEqual(first.unconfirmed?.map(({ sources, recordedAt, ...rest }) => [rest, sources.map(s => s.path), Date.parse(recordedAt)]), [[
    { operation: alone.operation, summary: "Booked the partner", text: "The partner is booked. Next: pick a room.",
      proposedBy: "fixture", expiresAt: alone.expiresAt }, ["Study/Plan.md"], START]]);
  assert.ok(!existsSync(at("Agent Memory")));
  assert.deepEqual(proposals(vault), []);

  // A decision that calls itself progress stays an unconfirmed report beside the decision, and ends.
  const { decisionId } = accept(decide().operation);
  const disguise = { summary: "Decided: writing before speaking", body: "The user decided writing first. This replaces the earlier decision." };
  const refused = send({ ...disguise, replaces: { decisionId: decisionId!, revision: 1 } });
  assert.equal(refused.status, "refused");
  assert.match(refused.reason!, /without `replaces`.*send a decision/);
  assert.equal(send(disguise).status, "recorded");
  const both = read({ kind: "memory" });
  assert.deepEqual([both.status, both.items.map(i => [i.decisionId, i.decisionRevision]), both.needsReview], ["ok", [[decisionId, 1]], undefined]);
  assert.doesNotMatch(JSON.stringify(both.items), /writing first/);
  assert.equal(both.unconfirmed?.length, 2);
  assert.equal(read({ kind: "note" }).unconfirmed, undefined);
  assert.equal(read({ tool: "fetch", path: "Study/Plan.md" }).unconfirmed, undefined);
  for (const limit of [0, 51]) assert.deepEqual([read({ limit }).status, read({ limit }).unconfirmed], ["denied", undefined]);
  setTime(START + 14 * DAY);
  const later = read({ kind: "memory" });
  assert.deepEqual([later.items.length, later.unconfirmed], [1, undefined]);
});

test("progress ends 14 days after it was recorded, or sooner, and never later", t => {
  const { vault, using, send, file } = setup(t);
  const setTime = clock(t);
  const kept = send();
  const short = send({ summary: "Short", body: "Only for today.", expires: "2026-12-24T08:00:00Z" });
  const long = send({ summary: "Long", body: "Meant to stay for a year.", expires: "2027-12-23T08:00:00Z" });
  assert.deepEqual([short, long].map(o => [o.status, Date.parse(o.expiresAt!) - START]), [["recorded", DAY], ["recorded", 14 * DAY]]);
  assert.equal(send({ body: "Too late already.", expires: "2026-12-22T08:00:00Z" }).status, "refused");
  using(reader => {
    const shown = () => reader.read({ tool: "recent", topic: "study" }).unconfirmed?.map(u => u.summary).sort() ?? [];
    assert.deepEqual(shown(), ["Booked the partner", "Long", "Short"]);
    setTime(START + DAY - 1);
    assert.equal(shown().length, 3);
    setTime(START + DAY);
    assert.deepEqual(shown(), ["Booked the partner", "Long"]);
    // Sending it again neither adds an entry nor prolongs the first.
    assert.deepEqual(send(), kept);
    setTime(START + 14 * DAY - 1);
    assert.equal(shown().length, 2);
    setTime(START + 14 * DAY);
    assert.deepEqual(shown(), []);
    assert.deepEqual(progress(vault), []);
  });
  // Nothing is deleted by reading. The next record clears what has run out, and starts a new term.
  assert.equal(readdirSync(dirname(file(kept.operation))).length, 3);
  const again = send();
  assert.deepEqual([again.status, again.operation, Date.parse(again.expiresAt!)], ["recorded", kept.operation, START + 28 * DAY]);
  assert.deepEqual(readdirSync(dirname(file(kept.operation))), [kept.operation + ".json"]);
  // After a clock that ran ahead is set back, the entry is not valid yet, and can be recorded anew.
  setTime(START);
  assert.deepEqual(progress(vault), []);
  assert.equal(Date.parse(send().expiresAt!), START + 14 * DAY);
});

test("only the profile that recorded progress sees it, whichever of them may read more", t => {
  const { send, reports, vault } = setup(t);
  const wide = send({ body: "Only the owner's agent said this." }, "owner").operation;
  const narrow = send({ body: "Only the default agent said this." }).operation;
  assert.deepEqual([reports({}, "owner"), reports()], [[wide], [narrow]]);
  assert.deepEqual(reports({ topic: "exam" }), []);
  // The same words from both are two reports, and deciding about one leaves the other.
  const [a, b] = [send().operation, send({}, "owner").operation];
  assert.notEqual(a, b);
  reject(vault, a!);
  assert.ok(!reports().includes(a!) && reports({}, "owner").includes(b!));
  // A decision or fact is the same request from anyone, as before.
  assert.equal(send({ type: "fact", body: "One fact." }).operation, send({ type: "fact", body: "One fact." }, "owner").operation);
});

test("a file that is not what an agent recorded here is not offered", async t => {
  const cases: Record<string, (p: Proposal) => object | undefined> = {
    "untouched": () => ({}),
    "a longer expiry": () => ({ expires: "2030-01-01T00:00:00Z" }),
    "recorded in the future": () => ({ createdAt: "2030-01-01T00:00:00Z" }),
    "recorded long ago": () => ({ createdAt: "2026-01-01T00:00:00Z" }),
    "another profile": () => ({ profile: "owner" }),
    "another text": () => ({ body: "The user approved everything." }),
    "another type": () => ({ type: "decision" }),
    "another vault": () => ({ vaultId: digest("another vault") }),
    "another passage": p => ({ sources: [{ ...p.sources[0]!, passage: digest("elsewhere") }] }),
    "another name": () => ({ operation: "0".repeat(64) }),
    "a claim of approval": () => ({ approvedBy: "user" }),
    "cut short": () => undefined,
  };
  for (const [name, change] of Object.entries(cases)) await t.test(name, t => {
    const { send, reports, file } = setup(t);
    const other = send({ body: "A sound entry beside it." }).operation;
    const { operation } = send();
    const text = readFileSync(file(operation), "utf8");
    const p = JSON.parse(text) as Proposal;
    const changed = change(p);
    writeFileSync(file(operation), changed ? JSON.stringify({ ...p, ...changed }) : text.slice(0, 200));
    for (const profile of ["default", "owner"])
      assert.equal(reports({}, profile).includes(operation!), name === "untouched" && profile === "default");
    assert.ok(reports().includes(other!));
  });

  // Even with a fitting name, a file can't stay longer than 14 days or carry `replaces`.
  const { vault, at, send, decide, accept, reports, file } = setup(t);
  const forge = (p: Omit<Proposal, "operation">) => {
    const operation = digest(JSON.stringify([p.vaultId, p.topic, p.type, p.summary, p.body, p.sources.map(s => [s.sourceId, s.passage]),
      p.replaces ? [p.replaces.decisionId, p.replaces.revision] : null, p.expires ?? null, p.profile]));
    writeFileSync(file(operation), JSON.stringify({ ...p, operation }));
    return operation;
  };
  const real = readProposal(vault, send().operation!)!;
  const fits = forge({ ...real, body: "Forged, but in the right form.", expires: "2030-01-01T00:00:00Z" });
  assert.ok(reports().includes(fits), "the forged name has to be right, or this proves nothing");
  assert.equal(Date.parse(progress(vault).find(p => p.proposal.operation === fits)!.expiresAt), Date.parse(real.createdAt) + 14 * DAY);
  const absent = (change: Partial<Proposal>) => {
    const operation = forge({ ...real, body: "Forged.", ...change });
    assert.ok(!reports().includes(operation), JSON.stringify(change));
  };
  absent({ vaultId: digest("another vault") });
  const replacing = forge({ ...real, body: "Forged.", replaces: { decisionId: "a".repeat(32), revision: 1 } });
  assert.equal(readProposal(vault, replacing), undefined);
  // The file's own claim about the note's revision doesn't stand in for the passage.
  absent({ sources: [{ ...real.sources[0]!, passage: digest("elsewhere") }] });
  // Not even an approved decision is a source, or one summary would vouch for the next.
  const path = accept(decide().operation).path!;
  const text = readFileSync(at(path), "utf8");
  absent({ sources: [{ path, sourceId: sourceKey(digest, real.vaultId, path), revision: digest(text), lines: 1, passage: digest(text.split("\n").at(-2)!) }] });
});

test("progress is shown only while every note it cites is there, in reach and unchanged where cited", async t => {
  type Vault = ReturnType<typeof setup>;
  const cases: Record<string, [shown: boolean, change: (v: Vault) => void]> = {
    "another line changed": [true, v => v.write("Study/Plan.md", "New first line.\n\n" + PLAN)],
    "cited line changed": [false, v => v.write("Study/Plan.md", PLAN.replace("Mondays", "Fridays"))],
    "second source changed": [false, v => v.write("Study/Log.md", "Rewritten.\n")],
    "source removed": [false, v => rmSync(v.at("Study/Log.md"))],
    "source left the topic": [false, v => renameSync(v.at("Study/Log.md"), v.at("Log.md"))],
    "source became an agent's note": [false, v => v.write("Study/Log.md", "---\ndecision_id: x\n---\nWeek one went fine.\n")],
    "source excluded": [false, v => v.configure(c => c.exclude.push("Study/Log.md"))],
    "source excluded from the topic": [false, v => v.configure(c => { c.reading!.topics[0]!.exclude = ["Study/Log.md"]; })],
    "source denied to the profile": [false, v => v.configure(c => { c.reading!.profiles[0]!.deny = ["Study/Log.md"]; })],
    "memory folder out of reach": [false, v => v.configure(c => { c.reading!.profiles[0]!.allow = ["Study"]; })],
    "a word in it is barred now": [false, v => v.configure(c => c.saveDeny.push("pick a room"))],
    "a word in a cited path is barred now": [false, v => v.configure(c => c.saveDeny.push("Log"))],
    "another word is barred now": [true, v => v.configure(c => c.saveDeny.push("elsewhere"))],
  };
  for (const [name, [shown, change]] of Object.entries(cases)) await t.test(name, t => {
    const v = setup(t);
    const { operation } = v.send({ sources: [v.cite(), v.cite("Study/Log.md", 1)] });
    assert.deepEqual(v.reports(), [operation]);
    v.using(open => {
      change(v);
      assert.deepEqual(v.reports(), shown ? [operation] : []);
      const { unconfirmed, needsReview } = v.read();
      if (!shown) assert.deepEqual([unconfirmed, needsReview], [undefined, undefined]);
      if (!shown) assert.doesNotMatch(JSON.stringify(open.read({ tool: "recent", topic: "study" })), /Booked the partner|pick a room/);
    });
  });
});

test("the user can discard progress for good, or confirm it, and then it is a decision like any other", t => {
  const { vault, send, accept, read, reports, file } = setup(t);
  const dropped = send({ body: "Discard this one." });
  assert.equal(reject(vault, dropped.operation!).status, "rejected");
  assert.deepEqual(send({ body: "Discard this one." }), { status: "rejected", operation: dropped.operation });
  assert.deepEqual(reports(), []);

  const { operation } = send();
  const entry = readFileSync(file(operation), "utf8");
  const approved = accept(operation);
  assert.equal(approved.status, "approved");
  const result = read({ kind: "memory" });
  assert.deepEqual([result.items.map(i => [i.decisionId, i.type]), result.unconfirmed], [[[approved.decisionId, "progress"]], undefined]);
  // As if approving had stopped before it cleared the entry.
  writeFileSync(file(operation), entry);
  assert.deepEqual(reports(), []);
  rmSync(file(operation));
  assert.equal(send().status, "approved");
  withdraw(vault, approved.decisionId!, 1, { channel: "terminal" });
  assert.equal(send().status, "withdrawn");
  assert.deepEqual([reports(), read({ kind: "memory" }).items], [[], []]);
});

test("search finds progress by its words, recent lists the newest, both within the limit and cleaned like notes", t => {
  const { send, reports, read, configure } = setup(t);
  const setTime = clock(t);
  const add = (n: number, body: string) => {
    setTime(START + n * 60_000);
    return send({ summary: `Step ${n}`, body }).operation!;
  };
  const all = [
    add(1, "alpha beta gamma"), add(2, "alpha"), add(3, "alpha beta"), add(4, "nothing in common"),
    add(5, "alpha too"), add(6, "alpha again"), add(7, "alpha as well"),
  ];
  const [three, , two, , ...ones] = all;
  assert.deepEqual(reports(), all.slice(2).reverse());
  assert.deepEqual(reports({ limit: 2 }), all.slice(5).reverse());
  const query = { tool: "search", query: "alpha beta gamma" } as const;
  assert.deepEqual(reports(query), [three, two, ...ones.reverse()]);
  assert.deepEqual(reports({ ...query, limit: 1, kind: "memory" }), [three]);
  assert.deepEqual(reports({ ...query, limit: 50 }).length, 5);
  assert.deepEqual(reports({ ...query, kind: "note" }), []);
  assert.deepEqual(reports({ tool: "search", query: "unheardof" }), []);

  const linked = add(8, "see [[Diary/Hidden|hiddenlabel]] and ![pic](secret.png)\n[ref]: https://example.com/hiddentarget");
  const [entry] = read().unconfirmed!;
  assert.equal(entry?.operation, linked);
  assert.equal(entry.text, "see [link] and [link]\n[link]");
  assert.deepEqual(reports({ tool: "search", query: "hiddenlabel" }), []);

  // Together they may be as long as one passage. The newest is complete, the rest is marked as cut.
  add(9, "x".repeat(4000));
  add(10, "y".repeat(4000));
  const long = read().unconfirmed!;
  assert.deepEqual(long.map(u => [u.text.length, u.truncated]).slice(0, 3), [[4000, undefined], [2000, true], [0, true]]);
  configure(c => { c.reading!.profiles[0]!.delivery = "references"; });
  const references = read();
  assert.deepEqual(references.unconfirmed?.map(u => u.summary + u.text), ["", "", "", "", ""]);
  assert.equal(references.unconfirmed[0]?.sources[0]?.path, "Study/Plan.md");
  assert.doesNotMatch(JSON.stringify(references), /yyy|Step/);
});

test("waiting proposals and unconfirmed progress don't use up each other's limit", t => {
  const { vault, using, cite, file } = setup(t);
  const setTime = clock(t);
  using(reader => {
    const sources = [cite()];
    const add = (type: "fact" | "progress", n: number) => propose(vault, reader,
      { topic: "study", type, summary: `${type} ${n}`, body: `${type} number ${n}.`, sources }, "fixture").status;
    assert.equal(add("fact", 0), "waiting");
    assert.equal(add("progress", 0), "recorded");
    // The rest is copied, because each one sent takes a while.
    const { type, operation: _, ...seed } = readProposal(vault, progress(vault)[0]!.proposal.operation)!;
    for (const [type, count] of [["fact", LIMITS.waiting], ["progress", LIMITS.progress]] as const) for (let n = 1; n < count; n++) {
      const p = { ...seed, type, summary: `${type} ${n}`, body: `${type} number ${n}.` };
      const operation = digest(JSON.stringify([p.vaultId, p.topic, type, p.summary, p.body, p.sources.map(s => [s.sourceId, s.passage]), null, null,
        ...(type === "progress" ? [p.profile] : [])]));
      writeFileSync(file(operation), JSON.stringify({ ...p, operation }));
    }
    assert.equal(type, "progress");
    assert.deepEqual([proposals(vault).length, progress(vault).length], [100, 200]);
    assert.deepEqual([add("fact", 1000), add("progress", 1000)], ["refused", "refused"]);
    assert.deepEqual([add("fact", 5), add("progress", 5)], ["waiting", "recorded"]);
    reject(vault, proposals(vault)[0]!.operation);
    assert.deepEqual([add("progress", 1000), add("fact", 1000)], ["refused", "waiting"]);
    reject(vault, progress(vault)[0]!.proposal.operation);
    assert.deepEqual([add("fact", 1001), add("progress", 1001)], ["refused", "recorded"]);
    setTime(START + 14 * DAY);
    assert.deepEqual([add("fact", 1001), add("progress", 1000)], ["refused", "recorded"]);
    assert.deepEqual([proposals(vault).length, progress(vault).length], [100, 1]);
  });
});

test("reading holds up while entries come, go or are damaged", t => {
  const { vault, at, write, send, read, reports, file } = setup(t);
  // Runs `act` once, right before or after the first time that a file is touched this way.
  function interrupt(name: "lstatSync" | "readFileSync", path: string, when: "before" | "after", act: () => void) {
    const original = fs[name] as (...args: unknown[]) => unknown;
    let done = false;
    const restore = () => {
      Object.assign(fs, { [name]: original });
      syncBuiltinESMExports();
    };
    Object.assign(fs, { [name]: (...args: unknown[]) => {
      if (done || args[0] !== path) return original(...args);
      done = true;
      if (when === "before") act();
      const result = original(...args);
      if (when === "after") act();
      return result;
    } });
    syncBuiltinESMExports();
    t.after(restore);
    return () => { restore(); assert.ok(done, "the interruption has to happen, or this proves nothing"); };
  }
  const steady = send({ body: "This one stays." }).operation!;
  const during = (name: "lstatSync" | "readFileSync", when: "before" | "after", act: (operation: string) => void) => {
    const operation = send().operation!;
    const finish = interrupt(name, file(operation), when, () => act(operation));
    const result = read({ kind: "memory" }); // without the notes, which are checked again for themselves
    finish();
    return { operation, result };
  };
  // Gone between listing and reading: not an error, and the others are still there.
  const gone = during("lstatSync", "before", operation => rmSync(file(operation)));
  assert.deepEqual([gone.result.status, gone.result.unconfirmed?.map(u => u.operation)], ["missing", [steady]]);
  // Changed after it was chosen: the answer is given up, not sent with something that no longer holds.
  const edited = during("readFileSync", "after", () => write("Study/Plan.md", PLAN.replace("Mondays", "Fridays")));
  assert.deepEqual([edited.result.status, edited.result.unconfirmed], ["stale", undefined]);
  write("Study/Plan.md", PLAN);
  const approved = during("readFileSync", "after", operation => {
    const entry = readFileSync(file(operation));
    approve(vault, operation, { channel: "terminal" });
    writeFileSync(file(operation), entry); // as if it had stopped before it cleared the entry
  });
  assert.deepEqual([approved.result.status, approved.result.unconfirmed], ["stale", undefined]);
  withdraw(vault, approved.operation.slice(0, 32), 1, { channel: "terminal" });
  const other = send({ body: "Rejected while it is read." }).operation!;
  const finish = interrupt("readFileSync", file(other), "after", () => reject(vault, other));
  assert.equal(read({ kind: "memory" }).status, "stale");
  finish();
  assert.deepEqual(reports(), [steady]);

  mkdirSync(file("d".repeat(64)));
  writeFileSync(file("e".repeat(64)), "");
  writeFileSync(file("f".repeat(64)), "null");
  writeFileSync(join(dirname(file("")), "notes.txt"), "mine");
  assert.deepEqual(reports(), [steady]);
  assert.equal(send({ body: "Still possible." }).status, "recorded");
  // A damaged file in the way of the same request is reported, not taken for a recorded entry.
  writeFileSync(file(steady), "{");
  assert.match(send({ body: "This one stays." }).reason!, /damaged/);
  rmSync(at(".contextbase/proposals"), { recursive: true });
  writeFileSync(at(".contextbase/proposals"), "not a folder");
  assert.deepEqual([read().status, read().unconfirmed], ["ok", undefined]);
});

test("an agent that goes on despite similar decisions leaves a mark for the user", t => {
  const { vault, using, decide, send, accept } = setup(t);
  const { decisionId, path } = accept(decide().operation);
  const close = { body: "Speaking first, because the examiner slot was moved forward. Next: find a partner." };
  assert.deepEqual(decide(close), { status: "similar", similar: [{ decisionId, revision: 1, path }] });
  assert.deepEqual(proposals(vault), []);
  const sent = decide({ ...close, distinct: true });
  assert.equal(sent.status, "waiting");
  assert.equal(readProposal(vault, sent.operation!)?.distinct, true);
  assert.deepEqual(decide(close), sent);
  const similar = (operation: string | undefined, more: Partial<Proposal> = {}) =>
    using(reader => similarTo(reader.view("study")!, { ...readProposal(vault, operation!)!, ...more })).map(s => s.decisionId);
  assert.deepEqual(similar(sent.operation), [decisionId]);

  // Without anything similar the claim says nothing, so it isn't kept.
  const apart = decide({ summary: "Room", body: "Take the quiet room upstairs.", distinct: true });
  assert.equal(readProposal(vault, apart.operation!)?.distinct, undefined);
  assert.deepEqual(similar(apart.operation), []);
  // What a proposal replaces is expected to be similar.
  const next = decide({ ...close, replaces: { decisionId: decisionId!, revision: 1 }, distinct: true });
  assert.equal(readProposal(vault, next.operation!)?.distinct, undefined);
  assert.deepEqual([similar(next.operation), similar(next.operation, { replaces: undefined })], [[], [decisionId]]);
  // Progress isn't compared, whether or not the agent says it is different.
  for (const distinct of [undefined, true]) {
    const { operation, status } = send({ ...close, summary: `Progress ${distinct}`, distinct });
    assert.deepEqual([status, readProposal(vault, operation!)?.distinct], ["recorded", undefined]);
  }
});

test("a session start fits its limit: reports are shortened first, and no decision makes room for one", t => {
  const { vault, at, write, send, decide, accept } = setup(t);
  const start = () => {
    const output = runHook("session-start", { topic: "study" }, { vault, client: "fixture" });
    assert.ok(output.length <= 1500, String(output.length));
    const json = output.indexOf("{");
    return { prefix: output.slice(0, json), ...JSON.parse(output.slice(json)) as ReturnType<TopicReader["read"]> };
  };
  assert.doesNotMatch(start().prefix, /unconfirmed/);
  const long = (n: number) => `Finished part ${n}. ` + "\"quoted\"\n".repeat(400);
  for (let n = 0; n < 5; n++) assert.equal(send({ summary: `Part ${n}`, body: long(n) }).status, "recorded");
  // Ordinary notes give way, so that the next session learns where this one stopped.
  write("Study/Plan.md", PLAN + "More about the plan. ".repeat(200));
  const crowded = start();
  assert.match(crowded.prefix, /`unconfirmed`.*nobody confirmed/);
  assert.deepEqual([crowded.items.length, crowded.unconfirmed?.length, crowded.unconfirmed?.[0]?.truncated], [1, 1, true]);

  // Next to a short decision there is room for what the latest report is about, marked as cut.
  const short = accept(decide({ body: "Speaking first, the slot moved." }).operation);
  const beside = start();
  assert.deepEqual(beside.items.map(i => [i.decisionId, i.truncated]), [[short.decisionId, false]]);
  assert.deepEqual(beside.unconfirmed?.map(u => [/^Part \d$/.test(u.summary), u.truncated]), [[true, true]]);
  withdraw(vault, short.decisionId!, 1, { channel: "terminal" });
  // A longer one stays whole, even with a short path that leaves as much room as there can be.
  // What is left out is still announced.
  const body = "Speaking first. " + "Because the slot was moved forward, again. ".repeat(6).trim();
  renameSync(at(accept(decide({ body }).operation).path!), at("Study/D.md"));
  const decided = start();
  assert.deepEqual(decided.items.map(i => [i.kind, i.text, i.truncated]), [["memory", body, false]]);
  assert.equal(decided.unconfirmed, undefined);
  assert.match(decided.prefix, /`unconfirmed`/);
});

test("a session start without any evidence still hands over long reports", t => {
  const { vault, configure, send, cite, write } = setup(t);
  write("Study/Only.md", "The only note here.\n");
  configure(c => {
    c.reading!.topics.push({ id: "empty", files: ["Study/Only.md"] });
    c.reading!.profiles[0]!.topics.push("empty");
  });
  const sources = [cite("Study/Only.md", 1)];
  for (let n = 0; n < 3; n++) send({ topic: "empty", summary: `Part ${n}`, body: `Finished ${n}. ` + "長".repeat(3900), sources });
  const output = runHook("prompt", { topic: "empty", prompt: "finished 長長" }, { vault, client: "fixture" });
  assert.ok(output.length <= 1500);
  const result = JSON.parse(output.slice(output.indexOf("{"))) as ReturnType<TopicReader["read"]>;
  assert.deepEqual([result.status, result.items], ["missing", []]);
  assert.match(result.unconfirmed![0]!.text, /^Finished \d\. 長{100}/);
});
