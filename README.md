# Obsidian Contextbase

*An agent context system: shared memory for AI agents, kept as notes in your Obsidian vault.*

![Terminal: two decisions saved through the MCP save tool, the second replacing the first; a search then ranks the current decision first and marks the old one as replaced](docs/images/save-and-search.png)

*Real output on the repository's fake demo vault (a Kyoto trip plan; note text is Chinese). An MCP client saves a decision, then a newer decision that replaces it. `contextbase search` puts the current decision first, above matching notes, and pushes the replaced one down with a REPLACED mark.*

**Local development build. The Obsidian desktop plugin works on test vaults but is not published, and handoffs between real clients are untested.** Contextbase is an MCP server (MCP, the Model Context Protocol, is the standard way agents call outside tools) plus session hooks. Agents save decisions and progress as ordinary Markdown notes in your vault, and any agent can find them again in a later session.

## Scoped reading (M5, opt-in)

Keep notes where they are. A topic can combine folders, exact or nested tags, properties, links from a chosen page and explicit file lists. The host grants paths and topics separately. One note can appear in several topics with the same source ID. A request without a clear topic returns a choice of permitted topics. Edits invalidate old citations on the next read.

Use the [synthetic walkthrough and test record](docs/m5.md) with the [example policy](docs/m5-example.json). A vault with an approved `reading` policy exposes only `search`, `fetch` and `recent`, plus `propose` if its `tools` list names it. The reader checks all granted Markdown locally on each lookup and builds the selected topic's search index in memory. A profile can return just references. File names and search matches can still reveal information.

With `propose`, an agent can suggest a decision or a fact and cite the lines it rests on. It has no effect until the user approves it, in the [desktop plugin](#desktop-plugin-not-published-yet) or with `contextbase approve` in a terminal. Progress is different: an agent records it at once, but it is listed apart as unconfirmed, can't replace anything and ends after 14 days at most. When a note or a cited passage changes, the decision is held back until the user confirms it again, puts the approved note back or withdraws it. See [the rules and their limits](docs/m6.md) and [who controls what](docs/responsibilities.md).

### Desktop plugin (not published yet)

The plugin shows what agents may read before you allow it, what waits for approval with its evidence, and why a decision is held back. It uses the same rules and files as the command line. Build it with `npm run plugin:build` and copy the contents of `plugin/dist/` to `.obsidian/plugins/contextbase/` in a **test vault**. English and Traditional Chinese, desktop only. It is built for Obsidian 1.8.7 or later but has only been tried on 1.15.1 for macOS.

**The sections below describe the original mode**, which remains available in vaults without a `reading` policy. The screenshot, persistent index, write tool and save reminders apply to that mode. Keep both modes on test data until the remaining acceptance work is complete.

## What it does

- **One memory for several agents.** MCP clients connected to one vault can query decisions saved through the same server interface.
- **Memories are plain notes.** Each memory is a Markdown note linked to the notes it is about, so you can inspect it in Obsidian. Removing a replacement can make its predecessor appear current again.
- **Search that handles Chinese.** A SQLite FTS5 index with BM25 ranking covers your notes and the memories; Chinese, Japanese and Korean text is split into character pairs (bigrams), since these languages do not put spaces between words.
- **Ranking that knows about decisions.** Results are weighted by who decided (the user over an agent), recency and folder proximity, and a replaced decision is marked and sinks.
- **Optional reminders and context.** Hooks inject a digest of recent work when a session starts, pull related memories into the first prompt, and remind the agent to save after a turn that changed files.

## Architecture

```mermaid
flowchart LR
    CC["Claude Code"] <--> S
    CX["Codex"] <--> S
    subgraph S["Contextbase (Node.js, local)"]
        T["MCP server<br/>search · fetch · save · recent"]
        K["Session hooks<br/>session start · first prompt · end of turn"]
    end
    T <--> I["SQLite FTS5 index<br/>BM25, CJK bigrams<br/>rank: who decided, recency,<br/>folder proximity, replaced"]
    K --> I
    I <-->|incremental update<br/>before each query| V["Obsidian vault<br/>your notes + Agent Memory/ notes"]
    T -->|save writes a note| V
```

Everything runs on your machine; no language model rewrites your notes and Contextbase makes no network requests.

## Status and limitations

- **Working:** the index, the four MCP tools, the three hooks and the installer, covered by local tests with a separate CI matrix ([workflow](.github/workflows/ci.yml)).
- **Use synthetic vaults only.** The screenshot uses a scripted MCP client. Folder proximity still ranks results across topics. A proposal can displace a user decision, and edits can leave older conclusions in use. See the [observations and acceptance plan](docs/m4-verification.md). No package publication or production migration has taken place in this exercise.
- **Retrieval is keyword-based.** BM25 finds words, not meaning; a larger retrieval evaluation and hybrid search are on the roadmap.
- The design is in [docs/plan.md](docs/plan.md), measurements in [docs/evaluation.md](docs/evaluation.md) and [docs/m0-findings.md](docs/m0-findings.md), prior art in [docs/related-work.md](docs/related-work.md) (all in Traditional Chinese).

## Quick start on the demo vault

After [installing from source](#install-from-source-for-now), try it on a copy of the fake vault in `fixtures/vault` without touching your own notes:

```bash
scripts/demo-setup.sh ~/contextbase-demo        # copy of the fake vault, no memories yet
contextbase access --vault ~/contextbase-demo   # lists what agents may read, then asks you to type a code
contextbase search 嵐山 --vault ~/contextbase-demo
contextbase init --vault ~/contextbase-demo     # prints the changes; add --yes to apply
```

The [test plan](docs/m4-verification.md) separates synthetic checks from real client handoffs.

## The problem

Coding agents already remember things, but each one keeps its memory to itself. Claude Code writes memory files under `~/.claude/projects/`, and Codex summarizes sessions into `~/.codex/memories/`. Neither agent can read the other's memory, and neither memory shows up in your notes.

So when you switch agents halfway through a task, you write a handoff document by hand: what is current, what was decided, what comes next. You end up carrying memory between two silos yourself.

## How it works

- **Memories are notes.** Each memory is a Markdown note in `Agent Memory/<year-month>/`, linked to the notes it is about, so it appears in Obsidian's backlinks. Back up decisions alongside their source notes. Rebuilding the search index cannot restore deleted Markdown.
- **Index, don't compile.** No language model rewrites your notes. A BM25 full-text index (SQLite FTS5) covers your notes and the memories and updates incrementally. Some reads can reuse a scan for up to two seconds. Chinese, Japanese and Korean text is split into character pairs (or, as a setting, into dictionary words). The index lives in a hidden `.contextbase/` folder inside the vault that keeps itself out of Git; Obsidian Sync skips it, and deleting that folder also loses local access rules and migration backups.
- **Ranking knows about decisions.** BM25 alone cannot tell an old decision from the one that replaced it. Results are therefore weighted by who decided (the user over an agent), how recent a memory is, and how close it is to the folder you work in; a replaced memory is marked and pushed down.
- **Write-back is checked and reminded.** Agents save with the `save` tool. Before writing, `about` must name real notes, a similar existing memory is shown back instead of being duplicated, and words you list stay out of memory. At the end of a turn that changed files, or after five turns without a save, a hook asks the agent once whether something should be saved.
- **Read-back is automatic.** A session-start hook injects what the memory is for and a short digest of recent work, grouped by topic. The first prompt of a session pulls in the memories most related to it. Agents can always `search` and `fetch`.

## Install (from source, for now)

Use Node.js 22.18.0 or later with SQLite FTS5. Official macOS arm64 22.13.0 failed to create the full-text index. Both 22.18.0 and 26.13.1 passed the isolated package exercise. See [acceptance notes](docs/handoff.md).

```bash
git clone https://github.com/DancinAndrew/obsidian-contextbase.git
cd obsidian-contextbase
npm install
npm pack
npm install -g ./obsidian-contextbase-0.0.0.tgz
```

Install from the packed file rather than with `npm install -g .`, which only links back to the clone.

Only use a synthetic vault for now. Inspect the file list and exclusions, then explicitly confirm access. Review the installation plan separately before applying it.

```bash
contextbase access --vault ~/path/to/vault   # lists what agents may read, then asks you to type a code
contextbase init --vault ~/path/to/vault
contextbase init --vault ~/path/to/vault --yes
```

- `--scope vault` (the default) installs for sessions started in the vault only; `--scope user` installs for every project, so that memories from code projects also land in the vault.
- In Codex, run `/hooks` once and trust the three Contextbase hooks. Codex skips untrusted hooks without a warning.
- `contextbase doctor --vault ~/path/to/vault` checks every piece, including whether the hooks have run.
- To update, run `init` again. It replaces its own earlier entries, says what they ran before, and leaves everything else alone. Sessions that are open keep the older version until you restart them.
- `--client claude` or `--client codex` sets up one of them only. With a `reading` policy, `--profile <id>` gives it a role, which later updates keep.

## MCP tools

| Tool | What it does |
| --- | --- |
| `search` | Ranked search over memories and notes; each result has a path, line numbers and a snippet, and replaced memories are marked |
| `fetch` | Read a note or memory with line numbers, or one range of lines; refuses paths outside the vault and excluded folders |
| `save` | Write a memory note: a decision, progress or a fact, linked to the notes it is about. A similar memory comes back first: replace it with `supersedes`, or save anyway with `confirm` |
| `recent` | The latest memories that nothing replaced, grouped by topic or nearest to a folder |

## Hooks

| Hook | Claude Code and Codex event | What it does |
| --- | --- | --- |
| `session-start` | SessionStart | Injects what the memory is for and the recent-work digest |
| `prompt` | UserPromptSubmit | On a session's first prompt only, injects up to two related memories |
| `stop` | Stop | If the turn changed files, or five turns went by without a save, asks once whether to save |

In a vault with topics, `session-start` lists the approved decisions, unconfirmed progress and what to read first for one topic, `prompt` searches that topic every time, and `stop` asks for a progress report: what is done, what is open, what comes next. See [M6](docs/m6.md).

## A memory note

```markdown
---
type: decision
summary: "Move Uji to day 2 and Arashiyama to day 4"
decided_by: user
agent: "codex"
cwd: "Travel/Kyoto 2026"
about:
  - "[[Travel/Kyoto 2026/Kyoto 2026 itinerary]]"
supersedes: "[[Agent Memory/2026-11/2026-11-08 2105 Arashiyama on day 2]]"
created: 2026-11-09T14:32:00+08:00
---
Day 2 is only a half day, so the full-day Arashiyama trip moves to day 4.

**Next:** update the day 2 transport in the itinerary.
```

The server fills in `agent`, `cwd` and `created` itself. Opening "Kyoto 2026 itinerary" in Obsidian lists this memory among its backlinks.

## What a new session sees

```text
[Contextbase] Contextbase is the shared memory between the AI agents that work in this Obsidian vault (Claude Code, Codex and others). ...

[Contextbase] Recent work, by topic
Travel/Kyoto 2026
- 2026-11-09 decision (decided by the user, recorded by codex): Move Uji to day 2 and Arashiyama to day 4
  next: update the day 2 transport in the itinerary
  replaces 2026-11-08: Arashiyama on day 2, Uji on day 4
- 2026-11-09 progress (codex): Day 3 dinner not booked yet
  next: book once the day 3 schedule is fixed
Courses/Machine learning
- 2026-11-05 progress (claude-code): Preprocessing for the regularization assignment is done
  next: plot the two validation-error curves
Use the search tool for details. Notes in Agent Memory/ are append-only; do not edit them by hand.
```

The digest is computed from memory notes, stays under 1,500 characters, and never presents a replaced decision as current.

## Commands

| Command | What it does |
| --- | --- |
| `contextbase init` / `uninstall` | Install, update or remove Contextbase for Claude Code and Codex; prints the changes first |
| `contextbase doctor` | Check the index, both clients' settings, Codex's hook trust and when the hooks last ran |
| `contextbase search <words>` | Search from the terminal |
| `contextbase recent` | Print the digest a new session would see |
| `contextbase index` | Bring the index up to date and print counts |
| `contextbase exclude add <folder>` | Keep a folder out of the index and out of `fetch` |
| `contextbase access` | List what agents may read and confirm it |
| `contextbase proposals`, `approve`, `reject` | With a `reading` policy: see what agents proposed and decide |
| `contextbase decisions`, `withdraw`, `reconfirm`, `restore-note` | With a `reading` policy: see decisions and why any is held back, end one, confirm it as it is now, or put the approved note back |
| `contextbase serve` / `hook` | What the clients run; you do not call these yourself |

Every command takes `--vault <path>`, or reads `CONTEXTBASE_VAULT`.

## Configuration

`<vault>/.contextbase/config.json`:

```json
{
  "tools": ["search", "fetch", "recent", "save"],
  "exclude": ["Private"],
  "saveDeny": ["salary"],
  "tokenizer": "bigram"
}
```

- `tools` defaults to all four after explicit consent. The comma-separated `CONTEXTBASE_TOOLS` can only narrow the set in its own process. Empty, unknown or disjoint lists fail closed. Set `"tools":["save"]` in the vault for write-only clients, including hooks. A server-only environment variable cannot configure a separate hook process. Save-only still indexes approved files for validation and duplicate checks.
- With a `reading` policy, every agent shares the profile `default`, and most vaults need no other. If you add one, it may have its own `tools`, which can only be fewer than the vault's. Name the profile in the start command: `serve --profile <id>` and `hook … --profile <id>`, both of them. Without it, a process runs as `default`. See [roles](docs/m7.md).
- `access` lists paths without indexing bodies. The first confirmation, and any change that may widen access, asks you to type a code in a terminal. `--yes` does not replace that. It only confirms rules that are unchanged or tighter. The rules cover existing and future Markdown files at this location. Missing consent, invalid settings or a rule change block access until you confirm, then restart all clients. An existing installation also needs confirmation. Stop old binaries before changing rules.
- `exclude`: folders kept out of the index and refused by `fetch`. Folders that start with a dot and `node_modules` are always skipped.
- `saveDeny`: a memory that mentions one of these words is not written.
- `tokenizer`: `bigram` (default) or `segmenter`. Changing it rebuilds the index.

## Privacy

Contextbase runs locally. Client applications may send retrieved text to their model providers. On sync, an unavailable or ambiguous declared source hides its dependent memories from the index and direct tool reads. New links include the vault-relative path. Legacy bare links can still bind to an unrelated file with the same name. Exclusions do not control native file tools, unlinked copies or previous conversations. Memories are ordinary notes in your vault, and the index stays in the vault's `.contextbase/` folder, out of Git and out of Obsidian Sync. A failing hook reports an error on stderr and exits successfully. Missing context can therefore be easy to overlook.

## Uninstall

```bash
contextbase uninstall --vault ~/path/to/vault --yes
```

Check the output for any unverified Claude registration left in place. For a migrated Codex probe use `restore` instead (see [handoff](docs/handoff.md)). Memories stay in `Agent Memory/`. The rules and your approvals stay in `.contextbase/`. Keep that folder: without it, no approved decision counts any more. Only `index.sqlite` in it can be deleted safely.

## How it relates to existing tools

- **Built-in agent memories** (Claude Code, Codex) are automatic but private to each agent and invisible in your notes.
- **[claude-mem](https://github.com/thedotmack/claude-mem)** gives many agents an automatic shared memory, recorded by a second agent running alongside and stored under `~/.claude-mem`. Contextbase stores memory as notes in your vault and runs no extra model.
- **[basic-memory](https://github.com/basicmachines-co/basic-memory)** keeps knowledge in Markdown files with a local SQLite index, written when the agent calls its tools. Contextbase adds lifecycle hooks for recall and save reminders, and searches existing notes.
- **Obsidian MCP servers** (there are several) give agents read and write access to a vault but no memory model.
- **[qmd](https://github.com/tobi/qmd)** is a local search engine for Markdown and a model for the search side; it has no write path.
- **[OpenMemory MCP](https://mem0.ai/openmemory-mcp)** (Mem0) shares memory across MCP clients through a local service with a vector store and Postgres. Its memories live in that service's database rather than in your notes.
- **LLM Wiki-style vaults**, in which a language model compiles notes into wiki pages, sit one layer above. Contextbase records what happened and makes it findable; a wiki workflow can turn those memory notes into pages when you ask it to. Anthropic's [The components of agent memory](https://www.anthropic.com/research/components-of-agent-memory) describes the same layering, and in its experiments search and a wiki together beat either one alone.

## Roadmap

- [x] M0 Validate MCP and hook integration with Claude Code and Codex ([findings](docs/m0-findings.md))
- [x] M1 Core: vault scanner, CJK-aware tokenizer, incremental SQLite FTS5 index, ranking by relevance, recency and supersession, memory writer, CLI ([evaluation](docs/evaluation.md))
- [x] M2 The four tools, the session-start, first-prompt and end-of-turn hooks, one-command install
- [x] M3 Isolated tool permissions, restart, limited migration, rollback and packaged-client checks ([engineering record](docs/handoff.md))
- [x] M4 [Research and design](docs/m4.md) for shared project memory across Codex, Claude Code, Antigravity and Muse
- [x] M5 [Scope queries and verify sources before retrieval](docs/m5.md) (isolated tests)
- [ ] M6 [Decision review and version checks](docs/m6.md) (isolated tests done), then the Obsidian desktop plugin
- [ ] M7 Test real cross-client handoffs, with separate evidence for each direction and capability ([roles and test tool](docs/m7.md) done. Claude Code and Codex handed over to each other in both directions, found nothing without Contextbase, and got nothing outside a restricted role. Two recorded handoffs each way. When access was withdrawn, Codex read the memory files itself and called that the shared memory. Antigravity not run)
- [x] M8 [Install, update, disable and remove](docs/m8.md) (isolated tests on macOS)
- [ ] M9 Evaluate community submission and production adoption separately

## License

[MIT](LICENSE)
