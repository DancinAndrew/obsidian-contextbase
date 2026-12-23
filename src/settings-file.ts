// Changing a settings file that belongs to the user: what was there before is kept once, a crash
// never leaves half a file, and an edit made in the meantime is never overwritten (G40, G41).
import { randomUUID } from "node:crypto";
import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type Json = Record<string, unknown>;

export const backupOf = (file: string) => `${file}.before-contextbase`;

// Undefined when there is no such file.
export function readText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return;
  }
}

export function readJson(file: string): Json {
  const text = readText(file);
  if (!text?.trim()) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not valid JSON, so it was left alone (${error instanceof Error ? error.message : String(error)})`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${file} does not hold a JSON object, so it was left alone`);
  return value as Json;
}

export const jsonText = (value: Json) => `${JSON.stringify(value, null, 2)}\n`;

// `before` is what the user was shown a change for. Without `after` the file is removed.
export function replaceFile(file: string, before: string | undefined, after: string | undefined, backup = false): void {
  if (readText(file) !== before) throw new Error(`${file} changed after the preview, so it was left alone. Run the command again.`);
  if (after === undefined) {
    rmSync(file, { force: true });
    return;
  }
  if (backup && before !== undefined && !existsSync(backupOf(file))) copyFileSync(file, backupOf(file), constants.COPYFILE_EXCL);
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, after, { flag: "wx", flush: true, mode: before === undefined ? 0o666 : 0o600 });
    if (before !== undefined) chmodSync(temporary, statSync(file).mode & 0o7777);
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function removeIfEmpty(folder: string): void {
  try {
    rmdirSync(folder); // refuses a folder that holds anything
  } catch {
    // in use, or gone already
  }
}
