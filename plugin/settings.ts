// The settings: whether the rules are confirmed, what each profile can read now, and a form for the
// common case. Nothing is saved before the user has seen what the new rules would let agents read.
import { FuzzySuggestModal, Notice, PluginSettingTab, Setting, type App } from "obsidian";
import { applyAccess, previewAccess, type AccessPreview } from "../src/access.ts";
import { loadConfig, type VaultConfig } from "../src/config.ts";
import { isExcluded, MEMORY_FOLDER } from "../src/rules.ts";
import { printable } from "../src/terminal.ts";
import { configOf, formOf, hiddenRules, tagList, type Form, type TopicForm } from "./form.ts";
import type ContextbasePlugin from "./main.ts";
import { messageOf, modeOf } from "./model.ts";
import { button, callout, focusOn, redraw, type Message } from "./ui.ts";

class PathPicker extends FuzzySuggestModal<string> {
  private paths: string[];
  private choose: (path: string) => void;

  constructor(app: App, paths: string[], choose: (path: string) => void) {
    super(app);
    this.paths = paths;
    this.choose = choose;
  }

  override getItems(): string[] { return this.paths; }
  override getItemText(path: string): string { return path; }
  override onChooseItem(path: string): void { this.choose(path); }
}

export class ContextbaseSettings extends PluginSettingTab {
  private plugin: ContextbasePlugin;
  private mode: ReturnType<typeof modeOf> | "error" = "unset";
  private base: VaultConfig | undefined; // as on disk
  private access: AccessPreview | undefined; // what the rules on disk admit
  private form: Form = formOf();
  private editing = false;
  private next: { config: VaultConfig; preview: AccessPreview } | undefined;
  private message: Message | undefined;
  private resultEl: HTMLElement | undefined;

  constructor(app: App, plugin: ContextbasePlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  override display(): void {
    this.message = undefined;
    this.read();
    this.draw();
  }

  private read(): void {
    const { vaultPath, t } = this.plugin;
    this.next = this.base = this.access = undefined;
    try {
      this.mode = modeOf(vaultPath);
      if (this.mode !== "unset") {
        this.base = loadConfig(vaultPath);
        this.access = previewAccess(vaultPath);
      }
      this.form = formOf(this.base);
      this.editing = this.mode !== "older";
      // Rules that were edited in the file only need a look and a confirmation.
      if (this.mode === "unconfirmed") this.check();
    } catch (error) {
      this.mode = "error";
      this.message = { tone: "error", text: t.failed, detail: messageOf(error) };
    }
  }

  private draw(): void {
    this.containerEl.addClass("contextbase-settings");
    redraw(this.containerEl, () => this.fill());
  }

  private fill(): void {
    const { t } = this.plugin;
    const el = this.containerEl;
    if (this.mode === "error") {
      if (this.message) callout(el, this.message);
      button(el, t.tryAgain, () => this.display());
      return;
    }
    callout(el, this.mode === "confirmed" ? { tone: "info", text: t.settings.confirmed }
      : { tone: this.mode === "unconfirmed" ? "warning" : "info", text: t.modes[this.mode] });
    if (this.access && this.mode !== "unconfirmed") {
      new Setting(el).setName(this.mode === "older" ? t.settings.readableOlder : t.settings.readable).setHeading();
      this.readable(el, this.access);
    }
    if (!this.editing) {
      new Setting(el).setDesc(t.settings.olderOffer).addButton(b => b.setButtonText(t.settings.startSetup).onClick(() => {
        this.editing = true;
        this.draw();
      }));
      return;
    }
    // A preview without edits belongs to the warning above it, not below a form that nobody touched.
    const first = this.mode === "unconfirmed" && this.untouched();
    if (first) this.result(el);
    this.topics(el);
    this.limits(el);
    this.fileOnly(el);
    if (!first) this.result(el);
  }

  private untouched(): boolean {
    return JSON.stringify(this.form) === JSON.stringify(formOf(this.base));
  }

  // For every change in the form: the preview that was shown is no longer about these rules.
  private edited(): void {
    this.next = this.message = undefined;
    if (this.resultEl) this.drawResult(this.resultEl);
  }

  // The same when rows come or go. The one that had the focus may be gone, so `next` gets it, after
  // a picker has closed.
  private changed(next: string): void {
    this.next = this.message = undefined;
    this.draw();
    window.setTimeout(() => focusOn(this.containerEl, next), 0);
  }

  private topics(el: HTMLElement): void {
    const t = this.plugin.t.settings;
    new Setting(el).setName(t.topics).setDesc(t.topicsHint).setHeading();
    const saved = new Set(formOf(this.base).topics.map(topic => topic.id));
    this.form.topics.forEach((topic, i) => {
      const box = el.createDiv({ cls: "contextbase-topic" });
      this.topicName(box, topic, i, saved.has(topic.id));
      this.paths(box, t.folders, "", topic.folders, `topic-${i}`, "folder", folder => folder !== MEMORY_FOLDER);
      new Setting(box).setName(t.tags).setDesc(t.tagsHint).addText(text => {
        text.setValue(topic.tags.join(", ")).onChange(value => {
          topic.tags = tagList(value);
          this.edited();
        });
        text.inputEl.setAttr("aria-label", t.tags);
      });
      this.paths(box, t.readFirst, t.readFirstHint, topic.hubs, `hub-${i}`, "note",
        note => !isExcluded(note, [MEMORY_FOLDER, ...this.base?.reading?.memoryFolders ?? [], ...this.form.exclude]));
    });
    new Setting(el).addButton(b => {
      b.setButtonText(t.addTopic).onClick(() => {
        this.form.topics.push({ id: "", folders: [], tags: [], hubs: [] });
        this.changed(`name-${this.form.topics.length - 1}`);
      });
      b.buttonEl.dataset.key = "add-topic";
    });
  }

  // A saved topic keeps its name, because approved decisions belong to it by name.
  private topicName(box: HTMLElement, topic: TopicForm, i: number, saved: boolean): void {
    const t = this.plugin.t.settings;
    const row = new Setting(box).setName(saved ? printable(topic.id) : t.topicName);
    if (!saved) row.addText(text => {
      text.setPlaceholder(t.topicExample).setValue(topic.id).onChange(value => {
        topic.id = value;
        this.edited();
      });
      text.inputEl.setAttr("aria-label", t.topicName);
      text.inputEl.dataset.key = `name-${i}`;
    });
    row.addExtraButton(b => {
      const label = t.removeTopic(printable(topic.id));
      b.setIcon("trash-2").setTooltip(label).onClick(() => {
        this.form.topics.splice(i, 1);
        this.changed("add-topic");
      });
      reachable(b.extraSettingsEl, label);
    });
  }

  // A list of folders or notes, in the order in which they were added.
  private paths(el: HTMLElement, name: string, hint: string, list: string[], key: string, kind: "folder" | "note",
    offer: (path: string) => boolean = () => true): void {
    const t = this.plugin.t.settings;
    const row = new Setting(el).setName(name).setDesc(hint);
    const chosen = row.controlEl.createDiv({ cls: "contextbase-folders" });
    for (const path of list) {
      const chip = chosen.createSpan({ cls: "contextbase-folder" });
      chip.createSpan({ text: printable(path) });
      const remove = button(chip, "×", () => {
        list.splice(list.indexOf(path), 1);
        this.changed(`add-${key}`);
      }, "contextbase-remove");
      remove.setAttr("aria-label", t.remove(printable(path)));
    }
    const add = button(chosen, kind === "folder" ? t.addFolder : t.addNote, () => {
      const { vault } = this.app;
      const paths = (kind === "folder" ? vault.getAllFolders(false) : vault.getMarkdownFiles()).map(f => f.path)
        .filter(path => !list.includes(path) && offer(path)).sort();
      new PathPicker(this.app, paths, path => {
        list.push(path);
        this.changed(`add-${key}`);
      }).open();
    });
    add.dataset.key = `add-${key}`;
  }

  private limits(el: HTMLElement): void {
    const t = this.plugin.t.settings;
    new Setting(el).setName(t.limits).setHeading();
    this.paths(el, t.exclude, t.excludeHint, this.form.exclude, "exclude", "folder");
    const toggle = (name: string, hint: string, field: "everywhere" | "propose") =>
      new Setting(el).setName(name).setDesc(hint).addToggle(control => {
        control.setValue(this.form[field]).onChange(value => {
          this.form[field] = value;
          this.edited();
        });
        control.toggleEl.setAttr("aria-label", name);
      });
    toggle(t.everywhere, t.everywhereHint, "everywhere");
    toggle(t.propose, t.proposeHint, "propose");
  }

  private fileOnly(el: HTMLElement): void {
    const t = this.plugin.t.settings;
    const rules = this.base ? hiddenRules(this.base) : [];
    if (!rules.length) return;
    new Setting(el).setName(t.fileOnly).setDesc(t.fileOnlyHint).setHeading();
    const list = el.createEl("dl", { cls: "contextbase-facts contextbase-file-only" });
    for (const { kind, topic, value } of rules) {
      list.createEl("dt", { text: t.hidden[kind] + (topic === undefined ? "" : ` (${printable(topic)})`) });
      list.createEl("dd", { text: printable(value) });
    }
  }

  private result(el: HTMLElement): void {
    this.resultEl = el.createDiv({ cls: "contextbase-result", attr: { tabindex: -1 } });
    this.drawResult(this.resultEl);
  }

  private drawResult(el: HTMLElement): void {
    const t = this.plugin.t.settings;
    el.empty();
    if (this.message) callout(el, this.message);
    if (!this.next) {
      new Setting(el).setDesc(t.checkHint).addButton(b => {
        b.setButtonText(t.check).onClick(() => {
          this.message = undefined;
          this.check();
          this.draw();
          // Not the button that saves: a second Enter must not confirm an unread list.
          this.resultEl?.focus();
        });
        b.buttonEl.dataset.key = "check";
      });
      return;
    }
    const { config, preview } = this.next;
    new Setting(el).setName(t.preview).setHeading();
    const box = callout(el, { tone: preview.change === "wider" || preview.change === "first" ? "warning" : "info", text: t.change[preview.change] });
    if (preview.reasons.length) {
      const list = box.createEl("ul", { attr: { lang: "en" } });
      for (const reason of preview.reasons) list.createEl("li", { text: printable(reason) });
    }
    if (this.mode === "confirmed" && this.access) {
      const before = new Set(this.access.profiles.flatMap(p => p.files));
      const added = [...new Set(preview.profiles.flatMap(p => p.files))].filter(file => !before.has(file));
      if (added.length) this.files(el, t.added, added);
    }
    this.readable(el, preview);
    if (preview.mode === "scoped") el.createEl("p", { cls: "contextbase-muted", text: t.atMost });
    if (preview.older.length) {
      this.files(el, t.older, preview.older.map(({ path }) => path));
      el.createEl("p", { cls: "contextbase-muted", text: t.olderHint });
    }
    if (preview.profiles.some(p => p.tools.includes("propose"))) el.createEl("p", { cls: "contextbase-muted", text: t.maySend });
    el.createEl("p", { cls: "contextbase-muted", text: t.future });
    if (this.mode === "confirmed" && JSON.stringify(config) === JSON.stringify(this.base)) {
      el.createEl("p", { text: t.noChange });
      return;
    }
    const n = new Set(preview.profiles.flatMap(p => p.files)).size;
    const text = preview.change === "tighter" ? t.limit(n) : preview.change === "same" || !n ? t.save : t.allow(n);
    const save = button(el.createDiv({ cls: "contextbase-actions" }), text, () => this.save(), "mod-cta contextbase-save");
    save.dataset.key = "save";
  }

  // The files that agents can read, by role if there are several. A long list is only built when it is opened.
  private readable(el: HTMLElement, access: AccessPreview): void {
    if (access.mode === "compatible") this.files(el, "", access.files);
    const t = this.plugin.t.settings;
    for (const p of access.profiles) {
      const topics = printable(p.topics.join(", "));
      this.files(el, access.profiles.length > 1 ? t.profile(printable(p.id), topics) : t.inTopics(topics), p.files);
    }
  }

  private files(el: HTMLElement, title: string, files: string[]): void {
    const t = this.plugin.t.settings;
    const details = el.createEl("details", { cls: "contextbase-files" });
    const summary = details.createEl("summary");
    if (title) summary.createSpan({ text: `${title}: ` });
    summary.createEl("strong", { text: files.length ? t.notes(files.length) : t.none });
    details.addEventListener("toggle", () => {
      if (!details.open || details.querySelector("ul")) return;
      const list = details.createEl("ul", { attr: { tabindex: 0 } });
      for (const file of files) list.createEl("li", { text: printable(file) });
    });
  }

  private check(): void {
    const { vaultPath, t } = this.plugin;
    this.next = undefined;
    const made = configOf(this.form, this.base);
    if ("problem" in made) {
      this.message = { tone: "error", text: t.settings.problems[made.problem](printable(made.topic)) };
      return;
    }
    try {
      this.next = { config: made.config, preview: previewAccess(vaultPath, made.config) };
    } catch (error) {
      this.message = { tone: "error", text: t.failed, detail: messageOf(error) };
    }
  }

  private save(): void {
    const { vaultPath, t } = this.plugin;
    if (!this.next) return;
    const { config, preview } = this.next;
    try {
      applyAccess(vaultPath, config, preview.onDisk);
      new Notice(t.settings.saved, 10_000);
      this.read();
    } catch (error) {
      this.message = { tone: "error", text: t.notDone, detail: messageOf(error) };
      this.changedOnDisk(preview.onDisk);
    }
    this.draw();
    this.plugin.look();
  }

  // Someone else saved other rules after the preview. Put the form on top of those, so that what it
  // can't show is not lost, and let the user look again.
  private changedOnDisk(seen: string): void {
    const { vaultPath, t } = this.plugin;
    try {
      if (previewAccess(vaultPath).onDisk === seen) return;
      this.mode = modeOf(vaultPath);
      this.base = this.mode === "unset" ? undefined : loadConfig(vaultPath);
      this.access = this.base && previewAccess(vaultPath);
      this.message = { tone: "warning", text: t.settings.changedOnDisk };
      this.check();
    } catch {
      // the first error says enough
    }
  }
}

// Obsidian's icon buttons are not reachable with the keyboard by themselves.
function reachable(el: HTMLElement, label: string): void {
  el.setAttrs({ role: "button", tabindex: 0, "aria-label": label });
  el.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    el.click();
  });
}
