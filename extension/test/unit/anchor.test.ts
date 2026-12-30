import assert from "node:assert/strict";
import { test } from "node:test";
import { findLine } from "../../src/core/anchor";

const lines = ["a();", "  b(1);", "}", "  b(1);", "  return b(1);", "}"];

test("the nearest line with the same text wins", () => {
  assert.equal(findLine(lines, "b(1);", 0), 1);
  assert.equal(findLine(lines, "b(1);", 5), 3);
  assert.equal(findLine(lines, "}", 99), 5);
});

test("a line that contains the text is good enough, and no line gives undefined", () => {
  assert.equal(findLine(lines, "return", 0), 4);
  assert.equal(findLine(lines, "c();", 0), undefined);
});
