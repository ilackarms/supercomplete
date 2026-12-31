/** Finds where the code of a place goes in a file, and follows that part of the file while the text changes. */
import { createHash } from "node:crypto";
import { findLine } from "./anchor";
import { asObject } from "./json";
import type { Place } from "./plan";
import { indentCode, makeTarget, fit, progress, type Around, type IndentStyle, type Target } from "./suggestion";
import { commentLine } from "./tokens";

export interface Spot {
  /** The part of the file that belongs to the place. Offsets in the text of the file. */
  from: number;
  to: number;
  /** The lines that the code replaces. They count only while the part starts with them, as complete lines. */
  old: string;
  /** The code starts on a new line after `from`. */
  needsBreak: boolean;
  /** The place is the end of the file, and the file ends with a line break. */
  endsFile: boolean;
  /** Empty lines that the agent wants after the code. */
  emptyAfter: number;
  /** Lines of a "replace" that do not change, before and after the part. */
  above?: number;
  below?: number;
}

export interface Code {
  target: Target;
  /** The same without the TODO comment. A student can leave that out. */
  short: Target | undefined;
}

export interface Found {
  spot: Spot;
  /** Not there for a deletion. */
  code?: Code;
  /** The indentation of the code. */
  base?: string;
}

export interface FileStyle extends IndentStyle {
  language: string;
}

/** Without a result, the line of `at` is not in the file, or the place has no code. */
export function findSpot(text: string, place: Place, style: FileStyle): Found | undefined {
  if (!hasCode(place)) return undefined;
  const lines = text.split(/\r?\n/);
  const starts = lineStarts(text);
  const endOf = (line: number): number => starts[line]! + lines[line]!.length;
  const spot = (from: number, to: number, more: Partial<Spot> = {}): Spot => ({ from, to, old: "", needsBreak: false, endsFile: false, emptyAfter: place.at ? emptyLinesAfter(place.code) : 0, ...more });
  const { at, where } = place;

  if (!at) {
    const base = "";
    const code = makeCode(place, base, style);
    const written = linesAbove(lines, lines.length, code);
    const last = lines.length - 1;
    const isOnNewLine = lines[last]!.trim() === "";
    const endsFile = isOnNewLine;
    if (written !== undefined) return { spot: spot(starts[written]!, text.length, { endsFile }), code, base };
    return { spot: spot(text.length, text.length, { needsBreak: !isOnNewLine, endsFile }), code, base };
  }

  const line = findLine(lines, at.text, at.line - 1);
  if (where === "delete") {
    // A line that only contains the text is another version of it.
    if (line === undefined || lines[line]!.trim() !== at.text.trim()) return undefined;
    const to = endOf(Math.min(line + place.lines, lines.length) - 1);
    return { spot: spot(starts[line]!, to, { old: text.slice(starts[line], to) }) };
  }
  if (where === "replace") {
    if (line === undefined) return findWritten();
    const last = Math.min(line + place.lines, lines.length) - 1;
    const old = lines.slice(line, last + 1);
    const base = spaceOf(old.find((l) => l.trim()) ?? "");
    const code = makeCode(place, base, style);
    // The new lines can start with the first old one, so that line does not say that nothing is written yet.
    const all = linesBelow(lines, line, code);
    if (all !== undefined && all >= last && isComplete(lines.slice(line, all + 1), code)) return { spot: spot(starts[line]!, endOf(all)), code, base };
    const same = sameLines(old, code.target.text.split("\n"));
    const from = line + same.above;
    const to = last - same.below;
    const changed = same.above + same.below > 0 ? { target: remake(code.target, same), short: undefined } : code;
    if (from > to) return { spot: from === 0 ? spot(0, 0, same) : spot(endOf(from - 1), endOf(from - 1), { needsBreak: true, ...same }), code: changed, base };
    return { spot: spot(starts[from]!, endOf(to), { old: text.slice(starts[from], endOf(to)), ...same }), code: changed, base };
  }
  if (line === undefined) return undefined;
  const base = spaceAround(lines[line]!, where, style);
  const code = makeCode(place, base, style);
  if (where === "before") {
    const written = linesAbove(lines, line, code);
    if (written !== undefined) return { spot: spot(starts[written]!, endOf(line - 1)), code, base };
    return { spot: line === 0 ? spot(0, 0) : spot(endOf(line - 1), endOf(line - 1), { needsBreak: true }), code, base };
  }
  const written = linesBelow(lines, line + 1, code);
  if (written !== undefined) return { spot: spot(starts[line + 1]!, endOf(written)), code, base };
  return { spot: spot(endOf(line), endOf(line), { needsBreak: true }), code, base };

  /** The old lines are gone. The student can have written the new ones already. */
  function findWritten(): Found | undefined {
    const near = at!.line - 1;
    for (let distance = 0; distance <= 40; distance++) {
      for (const i of new Set([near - distance, near + distance])) {
        if (!lines[i]?.trim()) continue;
        const base = spaceOf(lines[i]!);
        const code = makeCode(place, base, style);
        const last = linesBelow(lines, i, code);
        if (last !== undefined) return { spot: spot(starts[i]!, endOf(last)), code, base };
      }
    }
    return undefined;
  }
}

/** The place shows something in the editor. */
export const hasCode = ({ code, todo, where }: Pick<Place, "code" | "todo" | "where">): boolean => code.trim() !== "" || todo !== "" || where === "delete";

export function makeCode({ todo, code }: Pick<Place, "todo" | "code">, base: string, style: FileStyle): Code {
  const { language } = style;
  const own = indentCode(code, base, style, language);
  if (!todo) return { target: makeTarget(own, language), short: undefined };
  const comment = base + todoLine(todo, language);
  return own ? { target: makeTarget(`${comment}\n${own}`, language, 1), short: makeTarget(own, language) } : { target: makeTarget(comment, language), short: undefined };
}

export const todoLine = (todo: string, language: string): string => commentLine(language, /^todo\b/i.test(todo) ? todo : `TODO: ${todo}`);

/** One line break at the end is usual and says nothing. */
export const emptyLinesAfter = (code: string): number => Math.max(0, /\s*$/.exec(code)![0].split("\n").length - 2);

const spaceOf = (line: string): string => /^\s*/.exec(line)![0];

/** The indentation for new lines beside this line. Code after "{" is one step deeper, and so is code before "}". */
export function spaceAround(line: string, where: "before" | "after", style: IndentStyle): string {
  const isInside = where === "after" ? /[([{:]\s*$/.test(line) && !/^\s*(case\b.*|default):\s*$/.test(line) : /^\s*[)\]}]/.test(line);
  return spaceOf(line) + (isInside ? (style.tabs ? "\t" : " ".repeat(style.size)) : "");
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}

/** True when these are complete lines from the start of the code. With `isAll`, nothing comes after the code. */
function isWritten(lines: readonly string[], { target, short }: Code, isAll = false): boolean {
  if (!lines[0]?.trim()) return false;
  const text = lines.join("\n");
  return [target, short].some((t) => {
    if (!t) return false;
    const { ok, token, left, end, names } = fit(t, text);
    // With other names, it can be similar code of the student that was there before.
    return ok && names.size === 0 && (!isAll || end >= text.trimEnd().length) && !left && token > 0 && (token === t.tokens.length || t.tokens[token]!.first);
  });
}

const isComplete = (lines: readonly string[], { target, short }: Code): boolean =>
  [target, short].some((t) => t && progress(t, lines.join("\n")).state === "complete");

/** The first of the lines above `end` that the student wrote already. */
function linesAbove(lines: readonly string[], end: number, code: Code): number | undefined {
  const most = code.target.text.split("\n").length + 10;
  for (let i = Math.max(0, end - most); i < end; i++) if (isWritten(lines.slice(i, end), code)) return i;
  return undefined;
}

/** The last of the lines from `start` that the student wrote already. */
function linesBelow(lines: readonly string[], start: number, code: Code): number | undefined {
  const most = code.target.text.split("\n").length + 10;
  for (let i = Math.min(lines.length, start + most); i > start; i--) if (lines[i - 1]!.trim() && isWritten(lines.slice(start, i), code, true)) return i - 1;
  return undefined;
}

/** How many lines at the start and at the end do not change. One new line stays, so that there is something to show. */
function sameLines(old: readonly string[], next: readonly string[]): { above: number; below: number } {
  const isSame = (a: string | undefined, b: string | undefined): boolean => a !== undefined && a.trim() === b?.trim();
  let above = 0;
  while (above < next.length - 1 && above < old.length && isSame(old[above], next[above])) above++;
  let below = 0;
  while (above + below < next.length - 1 && above + below < old.length && isSame(old[old.length - 1 - below], next[next.length - 1 - below])) below++;
  return { above, below };
}

/** The code of a place that the student started before a reload. */
export function codeOf({ todo, code }: Pick<Place, "todo" | "code">, { base, hasTodo, spot }: Pick<Kept, "base" | "hasTodo" | "spot">, style: FileStyle): Code {
  const { above = 0, below = 0 } = spot;
  const made = makeCode({ todo: hasTodo ? "" : todo, code }, base, style);
  return above + below > 0 ? { target: remake(made.target, { above, below }), short: undefined } : made;
}

function remake(target: Target, { above, below }: { above: number; below: number }): Target {
  const lines = target.text.split("\n");
  return makeTarget(lines.slice(above, lines.length - below).join("\n"), target.language);
}

export interface TextEdit {
  offset: number;
  removed: number;
  added: number;
}

/** The part of an edit that changes something. A formatter often writes the same text again around it. */
export function smallEdit(before: string, offset: number, removed: number, added: string): TextEdit {
  const old = before.slice(offset, offset + removed);
  const most = Math.min(old.length, added.length);
  let start = 0;
  while (start < most && old[start] === added[start]) start++;
  let end = 0;
  while (end < most - start && old[old.length - 1 - end] === added[added.length - 1 - end]) end++;
  return { offset: offset + start, removed: old.length - start - end, added: added.length - start - end };
}

/** The spot after an edit. Text that the student adds at its edges belongs to it. */
export function moveSpot(spot: Spot, { offset, removed, added }: TextEdit): Spot {
  const end = offset + removed;
  if (offset > spot.to) return spot;
  if (end < spot.from) return { ...spot, from: spot.from + added - removed, to: spot.to + added - removed };
  return { ...spot, from: Math.min(spot.from, offset), to: Math.max(spot.to, end) + added - removed };
}

/**
 * What the student wrote at the spot. The old lines do not count while they are there without a change. More text on the
 * last one is a change: the new code can start with the old text, and the student can type at its end.
 */
export function writtenAt(text: string, spot: Spot): { from: number; hasOld: boolean } {
  const end = spot.from + spot.old.length;
  const spaces = spot.old !== "" && end <= spot.to && text.startsWith(spot.old, spot.from) ? /^[^\S\r\n]*(?=\r?\n|$)/.exec(text.slice(end, spot.to)) : null;
  return spaces ? { from: end + spaces[0].length, hasOld: true } : { from: spot.from, hasOld: false };
}

export function aroundOf(text: string, spot: Spot, hasOld: boolean): Around {
  const line = /^[^\r\n]*/.exec(text.slice(spot.to, spot.to + 1_000))![0];
  return { needsBreak: hasOld || spot.needsBreak, tail: "\n".repeat(spot.emptyAfter + (line.trim() || spot.endsFile ? 1 : 0)) };
}

/** The lines that are not empty, without the spaces around them. */
const linesOf = (part: string): string[] => part.split("\n").map((l) => l.trim()).filter(Boolean);

/**
 * Where the student is at a place, for a reload. The text alone does not show which lines are theirs. It counts only for
 * exactly the same text.
 */
export interface Kept {
  hash: string;
  spot: Spot;
  /** For the rest of some code: all code of the place. */
  whole?: Spot;
  /** The indentation of the code, and if the TODO comment is there already. */
  base: string;
  hasTodo: boolean;
}

export const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");

export function parseKept(raw: unknown): Kept | undefined {
  const kept = asObject(raw);
  const isSpot = (value: unknown): boolean => {
    const spot = asObject(value);
    return spot !== undefined && typeof spot.old === "string" && [spot.from, spot.to, spot.emptyAfter].every(Number.isInteger);
  };
  if (!kept || typeof kept.hash !== "string" || typeof kept.base !== "string" || typeof kept.hasTodo !== "boolean" || !isSpot(kept.spot) || (kept.whole !== undefined && !isSpot(kept.whole))) return undefined;
  return kept as unknown as Kept;
}

/** How far a deletion is, and the lines that are still there. */
export interface Deletion {
  state: "nothing" | "part" | "all" | "other";
  from: number;
  to: number;
}

/** The student can delete the lines one after the other. A line that is new or different is another version. */
export function deletionAt(text: string, spot: Spot): Deletion {
  const rest = text.slice(spot.from, spot.to);
  const from = spot.from + /^(?:[^\S\n]*\n)*/.exec(rest)![0].length;
  const to = text.startsWith(spot.old, from) && from + spot.old.length <= spot.to ? from + spot.old.length : spot.from + rest.trimEnd().length;
  const left = linesOf(rest);
  if (left.length === 0) return { state: "all", from: spot.from, to: spot.from };
  const old = linesOf(spot.old);
  let i = 0;
  for (const line of old) if (line === left[i]) i++;
  return { state: i < left.length ? "other" : left.length === old.length ? "nothing" : "part", from, to };
}
