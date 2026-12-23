import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { confirmAccess, localFile, saveConfig } from "../src/config.ts";
import type { ReadResult } from "../src/reader.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const blue = "Open/Blue.md";
const green = "Garden/Green.md";
const isolated = "Isolated/Hidden.md";
const query = "beaconverified";
const hiddenMarker = "private-check-unique-token";

type Profile = "desk" | "guest";
type Tool = "search" | "recent" | "fetch";

function fixture(t: TestContext) {
  const vault = mkdtempSync(join(tmpdir(), "contextbase-m5-ports-"));
  const clients: Client[] = [];
  t.after(async () => {
    try {
      for (const result of await Promise.allSettled(clients.map((client) => client.close()))) {
        if (result.status === "rejected") throw result.reason;
      }
    } finally {
      rmSync(vault, { recursive: true, force: true });
    }
  });
  for (const [path, contents] of [
    [blue, `---\ntags: [blue]\n---\n# Blue\n${query} clear blue sky\n`],
    [green, `# Green\n${query} green garden\n`],
    [isolated, `---\ntags: [blue, ${hiddenMarker}]\n---\n# Hidden\n${query} ${hiddenMarker}\n`],
  ] as const) {
    const destination = join(vault, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, contents);
  }
  saveConfig(vault, {
    tokenizer: "bigram",
    exclude: [],
    saveDeny: [],
    reading: {
      topics: [{ id: "blue", tags: ["blue"] }, { id: "green", folders: ["Garden"] }],
      profiles: [
        { id: "desk", topics: ["blue", "green"], allow: ["."], deny: ["Isolated"] },
        { id: "guest", topics: ["blue"], allow: ["."], deny: ["Isolated"] },
      ],
    },
  });
  confirmAccess(vault);
  return {
    rewriteBlue(body: string) {
      writeFileSync(join(vault, blue), `---\ntags: [blue]\n---\n# Blue\n${query} ${body}\n`);
    },
    revoke() {
      rmSync(localFile(vault, "access"));
    },
    run(profile: Profile, ...args: string[]) {
      const result = spawnSync(process.execPath, [cli, ...args, "--vault", vault], {
        cwd: vault,
        env: { CONTEXTBASE_PROFILE: profile },
        encoding: "utf8",
        timeout: 5000,
      });
      assert.ifError(result.error);
      assert.ok(result.stdout, result.stderr);
      assertNoHidden(result.stderr);
      return result.stdout;
    },
    async connect(profile: Profile, name: string) {
      const client = new Client({ name, version: "0.0.0" });
      clients.push(client);
      await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: [cli, "serve", "--vault", vault],
        cwd: vault,
        env: { CONTEXTBASE_PROFILE: profile },
        stderr: "pipe",
      }), { timeout: 5000 });
      return client;
    },
  };
}

test("local approval previews per-profile paths without scanning denied filenames into the report", t => {
  const { run } = fixture(t);
  const preview = run("desk", "access");
  assert.ok(preview.includes(blue));
  assert.equal(preview.split("files readable locally").length - 1, 2);
  assert.ok(!preview.includes(isolated));
  assert.ok(!preview.includes(query));
});

async function call(client: Client, name: Tool, args: Record<string, unknown>) {
  const { content } = await client.callTool({ name, arguments: args }, undefined, { timeout: 5000 });
  assert.ok(Array.isArray(content));
  const part = content[0];
  assert.ok(part?.type === "text" && typeof part.text === "string");
  return part.text;
}

function assertNoHidden(text: string) {
  for (const value of ["Isolated", "Hidden.md", hiddenMarker]) {
    assert.ok(!text.includes(value), text);
  }
}

function response(text: string): ReadResult {
  assertNoHidden(text);
  return JSON.parse(text);
}

function paths(text: string) {
  const result = response(text);
  assert.equal(result.status, "ok", text);
  assert.ok(Array.isArray(result.items), text);
  return result.items.map(({ path }) => path);
}

function denied(text: string) {
  const result = response(text);
  assert.match(result.status, /^(denied|missing|unavailable)$/, text);
  assert.equal(result.items?.length ?? 0, 0, text);
}

test("CLI and MCP serve the same topic for search, recent and fetch", async (t) => {
  const { connect, run } = fixture(t);
  const client = await connect("desk", "synthetic-test-client");
  for (const [tool, args, cliArgs] of [
    ["search", { query }, [query]],
    ["recent", {}, []],
    ["fetch", { path: blue }, [blue]],
  ] as const) {
    const fromCli = run("desk", tool, ...cliArgs, "--topic", "blue");
    const fromMcp = await call(client, tool, { ...args, topic: "blue" });
    for (const result of [fromCli, fromMcp]) {
      assert.deepEqual(paths(result), [blue]);
      assert.ok(!result.includes(green), result);
    }
  }
  const listed = await client.listTools(undefined, { timeout: 5000 });
  assert.deepEqual(listed.tools.map(({ name }) => name).sort(), ["fetch", "recent", "search"]);
  for (const result of [run("desk", "fetch", isolated, "--topic", "blue"),
    await call(client, "fetch", { path: isolated, topic: "blue" })]) {
    denied(result);
  }
});

test("root requests require a topic and switching topics does not carry results across", async (t) => {
  const { connect, run } = fixture(t);
  const client = await connect("desk", "synthetic-test-client");
  assert.deepEqual(paths(await call(client, "search", { query, topic: "blue" })), [blue]);
  for (const result of [run("desk", "recent"), await call(client, "recent", {})]) {
    assert.equal(response(result).status, "select", result);
    assert.ok(!result.includes(blue) && !result.includes(green) && !result.includes(query), result);
  }
  for (const result of [run("desk", "search", query, "--topic", "green"),
    await call(client, "search", { query, topic: "green" })]) {
    assert.deepEqual(paths(result), [green]);
    assert.ok(!result.includes(blue), result);
  }
  for (const result of [run("desk", "search", "clear blue sky", "--topic", "green"),
    await call(client, "search", { query: "clear blue sky", topic: "green" })]) {
    assert.ok(!result.includes(blue), result);
    assertNoHidden(result);
    assert.equal(response(result).items?.length ?? 0, 0, result);
  }
});

test("host profile limits a client claiming another identity and rechecks access in the existing session", async (t) => {
  const { connect, revoke, run } = fixture(t);
  const guest = await connect("guest", "desk");
  const desk = await connect("desk", "guest");
  assert.deepEqual(paths(await call(guest, "search", { query, topic: "blue" })), [blue]);
  assert.deepEqual(paths(await call(desk, "search", { query, topic: "green" })), [green]);
  for (const result of [
    run("guest", "search", query, "--topic", "green"),
    await call(guest, "search", { query, topic: "green" }),
    await call(guest, "search", { query, topic: "green", profile: "desk", allow: ["."] }),
  ]) {
    denied(result);
    assert.ok(!result.includes(green), result);
  }

  revoke();
  for (const result of [
    run("guest", "search", query, "--topic", "blue"),
    await call(guest, "search", { query, topic: "blue" }),
    await call(desk, "fetch", { path: green, topic: "green" }),
  ]) {
    denied(result);
    assert.ok(!result.includes(blue) && !result.includes(green) && !result.includes(query), result);
  }
});

function citedPassage(text: string) {
  const { status, vaultId, policyVersion, topic, items } = response(text);
  assert.equal(status, "ok", text);
  assert.ok(vaultId && policyVersion, text);
  assert.equal(topic, "blue", text);
  assert.equal(items.length, 1, text);
  const [item] = items;
  assert.ok(item, text);
  const { path, sourceId, revision, passageRevision, startLine, endLine, text: passage } = item;
  assert.equal(path, blue, text);
  assert.ok(sourceId && revision && passageRevision, text);
  assert.equal(startLine, 5, text);
  assert.equal(endLine, 5, text);
  return { vaultId, policyVersion, topic, sourceId, revision, passageRevision, startLine, endLine, passage };
}

test("three simulated MCP clients and CLI agree on source versions before and after an edit", async (t) => {
  const { connect, rewriteBlue, run } = fixture(t);
  const clients = await Promise.all(
    ["synthetic-one", "synthetic-two", "synthetic-three"].map((name) => connect("desk", name)),
  );
  async function readAll(revision?: string) {
    const cliRevision = revision === undefined ? [] : ["--revision", revision];
    const args = { path: blue, topic: "blue", lines: "5", revision };
    return [
      run("desk", "fetch", blue, "--topic", "blue", "--lines", "5", ...cliRevision),
      ...await Promise.all(clients.map((client) => call(client, "fetch", args))),
    ];
  }

  const [original, ...firstReads] = (await readAll()).map(citedPassage);
  assert.ok(original);
  assert.equal(original.passage, `${query} clear blue sky`);
  for (const observed of firstReads) assert.deepEqual(observed, original);

  rewriteBlue("cloudy blue sky");
  for (const observed of await readAll(original.revision)) {
    const result = response(observed);
    assert.equal(result.status, "stale", observed);
    assert.deepEqual(result.items, [], observed);
  }

  const [current, ...latestReads] = (await readAll()).map(citedPassage);
  assert.ok(current);
  assert.equal(current.passage, `${query} cloudy blue sky`);
  assert.equal(current.vaultId, original.vaultId);
  assert.equal(current.policyVersion, original.policyVersion);
  assert.equal(current.sourceId, original.sourceId);
  assert.notEqual(current.revision, original.revision);
  assert.notEqual(current.passageRevision, original.passageRevision);
  for (const observed of latestReads) assert.deepEqual(observed, current);
});
