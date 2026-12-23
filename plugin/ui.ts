// Small pieces that the panel, the dialogs and the settings share. Text from notes and agents is not
// trusted: it is always set as plain text, never as HTML or Markdown.
import { Notice, TFile, type App } from "obsidian";
import { printable } from "../src/terminal.ts";
import { compareLines } from "./model.ts";
import type { Texts } from "./strings.ts";

export type Tone = "info" | "warning" | "error";

// `detail` is a message from the core. It is English and shown as it is.
export interface Message { tone: Tone; text: string; detail?: string }

export function callout(parent: HTMLElement, { tone, text, detail }: Message): HTMLElement {
  const el = parent.createDiv({ cls: `contextbase-callout is-${tone}`, attr: { role: tone === "info" ? "status" : "alert" } });
  el.createDiv({ text });
  if (detail) el.createDiv({ cls: "contextbase-muted", text: printable(detail), attr: { lang: "en" } });
  return el;
}

export function button(parent: HTMLElement, text: string, onClick: () => void, cls = ""): HTMLButtonElement {
  const el = parent.createEl("button", { text, cls, attr: { type: "button" } });
  el.addEventListener("click", onClick);
  return el;
}

export function body(parent: HTMLElement, text: string): HTMLElement {
  return parent.createDiv({ cls: "contextbase-text", text: printable(text) });
}

// Name and value pairs, such as the topic and the sender.
export function facts(parent: HTMLElement, pairs: Array<[name: string, value: string | undefined]>): void {
  const list = parent.createEl("dl", { cls: "contextbase-facts" });
  for (const [name, value] of pairs) {
    if (value === undefined) continue;
    list.createEl("dt", { text: name });
    list.createEl("dd", { text: printable(value) });
  }
}

export function comparison(parent: HTMLElement, t: Texts, before: string, after: string, names: [before: string, after: string]): void {
  const el = parent.createDiv({ cls: "contextbase-comparison" });
  const legend = el.createDiv({ cls: "contextbase-legend contextbase-muted" });
  legend.createSpan({ cls: "is-removed", text: `− ${names[0]}` });
  legend.createSpan({ cls: "is-added", text: `+ ${names[1]}` });
  // The end of a file would show as an empty line.
  const end = before.endsWith("\n") && after.endsWith("\n") ? -1 : undefined;
  for (const line of compareLines(printable(before).slice(0, end), printable(after).slice(0, end))) {
    if (line.kind === "folded") el.createDiv({ cls: "contextbase-line is-folded", text: t.folded(line.count) });
    else {
      const row = el.createDiv({ cls: `contextbase-line is-${line.kind}` });
      row.createSpan({ cls: "contextbase-mark", text: line.kind === "same" ? " " : line.kind === "removed" ? "−" : "+", attr: { "aria-hidden": "true" } });
      row.createEl(line.kind === "same" ? "span" : line.kind === "removed" ? "del" : "ins", { text: line.text });
    }
  }
}

// Opens a note that exists. Obsidian's own openLinkText would create a missing one. A decision whose
// note was moved, or that has no record, is found by the id in its properties.
export async function openNote(app: App, t: Texts, path: string | undefined, { line, decisionId }: { line?: number; decisionId?: string } = {}): Promise<void> {
  const at = path === undefined ? null : app.vault.getAbstractFileByPath(path);
  const file = at instanceof TFile ? at : app.vault.getMarkdownFiles().find(f =>
    decisionId !== undefined && app.metadataCache.getFileCache(f)?.frontmatter?.decision_id === decisionId);
  if (!file) {
    new Notice(t.noNote);
    return;
  }
  await app.workspace.getLeaf(false).openFile(file, line === undefined ? {} : { eState: { line: line - 1 } });
}

// Draws again without losing the keyboard position: the element with the same data-key gets it back.
export function redraw(el: HTMLElement, draw: () => void): void {
  const active = el.doc.activeElement as HTMLElement | null;
  const key = active && el.contains(active) ? active.dataset.key : undefined;
  const top = el.scrollTop;
  el.empty();
  draw();
  el.scrollTop = top;
  if (key !== undefined) focusOn(el, key);
}

export function focusOn(el: HTMLElement, key: string): void {
  Array.from(el.querySelectorAll<HTMLElement>("[data-key]")).find(next => next.dataset.key === key)?.focus();
}
