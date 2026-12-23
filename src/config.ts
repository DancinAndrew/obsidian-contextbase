// Per-vault settings, kept next to the index in <vault>/.contextbase/ (decision D2).
// The folder carries its own .gitignore that ignores everything, so neither the index nor this
// file ever reaches the user's Git history, and Obsidian Sync skips folders that start with a dot.
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, realpathSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TOKENIZER_NAMES, type TokenizerName } from "./text.ts";
import { readingSchema, type Profile, type ReadingPolicy } from "./reading-policy.ts";

export interface VaultConfig {
  exclude: string[]; // vault-relative folders kept out of the index and out of fetch
  saveDeny: string[]; // a memory that mentions one of these words is not written
  tokenizer: TokenizerName;
  tools?: string[];
  reading?: ReadingPolicy;
}

// Provisional until the author decides (assumption M2 in docs/assumptions.md).
export const DEFAULT_TOKENIZER: TokenizerName = "bigram";

export function contextbaseDir(vault: string): string {
  const dir = join(vault, ".contextbase");
  if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("Linked .contextbase directory");
  return dir;
}

export function ensureContextbaseDir(vault: string): string {
  const dir = contextbaseDir(vault);
  mkdirSync(dir, { recursive: true });
  const ignore = localFile(vault, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
  return dir;
}

export function normalizeFolder(folder: string): string {
  return folder
    .replaceAll("\\", "/")
    .split("/")
    .filter((part) => part !== "" && part !== ".")
    .join("/");
}

export const TOOLS = ["search", "fetch", "recent", "save", "propose"];
// Writing with a reading policy must be asked for by name: rules that were confirmed before
// `propose` existed, or without mentioning it, keep the access they had.
const DEFAULT_TOOLS = ["search", "fetch", "recent", "save"];

function strings(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || !v.trim()))
    throw new Error(`Invalid ${field} list`);
  return value;
}

function toolList(value: unknown): string[] {
  const tools = strings(value, "tools").map((name) => name.trim());
  if (!tools.length || tools.some((tool) => !TOOLS.includes(tool))) throw new Error("Invalid tools allowlist");
  return tools;
}

export function configuredTools(config: VaultConfig): string[] {
  return TOOLS.filter(name => (config.tools ?? DEFAULT_TOOLS).includes(name) && name !== (config.reading ? "save" : "propose"));
}

export function allowedTools(config: VaultConfig): string[] {
  const env = process.env.CONTEXTBASE_TOOLS;
  const requested = env === undefined ? TOOLS : toolList(env.split(","));
  const tools = configuredTools(config).filter(name => requested.includes(name));
  if (!tools.length) throw new Error("No tools in common between config and CONTEXTBASE_TOOLS");
  return tools;
}

// The role this process was started for. Its launcher decides, never a tool call or a note.
export function profileName(): string {
  return process.env.CONTEXTBASE_PROFILE ?? "default";
}

// What the rules let one role do, whatever this process was limited to.
// Usually every agent shares one role. Its name then tells the user nothing, so it is only shown to
// someone who has set up more of them.
export function severalRoles({ reading }: Pick<VaultConfig, "reading">): boolean {
  return (reading?.profiles.length ?? 0) > 1;
}

export function profileTools(config: VaultConfig, profile: Profile): string[] {
  return configuredTools(config).filter(name => !profile.tools || (profile.tools as string[]).includes(name));
}

// What a role may do in this process. Empty for a role that doesn't exist.
export function toolsFor(config: VaultConfig, id = profileName()): string[] {
  const profile = config.reading?.profiles.find(p => p.id === id);
  if (!profile) return [];
  const mine = profileTools(config, profile);
  return allowedTools(config).filter(name => mine.includes(name));
}

export function localFile(vault: string, name: string): string {
  const file = join(contextbaseDir(vault), name);
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`Linked ${name}`);
  return file;
}

// Replaced in one step: a crash leaves the old file or the new one, never half of one.
function writeLocal(vault: string, name: string, text: string): void {
  const file = localFile(vault, name);
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, text, { flag: "wx", flush: true });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function loadConfig(vault: string): VaultConfig {
  const file = localFile(vault, "config.json");
  return parseConfig(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
}

// Checked, and always in the same order, because the receipt covers the rules as JSON.
export function parseConfig(raw: any): VaultConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid config: expected a JSON object");
  const unknown = Object.keys(raw).filter((key) => !["exclude", "saveDeny", "tokenizer", "tools", "reading"].includes(key));
  if (unknown.length) throw newer("Invalid or unknown config field", unknown);
  const tokenizer = raw.tokenizer === undefined ? DEFAULT_TOKENIZER : raw.tokenizer;
  if (!TOKENIZER_NAMES.includes(tokenizer)) throw new Error("Invalid tokenizer");
  const exclude = strings(raw.exclude === undefined ? [] : raw.exclude, "exclude").map((folder) => {
    const path = normalizeFolder(folder);
    if (!path || path.split("/").includes("..") || /^[\\/]|^[A-Za-z]:/.test(folder))
      throw new Error("Expected a vault-relative exclusion");
    return path;
  });
  const saveDeny = strings(raw.saveDeny === undefined ? [] : raw.saveDeny, "saveDeny").map((word) => word.trim());
  const tools = raw.tools === undefined ? undefined : toolList(raw.tools);
  const reading = readingSchema.optional().safeParse(raw.reading);
  const strange = reading.error?.issues.flatMap((issue) => issue.code === "unrecognized_keys" ? issue.keys : []) ?? [];
  if (strange.length) throw newer("Invalid reading policy: unknown field", strange);
  if (!reading.success || tools?.includes(reading.data ? "save" : "propose"))
    throw new Error("Invalid reading policy or incompatible write tool");
  return { exclude, saveDeny, tokenizer, ...(tools ? { tools } : {}), ...(reading.data ? { reading: reading.data } : {}) };
}

// The plugin and the command line are updated separately. Rules that one of them can't read in full
// are never applied in part (assumption G43).
function newer(problem: string, fields: string[]): Error {
  return new Error(`${problem} ${fields.map((field) => JSON.stringify(field)).join(", ")}. If a newer version of Contextbase wrote it, update this one`);
}

export function saveConfig(vault: string, config: VaultConfig): void {
  ensureContextbaseDir(vault);
  writeLocal(vault, "config.json", JSON.stringify(config, null, 2) + "\n");
}

// Consent covers the rules (including future notes), not a frozen list of files.
function receipt(vault: string, config: VaultConfig): string {
  return createHash("sha256").update(JSON.stringify([1, realpathSync.native(vault), config])).digest("hex");
}

export function requirePersistentTools(config: VaultConfig): void {
  if (allowedTools(config).length !== new Set(configuredTools(config)).size)
    throw new Error("Persist restricted tools in vault config first. Hooks run in separate processes.");
}

// Asks nobody, so nothing that an agent can call may lead here. access.ts decides when a person
// has to be asked first. Only tests and development scripts call this directly.
export function confirmAccess(vault: string, config = loadConfig(vault)): void {
  requirePersistentTools(config);
  if (!existsSync(localFile(vault, "config.json"))) saveConfig(vault, config);
  if (receipt(vault, loadConfig(vault)) !== receipt(vault, config)) throw new Error("Config changed during preview");
  // The rules follow their receipt, so that a later change can be compared with them.
  writeLocal(vault, "access", receipt(vault, config) + "\n" + JSON.stringify(config) + "\n");
}

// The receipt alone, which is all that earlier versions wrote, still counts as confirmed.
function confirmation(vault: string): { receipt?: string; rules?: string } {
  const file = localFile(vault, "access");
  if (!existsSync(file)) return {};
  const [receipt, rules] = readFileSync(file, "utf8").split("\n");
  return { receipt, rules };
}

// The rules confirmed last, or undefined when they are not known for certain.
export function confirmedConfig(vault: string): VaultConfig | undefined {
  const last = confirmation(vault);
  if (!last.rules) return;
  try {
    const config = parseConfig(JSON.parse(last.rules));
    return receipt(vault, config) === last.receipt ? config : undefined;
  } catch {
    return;
  }
}

// Whether a person confirmed the rules as they are now.
export function accessConfirmed(vault: string, config = loadConfig(vault)): boolean {
  return existsSync(localFile(vault, "config.json")) && confirmation(vault).receipt === receipt(vault, config);
}

export function approvedConfig(vault: string): VaultConfig {
  const config = loadConfig(vault);
  if (!config.reading && (process.env.CONTEXTBASE_PROFILE !== undefined || process.env.CONTEXTBASE_TOPIC !== undefined))
    throw new Error("Scoped reading requires an approved reading policy");
  if (!accessConfirmed(vault, config))
    throw new Error("Review contextbase access --vault <path> and confirm these rules in a terminal, then restart clients");
  allowedTools(config);
  return config;
}
