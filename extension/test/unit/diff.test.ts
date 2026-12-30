import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { test } from "node:test";
import { shiftMark, type LineEdit } from "../../src/core/anchor";
import { diffLines } from "../../src/core/diff";
import { tempFolder, write } from "./helpers";

/** The patch must turn the old text into the new text. Git is the judge. */
function apply(before: string, after: string): void {
  const folder = tempFolder();
  execFileSync("git", ["init", "-q", folder]);
  write(path.join(folder, "f"), before);
  const patch = write(path.join(folder, "p"), `${diffLines("f", before, after)}\n`);
  execFileSync("git", ["-C", folder, "apply", "--unidiff-zero", patch], { stdio: "pipe" });
  assert.equal(execFileSync("cat", [path.join(folder, "f")], { encoding: "utf8" }), after);
}

test("the difference is a patch that Git can use", () => {
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
  const text = (change: (l: string[]) => void): string => {
    const copy = [...lines];
    change(copy);
    return `${copy.join("\n")}\n`;
  };
  const base = text(() => {});
  apply(base, text((l) => (l[0] = "x")));
  apply(base, text((l) => l.splice(10, 2, "a", "b", "c")));
  apply(base, text((l) => (l[3] = l[9] = l[17] = l[39] = "x")));
  apply(base, text((l) => l.splice(20, 0, "line 3", "line 4")));
  apply(base, text((l) => l.splice(5, 30)));
});

test("no change gives no text, and a new file has only new lines", () => {
  assert.equal(diffLines("f", "a\n", "a\n"), "");
  assert.equal(diffLines("f", "", "a\nb\n"), "--- a/f\n+++ b/f\n@@ -1,0 +1,2 @@\n+a\n+b");
});

test("a very large change is not slow", () => {
  const many = (word: string): string => Array.from({ length: 20_000 }, (_, i) => `${word} ${i}`).join("\n");
  const start = Date.now();
  assert.match(diffLines("f", many("a"), many("b")), /^\+b 19999$/m);
  assert.ok(Date.now() - start < 2000);
});

test("a mark moves with the text and goes away when the student edits there", () => {
  const mark = { from: 10, to: 12 };
  const edit = (startLine: number, endLine: number, newLines: number, atLineStart = true): LineEdit => ({ startLine, endLine, newLines, atLineStart, startCharacter: atLineStart ? 0 : 5 });
  assert.deepEqual(shiftMark(mark, edit(2, 2, 3)), { from: 13, to: 15 });
  assert.deepEqual(shiftMark(mark, edit(2, 5, 0)), { from: 7, to: 9 });
  assert.deepEqual(shiftMark(mark, edit(13, 13, 4)), mark);
  assert.deepEqual(shiftMark(mark, edit(10, 10, 1)), { from: 11, to: 13 });
  assert.equal(shiftMark(mark, edit(10, 10, 0)), undefined);
  assert.equal(shiftMark(mark, edit(11, 11, 1, false)), undefined);
  assert.equal(shiftMark(mark, edit(5, 10, 0)), undefined);
  assert.equal(shiftMark(mark, edit(12, 20, 0)), undefined);
});
