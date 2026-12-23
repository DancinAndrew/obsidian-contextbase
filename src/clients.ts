// How each client talks to a hook. Claude Code and Codex send and accept the same (M0). Antigravity
// has names and replies of its own, which are taken from its documentation (assumption G32).
import type { HookEvent, HookInput } from "./hooks.ts";

export function hookInput(client: string, raw: unknown): HookInput {
  const sent = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  if (client !== "antigravity") return sent as HookInput;
  const text = (value: unknown) => typeof value === "string" && value ? value : undefined;
  const folders = Array.isArray(sent.workspacePaths) ? sent.workspacePaths : [];
  const found = {
    session_id: text(sent.conversationId), cwd: text(sent.cwd) ?? text(folders[0]), prompt: text(sent.lastUserInput),
    ...(sent.continuationActive === true ? { stop_hook_active: true } : {}),
  };
  return Object.fromEntries(Object.entries(found).filter(([, value]) => value !== undefined));
}

export function hookOutput(client: string, event: HookEvent, output: string): string {
  if (!output || client !== "antigravity") return output;
  if (event !== "stop") return JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: output } }] });
  const { reason } = JSON.parse(output) as { reason: string };
  return JSON.stringify({ decision: "continue", reason });
}
