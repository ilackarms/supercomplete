/** Splits code into tokens, for all languages in the same simple way. It knows only words, operators, texts and comments. */

export type Kind = "word" | "op" | "string" | "comment";

export interface Token {
  text: string;
  start: number;
  end: number;
  kind: Kind;
  /** It is the first token on its line. */
  first: boolean;
}

const OPERATORS = [
  ">>>=", "...", "===", "!==", "**=", "<<=", ">>=", "&&=", "||=", "??=", ">>>",
  "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "**", "<<", ">>", "->", "::", ":=", "..",
];
export const WORD = /[\p{L}\p{N}_$]+/uy;
const HASH_COMMENTS = new Set(["python", "ruby", "shellscript", "yaml", "dockerfile", "makefile", "perl", "r", "toml", "elixir", "coffeescript", "powershell", "terraform", "dotenv", "ini", "properties"]);
const DASH_COMMENTS = new Set(["sql", "lua", "haskell", "ada"]);
const PAIRS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
export const CLOSERS = new Set(Object.values(PAIRS));
export const OPENERS = new Set(Object.keys(PAIRS));

/** How a comment to the end of the line starts. */
export function commentStart(language: string): string {
  return HASH_COMMENTS.has(language) ? "#" : DASH_COMMENTS.has(language) ? "--" : "//";
}

/** A comment line for a TODO or a draft. Some languages have no comment to the end of the line. */
export function commentLine(language: string, text: string): string {
  if (["html", "xml", "markdown", "vue", "svelte"].includes(language)) return `<!-- ${text.replaceAll("-->", "-- >")} -->`;
  if (["css", "scss", "less", "c"].includes(language)) return `/* ${text.replaceAll("*/", "* /")} */`;
  return `${commentStart(language)} ${text}`;
}

export function tokenize(code: string, language: string): Token[] {
  const tokens: Token[] = [];
  const line = commentStart(language);
  /** For each open `${`, how many braces are open in it. */
  const inTemplate: number[] = [];
  let i = 0;
  let first = true;
  const push = (end: number, kind: Kind): void => {
    tokens.push({ text: code.slice(i, end), start: i, end, kind, first });
    first = false;
    i = end;
  };
  /** The part of a template from here to its end, or to the next `${`. */
  const template = (from: number): void => {
    let end = from;
    while (end < code.length) {
      if (code[end] === "\\") end += 2;
      else if (code[end] === "`") return push(end + 1, "string");
      else if (code.startsWith("${", end)) {
        inTemplate.push(0);
        return push(end + 2, "string");
      } else end++;
    }
    push(code.length, "string");
  };
  while (i < code.length) {
    const c = code[i]!;
    if (/\s/.test(c)) {
      if (c === "\n") first = true;
      i++;
      continue;
    }
    if (code.startsWith(line, i)) {
      const end = code.indexOf("\n", i);
      push(end < 0 ? code.length : end, "comment");
      continue;
    }
    if (code.startsWith("/*", i) || code.startsWith("<!--", i)) {
      const close = c === "/" ? "*/" : "-->";
      const end = code.indexOf(close, i + 2);
      push(end < 0 ? code.length : end + close.length, "comment");
      continue;
    }
    if (code.startsWith('"""', i) || code.startsWith("'''", i)) {
      const end = code.indexOf(code.slice(i, i + 3), i + 3);
      push(end < 0 ? code.length : end + 3, "string");
      continue;
    }
    if (c === "`") {
      template(i + 1);
      continue;
    }
    if (c === '"' || c === "'") {
      // Without an end on the same line, it is no text, for example in a regular expression.
      const near = code.slice(i, i + 5_000);
      // In Rust, 'a is a lifetime and 'a' is a character.
      const text = c === "'" && language === "rust" ? /^'(?:\\[^'\n]+|[^\\'\n])'/.exec(near) : /^(["'])(?:\\.|(?!\1)[^\\\n])*\1/.exec(near);
      push(i + (text ? text[0].length : 1), text ? "string" : "op");
      continue;
    }
    WORD.lastIndex = i;
    const word = WORD.exec(code);
    if (word) {
      push(i + word[0].length, "word");
      continue;
    }
    if (inTemplate.length > 0) {
      const last = inTemplate.length - 1;
      if (c === "{") inTemplate[last]!++;
      if (c === "}" && inTemplate[last]!-- === 0) {
        inTemplate.pop();
        template(i + 1);
        continue;
      }
    }
    push(i + (OPERATORS.find((o) => code.startsWith(o, i))?.length ?? 1), "op");
  }
  return tokens;
}

/** For each bracket, the index of its partner. A bracket without a partner is not there. */
export function pairs(tokens: readonly Token[]): Map<number, number> {
  const found = new Map<number, number>();
  const open: number[] = [];
  tokens.forEach(({ text, kind }, i) => {
    if (kind !== "op") return;
    if (OPENERS.has(text)) open.push(i);
    else if (CLOSERS.has(text) && open.length > 0 && PAIRS[tokens[open[open.length - 1]!]!.text] === text) {
      const start = open.pop()!;
      found.set(start, i);
      found.set(i, start);
    }
  });
  return found;
}
