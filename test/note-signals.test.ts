import assert from "node:assert/strict";
import { test } from "node:test";
import { noteSignals } from "../src/note-signals.ts";

test("reads flat properties, explicit IDs, and multilingual nested tags", () => {
  const result = noteSignals([
    "---",
    'tags: ["#學習/日語", paper]',
    "contextbase_id: sample-1",
    "level: 3",
    "groups:",
    "  - alpha",
    "  - beta",
    "constructor: sample",
    "---",
    "# Heading #hidden",
    "A (#学ぶ/練習), #paper, #123, #2026-work, and #нáука.",
  ].join("\n"));
  assert.deepEqual(result.tags, ["學習/日語", "paper", "学ぶ/練習", "2026-work", "нáука"]);
  assert.equal(result.id, "sample-1");
  assert.equal(Object.getPrototypeOf(result.properties), null);
  assert.deepEqual(result.properties.constructor, ["sample"]);
  assert.deepEqual(result.properties.level, ["3"]);
  assert.deepEqual(result.properties.groups, ["alpha", "beta"]);
  assert.equal(noteSignals("---\ncontextbase_id: [a, b]\n---").id, undefined);
  assert.equal(noteSignals("---\ncontextbase_id: a\ncontextbase_id: b\n---").id, undefined);
});

test("extracts local note links with resolution form preserved", () => {
  const result = noteSignals([
    "[[Folder/Note#Heading|alias]] [[/Root]] [[../Sibling]] [[#Heading]]",
    "[note](Peer%20Note.md#head) [root](/Root.md) [parent](../Note.md)",
    '[angle](<./With space.md> "title") [paren](Name(test).md)',
    "![[Picture]] [[pic.png]] ![embed](Peer.md) [pdf](a.pdf)",
    "[https](https://example.net/a.md) [network](//example.net/a.md) [[other://note]]",
    "[encoded external](https%3A%2F%2Fexample.net/a.md) [invalid](%ZZ.md)",
  ].join("\n"));
  assert.deepEqual(result.links, ["Folder/Note", "/Root", "../Sibling", "./Peer Note.md", "/Root.md", "../Note.md", "./With space.md", "./Name(test).md"]);
});

test("ignores code, comments, URL fragments, and escaped Markdown syntax", () => {
  const result = noteSignals([
    'Here #found `#inline [[Inline]]` and https://example.com/#url',
    '<!-- comment',
    '#html [[Html]]',
    '--> #after-html',
    '%%',
    '#obsidian [[Obsidian]]',
    '%% #after-comment',
    '~~~~ lang',
    '#code [[Code]]',
    '~~~',
    '[[Still code]]',
    '~~~~',
    '    #indented [[Indented]]',
    '\\#escaped \\[[Escaped]] [[Visible]]',
  ].join("\n"));
  assert.deepEqual(result.tags, ["found", "after-html", "after-comment"]);
  assert.deepEqual(result.links, ["Visible"]);
});
