/**
 * What the agent writes is data. This module reads a small part of Markdown, and the panel builds its
 * elements from the result with text only. There is no HTML, no image and no command link.
 */

const WEB = /^https?:\/\/[^\s<>"']+$/i;
const FENCE = /^((?:[ \t]|>|[-*+][ \t]|\d{1,9}[.)][ \t])*)(`{3,}|~{3,})[ \t]*([^`]*)$/;
const PUNCTUATION = /[!-/:-@[-`{-~]/;

interface Fence {
  /** The text before the fence, such as "- " or "> ". */
  prefix: string;
  lines: string[];
}

type Chunk = { fence: Fence } | { text: string };

function split(markdown: string): Chunk[] {
  const chunks: Chunk[] = [];
  let open: (Fence & { mark: string }) | undefined;
  for (const raw of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    if (open) {
      const inner = dropPrefix(raw, open.prefix);
      const end = inner.trim();
      if (end.length >= open.mark.length && end === open.mark[0]!.repeat(end.length)) open = undefined;
      else open.lines.push(inner);
      continue;
    }
    const line = raw.replace(/\t/g, "    ");
    const match = FENCE.exec(line);
    if (match) {
      open = { prefix: match[1]!, mark: match[2]!, lines: [] };
      chunks.push({ fence: open });
    } else chunks.push({ text: raw });
  }
  return chunks;
}

/** What each line of a block starts with, after its first line: list marks become blanks. */
function continuation(prefix: string): string {
  return prefix.replace(/[^>]/g, " ");
}

function dropPrefix(line: string, prefix: string): string {
  let rest = line;
  for (const mark of continuation(prefix)) {
    if (rest.startsWith(mark)) rest = rest.slice(1);
    else break;
  }
  return rest;
}

/** The text of a code span, if the same line closes it with a run of the same length. */
function closeCode(rest: string, run: string): string | undefined {
  for (const match of rest.slice(run.length).matchAll(/`+/g)) {
    if (match[0].length === run.length) return rest.slice(run.length, run.length + match.index);
  }
  return undefined;
}

export type Inline =
  | { t: "text" | "code"; text: string }
  | { t: "strong" | "em"; children: Inline[] }
  | { t: "link"; href: string; children: Inline[] };

export type Block =
  | { t: "p" | "h" | "quote"; children: Inline[] }
  | { t: "code"; text: string }
  | { t: "list"; ordered: boolean; start: number; items: Inline[][] };

export function parseBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = (): void => {
    if (paragraph.length > 0) blocks.push({ t: "p", children: parseInline(paragraph.join(" ")) });
    paragraph = [];
  };
  for (const chunk of split(markdown)) {
    if ("fence" in chunk) {
      flush();
      blocks.push({ t: "code", text: chunk.fence.lines.join("\n") });
      continue;
    }
    const line = chunk.text;
    const heading = /^ {0,3}#{1,6}\s+(.*?)\s*#*$/.exec(line);
    const item = /^\s*(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/.exec(line);
    const quote = /^\s*>\s?(.*)$/.exec(line);
    const last = blocks[blocks.length - 1];
    if (line.trim() === "") flush();
    else if (heading) {
      flush();
      blocks.push({ t: "h", children: parseInline(heading[1]!) });
    } else if (item) {
      flush();
      const ordered = item[2] !== undefined;
      const children = parseInline(item[3]!);
      const previous = blocks[blocks.length - 1];
      if (previous?.t === "list" && previous.ordered === ordered) previous.items.push(children);
      else blocks.push({ t: "list", ordered, start: ordered ? Number(item[2]) : 1, items: [children] });
    } else if (quote) {
      flush();
      blocks.push({ t: "quote", children: parseInline(quote[1]!) });
    } else if (/^\s+\S/.test(line) && paragraph.length === 0 && last?.t === "list") {
      last.items[last.items.length - 1]!.push({ t: "text", text: " " }, ...parseInline(line.trim()));
    } else paragraph.push(line.trim());
  }
  flush();
  return blocks;
}

export function parseInline(text: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let plain = "";
  const push = (node: Inline): void => {
    if (plain) out.push({ t: "text", text: plain });
    plain = "";
    out.push(node);
  };
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    const char = text[i]!;
    if (char === "\\" && PUNCTUATION.test(text[i + 1] ?? "")) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    if (char === "`") {
      const run = /^`+/.exec(rest)![0];
      const code = closeCode(rest, run);
      if (code !== undefined) push({ t: "code", text: code.trim() });
      else plain += run;
      i += run.length + (code === undefined ? 0 : code.length + run.length);
      continue;
    }
    if (depth < 4) {
      const strong = /^(\*\*|__)(?=\S)(.+?\S|\S)\1/.exec(rest);
      const em = strong ? null : /^(\*)(?=[^\s*])([^*]*[^\s*])\1/.exec(rest) ?? (/\w$/.test(plain) ? null : /^(_)(?=[^\s_])([^_]*[^\s_])\1(?!\w)/.exec(rest));
      const styled = strong ?? em;
      if (styled) {
        push({ t: strong ? "strong" : "em", children: parseInline(styled[2]!, depth + 1) });
        i += styled[0].length;
        continue;
      }
      const link = /^\[([^\][]+)\]\(([^()\s]+)\)/.exec(rest);
      if (link && WEB.test(link[2]!)) {
        push({ t: "link", href: link[2]!, children: parseInline(link[1]!, depth + 1) });
        i += link[0].length;
        continue;
      }
    }
    plain += char;
    i++;
  }
  if (plain) out.push({ t: "text", text: plain });
  return out;
}
