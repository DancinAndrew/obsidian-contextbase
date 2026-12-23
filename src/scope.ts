// What one profile may see right now: the rules, the notes they admit and the decisions in force.
// No search engine here, so a host without node:sqlite (the plugin) applies exactly the same rules.
import { realpathSync } from "node:fs";
import { approvedConfig, profileName, toolsFor, type VaultConfig } from "./config.ts";
import { loadHeads } from "./ledger.ts";
import { catalog, inspectNote, select, type Note } from "./projection.ts";
import { matchesPath, type Profile } from "./reading-policy.ts";
import { digest, readSource, vaultKey } from "./source.ts";
import { scanVault } from "./vault.ts";

function grant(config: VaultConfig, id: string): Profile | undefined {
  return config.reading?.profiles.find(profile => profile.id === id);
}

// The local consent preview must show the same upper bound as the reader, before inspecting bodies.
export function scanGrant(root: string, config: VaultConfig, profile: Profile) {
  return scanVault(root, [...config.exclude, ...(profile.deny ?? [])], {
    strict: true,
    include: (path, folder) => matchesPath(path, profile.allow) ||
      (folder && profile.allow.some(p => matchesPath(p, [path]))),
  }).sort((a, b) => a.path < b.path ? -1 : 1);
}

// The host binds the profile before any tool input or client handshake is accepted.
export class TopicScope {
  protected root: string;
  protected profileId: string;
  protected vaultId: string;
  protected policyVersion: string;
  protected cache = new Map<string, Note>();
  protected closed = false;

  constructor(vault: string, profileId = profileName()) {
    this.root = realpathSync.native(vault);
    this.vaultId = vaultKey(this.root);
    this.profileId = profileId;
    const config = approvedConfig(this.root);
    if (!config.reading) throw new Error("Missing reading policy");
    this.policyVersion = this.version(config);
  }

  protected version(config: VaultConfig) {
    return digest(JSON.stringify([this.vaultId, config, this.profileId, toolsFor(config, this.profileId)]));
  }

  // For whoever derives something from the notes: they are no longer the ones read before.
  protected notesChanged(): void {}

  close() {
    this.cache.clear();
    this.closed = true;
  }

  protected snapshot(config: VaultConfig, profile: Profile) {
    const files = scanGrant(this.root, config, profile);
    const notes = new Map<string, Note>();
    for (const file of files) {
      const text = readSource(this.root, file.path);
      const cached = this.cache.get(file.path);
      // Metadata alone misses same-size rewrites and offline edits with restored timestamps.
      const note = cached && cached.mtime === file.mtimeMs && cached.revision === digest(text)
        ? cached : inspectNote(digest, this.vaultId, file.path, text, file.mtimeMs, config.reading);
      notes.set(file.path, note);
    }
    const unchanged = notes.size === this.cache.size && [...notes].every(([p, n]) => this.cache.get(p) === n);
    if (!unchanged) this.notesChanged();
    this.cache = notes;
    return catalog([...notes.values()]);
  }

  // Undefined when the profile doesn't exist (any more) or the rules changed since this reader started.
  protected rules() {
    const config = approvedConfig(this.root);
    if (this.version(config) !== this.policyVersion) return;
    const profile = grant(config, this.profileId);
    if (!config.reading || !profile) return;
    const topics = config.reading.topics.filter(t => profile.topics.includes(t.id)).map(t => ({
      ...t, exclude: [...config.exclude, ...(profile.deny ?? []), ...(t.exclude ?? [])],
    }));
    return { config, profile, topics, tools: toolsFor(config, profile.id) };
  }

  // What an agent of this profile may name as a topic.
  names(): string[] {
    return (this.closed ? undefined : this.rules())?.profile.topics ?? [];
  }

  // What this profile can see of one topic now, for checking a proposal against the same rules as a read.
  view(topicId: string) {
    return this.views(topicId)[0];
  }

  // The same for all its topics, or only one, from a single look at the notes.
  views(only?: string) {
    const rules = this.closed ? undefined : this.rules();
    const topics = rules?.topics.filter(t => only === undefined || t.id === only) ?? [];
    if (!rules || !topics.length) return [];
    const index = this.snapshot(rules.config, rules.profile);
    const heads = loadHeads(this.root, this.vaultId);
    const governance = { heads, now: Date.now(), hash: digest };
    return topics.map(topic => ({ ...rules, topic, index, heads, vaultId: this.vaultId, selection: select(index, topic, governance) }));
  }
}
