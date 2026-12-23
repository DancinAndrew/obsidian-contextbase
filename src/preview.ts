// What the user has to see before deciding on a proposal. The terminal and the plugin show the same.
import { realpathSync } from "node:fs";
import { findPassage } from "./approvals.ts";
import { kept, loadHead } from "./ledger.ts";
import { parseNote } from "./markdown.ts";
import { baseMatches, ordinary, readProposal, similarTo, type Proposal, type Similar, type View } from "./proposals.ts";
import { TopicScope } from "./scope.ts";

export interface ProposalPreview {
  proposal: Proposal;
  // Each cited passage as the note says it now. No text when it is no longer there or out of reach.
  sources: Array<{ path: string; startLine?: number; text?: string }>;
  // Set when the proposal wants to replace a decision. "changed": it would be refused as a conflict.
  replaces?: { state: "current" | "changed"; revision: number; path?: string; text?: string };
  // Decisions in effect that say nearly the same, compared now and not when the proposal was sent.
  similar: Array<Similar & { summary: string; text: string }>;
}

// Undefined when no such proposal waits. If its topic or profile is gone, the preview still says
// what was proposed, only without the text of its sources.
export function previewProposal(vault: string, operation: string): ProposalPreview | undefined {
  const root = realpathSync.native(vault);
  const proposal = readProposal(root, operation);
  if (!proposal) return;
  const scope = new TopicScope(root, proposal.profile);
  try {
    const view = scope.view(proposal.topic);
    const replaces = replaced(root, proposal, view);
    return {
      proposal,
      sources: proposal.sources.map(cited => {
        const note = view?.index.ids.get(cited.sourceId) ?? undefined;
        if (!view || !ordinary(view, note)) return { path: cited.path };
        const found = findPassage(note.lines, cited);
        return { path: note.path, ...(found ? { startLine: found.startLine, text: found.text } : {}) };
      }),
      ...(replaces ? { replaces } : {}),
      similar: !view ? [] : similarTo(view, proposal).map(match => {
        const note = view.index.paths.get(match.path.normalize("NFC"))!;
        return { ...match, summary: note.signals.properties.summary?.[0] ?? "", text: words(note.lines, note.bodyStart) };
      }),
    };
  } finally {
    scope.close();
  }
}

function replaced(root: string, p: Proposal, view: View | undefined): ProposalPreview["replaces"] {
  if (!p.replaces) return;
  const { decisionId, revision } = p.replaces;
  const head = view ? view.heads.get(decisionId) : loadHead(root, p.vaultId, decisionId);
  if (head?.state !== "active" || !baseMatches(head, p)) return { state: "changed", revision };
  const { record } = head;
  const [note] = [...view?.selection.notes ?? []].find(([, r]) => r?.decisionId === decisionId) ?? [];
  // While it is held back, show the wording that was approved, if there is a copy.
  const text = note ? undefined : kept(root, record.note);
  const { lines, bodyStart } = note ?? (text === undefined ? { lines: [], bodyStart: 0 } : parseNote(text));
  return { state: "current", revision, path: note?.path ?? record.path, ...(lines.length ? { text: words(lines, bodyStart) } : {}) };
}

function words(lines: string[], bodyStart: number): string {
  return lines.slice(bodyStart).join("\n").trim();
}
