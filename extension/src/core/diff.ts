/** The difference between two versions of a text, in the form of `git diff`. */

const CONTEXT = 3;
/** Above this number of cells, the middle part counts as one change. */
const MAX_CELLS = 4_000_000;

type Line = { mark: " " | "-" | "+"; text: string };

export function diffLines(path: string, before: string, after: string): string {
  if (before === after) return "";
  const lines = compare(split(before), split(after));
  const out = [`--- a/${path}`, `+++ b/${path}`];
  let oldLine = 1;
  let newLine = 1;
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.mark === " ") {
      i++;
      oldLine++;
      newLine++;
      continue;
    }
    // One block goes on while the next change is near.
    const start = Math.max(0, i - CONTEXT);
    let end = i;
    for (let j = i; j < lines.length && j <= end + 2 * CONTEXT; j++) if (lines[j]!.mark !== " ") end = j;
    const block = lines.slice(start, Math.min(lines.length, end + CONTEXT + 1));
    const count = (mark: string): number => block.filter((l) => l.mark === " " || l.mark === mark).length;
    out.push(`@@ -${oldLine - (i - start)},${count("-")} +${newLine - (i - start)},${count("+")} @@`);
    out.push(...block.map((l) => l.mark + l.text));
    for (const line of lines.slice(i, start + block.length)) {
      if (line.mark !== "+") oldLine++;
      if (line.mark !== "-") newLine++;
    }
    i = start + block.length;
  }
  return out.join("\n");
}

function split(text: string): string[] {
  return text === "" ? [] : text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
}

function compare(a: string[], b: string[]): Line[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const same = (text: string): Line => ({ mark: " ", text });
  return [...a.slice(0, head).map(same), ...middle(a.slice(head, a.length - tail), b.slice(head, b.length - tail)), ...a.slice(a.length - tail).map(same)];
}

/** The longest common part, with a table of lengths. */
function middle(a: string[], b: string[]): Line[] {
  const width = b.length + 1;
  const table = new Uint32Array(a.length * b.length > MAX_CELLS ? 0 : (a.length + 1) * width);
  if (table.length > 0) {
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
      }
    }
  }
  const out: Line[] = [];
  let i = 0;
  let j = 0;
  while (table.length > 0 && i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ mark: " ", text: a[i++]! });
      j++;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) out.push({ mark: "-", text: a[i++]! });
    else out.push({ mark: "+", text: b[j++]! });
  }
  return [...out, ...a.slice(i).map((text): Line => ({ mark: "-", text })), ...b.slice(j).map((text): Line => ({ mark: "+", text }))];
}
