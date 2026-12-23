// Memories that agents saved before the vault had topics. With topics, an agent only gets what the
// user approved (G5), so these are out of reach from then on. The user is told, on their own screen
// and never through an agent: it could reveal notes that the agent may not know about (G39).
import type { VaultConfig } from "./config.ts";
import { noteSignals } from "./note-signals.ts";
import { isExcluded, MEMORY_FOLDER } from "./rules.ts";
import { readSource } from "./source.ts";
import { realPath, scanVault } from "./vault.ts";

export interface OlderMemory {
  path: string;
  type?: string;
  summary?: string;
}

// An excluded folder is listed as well, or the switch would lose it unnoticed, but not opened.
export function olderMemories(vault: string, { reading, exclude }: VaultConfig): OlderMemory[] {
  if (!reading) return [];
  const root = realPath(vault);
  const files = scanVault(root, [], { include: path => path === MEMORY_FOLDER || path.startsWith(`${MEMORY_FOLDER}/`) });
  return files.flatMap(({ path }): OlderMemory[] => {
    if (isExcluded(path, exclude)) return [{ path }];
    let properties;
    try {
      ({ properties } = noteSignals(readSource(root, path)));
    } catch {
      return [{ path }]; // still there, but not readable as a note
    }
    if (properties.decision_id) return []; // approved here, or listed as a doubt
    const [type, summary] = [properties.type?.[0], properties.summary?.[0]];
    return [{ path, ...(type === undefined ? {} : { type }), ...(summary === undefined ? {} : { summary }) }];
  }).sort((a, b) => a.path < b.path ? -1 : 1);
}
