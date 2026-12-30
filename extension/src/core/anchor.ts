/** Finds a place in the text, and follows marked lines while the text changes. Lines count from 0. */

/**
 * The line whose trimmed text is `text`. The match nearest to `near` wins. Without such a line, a line
 * that contains the text is good enough. Undefined means that the text is gone.
 */
export function findLine(lines: readonly string[], text: string, near: number): number | undefined {
  const wanted = text.trim();
  for (const matches of [(line: string) => line.trim() === wanted, (line: string) => line.includes(wanted)]) {
    let best: number | undefined;
    lines.forEach((line, i) => {
      if (matches(line) && (best === undefined || Math.abs(i - near) < Math.abs(best - near))) best = i;
    });
    if (best !== undefined) return best;
  }
  return undefined;
}

export interface LineEdit {
  startLine: number;
  startCharacter: number;
  endLine: number;
  /** Line breaks in the new text. */
  newLines: number;
  /** The line had only blanks before `startCharacter`. */
  atLineStart: boolean;
}

/** Where a line is after one edit. An edit that swallows the line keeps the place where the edit starts. */
export function shiftLine(line: number, edit: LineEdit): number {
  if (edit.startLine > line) return line;
  if (edit.startLine === line) {
    // Enter at the start of the line pushes the line down. Enter later in the line does not.
    return edit.endLine === line && edit.atLineStart ? line + edit.newLines : line;
  }
  if (edit.endLine <= line) return line + edit.newLines - (edit.endLine - edit.startLine);
  return edit.startLine;
}

export interface LineRange {
  from: number;
  to: number;
}

/** The marked lines after an edit, or undefined when the edit is in the marked lines. */
export function shiftMark(mark: LineRange, edit: LineEdit): LineRange | undefined {
  const above = edit.endLine < mark.from || (edit.startLine === mark.from && edit.endLine === mark.from && edit.atLineStart && edit.newLines > 0);
  const below = edit.startLine > mark.to;
  if (!above && !below) return undefined;
  return { from: shiftLine(mark.from, edit), to: shiftLine(mark.to, edit) };
}
