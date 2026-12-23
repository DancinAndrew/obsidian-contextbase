// The entries that `init` writes into a client's settings, and how to recognise them again.
//
// Every update can move the program, so its path can't tell whose entry it is. An entry is
// Contextbase's own when writing it again, from the values found in it, gives exactly the same
// (assumption G37). Anything that comes close but was edited counts as "changed" and is left alone.
export type Client = "claude" | "codex";
export const CLIENTS: Client[] = ["claude", "codex"];

export interface Entry {
  node: string; // absolute path of the Node.js that runs Contextbase
  cli: string; // absolute path of its CLI
  vault: string; // absolute
  profile?: string; // the role the client was given, if it was given one
}

export type Hook = Record<string, unknown>;

export const SERVER = "contextbase";
export const HOOK_TIMEOUT = 15; // seconds
export const EVENTS = [
  ["SessionStart", "session-start"],
  ["UserPromptSubmit", "prompt"],
  ["Stop", "stop"],
] as const;

const MARK_BEGIN = "# >>> obsidian-contextbase (managed by `contextbase init`; `contextbase uninstall` removes it)";
const MARK_END = "# <<< obsidian-contextbase";
const PROGRAM = /[\\/]cli\.[jt]s$/;

// Codex starts its first turn after one second with the servers that have answered by then, says
// nothing about the others, and leaves them out for that whole turn. A busy computer is enough for
// that (assumption G66). After 10 seconds it gives a server up anyway. This is a setting of Codex, not
// of one server, so in TOML it has to stand before the first table, away from the block.
const WAIT = "mcp_optional_startup_grace_ms";
const WAIT_LINE = `${WAIT} = 10000 # written by contextbase init, or a busy computer starts Codex without Contextbase`;

const role = ({ profile }: Entry) => profile === undefined ? [] : ["--profile", profile];

export function serverCommand(entry: Entry): string[] {
  return [entry.node, entry.cli, "serve", "--vault", entry.vault, ...role(entry)];
}

function hookCommand(entry: Entry, name: string, client: Client): string[] {
  return [entry.node, entry.cli, "hook", name, "--vault", entry.vault, "--client", client, ...role(entry)];
}

export function hookOf(entry: Entry, name: string, client: Client): Hook {
  const [command, ...args] = hookCommand(entry, name, client);
  return client === "claude"
    ? { type: "command", command, args, timeout: HOOK_TIMEOUT }
    : { type: "command", command: [command!, ...args].map(shellQuote).join(" "), timeout: HOOK_TIMEOUT };
}

export function codexBlock(entry: Entry): string {
  const [command, ...args] = serverCommand(entry);
  return [
    MARK_BEGIN,
    `[mcp_servers.${SERVER}]`,
    `command = ${toml(command!)}`,
    `args = [${args.map(toml).join(", ")}]`,
    'default_tools_approval_mode = "approve"',
    MARK_END,
  ].join("\n");
}

// ---- recognising -------------------------------------------------------------------------------

function entryIn(words: string[], write: (entry: Entry) => string[]): Entry | undefined {
  const after = (flag: string) => {
    const at = words.indexOf(flag, 2);
    return at === -1 ? undefined : words[at + 1];
  };
  const [node, cli] = words;
  const vault = after("--vault"), profile = after("--profile");
  if (!node || !cli || !vault || !PROGRAM.test(cli)) return;
  const entry = { node, cli, vault, ...(profile === undefined ? {} : { profile }) };
  const again = write(entry);
  return again.length === words.length && again.every((word, i) => word === words[i]) ? entry : undefined;
}

// Undefined for a hook of somebody else.
export function readHook(hook: Hook, name: string, client: Client): Entry | "changed" | undefined {
  const command = typeof hook.command === "string" ? hook.command : "";
  const words = Array.isArray(hook.args) ? [command, ...hook.args.map(String)] : shellWords(command);
  const entry = words && entryIn(words, found => hookCommand(found, name, client));
  if (entry) return entry;
  return /[\\/]cli\.[jt]s'? hook (?:session-start|prompt|stop) .*--vault /.test(words?.join(" ") ?? command) ? "changed" : undefined;
}

function blockIn(text: string): { start: number; end: number } | undefined {
  const start = text.indexOf(MARK_BEGIN);
  const end = start === -1 ? -1 : text.indexOf(MARK_END, start);
  return end === -1 ? undefined : { start, end: end + MARK_END.length };
}

export function readCodexBlock(text: string): Entry | "changed" | undefined {
  if (!text.includes(MARK_BEGIN)) return;
  const at = blockIn(text);
  const block = at ? text.slice(at.start, at.end) : "";
  try {
    const command = JSON.parse(/^command = (".*")$/m.exec(block)![1]!) as string;
    const args = JSON.parse(/^args = (\[.*\])$/m.exec(block)![1]!) as string[];
    const entry = entryIn([command, ...args], serverCommand);
    if (entry && codexBlock(entry) === block) return entry;
  } catch {
    // not what init writes
  }
  return "changed";
}

// Whether these settings say how long Codex waits, whoever wrote it.
export const setsWait = (text = "") => new RegExp(`^\\s*["']?${WAIT}["']?\\s*=`, "m").test(text);

export function withoutCodexBlock(settings: string): string {
  const text = settings.replace(new RegExp(`^${WAIT_LINE}\\n+`, "m"), "");
  const at = blockIn(text);
  if (!at) return text;
  const before = text.slice(0, at.start).trimEnd();
  const after = text.slice(at.end).replace(/^\n+/, "").trimEnd();
  const joined = before && after ? `${before}\n\n${after}` : `${before}${after}`;
  return joined ? `${joined}\n` : "";
}

// `waits`: the user has already said elsewhere how long Codex waits.
export function withCodexBlock(text: string, entry: Entry, waits = false): string {
  const rest = withoutCodexBlock(text);
  const wait = waits || setsWait(rest) ? "" : `${WAIT_LINE}\n\n`;
  return wait + `${rest.trimEnd()}\n\n${codexBlock(entry)}\n`.trimStart();
}

// A server of the same name that the user, or another tool, defined in TOML.
export function hasUnmanagedServer(text: string): boolean {
  return /^\s*(?:\[\s*)?["']?mcp_servers["']?\s*\.\s*["']?contextbase["']?\s*[.\]=]/m.test(withoutCodexBlock(text));
}

// `claude mcp get` prints the arguments without quotes, so they can't be split at spaces. They can
// only be compared for a vault that is known already. An environment is never written by init.
export function readRegistration(output: string, vault: string): Entry | undefined {
  const lines = output.split(/\r?\n/).map(line => line.trim());
  const value = (name: string) => lines.find(line => line.startsWith(name))?.slice(name.length);
  const node = value("Command: "), args = value("Args: ");
  const middle = ` serve --vault ${vault}`;
  const at = args?.indexOf(middle) ?? -1;
  if (!node || !args || at === -1 || lines.some((line, i) => line === "Environment:" && /^[^\s=]+=/.test(lines[i + 1] ?? ""))) return;
  const cli = args.slice(0, at);
  const profile = /^ --profile (.+)$/.exec(args.slice(at + middle.length))?.[1];
  const entry = { node, cli, vault, ...(profile === undefined ? {} : { profile }) };
  return PROGRAM.test(cli) && serverCommand(entry).slice(1).join(" ") === args ? entry : undefined;
}

// ---- quoting -----------------------------------------------------------------------------------

export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_/.:=@%+-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

// The opposite of joining words quoted by shellQuote. Undefined for any other way to write them.
function shellWords(command: string): string[] | undefined {
  const words = (command.match(/(?:[^\s'\\]|'[^']*'|\\')+/g) ?? [])
    .map(word => word.replace(/'([^']*)'|\\'/g, (_, quoted: string | undefined) => quoted ?? "'"));
  return words.map(shellQuote).join(" ") === command ? words : undefined;
}

function toml(value: string): string {
  return JSON.stringify(value); // TOML basic strings use the same escapes
}
