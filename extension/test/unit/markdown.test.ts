import assert from "node:assert/strict";
import { test } from "node:test";
import { parseBlocks, parseInline } from "../../src/core/markdown";

test("the panel gets text as text", () => {
  assert.deepEqual(parseInline("<b>x</b>"), [{ t: "text", text: "<b>x</b>" }]);
  for (const link of ["[x](command:abc)", "[x](javascript:a)", "[x](file:///etc)", "[x](vscode://a.b/c)", "![x](https://e.example/a)"]) {
    assert.ok(!JSON.stringify(parseInline(link)).includes('"href":"') || link.startsWith("!"), link);
  }
  assert.deepEqual(parseInline("a **b `c`** [d](https://e.example)"), [
    { t: "text", text: "a " },
    { t: "strong", children: [{ t: "text", text: "b " }, { t: "code", text: "c" }] },
    { t: "text", text: " " },
    { t: "link", href: "https://e.example", children: [{ t: "text", text: "d" }] },
  ]);
  assert.deepEqual(parseInline("snake_case_name and 2 * 3 * 4"), [{ t: "text", text: "snake_case_name and 2 * 3 * 4" }]);
  assert.deepEqual(parseBlocks("# H\none\ntwo\n\n- a\n  more\n- b\n\n```\n<x>\n```").map((b) => b.t), ["h", "p", "list", "code"]);
});

test("a very long line of open marks is not slow", () => {
  const start = Date.now();
  for (const text of ["*".repeat(20_000), "[".repeat(20_000), "`a".repeat(5_000), "**a ".repeat(5_000)]) {
    parseBlocks(text);
  }
  assert.ok(Date.now() - start < 3000, `${Date.now() - start} ms`);
});
