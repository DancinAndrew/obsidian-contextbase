// Where approvals and waiting proposals are kept: small files in <vault>/.contextbase/.
//
//   decisions/<id>/000001.json   one approval record per revision, never changed afterwards
//   proposals/<operation>.json   a proposal that waits for the user, or the trace of a refusal
//   staged/<digest>.md           an approved note that has not reached the vault yet
//   kept/<digest>.txt            approved wording, for showing later what changed and for undoing it
//   replaced/<name>.md           a user's edited version, moved here when the approved one was put back
//
// This is not the disposable index. Without the records no decision counts as approved. Copies in
// kept/ are only a convenience: nothing that decides what is in effect may look there.
import { randomUUID } from "node:crypto";
import {
  closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync,
  rmSync, writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { contextbaseDir, ensureContextbaseDir } from "./config.ts";
import { headOf, recordName, type DecisionRecord, type Head } from "./decision.ts";
import { localIso, safeFileName } from "./memory.ts";
import { digest } from "./source.ts";

type Shelf = "decisions" | "proposals" | "staged" | "kept" | "replaced";

function shelf(vault: string, name: Shelf, child?: string): string {
  let dir = contextbaseDir(vault);
  for (const part of child === undefined ? [name] : [name, child]) {
    dir = join(dir, part);
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error(`Unexpected ${part} in .contextbase`);
  }
  return dir;
}

function names(dir: string): string[] {
  try {
    return readdirSync(dir).filter(name => !name.startsWith("."));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function flush(path: string): void {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } catch {
    // some file systems cannot flush a folder
  } finally {
    closeSync(fd);
  }
}

function writeTemporary(dir: string, text: string): string {
  const file = join(dir, "." + randomUUID() + ".tmp");
  const fd = openSync(file, "wx");
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return file;
}

// The file appears complete or not at all, and an existing file is never replaced. This is the
// only lock: of several writers who claim the same name, the operating system lets one succeed.
function create(file: string, text: string, workshop = dirname(file)): boolean {
  for (const dir of [workshop, dirname(file)]) mkdirSync(dir, { recursive: true });
  const temporary = writeTemporary(workshop, text);
  try {
    linkSync(temporary, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    rmSync(temporary, { force: true });
  }
  flush(dirname(file));
  return true;
}

function replace(file: string, text: string): void {
  const temporary = writeTemporary(dirname(file), text);
  renameSync(temporary, file);
  flush(dirname(file));
}

function readIfPresent(file: string): string | undefined {
  try {
    if (!lstatSync(file).isFile()) throw new Error("Unexpected entry in .contextbase");
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

export function loadHead(vault: string, vaultId: string, id: string): Head | undefined {
  const dir = shelf(vault, "decisions", id);
  const files = new Map(names(dir).map(name => [name, readIfPresent(join(dir, name)) ?? ""]));
  // An empty folder is what a writer leaves behind if it stops before its first record.
  return files.size ? headOf(digest, vaultId, id, files) : undefined;
}

export function loadHeads(vault: string, vaultId: string): Map<string, Head> {
  const heads = new Map<string, Head>();
  for (const id of names(shelf(vault, "decisions"))) {
    const head = /^[a-f0-9]{32}$/.test(id) ? loadHead(vault, vaultId, id) : undefined;
    if (head) heads.set(id, head);
  }
  return heads;
}

// All records of one decision, for recognizing a repeated request.
export function loadRecords(vault: string, id: string): DecisionRecord[] {
  const dir = shelf(vault, "decisions", id);
  return names(dir).sort().map(name => JSON.parse(readFileSync(join(dir, name), "utf8")) as DecisionRecord);
}

// False when another writer already recorded this revision.
export function appendRecord(vault: string, record: DecisionRecord): boolean {
  ensureContextbaseDir(vault);
  return create(join(shelf(vault, "decisions", record.decisionId), recordName(record.revision)),
    JSON.stringify(record, null, 2) + "\n");
}

export function proposalNames(vault: string): string[] {
  return names(shelf(vault, "proposals")).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).map(name => name.slice(0, -5));
}

export function loadProposal(vault: string, operation: string): string | undefined {
  return readIfPresent(join(shelf(vault, "proposals"), operation + ".json"));
}

export function addProposal(vault: string, operation: string, text: string): boolean {
  ensureContextbaseDir(vault);
  return create(join(shelf(vault, "proposals"), operation + ".json"), text);
}

export function replaceProposal(vault: string, operation: string, text: string): void {
  replace(join(shelf(vault, "proposals"), operation + ".json"), text);
}

export function removeProposal(vault: string, operation: string): void {
  rmSync(join(shelf(vault, "proposals"), operation + ".json"), { force: true });
}

export function stage(vault: string, text: string): string {
  ensureContextbaseDir(vault);
  const id = digest(text);
  create(join(shelf(vault, "staged"), id + ".md"), text);
  return id;
}

export function unstage(vault: string, id: string): void {
  rmSync(join(shelf(vault, "staged"), id + ".md"), { force: true });
}

export function isStaged(vault: string, id: string): boolean {
  const text = readIfPresent(join(shelf(vault, "staged"), id + ".md"));
  return text !== undefined && digest(text) === id;
}

// Temporary files stay in .contextbase, so a stopped writer never leaves debris among the notes.
// False when it did not place the note itself.
export function publishStaged(vault: string, id: string, file: string): boolean {
  mkdirSync(dirname(file), { recursive: true });
  try {
    linkSync(join(shelf(vault, "staged"), id + ".md"), file);
  } catch (error) {
    // Taken, or another process has just placed the same note and cleared the staged copy.
    if (["EEXIST", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
    throw error;
  }
  flush(dirname(file));
  return true;
}

export function replaceNote(vault: string, file: string, text: string): void {
  mkdirSync(shelf(vault, "staged"), { recursive: true });
  renameSync(writeTemporary(shelf(vault, "staged"), text), file);
  flush(dirname(file));
}

// Like publishStaged, for a text that recover() must not place by itself. False when the path is taken.
export function placeNote(vault: string, file: string, text: string): boolean {
  return create(file, text, shelf(vault, "staged"));
}

// Moves a note out of the user's folders without losing it, and returns its new place in the vault.
export function setAside(vault: string, file: string, now: Date): string {
  const dir = shelf(vault, "replaced");
  mkdirSync(dir, { recursive: true });
  const stem = `${safeFileName(basename(file).replace(/\.md$/i, ""))} replaced ${localIso(now).slice(0, 16).replace("T", " ").replace(":", "")}`;
  for (let n = 1; ; n++) {
    const name = `${stem}${n > 1 ? ` ${n}` : ""}.md`;
    try {
      closeSync(openSync(join(dir, name), "wx")); // claims the name, because a rename would overwrite
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    try {
      renameSync(file, join(dir, name));
    } catch (error) {
      rmSync(join(dir, name), { force: true });
      throw error;
    }
    flush(dir);
    flush(dirname(file));
    return `.contextbase/replaced/${name}`;
  }
}

export function keep(vault: string, text: string): string {
  const id = digest(text);
  if (kept(vault, id) !== undefined) return id;
  ensureContextbaseDir(vault);
  const file = join(shelf(vault, "kept"), id + ".txt");
  if (!create(file, text)) replace(file, text); // a damaged copy was in the way
  return id;
}

// Undefined unless the copy still says exactly what was approved.
export function kept(vault: string, id: string): string | undefined {
  try {
    const text = readIfPresent(join(shelf(vault, "kept"), id + ".txt"));
    return text !== undefined && digest(text) === id ? text : undefined;
  } catch {
    return;
  }
}

export function forget(vault: string, id: string): void {
  rmSync(join(shelf(vault, "kept"), id + ".txt"), { force: true });
}
