import { createHash } from "node:crypto";
import { constants, closeSync, fstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { insideVault } from "./vault.ts";
import { noteSignals } from "./note-signals.ts";

export function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function vaultKey(vault: string): string {
  return digest(realpathSync.native(vault));
}

// A path without an explicit ID is only an address. Never infer a rename from equal text.
export function sourceKey(vaultId: string, path: string, id?: string): string {
  return digest(JSON.stringify([vaultId, id ? "id" : "path", id ?? path.normalize("NFC")]));
}

// Don't follow symlinks, including an intermediate folder that changed since directory enumeration.
export function readSource(root: string, path: string): string {
  const absolute = insideVault(root, path);
  if (!absolute || absolute !== resolve(root, path)) throw new Error("Source unavailable");
  const fd = openSync(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("Source unavailable");
    const text = readFileSync(fd, "utf8");
    const after = fstatSync(fd);
    if (stat.size !== after.size || stat.ctimeMs !== after.ctimeMs || insideVault(root, path) !== absolute)
      throw new Error("Source changed during read");
    return text;
  } finally {
    closeSync(fd);
  }
}

export function sourceRef(vault: string, path: string): string {
  const text = readSource(realpathSync.native(vault), path);
  return sourceKey(vaultKey(vault), path, noteSignals(text).id) + "@" + digest(text);
}
