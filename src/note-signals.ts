import { linkTarget, parseNote } from "./markdown.ts";

export interface NoteSignals {
  tags: string[];
  properties: Record<string, string[]>;
  links: string[];
  id?: string;
}

const TAG = /^[\p{L}\p{M}\p{N}_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)*$/u;
const SCHEME = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;

function addTag(tags: Set<string>, value: string): void {
  const tag = value.trim().replace(/^#/, "");
  if (TAG.test(tag) && !/^\p{N}+$/u.test(tag)) tags.add(tag);
}

function markdownTarget(destination: string): string | undefined {
  const path = destination.split("#", 1)[0]!;
  try {
    const decoded = decodeURIComponent(path);
    if (!decoded || decoded.endsWith("/") || SCHEME.test(decoded) || /[\\\u0000-\u001f]/.test(decoded)) return;
    if (/\.[^./]+$/.test(decoded) && !/\.md$/i.test(decoded)) return;
    return /^(?:\/|\.\.?\/)/.test(decoded) ? decoded : "./" + decoded;
  } catch {
    return;
  }
}

// Read only the signals used for topic selection. Link resolution belongs to the vault reader.
export function noteSignals(text: string, idProperty = "contextbase_id"): NoteSignals {
  const { data, lines, bodyStart } = parseNote(text);
  const tags = new Set<string>();
  const links = new Set<string>();
  const properties: Record<string, string[]> = Object.create(null);
  for (const [key, value] of Object.entries(data)) properties[key] = Array.isArray(value) ? value : [value];
  for (const tag of properties.tags ?? []) addTag(tags, tag);

  const body = lines.slice(bodyStart).join("\n");
  const tokens = /^(?: {0,3})(?<fence>`{3,}|~{3,})[^\n]*|^(?: {4}|\t)[^\n]*|<!--[\s\S]*?(?:-->|(?![\s\S]))|%%[\s\S]*?(?:%%|(?![\s\S]))|(?<!`)(?<ticks>`+)(?!`)[\s\S]*?(?<!`)\k<ticks>(?!`)|\\[^\n]|(?<embed>!)?\[\[(?<wiki>[^\]\n]+)\]\]|(?<image>!)?\[[^\]\n]*\]\(\s*(?:<(?<angle>[^>\n]+)>|(?<plain>[^\s()]+(?:\([^()\n]*\)[^\s()]*)*))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?\s*\)|(?:[a-z][a-z\d+.-]*:\/\/|www\.)[^\s<>]+|(?<![^\s([{"'“‘])#(?<tag>[\p{L}\p{M}\p{N}_/-]+)/gimu;
  for (let match = tokens.exec(body); match; match = tokens.exec(body)) {
    const { fence, embed, wiki, image, angle, plain, tag } = match.groups!;
    if (fence) {
      const close = new RegExp("^ {0,3}" + fence[0] + "{" + fence.length + ",}[ \\t]*$", "gm");
      close.lastIndex = tokens.lastIndex;
      const end = close.exec(body);
      tokens.lastIndex = end ? close.lastIndex : body.length;
    } else if (wiki && !embed) {
      const path = linkTarget(wiki);
      const name = path.split("/").at(-1)!;
      if (name && !SCHEME.test(path) && (!/\.[^.]+$/.test(name) || /\.md$/i.test(name))) links.add(path);
    } else if ((angle ?? plain) && !image) {
      const path = markdownTarget((angle ?? plain)!);
      if (path) links.add(path);
    } else if (tag) {
      const start = body.lastIndexOf("\n", match.index - 1) + 1;
      if (!/^ {0,3}#{1,6}(?:\s|$)/.test(body.slice(start, match.index))) addTag(tags, tag);
    }
  }

  const ids = properties[idProperty] ?? [];
  const declarations = lines.slice(1, bodyStart - 1).filter(line =>
    line.includes(":") && line.split(":", 1)[0]!.trim() === idProperty);
  const id = declarations.length === 1 && ids.length === 1 ? ids[0]!.trim() : "";
  return { tags: [...tags], properties, links: [...links], ...(id ? { id } : {}) };
}
