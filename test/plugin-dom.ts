// Just enough of a page and of the `obsidian` module to run the built plugin in a test. It shows
// that the wiring works, not how anything looks.
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

type Attributes = Record<string, string | number | boolean | null>;
interface Options { cls?: string; text?: string; attr?: Attributes }

const page = { activeElement: undefined as El | undefined };

export class El {
  tag: string;
  parent: El | undefined;
  children: El[] = [];
  own = "";
  attrs: Attributes = {};
  dataset: Record<string, string> = {};
  handlers: Record<string, Array<(event: object) => void>> = {};
  classes = new Set<string>();
  disabled = false;
  tabIndex = 0;
  scrollTop = 0;
  open = false;
  shown = true;
  doc = page;

  constructor(tag = "div", parent?: El, { cls = "", text = "", attr = {} }: Options = {}) {
    this.tag = tag;
    this.parent = parent;
    this.own = text;
    this.attrs = { ...attr };
    this.addClass(...cls.split(" "));
  }

  createEl(tag: string, options?: Options): El {
    const el = new El(tag, this, options);
    this.children.push(el);
    return el;
  }
  createDiv(options?: Options): El { return this.createEl("div", options); }
  createSpan(options?: Options): El { return this.createEl("span", options); }
  addClass(...names: string[]): void { for (const name of names) if (name) this.classes.add(name); }
  setText(text: string): void { this.own = text; }
  setAttr(name: string, value: string): void { this.attrs[name] = value; }
  setAttrs(all: Attributes): void { Object.assign(this.attrs, all); }
  toggle(shown: boolean): void { this.shown = shown; }
  isShown(): boolean { return this.shown && (this.parent?.isShown() ?? true); }
  empty(): void { this.children = []; }
  contains(other: El | undefined): boolean { return !!other && (other === this || this.contains(other.parent)); }
  addEventListener(type: string, handler: (event: object) => void): void { (this.handlers[type] ??= []).push(handler); }
  fire(type: string, event: object = {}): void { for (const handler of this.handlers[type] ?? []) handler(event); }
  click(): void { if (!this.disabled) this.fire("click"); }
  focus(): void { page.activeElement = this; }

  all(): El[] { return this.children.flatMap(child => [child, ...child.all()]); }
  querySelectorAll(selector: string): El[] {
    return this.all().filter(el => selector === "[data-key]" ? el.dataset.key !== undefined
      : selector.startsWith(".") ? el.classes.has(selector.slice(1)) : el.tag === selector);
  }
  querySelector(selector: string): El | undefined { return this.querySelectorAll(selector)[0]; }
  get text(): string { return [this.own, ...this.children.map(child => child.text)].filter(Boolean).join("\n"); }
  // The only element of this kind whose text or label contains `text`.
  one(selector: string, text = ""): El {
    const found = this.querySelectorAll(selector).filter(el => `${el.text}\n${el.attrs["aria-label"] ?? ""}`.includes(text));
    if (found.length !== 1) throw new Error(`${found.length} of ${selector} with "${text}" in:\n${this.text}`);
    return found[0]!;
  }
}

class Control {
  buttonEl: El;
  inputEl: El;
  toggleEl: El;
  extraSettingsEl: El;
  constructor(parent: El, tag: string) {
    this.buttonEl = this.inputEl = this.toggleEl = this.extraSettingsEl = parent.createEl(tag);
  }
  setButtonText(text: string) { this.buttonEl.setText(text); return this; }
  setValue(value: unknown) { this.inputEl.attrs.value = value as string; return this; }
  setPlaceholder() { return this; }
  setIcon() { return this; }
  setTooltip() { return this; }
  onClick(handler: () => void) { this.buttonEl.addEventListener("click", handler); return this; }
  onChange(handler: (value: never) => void) {
    this.inputEl.addEventListener("change", event => handler((event as { value: never }).value));
    return this;
  }
}

class Setting {
  controlEl: El;
  private el: El;
  private infoEl: El;
  constructor(parent: El) {
    this.el = parent.createDiv({ cls: "setting-item" });
    this.infoEl = this.el.createDiv({ cls: "setting-item-info" });
    this.controlEl = this.el.createDiv({ cls: "setting-item-control" });
  }
  setName(text: string) { this.infoEl.createDiv({ cls: "setting-item-name", text }); return this; }
  setDesc(text: string) { this.infoEl.createDiv({ cls: "setting-item-description", text }); return this; }
  setHeading() { this.el.addClass("setting-item-heading"); return this; }
  private add(tag: string, set: (control: Control) => void) { set(new Control(this.controlEl, tag)); return this; }
  addButton(set: (control: Control) => void) { return this.add("button", set); }
  addExtraButton(set: (control: Control) => void) { return this.add("a", set); }
  addText(set: (control: Control) => void) { return this.add("input", set); }
  addToggle(set: (control: Control) => void) { return this.add("toggle", set); }
}

class TFile {
  path: string;
  constructor(path: string) { this.path = path; }
}

function notes(vault: string): string[] {
  return readdirSync(vault, { recursive: true, encoding: "utf8" }).filter(path => !path.startsWith(".") && path.endsWith(".md"));
}

// One running copy of the plugin in `vault`. `folders` is what Obsidian would list.
export async function start(code: string, vault: string, language: string, folders: string[]) {
  const notices: string[] = [];
  const opened: string[] = [];
  const modals: Modal[] = [];
  const timers: NodeJS.Timeout[] = [];
  let pick = (offered: string[]): string | undefined => offered[0];

  class Modal {
    app: object;
    modalEl = new El();
    contentEl = this.modalEl.createDiv();
    title = "";
    constructor(app: object) { this.app = app; }
    setTitle(text: string) { this.title = text; return this; }
    onOpen(): void {}
    onClose(): void {}
    open(): void { modals.push(this); this.onOpen(); }
    close(): void { modals.splice(modals.indexOf(this), 1); this.onClose(); }
  }
  class FuzzySuggestModal {
    getItems(): string[] { return []; }
    onChooseItem(_item: string): void {}
    open(): void {
      const item = pick(this.getItems());
      if (item !== undefined) this.onChooseItem(item);
    }
  }
  class ItemView {
    contentEl = new El();
    app: object;
    constructor(leaf: { app: object }) { this.app = leaf.app; }
  }
  class Component {
    app: object;
    manifest = { id: "contextbase" };
    unload: Array<() => void> = [];
    constructor(owner: object) { this.app = owner; }
    register(end: () => void) { this.unload.push(end); }
    registerEvent() {}
    registerDomEvent(el: { addEventListener(type: string, handler: () => void): void }, type: string, handler: () => void) { el.addEventListener(type, handler); }
    registerInterval() {}
    registerView(_type: string, make: (leaf: object) => typeof view) { view = make({ app }); }
    addRibbonIcon() {}
    addCommand() {}
    addSettingTab(tab: typeof settings) { settings = tab; }
    addStatusBarItem() { return status; }
  }
  class PluginSettingTab {
    app: object;
    containerEl = new El();
    constructor(owner: object) { this.app = owner; }
  }
  class FileSystemAdapter { getBasePath() { return vault; } }
  class Notice { constructor(text: string) { notices.push(text); } }

  const status = new El();
  let view!: ItemView & { onOpen(): Promise<void>; refresh(): void; catchUp(): void };
  let settings!: PluginSettingTab & { display(): void };
  const events = { on: () => ({}) };
  const app = {
    vault: {
      ...events, adapter: new FileSystemAdapter(), getAllFolders: () => folders.map(path => ({ path })),
      getAbstractFileByPath: (path: string) => existsSync(join(vault, path)) ? new TFile(path) : null, getMarkdownFiles: () => notes(vault).map(path => new TFile(path)),
    },
    workspace: {
      ...events, onLayoutReady: (ready: () => void) => ready(), getLeavesOfType: () => view ? [{ view }] : [],
      ensureSideLeaf: async () => {}, getLeaf: () => ({ openFile: async (file: TFile) => { opened.push(file.path); } }),
    },
    metadataCache: { getFileCache: () => null },
  };
  const obsidian = { Plugin: Component, ItemView, Modal, FuzzySuggestModal, PluginSettingTab, Setting, Notice, FileSystemAdapter, TFile, getLanguage: () => language };
  const window = {
    addEventListener() {}, clearTimeout,
    setTimeout: (work: () => void, ms: number) => { timers.push(setTimeout(work, ms)); return timers.at(-1); },
    setInterval() {},
  };
  const load = createRequire(import.meta.url);
  const module = { exports: {} as { default: new (app: object) => { onload(): void; look(): void; unload: Array<() => void> } } };
  new Function("require", "module", "exports", "window", code)((name: string) => name === "obsidian" ? obsidian : load(name), module, module.exports, window);
  const plugin = new module.exports.default(app);
  plugin.onload();
  await view.onOpen();
  return {
    notices, opened, status, plugin, view, panel: view.contentEl, page,
    modal: () => modals.at(-1)!, openModals: () => modals.length,
    settings: () => { settings.display(); return settings.containerEl; },
    choose: (path: string) => { pick = offered => offered.find(folder => folder === path); },
    stop: () => {
      for (const timer of timers) clearTimeout(timer);
      for (const end of plugin.unload) end();
    },
  };
}
