import assert from "node:assert/strict";
import { test } from "node:test";
import { indentCode, makeTarget, progress, suggest, type Around } from "../../src/core/suggestion";
import { commentLine, tokenize } from "../../src/core/tokens";

const plain: Around = { needsBreak: false, tail: "" };
const js = (code: string) => makeTarget(code, "javascript");

/** The text after Tab. "|" is the cursor. Undefined when there is no suggestion. */
function tab(code: string, written: string, mode: "block" | "line" = "block", around = plain, language = "javascript"): string | undefined {
  const cursor = written.indexOf("|");
  const before = written.slice(0, cursor);
  const after = written.slice(cursor + 1);
  const s = suggest(makeTarget(code, language), before, after, around, mode);
  if (!s) return undefined;
  const rest = after.slice(s.replaces);
  return `${before}${s.insert}${rest.slice(0, s.skips)}|${rest.slice(s.skips)}`;
}
const stateOf = (code: string, written: string, language = "javascript"): string => {
  const cursor = written.indexOf("|");
  return progress(makeTarget(code, language), written.replace("|", ""), cursor < 0 ? undefined : cursor).state;
};
const cases = (list: [name: string, code: string, written: string, after: string | undefined][]): void => {
  for (const [name, code, written, after] of list) test(name, () => assert.equal(tab(code, written), after));
};

const CHECK = "const { allowed } = limiter.check(name);\nif (!allowed) {\n  return busy(name);\n}";

cases([
  ["an empty place gets the whole block", CHECK, "|", `${CHECK}|`],
  ["the start of a word continues", CHECK, "con|", `${CHECK}|`],
  ["a word that is complete continues with the space", CHECK, "const|", `${CHECK}|`],
  ["a space that is there does not come twice", CHECK, "const |", `${CHECK}|`],
  ["other spaces do not count", CHECK, "const {allowed}=limiter |", `const {allowed}=limiter .check(name);\nif (!allowed) {\n  return busy(name);\n}|`],
  ["part of an operator continues", "a === b;", "a =|", "a === b;|"],
  ["part of a text continues", 'log("too many");', 'log("too m|', 'log("too many");|'],
  ["another text is different", 'log("too many");', 'log("too few|', undefined],
  ["spaces in a text count", 'log("a b");', 'log("ab|', undefined],
  ["another word is different", CHECK, "let |", undefined],
  ["other code is different", CHECK, "const { allowed } = other|", undefined],
  ["nothing is left", CHECK, `${CHECK}|`, undefined],
  ["more code after the end is fine", "a();", "a();\nb();|", undefined],
  ["Enter in place of a space is fine", "return a + b;", "return a\n  + |", "return a\n  + b;|"],
]);

// What the editor adds after the cursor.
cases([
  ["the bracket that the editor added goes in the suggestion", "check(name);", "check(|)", "check(name);|"],
  ["two brackets of the editor", "add(list[0]);", "add(list[|])", "add(list[0]);|"],
  ["the quote of the editor", 'log("too many");', 'log("|")', 'log("too many");|'],
  ["the inside of braces after Enter, and the cursor goes behind them", CHECK, "const { allowed } = limiter.check(name);\nif (!allowed) {\n  |\n}", `${CHECK}|`],
  ["braces on the same line", "if (a) {\n  b();\n}", "if (a) {|}", "if (a) {\n  b();\n}|"],
  ["braces and a bracket after Enter", "wait(() => {\n  a();\n}, 100);", "wait(() => {\n  |\n})", "wait(() => {\n  a();\n}|)"],
  ["then the rest", "wait(() => {\n  a();\n}, 100);", "wait(() => {\n  a();\n}|)", "wait(() => {\n  a();\n}, 100);|"],
  ["a bracket that is not in the code is different", "a = b;", "a = (|)", undefined],
  ["inside code that is there already, only the middle comes", "a(1);\nb(2);\nc(3);", "a(1);\n|\nc(3);", "a(1);\nb(2);|\nc(3);".replace("|\nc(3);", "\nc(3);|")],
  ["when the middle is there, nothing comes", "a(1);\nb(2);", "a(1);|\nb(2);", undefined],
  ["when it is not certain which code follows, nothing comes", "a();\nb();\na();\nb();", "|b();", undefined],
]);

cases([
  ["code that closes what the student opened", "  return a;\n}", "  |\n}", "  return a;\n}|"],
  ["and code after that", "  return a;\n}\nb();", "|\n}", "  return a;\n}|"],
]);

const CLASS = "class Limiter {\n  #left = new Map();\n\n  check(name) {\n    return this.#left.get(name);\n  }\n}";

test("Tab goes block by block, and the cursor goes where the next block starts", () => {
  const one = tab(CLASS, "|")!;
  assert.equal(one, "class Limiter {\n  #left = new Map();\n\n  |");
  assert.equal(tab(CLASS, one), `${CLASS}|`);
});

test("a block ends where its brackets close", () => {
  const code = "if (a) {\n  b();\n}\nc();\nd();";
  assert.equal(tab(code, "|"), "if (a) {\n  b();\n}\n|");
  assert.equal(tab(code, "if (a) {\n  b();\n}|"), `${code}|`);
  assert.equal(tab("if (a) {\n  b();\n} else {\n  c();\n}\nd();", "|"), "if (a) {\n  b();\n} else {\n  c();\n}\n|");
  assert.equal(tab('a("{");\nb();', "|"), 'a("{");\nb();|');
});

test("a TODO comment can be a block of its own", () => {
  const target = makeTarget("// TODO: retry\na();", "javascript", 1);
  assert.equal(suggest(target, "", "", plain, "block")!.insert, "// TODO: retry\n");
  assert.equal(suggest(target, "//TODO: re", "", plain, "block")!.insert, "try\n");
});

test("line by line", () => {
  assert.equal(tab(CHECK, "|", "line"), "const { allowed } = limiter.check(name);\n|");
  assert.equal(tab(CHECK, "const { allowed } = limiter.check(name);\nif (|)", "line"), "const { allowed } = limiter.check(name);\nif (!allowed) {\n  |");
});

test("the place around the code", () => {
  const code = "  a();\n  b();";
  assert.equal(tab(code, "|", "block", { needsBreak: true, tail: "" }), "\n  a();\n  b();|");
  assert.equal(tab(code, "\n  |", "block", { needsBreak: true, tail: "" }), "\n  a();\n  b();|");
  assert.equal(tab(code, "\n    |", "block", { needsBreak: true, tail: "" }), "\n    a();\n  b();|");
  assert.equal(tab(code, "|", "block", { needsBreak: false, tail: "\n" }), "  a();\n  b();\n|");
  assert.equal(tab("\n  a();", "|", "block", { needsBreak: true, tail: "" }), "\n\n  a();|");
});

test("the next block does not disturb the inside of the brackets", () => {
  const code = "if (m) {\n  stop();\n}\n\nb();";
  assert.equal(tab(code, "\nif (m) {\n  |\n}", "block", { needsBreak: true, tail: "" }), "\nif (m) {\n  stop();\n}|");
});

test("a very long block comes in parts that end with a line", () => {
  const code = `f([\n${"  one(two, three, four);\n".repeat(300)}]);`;
  const one = tab(code, "|")!;
  assert.ok(one.length < 4_100 && one.endsWith("four);\n  |"), one.slice(-40));
});

const LOOP = "const left = limit - used;\nif (left > 0) use(left);\nreturn { left, limit };";
cases([
  ["a new name goes through the rest", LOOP, "const rest = |", "const rest = limit - used;\nif (rest > 0) use(rest);\nreturn { left: rest, limit };|"],
  ["also when the student wrote it again", LOOP, "const rest = limit - used;\nif (rest|", "const rest = limit - used;\nif (rest > 0) use(rest);\nreturn { left: rest, limit };|"],
  ["the old name after a new one is different", LOOP, "const rest = limit - used;\nif (left >|", undefined],
  ["a name that the code uses already is different", LOOP, "const used = |", undefined],
  ["a name from outside cannot change", LOOP, "const left = max - |", undefined],
  ["a keyword is not a name", LOOP, "const if = |", undefined],
  ["a property with the same name stays", "const size = a.size;\nuse(size, { size: 1 });", "const n = |", "const n = a.size;\nuse(n, { size: 1 });|"],
  ["a name in a text stays", 'const left = 1;\nlog("left", left);', "const rest = |", 'const rest = 1;\nlog("left", rest);|'],
  ["a name in a template changes", "const left = 1;\nlog(`left ${left}`);", "const rest = |", "const rest = 1;\nlog(`left ${rest}`);|"],
  ["a taken-apart property is different", CHECK, "const { ok } |", undefined],
  ["a parameter", "function add(a, b) {\n  return a + b;\n}", "function add(x, |", "function add(x, b) {\n  return x + b;\n}|"],
  ["a parameter of an arrow function", "list.map((item) => item.id);", "list.map((x) |)", "list.map((x) => x.id);|"],
  ["a parameter without brackets", "list.map(item => item.id);", "list.map(x |)", "list.map(x => x.id);|"],
  ["a parameter of a method", "class A {\n  add(body) {\n    this.b.push(body);\n  }\n}", "class A {\n  add(text) {\n    |\n  }\n}", "class A {\n  add(text) {\n    this.b.push(text);\n  }\n}|"],
  ["the name of a method is different", "class A {\n  add(body) {\n  }\n}", "class A {\n  put(|)", undefined],
  ["a private field", "class A {\n  #list = [];\n  size() {\n    return this.#list.length;\n  }\n}", "class A {\n  #all = |", "class A {\n  #all = [];\n  size() {\n    return this.#all.length;\n  }\n}|"],
  ["a name that is declared twice is different", "for (const a of x) use(a);\nfor (const a of y) use(a);", "for (const b |", undefined],
  ["a name that also counts outside its block is different", "if (x) {\n  const a = 1;\n}\nuse(a);", "if (x) {\n  const b = |", undefined],
  ["a function", "function wait(ms) {\n  return ms;\n}\nwait(1);", "function pause(|)", "function pause(ms) {\n  return ms;\n}\n|"],
  ["while the student writes the new name, nothing comes", LOOP, "const re|", undefined],
]);

test("new names in other languages", () => {
  const go = "limit, ok := find(name)\nleft := limit - 1\nreturn left";
  assert.equal(tab(go, "limit, ok := find(name)\nrest := |", "block", plain, "go"), "limit, ok := find(name)\nrest := limit - 1\nreturn rest|");
  const python = "def wait(seconds):\n    left = seconds - 1\n    return left";
  assert.equal(tab(python, "def wait(time):\n    |", "block", plain, "python"), "def wait(time):\n    left = time - 1\n    return left|");
  const java = "int left = limit - used;\nreturn left;";
  assert.equal(tab(java, "int rest = |", "block", plain, "java"), "int rest = limit - used;\nreturn rest;|");
  assert.equal(tab("let mut left = 1;\nleft += 1;", "let mut rest |", "block", plain, "rust"), "let mut rest = 1;\nrest += 1;|");
});

test("the state of a place", () => {
  assert.equal(stateOf(CHECK, "|"), "empty");
  assert.equal(stateOf(CHECK, "const { al|"), "fits");
  assert.equal(stateOf(CHECK, "const { allowed } = limiter.check(|)"), "fits");
  assert.equal(stateOf(CHECK, "const { allowed } = limiter.check(name);\nif (!allowed) {\n|\n}"), "fits");
  assert.equal(stateOf(CHECK, CHECK), "complete");
  assert.equal(stateOf(CHECK, `${CHECK}\n\nmore();`), "complete");
  assert.equal(stateOf(CHECK, "const { ok } = |"), "different");
  assert.equal(stateOf(LOOP, "const re|"), "unfinished");
  assert.equal(stateOf(LOOP, LOOP.replace("{ left, limit }", "{ left: rest, limit }").replace(/left(?!:)/g, "rest")), "complete");
});

test("what did not fit", () => {
  assert.equal(progress(js(CHECK), "const { allowed } = other", 25).left, "limiter.check(name);\nif (!allowed) {\n  return busy(name);\n}");
  const { names, left } = progress(js(LOOP), "const rest = limit - 1", 22);
  assert.deepEqual([...names], [["left", "rest"]]);
  assert.equal(left, "used;\nif (rest > 0) use(rest);\nreturn { left: rest, limit };");
});

test("in Python, the indentation counts", () => {
  const code = "if a:\n    b()\nc()";
  assert.equal(stateOf(code, "if a:\n  b()\nc()", "python"), "complete");
  assert.equal(stateOf(code, "if a:\n    b()\n    c()", "python"), "different");
});

test("comments", () => {
  assert.equal(tab("// wait a bit\na();", "//wait  a|"), "//wait  a bit\na();|");
  assert.equal(tab("/**\n * One.\n */\na();", "/**\n   * On|"), "/**\n   * One.\n */\na();|");
  assert.equal(tab("// don't {\na();", "|"), "// don't {\na();|");
  assert.equal(tab("# TODO: b\na()", "# |", "block", plain, "python"), "# TODO: b\na()|");
  assert.equal(commentLine("python", "TODO: x"), "# TODO: x");
  assert.equal(commentLine("html", "TODO: x"), "<!-- TODO: x -->");
});

test("templates, regular expressions and strange quotes do not break the tokens", () => {
  const texts = (code: string, language = "javascript"): string[] => tokenize(code, language).map((t) => t.text);
  assert.deepEqual(texts("`a ${f({ b: `${c}` })} d`;"), ["`a ${", "f", "(", "{", "b", ":", "`${", "c", "}`", "}", ")", "} d`", ";"]);
  assert.deepEqual(texts("fn a<'b>(c: &'b str)", "rust").slice(0, 5), ["fn", "a", "<", "'", "b"]);
  assert.deepEqual(texts('"""a "b" c"""\nd', "python"), ['"""a "b" c"""', "d"]);
  assert.deepEqual(texts("a>>=b?.c"), ["a", ">>=", "b", "?.", "c"]);
});

const two = { tabs: false, size: 2 };
test("the code gets the indentation of the file", () => {
  const code = "if (a) {\n  b();\n}";
  assert.equal(indentCode(code, "    ", two, "javascript"), "    if (a) {\n      b();\n    }");
  assert.equal(indentCode("    if (a) {\n      b();\n    }", "    ", two, "javascript"), "    if (a) {\n      b();\n    }");
  assert.equal(indentCode("if (a) {\n      b();\n    }", "    ", two, "javascript"), "    if (a) {\n      b();\n    }");
  assert.equal(indentCode("a();\n    b();", "    ", two, "javascript"), "    a();\n    b();");
  assert.equal(indentCode(code, "\t", { tabs: true, size: 4 }, "javascript"), "\tif (a) {\n\t\tb();\n\t}");
  assert.equal(indentCode("  a();", "\t", { tabs: true, size: 4 }, "javascript"), "\ta();");
  assert.equal(indentCode("if (a) {\n\tb();\n}", "  ", two, "javascript"), "  if (a) {\n    b();\n  }");
  assert.equal(indentCode(code, "    ", { tabs: false, size: 4 }, "javascript"), "    if (a) {\n        b();\n    }");
  assert.equal(indentCode("a();\r\n\r\n\r\nb();\n\n", "  ", two, "javascript"), "  a();\n\n\n  b();");
  assert.equal(indentCode("a = `\nb\n`;\nc();", "  ", two, "javascript"), "  a = `\nb\n`;\n  c();");
});

test("a very long block is not slow", () => {
  const code = Array.from({ length: 400 }, (_, i) => `const a${i} = b${i}(c);`).join("\n");
  const start = performance.now();
  const target = js(code);
  for (let i = 0; i < 50; i++) suggest(target, code.slice(0, 4000 + i), "", plain, "block");
  assert.ok(performance.now() - start < 500, `${performance.now() - start} ms`);
});
