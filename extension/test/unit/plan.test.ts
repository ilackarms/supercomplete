import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutOf, parsePlaces, parsePlan, type Checked } from "../../src/core/plan";

const repos = ["gateway", "agent"];
const problems = (checked: Checked<unknown>): string => ("problems" in checked ? checked.problems.join("\n") : "");
const value = <T>(checked: Checked<T>): T => {
  if ("value" in checked) return checked.value;
  throw new Error(checked.problems.join("\n"));
};
const part = (id: string, more: object = {}): object => ({ id, title: `Part ${id}`, repo: "gateway", ...more });
const place = { id: "loop", title: "Call it", why: "Here.", repo: "gateway", file: "src/a.mjs", at: { text: "  deliver();", line: 3 } };

test("a plan needs only a goal and two parts", () => {
  const plan = value(parsePlan({ goal: "Go.\n Now.", parts: [part("a", { state: "now", to: ["b", "a"], details: ["one"] }), part("b")] }, repos));
  assert.equal(plan.goal, "Go. Now.");
  assert.deepEqual(plan.parts.map((p) => p.state), ["now", "later"]);
  // A part that leads to itself draws no arrow.
  assert.deepEqual(plan.parts[0]!.to, ["b"]);
  assert.deepEqual(plan.agreed, []);
});

test("a plan with too much in it is refused, with every reason", () => {
  const parts = [..."abcdefg"].map((id) => part(id, { state: "now", details: ["1", "2", "3", "4", "5", "6"] }));
  const text = problems(parsePlan({ goal: "", parts }, repos));
  for (const reason of [/parts has 7 entries\. The limit is 6/, /details has 6 entries/, /At most one part is "now"/, /goal is missing/]) assert.match(text, reason);
});

test("a plan is refused when names do not fit together", () => {
  const text = problems(parsePlan({ goal: "Go.", parts: [part("a", { to: ["x"] }), part("a", { repo: "other", details: ["one"], state: "soon" })] }, repos));
  for (const reason of [/names "x"/, /same id/, /The repositories are: gateway, agent/, /details is only for/, /state must be/]) assert.match(text, reason);
});

test("one place or a list of places is good", () => {
  const [one] = value(parsePlaces(place, repos));
  assert.deepEqual([one!.where, one!.lines, one!.at, one!.todo], ["after", 1, { text: "deliver();", line: 3 }, ""]);
  assert.equal(value(parsePlaces([place, { ...place, id: "two", at: undefined }], repos)).length, 2);
});

test("a bad place is refused, with every reason", () => {
  const text = problems(parsePlaces([{ ...place, repo: "x", where: "over", at: { text: "", line: 0 } }, { ...place, why: undefined, code: "x".repeat(8001) }], repos));
  for (const reason of [/\[0\]\.repo is "x"/, /where must be/, /at needs "text"/, /\[1\]\.why is missing/, /Make the place smaller/, /same id/]) assert.match(text, reason);
  assert.match(problems(parsePlaces([1, 2, 3, 4, 5, 6], repos)), /Send 1 to 5 places/);
  assert.match(problems(parsePlaces(null, repos)), /must be an object/);
});

test("a chain runs back in the next row, and other shapes go in ranks", () => {
  const chain = [{ id: "a", to: ["b"] }, { id: "b", to: ["c"] }, { id: "c", to: [] }];
  assert.deepEqual(layoutOf(chain, 2).cells, [{ column: 0, row: 0 }, { column: 2, row: 0 }, { column: 2, row: 2 }]);
  const fork = [{ id: "a", to: ["b", "c"] }, { id: "b", to: [] }, { id: "c", to: [] }];
  assert.deepEqual(layoutOf(fork, 4).cells, [{ column: 0, row: 1 }, { column: 2, row: 0 }, { column: 2, row: 2 }]);
  const circle = [{ id: "a", to: ["b"] }, { id: "b", to: ["a"] }];
  assert.equal(layoutOf(circle, 2).cells.length, 2);
});

test("a deletion needs a line, and it has no code", () => {
  const gone = { ...place, code: undefined, todo: undefined, where: "delete", lines: 3 };
  assert.deepEqual([value(parsePlaces(gone, repos))[0]!.where, value(parsePlaces(gone, repos))[0]!.lines], ["delete", 3]);
  assert.match(problems(parsePlaces({ ...gone, at: undefined }, repos)), /"at" must name the first line/);
  assert.match(problems(parsePlaces({ ...gone, code: "a();" }, repos)), /use "replace"/);
});

test("continues", () => {
  assert.equal(value(parsePlaces({ ...place, continues: true }, repos))[0]!.continues, true);
  assert.equal("continues" in value(parsePlaces({ ...place, continues: false }, repos))[0]!, false);
  assert.match(problems(parsePlaces({ ...place, continues: "yes" }, repos)), /continues must be true or false/);
});
