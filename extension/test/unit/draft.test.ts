import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { changesIn, placesToAdapt } from "../../src/core/adapt";
import { draftFile, draftName, draftText, removeDrafts } from "../../src/core/draft";
import type { Place, Plan } from "../../src/core/plan";
import { tempFolder, write } from "./helpers";

const place: Place = { id: "a", title: "Ask first", why: "All pass here.", repo: "gateway", file: "src/a.mjs", where: "before", lines: 1, todo: "", ask: "", code: "\n  const left = take(1);\n  use(left);\n\n" };
const plan: Plan = { goal: "A limit.", parts: [], agreed: ["The gateway decides", "No queue"], open: ["Later?"] };

test("the draft says what the place is about, and then has the code", () => {
  assert.equal(
    draftText(place, plan, true, "javascript"),
    `// Draft for gateway/src/a.mjs: Ask first
// All pass here.
// The goal: A limit.
// Agreed: The gateway decides
// Agreed: No queue
// The user can write it in another way. Continue from the code of the user, and keep the behaviour of this draft.

  const left = take(1);
  use(left);
`,
  );
});

test("the draft uses the comments of the language, and a comment cannot end early", () => {
  const python = draftText({ ...place, code: "", todo: "count them" }, undefined, true, "python");
  assert.match(python, /^# Draft .*\n# All pass here\.\n# The user can .*\n\n# TODO: count them\n$/);
  assert.match(draftText({ ...place, why: "a */ b" }, undefined, false, "css"), /^\/\* a \* \/ b \*\/$/m);
  assert.match(draftText({ ...place, why: "a --> b" }, undefined, false, "html"), /^<!-- a -- > b -->$/m);
});

test("while a question comes first, the draft has no code", () => {
  const text = draftText({ ...place, todo: "secret" }, plan, false, "javascript");
  assert.ok(text.split("\n").every((line) => line === "" || line.startsWith("// ")));
  assert.doesNotMatch(text, /take|secret/);
});

test("the draft has the extension of the target file", () => {
  assert.deepEqual(["src/a.mjs", "x.test.ts", "Makefile", ".env"].map((file) => draftName({ ...place, file })), ["now.mjs", "now.ts", "now", "now"]);
});

test("only the user can open the folder, a link in it is refused, and other files stay", () => {
  const session = tempFolder();
  const file = draftFile(session, "now.ts");
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  const outside = write(path.join(tempFolder(), "x"), "keep");
  fs.symlinkSync(outside, file);
  assert.throws(() => draftFile(session, "now.ts"), /is not a file/);
  write(path.join(session, "drafts/mine.txt"), "mine");
  write(path.join(session, "drafts/now.py"), "a");
  removeDrafts(session);
  assert.deepEqual(fs.readdirSync(path.join(session, "drafts")), ["mine.txt"]);
  assert.equal(fs.readFileSync(outside, "utf8"), "keep");

  const other = tempFolder();
  const target = tempFolder();
  write(path.join(target, "now.ts"), "keep");
  fs.symlinkSync(target, path.join(other, "drafts"));
  assert.throws(() => draftFile(other, "now.ts"), /is not a folder/);
  removeDrafts(other);
  assert.equal(fs.existsSync(path.join(target, "now.ts")), true);
  removeDrafts(tempFolder());
});

test("other code before them changes all places with code, and a new name only the places that use it", () => {
  const next = [place, { ...place, id: "b", code: "leftover($left, `${right}`);" }, { ...place, id: "c", code: "", todo: "left" }];
  assert.deepEqual(placesToAdapt(next, { written: "other" }), ["a", "b"]);
  assert.deepEqual(placesToAdapt(next, { written: "all", names: { left: "rest" } }), ["a"]);
  assert.deepEqual(placesToAdapt(next, { written: "all", names: { right: "rest" } }), ["b"]);
  assert.deepEqual(placesToAdapt(next, { written: "part" }), []);
});

test("only an event with other code or a new name changes later places", () => {
  const event = (more: object): any => ({ number: 1, time: "t", type: "finished", place: "a", ...more });
  const events = [event({ complete: true }), event({ written: "part", code: "x" }), event({ type: "suggest", written: "other" }), event({ place: "b", written: "other", code: "x" }), event({ place: "c", names: { left: "rest" } })];
  assert.deepEqual(changesIn(events).map((c) => [c.place, c.written, c.names]), [["b", "other", undefined], ["c", "all", { left: "rest" }]]);
});
