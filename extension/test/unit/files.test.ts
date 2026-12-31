import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { describeScreen, fileAt, fileIn, type Screen } from "../../src/core/files";
import { tempFolder, write } from "./helpers";

const screen: Screen = { file: "gateway/a.ts", exists: true, line: 2, column: 3, visible: [{ from: 9, lines: ["one", "two"] }], problems: [], otherFiles: [], unsaved: [] };

test("a file must stay in its repository, also through a link", () => {
  const root = tempFolder();
  const outside = write(path.join(tempFolder(), "secret.txt"), "x");
  write(path.join(root, "a.ts"), "");
  fs.symlinkSync(outside, path.join(root, "link.txt"));
  const repo = { id: "r", root };
  assert.ok("full" in fileIn(repo, "a.ts"));
  for (const name of ["../x", "link.txt", outside]) assert.ok("problem" in fileIn(repo, name), name);
  assert.equal(fileAt([repo], outside), undefined);
});

test("in nested repositories, the inner one wins", () => {
  const root = tempFolder();
  write(path.join(root, "inner/a.ts"), "");
  const repos = [{ id: "outer", root }, { id: "inner", root: path.join(root, "inner") }];
  assert.equal(fileAt(repos, path.join(root, "inner/a.ts"))!.repo.id, "inner");
});

test("the screen has line numbers, and a file with secrets shows no content", () => {
  const text = describeScreen({ ...screen, selection: { from: 9, to: 9, text: "one" } }, [], []);
  assert.equal(text.visible, " 9  one\n10  two");
  assert.deepEqual(text.selection, { from: 9, to: 9, text: "one" });
  const secret = describeScreen({ ...screen, file: "gateway/.env", selection: { from: 9, to: 9, text: "one" } }, [], []);
  assert.doesNotMatch(JSON.stringify(secret), /one|two/);
  assert.equal(describeScreen({ ...screen, file: undefined }, [], []).file, null);
});

test("a problem in a file with secrets comes without its message", () => {
  const problems = [{ line: 2, severity: "error", message: "Unknown word my-real-secret" }];
  assert.deepEqual(describeScreen({ ...screen, file: "gateway/.env", problems }, [], []).problems, [{ line: 2, severity: "error" }]);
  assert.deepEqual(describeScreen({ ...screen, problems }, [], []).problems, problems);
});
