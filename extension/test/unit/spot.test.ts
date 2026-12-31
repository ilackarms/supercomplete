import assert from "node:assert/strict";
import { test } from "node:test";
import type { Place } from "../../src/core/plan";
import { aroundOf, deletionAt, findSpot, moveSpot, parseKept, smallEdit, spaceAround, writtenAt, type FileStyle } from "../../src/core/spot";
import { suggest } from "../../src/core/suggestion";

const js: FileStyle = { tabs: false, size: 2, language: "javascript" };
const placeOf = (place: Partial<Place>): Place => ({ id: "p", title: "", why: "", repo: "r", file: "f", where: "after", lines: 1, todo: "", ask: "", code: "", ...place });

/** Presses Tab until nothing is left, as the editor does it. Returns the text after each key. */
function tabs(text: string, place: Partial<Place>, style = js): string[] {
  const all: string[] = [];
  const found = findSpot(text, placeOf(place), style);
  if (!found) return all;
  let { spot } = found;
  let cursor = spot.to;
  for (let i = 0; i < 20; i++) {
    const { from, hasOld } = writtenAt(text, spot);
    const s = suggest(found.code!.target, text.slice(from, cursor), text.slice(cursor, spot.to), aroundOf(text, spot, hasOld), "block");
    if (!s) return all;
    const edit = { offset: cursor, removed: s.replaces, added: s.insert.length };
    text = text.slice(0, cursor) + s.insert + text.slice(cursor + s.replaces);
    spot = moveSpot(spot, edit);
    cursor += s.insert.length + s.skips;
    if (hasOld) {
      const removed = writtenAt(text, spot).from + 1 - spot.from;
      text = text.slice(0, spot.from) + text.slice(spot.from + removed);
      const start = spot.from;
      spot = moveSpot(spot, { offset: start, removed, added: 0 });
      cursor -= removed;
    }
    all.push(`${text.slice(0, cursor)}|${text.slice(cursor)}`);
  }
  throw new Error(`No end: ${JSON.stringify(all.slice(0, 3))}`);
}

const FILE = "function run(m) {\n  open();\n\n  send(m);\n}\n";

test("before a line: the empty line above it stays", () => {
  assert.deepEqual(tabs(FILE, { at: { text: "send(m);", line: 4 }, where: "before", code: "check(m);\nif (m) {\n  stop();\n}" }), [
    "function run(m) {\n  open();\n\n  check(m);\n  if (m) {\n    stop();\n  }|\n  send(m);\n}\n",
  ]);
});

test("an empty line after the code stays when the agent sends it", () => {
  assert.deepEqual(tabs("a();\n\nb();\n", { at: { text: "b();", line: 3 }, where: "before", code: "x();\n\n" }), ["a();\n\nx();\n|\nb();\n"]);
  assert.deepEqual(tabs("a();\n\nb();\n", { at: { text: "b();", line: 3 }, where: "before", code: "x();\n" }), ["a();\n\nx();|\nb();\n"]);
});

test("before the first line", () => {
  assert.deepEqual(tabs("send();\n", { at: { text: "send();", line: 1 }, where: "before", code: 'import "a";' }), ['import "a";\n|send();\n']);
});

test("after a line, also after an opening bracket, and block by block", () => {
  assert.deepEqual(tabs(FILE, { at: { text: "function run(m) {", line: 1 }, code: "check(m);\n\nwait();" }), [
    "function run(m) {\n  check(m);\n\n  |\n  open();\n\n  send(m);\n}\n",
    "function run(m) {\n  check(m);\n\n  wait();|\n  open();\n\n  send(m);\n}\n",
  ]);
  assert.deepEqual(tabs("a();", { at: { text: "a();", line: 1 }, code: "b();" }), ["a();\nb();|"]);
});

test("before a closing bracket, the code is inside", () => {
  assert.equal(spaceAround("}", "before", js), "  ");
  assert.equal(spaceAround("\tif (a) {", "after", { ...js, tabs: true }), "\t\t");
  assert.equal(spaceAround("  a();", "after", js), "  ");
});

test("an empty new file ends with a line break", () => {
  assert.deepEqual(tabs("", { code: "export const a = 1;\n\nexport const b = 2;\n" }), ["export const a = 1;\n\n|", "export const a = 1;\n\nexport const b = 2;\n|"]);
});

test("the end of a file, with and without a last line break", () => {
  assert.deepEqual(tabs("a();\n", { code: "\nb();" }), ["a();\n\nb();\n|"]);
  assert.deepEqual(tabs("a();", { code: "b();" }), ["a();\nb();|"]);
});

test("a TODO is a block of its own", () => {
  assert.deepEqual(tabs(FILE, { at: { text: "open();", line: 2 }, todo: "wire up the retry", code: "a();" }), [
    "function run(m) {\n  open();\n  // TODO: wire up the retry\n  |\n\n  send(m);\n}\n",
    "function run(m) {\n  open();\n  // TODO: wire up the retry\n  a();|\n\n  send(m);\n}\n",
  ]);
});

test("replace: the old lines go away with the first block", () => {
  assert.deepEqual(tabs(FILE, { at: { text: "send(m);", line: 4 }, where: "replace", lines: 1, code: "check(m);\n\nsend(m, 1);" }), [
    "function run(m) {\n  open();\n\n  check(m);\n\n  |\n}\n",
    "function run(m) {\n  open();\n\n  check(m);\n\n  send(m, 1);|\n}\n",
  ]);
});

test("replace: lines at the start and at the end that do not change stay as they are", () => {
  const place = { at: { text: "function run(m) {", line: 1 }, where: "replace" as const, lines: 5, code: "function run(m) {\n  open();\n\n  send(m, 1);\n}" };
  assert.equal(findSpot(FILE, placeOf(place), js)!.spot.old, "  send(m);");
  assert.deepEqual(tabs(FILE, place), ["function run(m) {\n  open();\n\n  send(m, 1);|\n}\n"]);
  // New lines between the same lines take nothing away.
  assert.deepEqual(tabs("a();\nc();\n", { at: { text: "a();", line: 1 }, where: "replace", lines: 2, code: "a();\nb();\nc();" }), ["a();\nb();|\nc();\n"]);
});

test("the line is gone", () => {
  assert.equal(findSpot(FILE, placeOf({ at: { text: "nothing", line: 2 }, code: "a();" }), js), undefined);
  assert.equal(findSpot(FILE, placeOf({ at: { text: "send(m);", line: 4 } }), js), undefined);
});

test("code that the student wrote already is found again", () => {
  const code = "check(m);\n\nstop();";
  const before = findSpot("open();\ncheck(m);\nsend(m);\n", placeOf({ at: { text: "send(m);", line: 2 }, where: "before", code }), js)!;
  assert.deepEqual([before.spot.from, before.spot.to], [8, 17]);
  const after = findSpot("open();\ncheck(m);\n\nstop();\nsend(m);\n", placeOf({ at: { text: "open();", line: 1 }, code }), js)!;
  assert.deepEqual([after.spot.from, after.spot.to], [8, 26]);
  const replaced = findSpot("open();\ncheck(m);\n\nstop();\n", placeOf({ at: { text: "send(m);", line: 2 }, where: "replace", code }), js)!;
  assert.deepEqual([replaced.spot.from, replaced.spot.to], [8, 26]);
  const end = findSpot("open();\ncheck(m);\n", placeOf({ code }), js)!;
  assert.deepEqual([end.spot.from, end.spot.to], [8, 18]);
});

test("replace: new lines that start with the old line are found again", () => {
  const place = { at: { text: "a();", line: 1 }, where: "replace" as const, lines: 2, code: "a();\nb(2);\nc();" };
  assert.deepEqual(tabs("a();\nb();\nz();\n", place), ["a();\nb(2);\nc();|\nz();\n"]);
  // The place still says 2 lines, but the code has 3. Nothing is left to show.
  assert.deepEqual(tabs("a();\nb(2);\nc();\nz();\n", place), []);
  // Fewer lines than before: the last old line is still there.
  assert.equal(findSpot("a();\nb();\n", placeOf({ ...place, code: "a();" }), js)!.spot.old, "a();\nb();");
});

test("delete: the lines, and how far the student is", () => {
  const text = "a();\nb();\n\nc();\nz();\n";
  const { spot, code } = findSpot(text, placeOf({ at: { text: "b();", line: 2 }, where: "delete", lines: 3 }), js)!;
  assert.deepEqual([spot.from, spot.to, spot.old, code], [5, 15, "b();\n\nc();", undefined]);
  assert.deepEqual(deletionAt(text, spot), { state: "nothing", from: 5, to: 15 });
  const after = (offset: number, removed: number, added: string): string => {
    const next = text.slice(0, offset) + added + text.slice(offset + removed);
    const at = deletionAt(next, moveSpot(spot, { offset, removed, added: added.length }));
    return `${at.state}: ${next.slice(at.from, at.to)}`;
  };
  assert.equal(after(5, 11, ""), "all: ");
  assert.equal(after(5, 10, ""), "all: ", "an empty line can stay");
  assert.equal(after(5, 6, ""), "part: c();");
  assert.equal(after(10, 6, ""), "part: b();");
  assert.equal(after(7, 0, "x"), "other: b(x);\n\nc();");
  assert.equal(findSpot(text, placeOf({ at: { text: "gone();", line: 2 }, where: "delete" }), js), undefined);
  assert.equal(findSpot("a();\nb();", placeOf({ at: { text: "b();", line: 2 }, where: "delete", lines: 9 }), js)!.spot.to, 9);
});

test("delete: only the lines that the agent knows", () => {
  const place = { at: { text: "b();", line: 2 }, where: "delete" as const, lines: 2 };
  // The student kept the line in another version.
  assert.equal(findSpot("a();\nawait b();\nc();\n", placeOf(place), js), undefined);
});

test("delete: the student deletes the last line, and the same line follows", () => {
  const text = "x();\ny();\ny();\n";
  const { spot } = findSpot(text, placeOf({ at: { text: "x();", line: 1 }, where: "delete", lines: 2 }), js)!;
  const next = "x();\ny();\n";
  const { state, from, to } = deletionAt(next, moveSpot(spot, { offset: 5, removed: 5, added: 0 }));
  assert.deepEqual([state, next.slice(from, to)], ["part", "x();"]);
});

test("a saved position is read only when it is complete", () => {
  const spot = { from: 1, to: 2, old: "", needsBreak: false, endsFile: false, emptyAfter: 0 };
  assert.deepEqual(parseKept({ hash: "a", spot, base: "", hasTodo: false }), { hash: "a", spot, base: "", hasTodo: false });
  for (const bad of [undefined, "x", { spot }, { hash: "a", spot }, { hash: "a", base: "", hasTodo: false }, { hash: "a", spot: { ...spot, to: "2" }, base: "", hasTodo: false }, { hash: "a", spot, whole: {}, base: "", hasTodo: false }]) assert.equal(parseKept(bad), undefined);
});

test("offsets are right in a file with CRLF", () => {
  const found = findSpot("a();\r\nb();\r\n", placeOf({ at: { text: "b();", line: 2 }, where: "before", code: "c();" }), js)!;
  assert.deepEqual([found.spot.from, found.spot.to], [4, 4]);
});

test("a spot moves with the text around it, and grows with the text in it", () => {
  const spot = { from: 10, to: 20, old: "", needsBreak: false, endsFile: false, emptyAfter: 0 };
  const move = (offset: number, removed: number, added: number): number[] => {
    const { from, to } = moveSpot(spot, { offset, removed, added });
    return [from, to];
  };
  assert.deepEqual(move(2, 1, 4), [13, 23]);
  assert.deepEqual(move(25, 1, 4), [10, 20]);
  assert.deepEqual(move(10, 0, 5), [10, 25]);
  assert.deepEqual(move(20, 0, 5), [10, 25]);
  assert.deepEqual(move(12, 3, 0), [10, 17]);
  assert.deepEqual(move(5, 10, 0), [5, 10]);
  assert.deepEqual(smallEdit("abcdef", 1, 4, "bXde"), { offset: 2, removed: 1, added: 1 });
  assert.deepEqual(smallEdit("aa", 0, 2, "aaa"), { offset: 2, removed: 0, added: 1 });
});

test("the old lines count only as complete lines", () => {
  const text = "a();\nreturn load(m)\nb();\n";
  const { spot } = findSpot(text, placeOf({ at: { text: "return load(m)", line: 2 }, where: "replace", code: "return load(m) ?? none(m)" }), js)!;
  assert.deepEqual(writtenAt(text, spot), { from: spot.to, hasOld: true });
  for (const [typed, hasOld, more] of [[" ", true, 1], ["\n", true, 0], ["\r\n", true, 0], [" \n  x", true, 1], ["c", false, 0], [" ?? none(m)", false, 0]] as const) {
    const next = moveSpot(spot, { offset: spot.to, removed: 0, added: typed.length });
    const now = text.slice(0, spot.to) + typed + text.slice(spot.to);
    assert.deepEqual(writtenAt(now, next), { from: hasOld ? spot.to + more : spot.from, hasOld }, JSON.stringify(typed));
  }
  assert.deepEqual(tabs("a()\n", { at: { text: "a()", line: 1 }, where: "replace", code: "a() + 1\n\nb()" }), ["a() + 1\n\n|\n", "a() + 1\n\nb()|\n"]);
});

test("code with other names is not the code of the place", () => {
  const text = "let count = 0;\nreturn count;\n";
  const { spot } = findSpot(text, placeOf({ at: { text: "return count;", line: 2 }, where: "before", code: "let total = 0;\nfor (const x of list) total += x;" }), js)!;
  assert.deepEqual([spot.from, spot.to], [14, 14]);
});
