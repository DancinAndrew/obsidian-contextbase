// The panel: what waits for the user, what is held back, what agents report, and what counts.
import { ItemView, type IconName, type WorkspaceLeaf } from "obsidian";
import { recover, type Standing } from "../src/approvals.ts";
import { printable } from "../src/terminal.ts";
import type ContextbasePlugin from "./main.ts";
import { ChangeModal, ReviewModal, WithdrawModal } from "./modals.ts";
import { messageOf, overview, type Overview } from "./model.ts";
import { button, callout, openNote, redraw } from "./ui.ts";

export const VIEW = "contextbase-panel";

interface Row {
  key: string;
  title: string | undefined;
  meta: string[];
  cls?: string;
  notes?: string[];
  open: () => void;
  withdraw?: Standing;
}

export class ContextbaseView extends ItemView {
  private plugin: ContextbasePlugin;
  private shown = "";
  private outdated = false;

  constructor(leaf: WorkspaceLeaf, plugin: ContextbasePlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  override getViewType(): string { return VIEW; }
  override getDisplayText(): string { return "Contextbase"; }
  override getIcon(): IconName { return "clipboard-check"; }

  protected override async onOpen(): Promise<void> {
    this.contentEl.addClass("contextbase-panel");
    this.start();
  }

  // Finishes what the user approved earlier, if it was interrupted. Nothing else here changes a file.
  private start(): void {
    let failure: string | undefined;
    try {
      recover(this.plugin.vaultPath);
    } catch (error) {
      failure = messageOf(error);
    }
    this.show(failure === undefined ? overview(this.plugin.vaultPath) : { kind: "error", message: failure });
  }

  // A hidden panel only remembers that it has to look again.
  refresh(): void {
    this.outdated = !this.contentEl.isShown();
    if (!this.outdated) this.show(overview(this.plugin.vaultPath));
  }

  catchUp(): void {
    if (this.outdated) this.refresh();
  }

  override onResize(): void { this.catchUp(); }

  private show(state: Overview): void {
    const next = JSON.stringify(state);
    if (next === this.shown) return;
    this.shown = next;
    redraw(this.contentEl, () => this.draw(state));
  }

  private draw(state: Overview): void {
    const { t } = this.plugin;
    if (state.kind === "error") {
      const el = callout(this.contentEl, { tone: "error", text: t.failed, detail: state.message });
      button(el, t.tryAgain, () => this.start());
      return;
    }
    if (state.kind !== "ready") {
      const el = callout(this.contentEl, { tone: state.kind === "unconfirmed" ? "warning" : "info", text: t.modes[state.kind] });
      button(el, state.kind === "unconfirmed" ? t.reviewRules : t.setUp, () => this.plugin.openSettings(), "mod-cta");
      return;
    }
    const { app } = this;
    const list = (names: string[]) => [...new Set(names)].join(", ");
    const day = (at: string | undefined) => at?.slice(0, 10) ?? "";
    this.section("waiting", state.waiting.map(p => ({
      key: p.operation, title: p.summary, meta: [t.types[p.type], p.topic, day(p.createdAt)],
      open: () => new ReviewModal(app, this.plugin, p.operation).open(),
    })));
    this.section("attention", state.attention.map(({ standing: s, why }) => ({
      key: s.decisionId, title: s.summary ?? s.path, meta: [s.topic ?? ""], cls: "is-attention",
      notes: [
        ...(!s.currentFor.length ? [t.heldFromAll] : why.some(w => w.profiles.length)
          ? [t.join([t.heldFrom(list(why.flatMap(w => w.profiles))), t.stillFor(list(s.currentFor))])] : []),
        ...why.map(({ reason }) => t.join([t.doubts[reason].what, t.doubts[reason].help])),
      ],
      // Without an intact record there is nothing to confirm, restore or withdraw.
      open: () => s.state === "active" ? new ChangeModal(app, this.plugin, s, why).open()
        : void openNote(app, t, s.path, { decisionId: s.decisionId }),
    })));
    this.section("reports", state.reports.map(({ proposal: p, days }) => ({
      key: p.operation, title: p.summary, meta: [t.unconfirmed, p.topic, t.daysLeft(days)], cls: "is-unconfirmed",
      open: () => new ReviewModal(app, this.plugin, p.operation).open(),
    })));
    this.section("effect", state.effect.map(s => ({
      key: s.decisionId, title: s.summary ?? s.path, meta: [s.type ? t.types[s.type] : "", s.topic ?? "", day(s.approvedAt)],
      open: () => void openNote(app, t, s.path, { decisionId: s.decisionId }),
      withdraw: s,
    })));
    // Only for a vault that used the older mode before.
    if (state.older.length) this.section("older", state.older.map(({ path, type, summary }) => ({
      key: path, title: summary ?? path, meta: [t.types[type as keyof typeof t.types] ?? "", summary === undefined ? "" : path],
      open: () => void openNote(app, t, path),
    })));
  }

  private section(name: "waiting" | "attention" | "reports" | "effect" | "older", rows: Row[]): void {
    const { t } = this.plugin;
    const el = this.contentEl.createEl("section", { cls: `contextbase-section contextbase-${name}` });
    const heading = el.createEl("h4", { cls: "contextbase-heading", text: t[name].title });
    heading.createSpan({ cls: "contextbase-count", text: String(rows.length) });
    el.createEl("p", { cls: "contextbase-muted", text: rows.length ? t[name].hint : t[name].empty });
    for (const row of rows) {
      const item = el.createDiv({ cls: `contextbase-row ${row.cls ?? ""}` });
      const title = printable(row.title ?? t.untitled);
      const main = button(item, "", row.open, "contextbase-open");
      main.dataset.key = `${name}:${row.key}`;
      main.createSpan({ cls: "contextbase-title", text: title });
      main.createSpan({ cls: "contextbase-muted", text: printable(row.meta.filter(Boolean).join(" · ")) });
      for (const note of row.notes ?? []) main.createSpan({ cls: "contextbase-note", text: printable(note) });
      const { withdraw } = row;
      if (!withdraw) continue;
      const end = button(item, t.withdraw, () => new WithdrawModal(this.app, this.plugin, withdraw).open(), "contextbase-withdraw");
      end.setAttr("aria-label", t.withdrawThis(title));
      end.dataset.key = `withdraw:${row.key}`;
    }
  }
}
