// The dialogs in which the user decides. Each one reads the current state itself, shows everything
// that the decision depends on, and only then offers the buttons.
import { Modal, Notice, type App } from "obsidian";
import { approve, reject, withdraw, type Standing } from "../src/approvals.ts";
import { parseNote } from "../src/markdown.ts";
import { previewProposal, type ProposalPreview } from "../src/preview.ts";
import type { Outcome } from "../src/proposals.ts";
import { amendment, reconfirm, restore, shownOf, type Amendment } from "../src/reconfirm.ts";
import { printable } from "../src/terminal.ts";
import type ContextbasePlugin from "./main.ts";
import { messageOf, tell, type Attention } from "./model.ts";
import type { Texts } from "./strings.ts";
import { body, button, callout, comparison, facts, openNote, type Message } from "./ui.ts";

const channel = "plugin";

abstract class Step extends Modal {
  protected plugin: ContextbasePlugin;
  protected message: Message | undefined;

  constructor(app: App, plugin: ContextbasePlugin) {
    super(app);
    this.plugin = plugin;
  }

  protected abstract fill(): void;

  override onOpen(): void {
    this.modalEl.addClass("contextbase-modal");
    this.contentEl.tabIndex = -1;
    this.draw();
    // On the text, not on a button: Enter must never approve something by accident.
    window.setTimeout(() => this.top(), 0);
  }

  override onClose(): void {
    this.contentEl.empty();
  }

  protected draw(): void {
    this.contentEl.empty();
    if (this.message) callout(this.contentEl, this.message);
    try {
      this.fill();
    } catch (error) {
      callout(this.contentEl, { tone: "error", text: this.plugin.t.failed, detail: messageOf(error) });
    }
  }

  // Runs what the button says and tells how it went. Anything unexpected stays on screen, together
  // with the state as it is now.
  protected run(work: () => Outcome & { kept?: string }, texts: Partial<Texts["outcomes"]> = {}): void {
    const { t } = this.plugin;
    try {
      const outcome = work();
      const { done, detail, ...told } = tell(t, outcome);
      const text = t.join([texts[outcome.status] ?? told.text, ...(outcome.kept ? [t.kept(printable(outcome.kept))] : [])]);
      if (done) {
        this.close();
        new Notice(text, 8000);
      } else this.message = { tone: "warning", text, ...(detail ? { detail } : {}) };
      this.plugin.look();
      if (done) return;
    } catch (error) {
      this.message = { tone: "error", text: t.notDone, detail: messageOf(error) };
    }
    this.draw();
    this.top();
  }

  // Focusing something taller than the dialog would scroll its title out of sight.
  private top(): void {
    this.contentEl.focus({ preventScroll: true });
    this.modalEl.scrollTop = this.contentEl.scrollTop = 0;
  }

  protected actions(): HTMLElement {
    return this.contentEl.createDiv({ cls: "contextbase-actions" });
  }

  // A note's path that opens it. The dialog would cover the note, so it closes.
  protected link(parent: HTMLElement, path: string, line?: number): void {
    const { t } = this.plugin;
    const text = printable(path) + (line === undefined ? "" : `, ${t.line(line)}`);
    button(parent, text, () => {
      this.close();
      void openNote(this.app, t, path, line === undefined ? {} : { line });
    }, "contextbase-link");
  }

  protected part(title: string): HTMLElement {
    const el = this.contentEl.createEl("section", { cls: "contextbase-part" });
    el.createEl("h4", { text: title });
    return el;
  }
}

export class ReviewModal extends Step {
  private operation: string;

  constructor(app: App, plugin: ContextbasePlugin, operation: string) {
    super(app, plugin);
    this.operation = operation;
  }

  protected fill(): void {
    const { t, vaultPath } = this.plugin;
    const preview = previewProposal(vaultPath, this.operation);
    if (!preview) {
      this.contentEl.createEl("p", { text: t.notWaiting });
      button(this.actions(), t.close, () => this.close());
      return;
    }
    const p = preview.proposal;
    this.setTitle(t.review[p.type]);
    this.contentEl.createEl("h3", { cls: "contextbase-summary", text: printable(p.summary) });
    facts(this.contentEl, [
      [t.topic, p.topic], [t.sentBy, t.callsItself(p.proposedBy)], [t.sent, p.createdAt.slice(0, 10)],
      [t.expires, p.expires ? this.plugin.time(p.expires) : p.type === "progress" ? undefined : t.noExpiry],
    ]);
    body(this.contentEl, p.body);

    const based = this.part(t.basedOn);
    for (const source of preview.sources) {
      const el = based.createDiv({ cls: "contextbase-source" });
      this.link(el, source.path, source.startLine);
      if (source.text === undefined) callout(el, { tone: "warning", text: t.passageGone });
      else el.createEl("blockquote", { cls: "contextbase-text", text: printable(source.text) });
    }
    if (preview.replaces) this.replaced(preview.replaces, p.body);
    if (preview.similar.length || p.distinct) this.compared(preview);
    this.decide(preview);
  }

  private replaced(old: NonNullable<ProposalPreview["replaces"]>, proposed: string): void {
    const { t } = this.plugin;
    const el = this.part(t.replaces);
    if (old.path) this.link(el, old.path);
    if (old.state === "changed") callout(el, { tone: "warning", text: t.replacedChanged });
    if (old.text !== undefined) comparison(el, t, old.text, proposed, [t.nowInEffect, t.proposal]);
  }

  private compared({ proposal, similar }: ProposalPreview): void {
    const { t } = this.plugin;
    const el = this.part(t.similar);
    if (proposal.distinct) callout(el, { tone: "warning", text: t.claimsDistinct });
    if (!similar.length) {
      el.createEl("p", { text: t.noneSimilarNow });
      return;
    }
    const columns = el.createDiv({ cls: "contextbase-columns" });
    const mine = columns.createDiv({ cls: "contextbase-card is-proposal" });
    mine.createDiv({ cls: "contextbase-muted", text: t.proposal });
    mine.createEl("strong", { text: printable(proposal.summary) });
    body(mine, proposal.body);
    for (const other of similar) {
      const card = columns.createDiv({ cls: "contextbase-card" });
      card.createDiv({ cls: "contextbase-muted", text: t.nowInEffect });
      card.createEl("strong", { text: printable(other.summary) });
      body(card, other.text);
      this.link(card, other.path);
    }
  }

  private decide({ proposal: p, sources, replaces }: ProposalPreview): void {
    const { t, vaultPath } = this.plugin;
    const report = p.type === "progress";
    const blocked = sources.some(s => s.text === undefined) ? t.blocked.source : replaces?.state === "changed" ? t.blocked.replaced : undefined;
    const why = this.contentEl.createDiv({ cls: "contextbase-consequences", attr: { id: "contextbase-consequences" } });
    if (blocked) callout(why, { tone: "warning", text: blocked });
    else why.createEl("p", { text: t.approveEffect });
    why.createEl("p", { text: t.rejectEffect });
    const el = this.actions();
    const yes = button(el, report ? t.confirm : t.approve,
      () => this.run(() => approve(vaultPath, p.operation, { channel })), "mod-cta contextbase-approve");
    yes.disabled = blocked !== undefined;
    const no = button(el, report ? t.discard : t.reject, () => this.run(() => reject(vaultPath, p.operation)), "contextbase-reject");
    for (const each of [yes, no]) each.setAttr("aria-describedby", "contextbase-consequences");
    button(el, t.later, () => this.close(), "contextbase-later");
  }
}

export class ChangeModal extends Step {
  private standing: Standing;
  private why: Attention["why"];

  constructor(app: App, plugin: ContextbasePlugin, standing: Standing, why: Attention["why"]) {
    super(app, plugin);
    this.standing = standing;
    this.why = why;
  }

  protected fill(): void {
    const { t, vaultPath } = this.plugin;
    const { decisionId, summary } = this.standing;
    this.setTitle(t.attention.title);
    const change = amendment(vaultPath, decisionId);
    if (!change) {
      this.contentEl.createEl("p", { text: t.noLongerActive });
      button(this.actions(), t.close, () => this.close());
      return;
    }
    this.contentEl.createEl("h3", { cls: "contextbase-summary", text: printable(summary ?? change.path) });
    facts(this.contentEl, [[t.topic, change.topic], [t.approvedOn, this.standing.approvedAt?.slice(0, 10)]]);
    for (const { reason, profiles } of this.why) {
      const { what, help } = t.doubts[reason];
      callout(this.contentEl, { tone: "warning", text: t.join([what, help, ...(profiles.length ? [t.heldFrom(printable(profiles.join(", ")))] : [])]) });
    }
    if (change.copies) {
      const el = this.part(t.approvedNote);
      el.createEl("p", { text: t.copies });
      const list = el.createEl("ul");
      for (const path of change.copies) this.link(list.createEl("li"), path);
    }

    const { note } = change;
    if (note.changed) this.changed(t.approvedNote, change.path, undefined, note.approved, note.now);
    for (const s of change.sources) if (s.changed) this.changed(t.source, s.path, s.now?.startLine, s.approved, s.now?.text, t.outOfReach);
    // Confirming again approves the note and every passage, so what didn't change is shown too, below.
    const same = !note.changed && !change.sources.some(s => s.changed);
    const unchanged = (title: string, path: string, line: number | undefined, text: string | undefined) => {
      const el = this.part(title);
      this.link(el, path, line);
      el.createEl("p", { cls: "contextbase-muted", text: t.textSame });
      if (!same && text !== undefined) body(el, text);
    };
    if (!note.changed) {
      const { lines, bodyStart } = parseNote(note.now ?? "");
      unchanged(t.approvedNote, change.path, undefined, lines.slice(bodyStart).join("\n").trim());
    }
    if (!same) for (const s of change.sources) if (!s.changed) unchanged(t.source, s.path, s.now?.startLine, s.now?.text);
    this.decide(change);
  }

  private changed(title: string, path: string, line: number | undefined, approved: string | undefined, now: string | undefined,
    neither = this.plugin.t.goneNoCopy): void {
    const { t } = this.plugin;
    const el = this.part(title);
    this.link(el, path, line);
    if (approved !== undefined && now !== undefined) comparison(el, t, approved, now, [t.removed, t.added]);
    else {
      el.createEl("p", { text: now !== undefined ? t.noCopy : approved !== undefined ? t.gone : neither });
      const text = now ?? approved;
      if (text !== undefined) body(el, text);
    }
  }

  private decide(change: Amendment): void {
    const { t, vaultPath } = this.plugin;
    const why = this.contentEl.createDiv({ cls: "contextbase-consequences" });
    if (change.canReconfirm) why.createEl("p", { text: t.reconfirmEffect });
    else if (change.obstacle) why.createEl("p", { text: t.join([t.obstacle, t.obstacles[change.obstacle]]) });
    if (change.canRestore) why.createEl("p", { text: t.restoreEffect });
    const el = this.actions();
    if (change.canReconfirm)
      button(el, t.reconfirm, () => this.run(() => reconfirm(vaultPath, shownOf(change), { channel })), "contextbase-reconfirm");
    if (change.canRestore)
      button(el, t.restore, () => this.run(() => restore(vaultPath, change.decisionId, change.revision),
        { approved: t.restored, incomplete: t.notRestored }), "contextbase-restore");
    button(el, t.withdraw, () => {
      this.close();
      new WithdrawModal(this.app, this.plugin, { ...this.standing, revision: change.revision, path: change.path }).open();
    }, "contextbase-withdraw");
    button(el, t.later, () => this.close(), "contextbase-later");
  }
}

export class WithdrawModal extends Step {
  private standing: Standing;

  constructor(app: App, plugin: ContextbasePlugin, standing: Standing) {
    super(app, plugin);
    this.standing = standing;
  }

  protected fill(): void {
    const { t, vaultPath } = this.plugin;
    const { decisionId, revision, summary, topic, path } = this.standing;
    this.setTitle(t.withdrawTitle);
    this.contentEl.createEl("h3", { cls: "contextbase-summary", text: printable(summary ?? path ?? t.untitled) });
    facts(this.contentEl, [[t.topic, topic]]);
    const list = this.contentEl.createEl("ul");
    for (const text of t.withdrawEffect) list.createEl("li", { text });
    if (path) this.link(this.contentEl, path);
    const el = this.actions();
    button(el, t.withdraw, () => this.run(() => withdraw(vaultPath, decisionId, revision ?? 0, { channel })), "mod-warning contextbase-withdraw");
    button(el, t.cancel, () => this.close(), "contextbase-later");
  }
}
