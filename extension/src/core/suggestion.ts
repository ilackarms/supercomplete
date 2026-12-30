/**
 * Compares what the student wrote at a place with the code that the agent sent, and finds what is left.
 * Spaces do not count. A new name counts as the same code when `names.ts` is certain about it.
 */
import { findNames, isName, type Name } from "./names";
import { CLOSERS, OPENERS, WORD, commentStart, pairs, tokenize, type Token } from "./tokens";

/** The code of the agent, with the indentation of the file. */
export interface Target {
  text: string;
  tokens: Token[];
  names: Map<string, Name>;
  partner: Map<number, number>;
  /** For each token, the first token after its block. */
  blockEnds: number[];
  language: string;
}

/** Languages where the indentation is part of the meaning. */
const INDENTED = new Set(["python", "yaml", "coffeescript", "haskell", "makefile"]);

/** `alone` is the number of tokens at the start that are a block, for example a TODO comment. */
export function makeTarget(text: string, language: string, alone = 0): Target {
  const tokens = tokenize(text, language);
  return { text, tokens, names: findNames(tokens, language), partner: pairs(tokens), blockEnds: findBlocks(text, tokens, alone), language };
}

/** A block ends at an empty line, or on the line where its brackets close. */
function findBlocks(text: string, tokens: readonly Token[], alone: number): number[] {
  const ends: number[] = [];
  let depth = 0;
  let wasOpen = false;
  const close = (end: number): void => {
    while (ends.length < end) ends.push(end);
    wasOpen = false;
  };
  tokens.forEach((token, i) => {
    if (i > 0 && token.first) {
      const isEmptyLine = /\n[^\S\n]*\n/.test(text.slice(tokens[i - 1]!.end, token.start));
      if (isEmptyLine || i === alone || (wasOpen && depth <= 0)) close(i);
      else if (depth > 0) wasOpen = true;
    }
    if (token.kind === "op") depth += OPENERS.has(token.text) ? 1 : CLOSERS.has(token.text) ? -1 : 0;
  });
  close(tokens.length);
  return ends;
}

export interface Fit {
  ok: boolean;
  /** The first token that is not there. When `ok` is false, the token that does not fit. */
  token: number;
  /** The rest of the token before that, when it is there only in part. */
  left: string;
  /** Where the text of the student was read to. */
  end: number;
  /** The names that the student changed. */
  names: Map<string, string>;
  /** The last word can become another name, but the student still writes it. */
  unfinished?: boolean;
}

const wordAt = (text: string, i: number): string => {
  WORD.lastIndex = i;
  return WORD.exec(text)?.[0] ?? "";
};
const skipSpace = (text: string, i: number): number => {
  while (i < text.length && /\s/.test(text[i]!)) i++;
  return i;
};

/** The pieces of a token as the student writes it, with the new names. */
function piecesOf(target: Target, i: number, names: ReadonlyMap<string, string>): string[] {
  const { text, kind } = target.tokens[i]!;
  const other = kind === "word" ? names.get(text) : undefined;
  const use = other === undefined ? undefined : target.names.get(text)?.uses.get(i);
  return use === "plain" ? [other!] : use === "short" ? [text, ":", other!] : [text];
}

/** Reads the text as the start of the target. With `from`, it starts at another token. */
export function fit(target: Target, typed: string, from = 0, known: ReadonlyMap<string, string> = new Map()): Fit {
  const { tokens } = target;
  const names = new Map(known);
  const indents = new Map<number, number>();
  let i = 0;
  let token = from;
  const result = (ok: boolean, left = "", unfinished = false): Fit => ({ ok, token, left, end: i, names, ...(unfinished && { unfinished }) });
  for (; token < tokens.length; token++) {
    const start = i;
    i = skipSpace(typed, i);
    if (i === typed.length) return result(true);
    const { kind, text, first } = tokens[token]!;
    if (first && INDENTED.has(target.language) && typed.slice(start, i).includes("\n") && !fitsIndent(indents, indentAt(target.text, tokens[token]!.start), indentAt(typed, i))) {
      return result(false);
    }
    if (kind === "string" || kind === "comment") {
      const read = kind === "string" ? readExactly(typed, i, text) : readLoosely(typed, i, text, commentStart(target.language));
      if (!read) return result(false);
      i = read.end;
      if (read.left) {
        token++;
        return result(true, read.left);
      }
      continue;
    }
    const pieces = piecesOf(target, token, names);
    for (let p = 0; p < pieces.length; p++) {
      const piece = pieces[p]!;
      const rest = pieces.slice(p + 1).map((r) => (r === ":" ? r : ` ${r}`)).join("");
      i = skipSpace(typed, i);
      if (i === typed.length) {
        token++;
        return result(true, ` ${piece}${rest}`.replace(/^ :/, ":"));
      }
      const word = wordAt(typed, i);
      const isLast = i + (word.length || 1) >= typed.length;
      if (word === piece || (!word && typed.startsWith(piece, i))) {
        i += piece.length;
      } else if (typed.length - i < piece.length && piece.startsWith(typed.slice(i))) {
        const left = piece.slice(typed.length - i) + rest;
        i = typed.length;
        token++;
        return result(true, left);
      } else if (word && kind === "word" && target.names.get(text)?.declared === token && !names.has(text)) {
        if (isLast) return result(false, "", true);
        const isTaken = tokens.some((t) => t.kind === "word" && t.text === word) || [...names.values()].includes(word);
        if (!isName(word) || isTaken) return result(false);
        names.set(text, word);
        i += word.length;
      } else return result(false);
    }
  }
  return result(true);
}

function readExactly(typed: string, i: number, text: string): { end: number; left: string } | undefined {
  const there = typed.slice(i, i + text.length);
  if (!text.startsWith(there)) return undefined;
  return { end: i + there.length, left: text.slice(there.length) };
}

/** Comments: one space is as good as many, also at the start of a line and after the sign of the comment. */
function readLoosely(typed: string, start: number, text: string, sign: string): { end: number; left: string } | undefined {
  let i = start;
  let k = 0;
  while (k < text.length) {
    if (i === typed.length) return { end: i, left: text.slice(k) };
    const isTypedSpace = /\s/.test(typed[i]!);
    const isSpace = /\s/.test(text[k]!);
    if (isTypedSpace || isSpace) {
      const isAfterSign = k <= sign.length && text.startsWith(sign);
      if (isTypedSpace !== isSpace && !isAfterSign) {
        // Spaces at the end of the typed text are no difference yet.
        return undefined;
      }
      const next = skipSpace(typed, i);
      const nextInText = skipSpace(text, k);
      if (next === typed.length) return { end: i, left: isTypedSpace ? text.slice(nextInText) : text.slice(k) };
      i = next;
      k = nextInText;
    } else if (typed[i] !== text[k]) return undefined;
    else {
      i++;
      k++;
    }
  }
  return { end: i, left: "" };
}

function indentAt(text: string, i: number): number {
  const line = text.slice(text.lastIndexOf("\n", i - 1) + 1, i);
  return [...(/^\s*/.exec(line)?.[0] ?? "")].reduce((sum, c) => sum + (c === "\t" ? 4 : 1), 0);
}

/** True when deeper lines are deeper in both texts. */
function fitsIndent(known: Map<number, number>, wanted: number, typed: number): boolean {
  for (const [w, t] of known) if (Math.sign(wanted - w) !== Math.sign(typed - t)) return false;
  known.set(wanted, typed);
  return true;
}

// ---- What is left ----

/** VS Code does not show a grey text with more than 5000 characters. */
const MAX_GREY = 4_000;

/** What is around the place in the file. */
export interface Around {
  /** The place starts after other text on its line, or after an empty line that must stay. */
  needsBreak: boolean;
  /** What must come after the last token, for example a line break before the next line of the file. */
  tail: string;
}

export interface Suggestion {
  insert: string;
  /** How many characters after the cursor the suggestion replaces. The editor added them, for example ")". */
  replaces: number;
  /** After the student accepts, the cursor goes this far, behind brackets that are there already. */
  skips: number;
}

/** Text after the cursor that belongs to the place: `split` is where it starts in the target. */
interface Rest {
  token: number;
  /** How much of it follows without a gap. */
  length: number;
}

/**
 * The text at the cursor that continues the code of the student: to the end of the block, or of the line.
 * `before` and `after` are what is at the place already.
 */
export function suggest(target: Target, before: string, after: string, around: Around, mode: "block" | "line"): Suggestion | undefined {
  const { tokens, blockEnds, text } = target;
  const at = fit(target, before);
  if (!at.ok || (at.token === tokens.length && !at.left)) return undefined;
  const current = at.left ? at.token - 1 : at.token;
  let end = blockEnds[current]!;
  if (mode === "line") {
    const next = tokens.findIndex((t, i) => i > current && t.first);
    if (next >= 0) end = Math.min(end, next);
  }
  // A longer suggestion stops at the end of a line.
  while (tokens[end - 1]!.end - tokens[current]!.start > MAX_GREY) {
    let last = end - 1;
    while (last > current && !tokens[last]!.first) last--;
    if (last === current) break;
    end = last;
  }
  const isStart = at.left !== "";
  const write = (to: number): string => {
    let out = isStart ? at.left : lead(target, at.token, before, around.needsBreak);
    for (let i = at.token; i < to; i++) {
      if (i > at.token || isStart) out += text.slice(tokens[i - 1]?.end ?? 0, tokens[i]!.start);
      out += join(piecesOf(target, i, at.names));
    }
    return out;
  };
  /** Behind the block, the cursor goes where the next one starts. */
  const gap = (to: number): string => (to === tokens.length ? around.tail : text.slice(tokens[to - 1]!.end, tokens[to]!.start));

  const line = /^[^\n]*/.exec(after)![0];
  const below = after.slice(line.length);
  if (!after.trim()) return { insert: write(end) + gap(end), replaces: 0, skips: 0 };
  const rest = below.trim() ? findRest(target, at, below) : undefined;
  if (rest && rest.token <= current) return undefined;
  if (below.trim() && !rest) {
    const all = findRest(target, at, after);
    return all && all.token > current ? clipped(all) : undefined;
  }
  if (isClosers(line)) {
    const to = rest ? Math.min(end, rest.token) : end;
    const insert = write(to);
    if (isWithin(line.trim(), insert)) {
      const isUpToRest = rest !== undefined && to === rest.token;
      return { insert: insert + (isUpToRest || rest ? "" : gap(to)), replaces: line.trimEnd().length, skips: isUpToRest ? rest.length : 0 };
    }
  }
  const all = findRest(target, at, after);
  return all && all.token > current ? clipped(all) : undefined;

  function clipped(rest: Rest): Suggestion | undefined {
    const to = Math.min(end, rest.token);
    const insert = write(to);
    return insert.trim() ? { insert: insert + (to < rest.token ? gap(to) : ""), replaces: 0, skips: to === rest.token ? rest.length : 0 } : undefined;
  }
}

const join = (pieces: readonly string[]): string => (pieces.length === 3 ? `${pieces[0]}: ${pieces[2]}` : pieces[0]!);
const isClosers = (text: string): boolean => /^[)\]}"'`;,\s]*$/.test(text);

/** True when the characters are in the text in this order. */
function isWithin(characters: string, text: string): boolean {
  let i = 0;
  for (const c of characters) {
    if (/\s/.test(c)) continue;
    i = text.indexOf(c, i) + 1;
    if (i === 0) return false;
  }
  return true;
}

/** Finds the text after the cursor in the rest of the target. Undefined when it is not there, or not certain. */
function findRest(target: Target, { token: from, names }: Fit, after: string): Rest | undefined {
  const { tokens, partner } = target;
  const typed = after.trimStart();
  const space = after.length - typed.length;
  if (/^[)\]}]/.test(typed) && isClosers(typed)) {
    // The brackets that are open at the cursor, from the inside to the outside.
    const open: number[] = [];
    for (let i = 0; i < from; i++) if ((partner.get(i) ?? -1) >= from) open.unshift(partner.get(i)!);
    // Code that goes on from the student can close what the student opened.
    tokens.forEach(({ text }, i) => {
      if (i >= from && CLOSERS.has(text) && tokens[i]!.kind === "op" && !partner.has(i)) open.push(i);
    });
    const closers = typed.replace(/[^)\]}]/g, "");
    if (closers.length > open.length || [...closers].some((c, i) => tokens[open[i]!]!.text !== c)) return undefined;
    const first = open[0]!;
    let length = 0;
    for (let i = first, at = 0; i < tokens.length; i++) {
      at = skipSpace(typed, at);
      if (!typed.startsWith(tokens[i]!.text, at) || at === typed.length) break;
      at += tokens[i]!.text.length;
      length = at;
    }
    return { token: first, length: space + length };
  }
  const found: number[] = [];
  for (let i = from; i < tokens.length && found.length < 2; i++) {
    const next = fit(target, typed, i, names);
    if (next.ok && next.token > i && !next.left) found.push(i);
  }
  return found.length === 1 ? { token: found[0]!, length: space + typed.trimEnd().length } : undefined;
}

/** The space before the next token, without the space that the student wrote already. */
function lead({ text, tokens }: Target, token: number, before: string, needsBreak: boolean): string {
  const written = /\s*$/.exec(before)![0];
  const isEmpty = written.length === before.length;
  const gap = (token === 0 && needsBreak ? "\n" : "") + text.slice(tokens[token - 1]?.end ?? 0, tokens[token]!.start);
  if (written.includes("\n")) {
    const indent = gap.slice(gap.lastIndexOf("\n") + 1);
    const there = written.slice(written.lastIndexOf("\n") + 1);
    return (gap.includes("\n") || isEmpty) && indent.startsWith(there) ? indent.slice(there.length) : "";
  }
  if (gap.includes("\n")) return gap;
  return gap.startsWith(written) ? gap.slice(written.length) : "";
}

// ---- What the student did ----

export interface Progress {
  /** "unfinished": the student writes a word that can still fit. */
  state: "empty" | "fits" | "complete" | "different" | "unfinished";
  names: Map<string, string>;
  /** What the student did not write, or what did not fit. */
  left: string;
}

/** `cursor` is in `written`, when the student is there. */
export function progress(target: Target, written: string, cursor?: number): Progress {
  const whole = fit(target, written);
  const of = (state: Progress["state"], at: Fit): Progress => ({ state, names: at.names, left: at.left + restOf(target, at) });
  if (whole.ok) return of(!written.trim() ? "empty" : whole.token === target.tokens.length && !whole.left ? "complete" : "fits", whole);
  if (cursor === undefined) return of(whole.unfinished ? "unfinished" : "different", whole);
  const at = fit(target, written.slice(0, cursor));
  if (at.unfinished) return of("unfinished", at);
  const after = written.slice(cursor);
  if (at.ok && (findRest(target, at, after) || suggest(target, written.slice(0, cursor), after, { needsBreak: false, tail: "" }, "block"))) return of("fits", at);
  return of("different", at.ok ? whole : at);
}

function restOf(target: Target, { token, left, names }: Fit): string {
  let out = "";
  for (let i = token; i < target.tokens.length; i++) {
    if (i > token || left) out += target.text.slice(target.tokens[i - 1]!.end, target.tokens[i]!.start);
    out += join(piecesOf(target, i, names));
  }
  return out;
}

// ---- The indentation ----

export interface IndentStyle {
  tabs: boolean;
  size: number;
}

const columns = (space: string, size: number): number => [...space].reduce((sum, c) => (c === "\t" ? sum + size - (sum % size) : sum + 1), 0);
const spaceOf = (line: string): string => /^[^\S\n]*/.exec(line)![0];

/**
 * Gives the code the indentation of the file. `base` is the indentation of the lines around the place.
 * An agent sends code with that indentation, without it, or without it on the first line only.
 */
export function indentCode(code: string, base: string, style: IndentStyle, language: string): string {
  const lines = code.replace(/\r\n?/g, "\n").trimEnd().split("\n");
  const full = lines.findIndex((l) => l.trim());
  if (full < 0) return "";
  const inText = linesInText(lines.join("\n"), language);
  const isCode = (line: string, i: number): boolean => line.trim() !== "" && !inText.has(i);
  const wide = columns(base, style.size);
  const inFile = lines.map((l) => columns(spaceOf(l), style.size));
  const others = inFile.filter((_, i) => i !== full && isCode(lines[i]!, i));
  const isFirstCut = inFile[full] === 0 && wide > 0 && others.length > 0 && Math.min(...others) === wide && !isContinued(lines, full, inFile, wide);
  const unit = unitOf(lines.filter((l, i) => isCode(l, i) && !(isFirstCut && i === full))) ?? style.size;
  // The depth of each line in columns of the file.
  const depths = lines.map((line) => {
    const depth = columns(spaceOf(line), unit);
    return unit === style.size ? depth : Math.floor(depth / unit) * style.size + (depth % unit);
  });
  // Spaces in a file with tabs, or the other way round, say nothing about the depth in the file.
  const isAsInFile = depths[full]! > 0 && spaceOf(lines[full]!).includes("\t") === style.tabs;
  const shift = isAsInFile ? 0 : wide - depths[full]!;
  return lines
    .map((line, i) => {
      if (inText.has(i)) return line;
      if (!line.trim()) return "";
      const depth = Math.max(0, depths[i]! + (isFirstCut && i !== full ? 0 : shift));
      const space = style.tabs ? "\t".repeat(Math.floor(depth / style.size)) + " ".repeat(depth % style.size) : " ".repeat(depth);
      return space + line.trimStart();
    })
    .join("\n");
}

/** The step that the code uses, or undefined when no line shows it. */
export function indentOf(code: string): IndentStyle | undefined {
  const lines = code.split("\n").filter((l) => l.trim());
  const size = unitOf(lines);
  return size === undefined ? undefined : { tabs: lines.some((l) => l.startsWith("\t")), size };
}

/** The first line opens something, and nothing at the depth of the base closes it. */
function isContinued(lines: readonly string[], full: number, depths: readonly number[], base: number): boolean {
  if (!/[([{,=+&|?:]$/.test(lines[full]!.trimEnd())) return false;
  return !lines.some((l, i) => i > full && depths[i] === base && /^[)\]}]/.test(l.trimStart()));
}

/** The columns of one step in this code, or undefined when the code does not show it. A tab counts as 4 columns. */
function unitOf(lines: readonly string[]): number | undefined {
  if (lines.some((l) => l.startsWith("\t"))) return 4;
  const depths = [...new Set(lines.map((l) => spaceOf(l).length))].sort((a, b) => a - b);
  const steps = depths.slice(1).map((d, i) => d - depths[i]!);
  const unit = Math.min(...steps);
  return unit > 1 && unit <= 8 && depths.every((d) => (d - depths[0]!) % unit === 0) ? unit : undefined;
}

/** The lines that start inside a text of several lines. Their spaces are part of the text. */
function linesInText(code: string, language: string): Set<number> {
  const found = new Set<number>();
  for (const { kind, text, start } of tokenize(code, language)) {
    if (kind !== "string" || /^("""|''')/.test(text)) continue;
    const line = code.slice(0, start).split("\n").length - 1;
    for (let i = 1; i < text.split("\n").length; i++) found.add(line + i);
  }
  return found;
}
