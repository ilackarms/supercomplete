/** Finds where the code of a place goes in a file, and follows that part of the file while the text changes. */
import { findLine } from "./anchor";
import type { Place } from "./plan";
import { indentCode, makeTarget, fit, type Around, type IndentStyle, type Target } from "./suggestion";
import { commentLine } from "./tokens";

export interface Spot {
  /** The part of the file that belongs to the place. Offsets in the text of the file. */
  from: number;
  to: number;
  /** The lines that the code replaces. They count only while the part starts with them. */
  old: string;
  /** The code starts on a new line after `from`. */
  needsBreak: boolean;
  /** The place is the end of the file, and the file ends with a line break. */
  endsFile: boolean;
  /** Empty lines that the agent wants after the code. */
  emptyAfter: number;
}

export interface Code {
  target: Target;
  /** The same without the TODO comment. A student can leave that out. */
  short: Target | undefined;
}

export interface Found {
  spot: Spot;
  code: Code;
}

export interface FileStyle extends IndentStyle {
  language: string;
}

/** Without a result, the line of `at` is not in the file, or the place has no code. */
export function findSpot(text: string, place: Place, style: FileStyle): Found | undefined {
  if (!place.code.trim() && !place.todo) return undefined;
  const lines = text.split(/\r?\n/);
  const starts = lineStarts(text);
  const endOf = (line: number): number => starts[line]! + lines[line]!.length;
  const spot = (from: number, to: number, more: Partial<Spot> = {}): Spot => ({ from, to, old: "", needsBreak: false, endsFile: false, emptyAfter: place.at ? emptyLinesAfter(place.code) : 0, ...more });
  const { at, where } = place;

  if (!at) {
    const code = makeCode(place, "", style);
    const written = linesAbove(lines, lines.length, code);
    const last = lines.length - 1;
    const isOnNewLine = lines[last]!.trim() === "";
    const endsFile = isOnNewLine;
    if (written !== undefined) return { spot: spot(starts[written]!, text.length, { endsFile }), code };
    return { spot: spot(text.length, text.length, { needsBreak: !isOnNewLine, endsFile }), code };
  }

  const line = findLine(lines, at.text, at.line - 1);
  if (where === "replace") {
    if (line === undefined) return findWritten();
    const last = Math.min(line + place.lines, lines.length) - 1;
    const old = lines.slice(line, last + 1);
    const code = makeCode(place, spaceOf(old.find((l) => l.trim()) ?? ""), style);
    const same = sameLines(old, code.target.text.split("\n"));
    const from = line + same.above;
    const to = last - same.below;
    const changed = same.above + same.below > 0 ? { target: remake(code.target, same), short: undefined } : code;
    if (from > to) return { spot: from === 0 ? spot(0, 0) : spot(endOf(from - 1), endOf(from - 1), { needsBreak: true }), code: changed };
    return { spot: spot(starts[from]!, endOf(to), { old: text.slice(starts[from], endOf(to)) }), code: changed };
  }
  if (line === undefined) return undefined;
  const code = makeCode(place, spaceAround(lines[line]!, where, style), style);
  if (where === "before") {
    const written = linesAbove(lines, line, code);
    if (written !== undefined) return { spot: spot(starts[written]!, endOf(line - 1)), code };
    return { spot: line === 0 ? spot(0, 0) : spot(endOf(line - 1), endOf(line - 1), { needsBreak: true }), code };
  }
  const written = linesBelow(lines, line + 1, code);
  if (written !== undefined) return { spot: spot(starts[line + 1]!, endOf(written)), code };
  return { spot: spot(endOf(line), endOf(line), { needsBreak: true }), code };

  /** The old lines are gone. The student can have written the new ones already. */
  function findWritten(): Found | undefined {
    const near = at!.line - 1;
    for (let distance = 0; distance <= 40; distance++) {
      for (const i of new Set([near - distance, near + distance])) {
        if (!lines[i]?.trim()) continue;
        const code = makeCode(place, spaceOf(lines[i]!), style);
        const last = linesBelow(lines, i, code);
        if (last !== undefined) return { spot: spot(starts[i]!, endOf(last)), code };
      }
    }
    return undefined;
  }
}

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
    const { ok, token, left, end } = fit(t, text);
    return ok && (!isAll || end >= text.trimEnd().length) && !left && token > 0 && (token === t.tokens.length || t.tokens[token]!.first);
  });
}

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

/** What the student wrote at the spot. The old lines do not count while they are there without a change. */
export function writtenAt(text: string, spot: Spot): { from: number; hasOld: boolean } {
  const hasOld = spot.old !== "" && spot.to - spot.from >= spot.old.length && text.startsWith(spot.old, spot.from);
  return { from: hasOld ? spot.from + spot.old.length : spot.from, hasOld };
}

export function aroundOf(text: string, spot: Spot, hasOld: boolean): Around {
  const line = /^[^\r\n]*/.exec(text.slice(spot.to, spot.to + 1_000))![0];
  return { needsBreak: hasOld || spot.needsBreak, tail: "\n".repeat(spot.emptyAfter + (line.trim() || spot.endsFile ? 1 : 0)) };
}
