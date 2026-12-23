// The user's own interface to the approval core in src/. It holds no rule of its own: what counts,
// what is held back and who may read what is always asked from there.
import { existsSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { FileSystemAdapter, getLanguage, Notice, Plugin, type WorkspaceLeaf } from "obsidian";
import { contextbaseDir } from "../src/config.ts";
import { proposals } from "../src/proposals.ts";
import { ContextbaseSettings } from "./settings.ts";
import { textsFor, type Texts } from "./strings.ts";
import { ContextbaseView, VIEW } from "./view.ts";

const POLL = 30_000;
const RULES = new Set(["config.json", "access"]);

export default class ContextbasePlugin extends Plugin {
  t!: Texts;
  vaultPath!: string;
  private count!: HTMLElement;
  private watched = new Map<string, FSWatcher>();
  private timer = 0;
  private cost = 0;

  override onload(): void {
    const { adapter } = this.app.vault;
    if (!(adapter instanceof FileSystemAdapter)) return; // the manifest says desktop only
    this.vaultPath = adapter.getBasePath();
    this.t = textsFor(getLanguage());

    this.registerView(VIEW, (leaf: WorkspaceLeaf) => new ContextbaseView(leaf, this));
    const open = () => void this.app.workspace.ensureSideLeaf(VIEW, "right", { active: true, reveal: true });
    this.addRibbonIcon("clipboard-check", this.t.open, open);
    this.addCommand({ id: "open", name: this.t.open, callback: open });
    this.addSettingTab(new ContextbaseSettings(this.app, this));
    this.count = this.addStatusBarItem();
    this.count.addClass("mod-clickable", "contextbase-status");
    this.registerDomEvent(this.count, "click", open);

    const { vault, workspace } = this.app;
    const soon = () => this.soon();
    // Obsidian reports every existing file as created while it starts.
    workspace.onLayoutReady(() => {
      this.registerEvent(vault.on("create", soon));
      this.registerEvent(vault.on("modify", soon));
      this.registerEvent(vault.on("delete", soon));
      this.registerEvent(vault.on("rename", soon));
      this.look();
    });
    const catchUp = () => this.panels().forEach(panel => panel.catchUp());
    this.registerEvent(workspace.on("layout-change", catchUp));
    this.registerEvent(workspace.on("active-leaf-change", catchUp));
    this.registerDomEvent(window, "focus", soon);
    this.registerInterval(window.setInterval(() => {
      if (this.watchFolders()) soon();
    }, POLL));
    this.register(() => {
      window.clearTimeout(this.timer);
      for (const watcher of this.watched.values()) watcher.close();
    });
  }

  // The core reads files synchronously. So wait for a pause, and for a longer one when the last look
  // took long.
  private soon(): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.look(), Math.min(POLL, Math.max(800, 10 * this.cost)));
  }

  // Reads the current state for whatever is on screen. Changes nothing.
  look(): void {
    const start = performance.now();
    this.watchFolders();
    let waiting = 0;
    try {
      waiting = proposals(this.vaultPath).length;
    } catch {
      // the panel explains what is wrong
    }
    this.count.setText(this.t.toApprove(waiting));
    this.count.toggle(waiting > 0);
    for (const panel of this.panels()) panel.refresh();
    this.cost = performance.now() - start;
  }

  private panels(): ContextbaseView[] {
    return this.app.workspace.getLeavesOfType(VIEW).flatMap(({ view }) => view instanceof ContextbaseView ? [view] : []);
  }

  // Obsidian raises no events for the hidden folder in which proposals arrive and the rules are kept.
  // True when there may be something new to look at: a folder that has just appeared, or one that
  // can't be watched.
  private watchFolders(): boolean {
    let look = false;
    for (const name of ["", "proposals", "decisions"]) {
      if (this.watched.has(name)) continue;
      try {
        const folder = join(contextbaseDir(this.vaultPath), name);
        if (!existsSync(folder)) continue;
        look = true;
        const forget = () => {
          this.watched.get(name)?.close();
          this.watched.delete(name);
        };
        this.watched.set(name, watch(folder, (_, file) => {
          if (!existsSync(folder)) forget();
          // In the folder itself only the rules matter. The older mode writes its index there all the time.
          if (name || !file || RULES.has(file)) this.soon();
        }).on("error", forget));
        // macOS begins to report a moment after this returns and never mentions what came in between.
        this.soon();
      } catch {
        // tried again with the next interval
      }
    }
    return look;
  }

  // Obsidian has no public way to open a plugin's settings. Without the usual one, say where they are.
  openSettings(): void {
    const { setting } = this.app as { setting?: { open?: () => void; openTabById?: (id: string) => void } };
    if (setting?.open && setting.openTabById) {
      setting.open();
      setting.openTabById(this.manifest.id);
    } else new Notice(this.t.findSettings);
  }

  time(at: string): string {
    return new Date(at).toLocaleString(getLanguage(), { dateStyle: "medium", timeStyle: "short" });
  }
}
