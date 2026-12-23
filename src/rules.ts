// Vault rules shared by every host. This file and the modules it feeds (decision, projection)
// must stay free of Node and Obsidian APIs, so that the CLI and a plugin apply the same rules.
export const MEMORY_FOLDER = "Agent Memory";
export const MEMORY_TYPES = ["decision", "progress", "fact"] as const;

// The host supplies SHA-256, because its implementation differs between Node and a plugin.
export type Hash = (value: string) => string;

// Folders that start with a dot (.obsidian, .git, .trash, .contextbase) and node_modules are
// never indexed; neither is any folder the user lists in the config (decision D6).
export function isExcluded(relPath: string, exclude: string[]): boolean {
  relPath = relPath.normalize("NFC").toLowerCase();
  const parts = relPath.split("/");
  if (parts.some((part) => part.startsWith(".") || part === "node_modules")) return true;
  return exclude.some((folder) => {
    const key = folder.normalize("NFC").toLowerCase();
    return relPath === key || relPath.startsWith(`${key}/`);
  });
}

// A path without an explicit ID is only an address. Never infer a rename from equal text.
export function sourceKey(hash: Hash, vaultId: string, path: string, id?: string): string {
  return hash(JSON.stringify([vaultId, id ? "id" : "path", id ?? path.normalize("NFC")]));
}
