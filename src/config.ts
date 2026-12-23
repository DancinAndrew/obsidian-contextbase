// Per-vault settings, kept next to the index in <vault>/.contextbase/ (decision D2).
// The folder carries its own .gitignore that ignores everything, so neither the index nor this
// file ever reaches the user's Git history, and Obsidian Sync skips folders that start with a dot.
import { createHash } from "node:crypto";
import { lstatSync, realpathSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TOKENIZER_NAMES, type TokenizerName } from "./text.ts";
import { readingSchema, type ReadingPolicy } from "./reading-policy.ts";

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

export function localFile(vault: string, name: string): string {
  const file = join(contextbaseDir(vault), name);
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`Linked ${name}`);
  return file;
}

export function loadConfig(vault: string): VaultConfig {
  const file = localFile(vault, "config.json");
  const raw = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      Object.keys(raw).some((key) => !["exclude", "saveDeny", "tokenizer", "tools", "reading"].includes(key)))
    throw new Error("Invalid or unknown config field");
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
  if (!reading.success || tools?.includes(reading.data ? "save" : "propose"))
    throw new Error("Invalid reading policy or incompatible write tool");
  return { exclude, saveDeny, tokenizer, ...(tools ? { tools } : {}), ...(reading.data ? { reading: reading.data } : {}) };
}

export function saveConfig(vault: string, config: VaultConfig): void {
  ensureContextbaseDir(vault);
  writeFileSync(localFile(vault, "config.json"), JSON.stringify(config, null, 2) + "\n");
}

// Consent covers the rules (including future notes), not a frozen list of files.
function receipt(vault: string, config: VaultConfig): string {
  return createHash("sha256").update(JSON.stringify([1, realpathSync.native(vault), config])).digest("hex");
}

export function requirePersistentTools(config: VaultConfig): void {
  if (allowedTools(config).length !== new Set(configuredTools(config)).size)
    throw new Error("Persist restricted tools in vault config first. Hooks run in separate processes.");
}

export function confirmAccess(vault: string, config = loadConfig(vault)): void {
  requirePersistentTools(config);
  if (!existsSync(localFile(vault, "config.json"))) saveConfig(vault, config);
  if (receipt(vault, loadConfig(vault)) !== receipt(vault, config)) throw new Error("Config changed during preview");
  writeFileSync(localFile(vault, "access"), receipt(vault, config));
}

export function approvedConfig(vault: string): VaultConfig {
  const config = loadConfig(vault);
  if (!config.reading && (process.env.CONTEXTBASE_PROFILE !== undefined || process.env.CONTEXTBASE_TOPIC !== undefined))
    throw new Error("Scoped reading requires an approved reading policy");
  const file = localFile(vault, "access");
  if (!existsSync(localFile(vault, "config.json")) || !existsSync(file) ||
      readFileSync(file, "utf8") !== receipt(vault, config))
    throw new Error("Review contextbase access --vault <path>, then repeat with --yes and restart clients");
  allowedTools(config);
  return config;
}
