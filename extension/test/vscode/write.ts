/** The student writes code with the grey suggestions, with real keys. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { ask } from "../../src/core/client";
import { socketPath } from "../../src/core/home";
import type { App } from "../../src/extension";
import { base, folder, pair, pending, plan, sleep, until as wait } from "./pair";
import { ghost, key, keyboardInEditor, keys, record, webview } from "./window";

let app: App;
let count = 0;

const editor = (): vscode.TextEditor => vscode.window.activeTextEditor!;
const text = (): string => editor().document.getText();
/** The text with "|" at the cursor. */
const now = (): string => {
  const at = editor().document.offsetAt(editor().selection.active);
  return `${text().slice(0, at)}|${text().slice(at)}`;
};
let seen = "";
const until = (what: string, check: () => unknown, ms?: number): Promise<void> => wait(what, check, () => `${JSON.stringify(now())}\ngrey: ${JSON.stringify(seen)}`, ms);
const shows = (wanted: string): Promise<void> => until(`the grey text ${JSON.stringify(wanted)}`, async () => (seen = await ghost()) === wanted);
const has = (wanted: string): Promise<void> => until(`the text ${JSON.stringify(wanted)}`, () => now() === wanted);
const undo = (): Promise<void> => key("z", { cmd: true });

interface Options {
  file?: string;
  /** The text of the file, or undefined for a new file. */
  text?: string;
}

/** Sends a place in a file of its own, and goes there as the student does. */
async function go(place: Record<string, unknown>, { file = `src/w${count + 1}.mjs`, text }: Options = {}): Promise<any> {
  count++;
  const full = path.join(folder, "gateway", file);
  if (text !== undefined) fs.writeFileSync(full, text);
  const { started, waits } = app.panel.state;
  const answer = await pair(["go"], { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file, ...place });
  if (!waits) app.panel.onMessage({ type: started ? "next" : "start" });
  await until("the place", async () => editor()?.document.uri.fsPath === full && (await keyboardInEditor()) && app.session!.mark?.key.endsWith(file));
  // VS Code sets the cursor in its own time.
  await sleep(200);
  return answer;
}
let lastEvent = 0;
/** The events since the last time. */
const drain = async (): Promise<any[]> => {
  await sleep(500);
  const events = pending().filter((e) => e.number > lastEvent);
  lastEvent = events[events.length - 1]?.number ?? lastEvent;
  return events;
};
const click = async (label: string): Promise<void> => {
  const page = await webview("textarea");
  await until(`the button ${label}`, () => page.evaluate(`(() => { const b = [...doc.querySelectorAll("button")].find((b) => b.textContent === ${JSON.stringify(label)} && b.offsetParent && !b.disabled); b?.click(); return !!b; })()`));
};
const card = async (): Promise<string> => (await webview("textarea")).evaluate("doc.querySelector('.place').textContent");
const setting = (name: string, value: unknown): Thenable<void> => vscode.workspace.getConfiguration().update(name, value, vscode.ConfigurationTarget.Global);

const FILE = "function run(m) {\n  open();\n\n  send(m);\n}\n";
const CHECK = "const { allowed } = limiter.check(m);\nif (!allowed) {\n  return busy(m);\n}";
const before = { at: { text: "send(m);", line: 4 }, where: "before" };

export const tests: [string, () => Promise<void>][] = [
  [
    "the grey text is there on arrival, Tab writes the block, and the next block follows",
    async () => {
      await go({ ...before, code: `${CHECK}\n\nlog(m);` }, { text: FILE });
      await shows("\n  const { allowed } = limiter.check(m);\n  if (!allowed) {\n    return busy(m);\n  }\n\n  ");
      await key("Tab");
      await has("function run(m) {\n  open();\n\n  const { allowed } = limiter.check(m);\n  if (!allowed) {\n    return busy(m);\n  }\n\n  |\n  send(m);\n}\n");
      await shows("log(m);");
      await key("Tab");
      await until("the end", () => text().includes("  log(m);\n  send(m);"));
      await shows("");
    },
  ],
  [
    "one undo takes back one block, and the grey text comes back",
    async () => {
      await go({ ...before, code: `${CHECK}\n\nlog(m);` }, { text: FILE });
      await shows("\n  const { allowed } = limiter.check(m);\n  if (!allowed) {\n    return busy(m);\n  }\n\n  ");
      await key("Tab");
      await shows("log(m);");
      const one = now();
      await key("Tab");
      await until("the second block", () => text().includes("log(m);"));
      await undo();
      await has(one);
      await shows("log(m);");
      await undo();
      await until("the first text", () => text() === FILE);
      await shows("\n  const { allowed } = limiter.check(m);\n  if (!allowed) {\n    return busy(m);\n  }\n\n  ");
      await key("Tab");
      await has(one);
    },
  ],
  [
    "a student who types each key gets the same code, and the brackets of the editor do not disturb",
    async () => {
      await go({ ...before, code: CHECK }, { text: FILE });
      await key("Enter");
      await shows("const { allowed } = limiter.check(m);\n  if (!allowed) {\n    return busy(m);\n  }");
      await keys("const { al");
      await until("the rest", async () => (seen = await ghost()).startsWith("lowed"));
      await keys("lowed } = limiter.check(m);\nif (!allowed) {\n");
      await until("the inside of the brackets", async () => (seen = await ghost()) === "return busy(m);");
      await key("Tab");
      await has("function run(m) {\n  open();\n\n\n  const { allowed } = limiter.check(m);\n  if (!allowed) {\n    return busy(m);\n  }|\n  send(m);\n}\n".replace("open();\n\n\n", "open();\n\n"));
    },
  ],
  [
    "Tab in the middle of a line takes the bracket that the editor added",
    async () => {
      await go({ ...before, code: "add(list[0]);" }, { text: FILE });
      await key("Enter");
      await keys("add(li");
      await until("the rest", async () => (seen = await ghost()) !== "");
      await key("Tab");
      await until("the line", () => text().includes("\n  add(list[0]);\n  send(m);"));
    },
  ],
  [
    "tabs, and code that comes with spaces",
    async () => {
      await go({ at: { text: "function run(m) {", line: 1 }, code: "if (m) {\n  stop();\n}" }, { text: "function run(m) {\n\tsend(m);\n}\n" });
      await until("the grey text", async () => (seen = await ghost()) !== "");
      await key("Tab");
      await has("function run(m) {\n\tif (m) {\n\t\tstop();\n\t}|\n\tsend(m);\n}\n");
    },
  ],
  [
    "a file with CRLF keeps it, also when the cursor goes behind a bracket",
    async () => {
      await go({ at: { text: "a();", line: 1 }, code: "if (m) {\n  stop();\n}\n\nb();" }, { text: "a();\r\nz();\r\n" });
      await shows("\nif (m) {\n  stop();\n}\n\n");
      await keys("\nif (m) {\n");
      await shows("stop();");
      await key("Tab");
      await has("a();\r\nif (m) {\r\n  stop();\r\n}|\r\nz();\r\n");
      await shows("\n\nb();");
      await key("Tab");
      await has("a();\r\nif (m) {\r\n  stop();\r\n}\r\n\r\nb();|\r\nz();\r\n");
    },
  ],
  [
    "the end of a file without a last line break",
    async () => {
      await go({ code: "b();" }, { text: "a();" });
      await shows("\nb();");
      await key("Tab");
      await has("a();\nb();|");
    },
  ],
  [
    "a new file starts to exist when the student saves it, and the grey text goes on after that",
    async () => {
      const file = "src/new.mjs";
      await go({ code: "export class New {\n  #all = [];\n\n  add(one) {\n    this.#all.push(one);\n  }\n}\n" }, { file });
      await shows("export class New {\n  #all = [];\n\n  ");
      await key("Tab");
      await shows("add(one) {\n    this.#all.push(one);\n  }\n}\n");
      const full = path.join(folder, "gateway", file);
      assert.equal(fs.existsSync(full), false);
      await vscode.commands.executeCommand("workbench.action.files.save");
      await until("the file", () => fs.existsSync(full) && !editor().document.isUntitled);
      await key("Backspace");
      await until("the grey text after the save", async () => (seen = await ghost()).includes("add(one)"));
      // Before the indentation, Tab gives the indentation, as always in VS Code.
      await key("Tab");
      await until("the grey text after the indentation", async () => (seen = await ghost()).startsWith("add(one)"));
      await key("Tab");
      await until("the whole file", () => text() === "export class New {\n  #all = [];\n\n  add(one) {\n    this.#all.push(one);\n  }\n}\n");
    },
  ],
  [
    "blocks at the start of a line in a new file, and one undo for each",
    async () => {
      await go({ code: "import a from \"a\";\n\nexport function b() {\n  a();\n}\n\nexport const c = 1;\n" });
      await shows('import a from "a";\n\n');
      await key("Tab");
      await shows("export function b() {\n  a();\n}");
      await key("Tab");
      await has('import a from "a";\n\nexport function b() {\n  a();\n}\n\n|');
      await shows("export const c = 1;");
      await undo();
      await has('import a from "a";\n\n|');
      await shows("export function b() {\n  a();\n}");
      await key("Tab");
      await shows("export const c = 1;");
      await key("Tab");
      await has('import a from "a";\n\nexport function b() {\n  a();\n}\n\nexport const c = 1;\n|');
      assert.equal((await drain()).filter((e) => e.type === "finished").pop().complete, true);
    },
  ],
  [
    "replace: the old lines are marked, Tab changes them, and one undo brings them back",
    async () => {
      await go({ at: { text: "send(m);", line: 4 }, where: "replace", lines: 1, code: "if (m) {\n  send(m, 1);\n}\n\nlog(m);" }, { text: FILE });
      await shows("\n  if (m) {\n    send(m, 1);\n  }\n\n  ");
      assert.deepEqual(app.session!.mark!.old, { from: 3, to: 3 });
      await key("Tab");
      const one = "function run(m) {\n  open();\n\n  if (m) {\n    send(m, 1);\n  }\n\n  |\n}\n";
      await has(one);
      await shows("log(m);");
      assert.equal(app.session!.mark!.old, undefined);
      await undo();
      await until("the old line", () => text() === FILE);
      await shows("\n  if (m) {\n    send(m, 1);\n  }\n\n  ");
      assert.deepEqual(app.session!.mark!.old, { from: 3, to: 3 });
      await key("Tab");
      await has(one);
    },
  ],
  [
    "an agent that sends the current place again does not disturb, also in the middle of an accepted block",
    async () => {
      const place = { at: { text: "send(m);", line: 4 }, where: "replace", lines: 1, code: "a(m);\nb(m);" };
      const socket = socketPath(path.join(base, "h"), folder);
      for (const more of [{}, { title: "A new title" }]) {
        await go(place, { text: FILE });
        await shows("\n  a(m);\n  b(m);");
        const again = { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file: `src/w${count}.mjs`, ...place, ...more };
        const answers: Promise<any>[] = [];
        const listener = vscode.workspace.onDidChangeTextDocument((e) => {
          if (e.document === editor().document && answers.length === 0) answers.push(ask(socket, { command: "go", places: [again] }));
        });
        await key("Tab");
        await until("the new code", () => text() === FILE.replace("send(m);", "a(m);\n  b(m);"));
        assert.equal((await answers[0]).ok, true);
        listener.dispose();
        await sleep(400);
        assert.equal(await ghost(), "");
      }
    },
  ],
  [
    "an agent that does not know yet where the student is cannot send them back",
    async () => {
      const place = { ...before, code: "a();" };
      await go(place, { text: FILE });
      const gone = `w${count}`;
      const file = `src/${gone}.mjs`;
      const more = [1, 2, 3].map((n) => ({ id: `${gone}-${n}`, title: `Number ${n}`, why: "A reason.", repo: "gateway", file, ...place }));
      await pair(["go"], more);
      await vscode.commands.executeCommand("supercomplete.next");
      await until("the first one", () => app.panel.state.place?.title === "Number 1");
      const answer = await pair(["go"], [{ ...more[0], id: gone }, ...more]);
      assert.deepEqual([answer.place, answer.next], [`${gone}-1`, [`${gone}-2`, `${gone}-3`]]);
      assert.match(answer.notes[0], /the user left this place already/);
    },
  ],
  [
    "replace: the student can also change the old line by hand",
    async () => {
      await go({ at: { text: "send(m);", line: 4 }, where: "replace", lines: 1, code: "send(m, limit);" }, { text: FILE });
      await shows("\n  send(m, limit);");
      await key("ArrowLeft");
      await key("ArrowLeft");
      await keys(", l");
      await until("the rest", async () => (seen = await ghost()) === "imit");
      assert.equal(app.session!.mark!.old, undefined);
      await key("Tab");
      await until("the new line", () => text() === FILE.replace("send(m)", "send(m, limit)"));
      assert.equal((await drain()).filter((e) => e.type === "finished").pop().complete, true);
    },
  ],
  [
    "other code: the grey text goes away at once, and comes back with the old text",
    async () => {
      await go({ ...before, code: CHECK }, { text: FILE });
      await drain();
      await key("Enter");
      await keys("const { allowed } = l");
      await until("the rest", async () => (seen = await ghost()).startsWith("imiter"));
      // The list of words opens some time after the other text. The grey text must come back each time.
      for (const pause of [0, 30, 60, 120, 250, 500]) {
        await keys("e");
        await until("no grey text", async () => (seen = await ghost()) === "", 500);
        await sleep(pause);
        await key("Backspace");
        await until("the rest again", async () => (seen = await ghost()).startsWith("imiter"), 2_000);
        await sleep(300);
        assert.ok((await ghost()).startsWith("imiter"), `The grey text went away again after a pause of ${pause} ms.`);
      }
      await key("Backspace");
      await keys("zz.ok(m);");
      await sleep(4_500);
      assert.deepEqual(await drain(), [], "a change in the code is no event");
      // The student asks, and the agent continues from the version of the student.
      await vscode.commands.executeCommand("supercomplete.suggest");
      const [event] = await drain();
      assert.deepEqual([event.type, event.place, event.code], ["suggest", `w${count}`, "  const { allowed } = zz.ok(m);"]);
      assert.match(event.expected, /^limiter\.check\(m\);\n {2}if \(!allowed\)/);
      assert.match(event.at, /^gateway\/src\/w\d+\.mjs:4$/);
      const answer = await pair(["go"], { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file: `src/w${count}.mjs`, ...before, code: "if (!allowed) return zz.no(m);" });
      assert.equal(answer.suggestion, "shows");
      await shows("\n  if (!allowed) return zz.no(m);");
      await key("Tab");
      await until("both", () => text().includes("  const { allowed } = zz.ok(m);\n  if (!allowed) return zz.no(m);\n  send(m);"));
      const [finished] = await drain();
      assert.deepEqual([finished.type, finished.complete, finished.place], ["finished", true, `w${count}`]);
    },
  ],
  [
    "a new name goes through the rest",
    async () => {
      await go({ ...before, code: "const left = limit - used;\nuse(left, { left });" }, { text: FILE });
      await key("Enter");
      await keys("const rest = ");
      await shows("limit - used;\n  use(rest, { left: rest });");
      await key("Tab");
      await until("the code", () => text().includes("  const rest = limit - used;\n  use(rest, { left: rest });\n  send(m);"));
      const finished = (await drain()).filter((e) => e.type === "finished").pop();
      assert.deepEqual(finished.names, { left: "rest" });
      assert.equal("code" in finished, false);
    },
  ],
  [
    "a key decision: the grey text waits for an answer",
    async () => {
      const answer = await go({ ...before, ask: "Who wins?", code: "a();" }, { text: FILE });
      assert.equal(answer.place, `w${count - 1}`);
      await until("the question", async () => (await card()).includes("Who wins?"));
      await sleep(500);
      assert.equal(await ghost(), "");
      assert.match((await pair(["look"])).suggestion, /^waits/);
      await drain();
      app.panel.onMessage({ type: "say", text: "The gateway." });
      const [event] = await drain();
      assert.deepEqual([event.type, event.text, event.answers], ["message", "The gateway.", `w${count}`]);
      await shows("\n  a();");
      assert.equal((await card()).includes("Show me"), false);
    },
  ],
  [
    "a key decision: Show me",
    async () => {
      await go({ ...before, ask: "Who wins?", code: "a();" }, { text: FILE });
      await click("Show me");
      await shows("\n  a();");
      await until("the keyboard in the editor", keyboardInEditor);
      await key("Tab");
      await until("the code", () => text().includes("  a();\n  send(m);"));
      const finished = (await drain()).filter((e) => e.type === "finished").pop();
      assert.match(finished.question, /without an answer/);
    },
  ],
  [
    "a complete place says that the next one is ready, and nothing jumps",
    async () => {
      const text = FILE;
      await go({ ...before, code: "a();\n\nb();" }, { text });
      const file = `src/w${count}.mjs`;
      fs.writeFileSync(path.join(folder, "gateway/src/after.mjs"), "c();\n");
      await pair(["go"], { id: "after", title: "After", why: "A reason.", repo: "gateway", file: "src/after.mjs", at: { text: "c();", line: 1 }, code: "d();" });
      await drain();
      await key("Tab");
      await shows("b();");
      assert.deepEqual(await drain(), []);
      await key("Tab");
      await until("the line in the card", async () => (await card()).includes("The next place is ready"));
      assert.deepEqual((await drain()).map((e) => [e.type, e.complete]), [["finished", true]]);
      assert.ok(editor().document.uri.fsPath.endsWith(file));
      await vscode.commands.executeCommand("supercomplete.next");
      await until("the next place", () => editor().document.uri.fsPath.endsWith("after.mjs"));
      await shows("\nd();");
      assert.deepEqual((await drain()).map((e) => [e.type, e.place]), [["next", `w${count}`]]);
      // Next before the code is complete.
      await key("Enter");
      await keys("d");
      await vscode.commands.executeCommand("supercomplete.next");
      const [finished, next] = await drain();
      assert.deepEqual([finished.type, finished.complete, finished.code, finished.expected, next.type], ["finished", false, "d", "();", "next"]);
    },
  ],
  [
    "a TODO is a suggestion of its own, and a place can have only that",
    async () => {
      await go({ at: { text: "open();", line: 2 }, todo: "wire up the retry" }, { text: FILE });
      await shows("\n  // TODO: wire up the retry");
      await key("Tab");
      await has("function run(m) {\n  open();\n  // TODO: wire up the retry|\n\n  send(m);\n}\n");
    },
  ],
  [
    "one line at a time",
    async () => {
      await setting("supercomplete.suggest", "line");
      await go({ ...before, code: CHECK }, { text: FILE });
      await shows("\n  const { allowed } = limiter.check(m);\n  ");
      await key("Tab");
      await shows("if (!allowed) {\n    ");
    },
  ],
  [
    "format on type does not disturb",
    async () => {
      await setting("editor.formatOnType", true);
      await go({ ...before, code: "const a = 1;\nif (a) {\n  b(a);\n}" }, { text: FILE });
      await key("Enter");
      await keys("const a=1;", 60);
      await until("the format", () => text().includes("const a = 1;"));
      await until("the rest", async () => (seen = await ghost()).startsWith("\n  if (a) {"));
      await key("Tab");
      await until("the code", () => text().includes("  const a = 1;\n  if (a) {\n    b(a);\n  }\n  send(m);"));
    },
  ],
  [
    "the list of words does not take the Tab key",
    async () => {
      await go({ ...before, code: "const one = 1;" }, { text: FILE });
      await key("Enter");
      await keys("con", 150);
      await sleep(700);
      await shows("st one = 1;");
      await key("Tab");
      await until("the code", () => text().includes("  const one = 1;\n  send(m);"));
    },
  ],
  [
    "it also works when the student turned inline suggestions off",
    async () => {
      await setting("editor.inlineSuggest.enabled", false);
      await go({ ...before, code: "one();\n\ntwo();" }, { text: FILE });
      await shows("\n  one();\n\n  ");
      await key("Tab");
      await shows("two();");
      await keys("tw");
      await shows("o();");
    },
  ],
  [
    "away from the place there is no grey text, and back there it shows again",
    async () => {
      await go({ ...before, code: "a();" }, { text: FILE });
      await shows("\n  a();");
      await key("ArrowUp");
      await sleep(300);
      assert.equal(await ghost(), "");
      await key("ArrowDown");
      await shows("\n  a();");
    },
  ],
  ...[false, true].map((isLater): [string, () => Promise<void>] => [
    `another extension with suggestions, registered ${isLater ? "after" : "before"} the place, does not get in between`,
    async () => {
      if (!isLater) await vscode.commands.executeCommand("other.start");
      await key("Escape");
      await shows("");
      const stop = await record();
      await go({ ...before, code: "first(m);\n\nsecond(m);" }, { text: FILE });
      if (isLater) await vscode.commands.executeCommand("other.start");
      await shows("\n  first(m);\n\n  ");
      await key("Tab");
      await shows("second(m);");
      await keys("sec", 90);
      await shows("ond(m);");
      await key("Backspace");
      await shows("cond(m);");
      await sleep(500);
      const all = (await stop()).map((s) => s.grey);
      assert.deepEqual(all.filter((g) => g.includes("OTHER")), [], JSON.stringify(all));
      // Where the code is different, the other extension helps as always, and also after a deletion and an undo.
      await keys("qqq");
      await shows("OTHER();");
      // A second question would start a slow answer again.
      await vscode.commands.executeCommand("other.start", { delay: 600 });
      // VS Code does not always ask a provider that came just before the change.
      await sleep(400);
      for (const change of [(): Promise<void> => key("Backspace"), undo]) {
        await key("Escape");
        await shows("");
        await vscode.commands.executeCommand("other.calls");
        await change();
        await shows("OTHER();");
        await sleep(600);
        const calls = await vscode.commands.executeCommand<{ isAutomatic: boolean }[]>("other.calls");
        assert.deepEqual(calls.map((c) => c.isAutomatic), [true]);
      }
      await vscode.commands.executeCommand("other.stop");
    },
  ]),
  [
    "Enter between brackets after a pause, when the block ends inside them",
    async () => {
      for (const pause of [0, 40, 80, 300]) {
        await go({ code: "const clients = new Map();\n\nreturn {\n  check(client) {\n    const time = now();\n    go();\n    return { allowed, retryAfter: 1 };\n  },\n};\n" }, { file: `src/n${count}.mjs` });
        await until("the first block", async () => (seen = await ghost()) !== "");
        await key("Tab");
        await until("the next block", async () => (seen = await ghost()).startsWith("return"));
        await keys("return {\ncheck(client) {");
        await until("the grey text after the bracket", async () => (seen = await ghost()).includes("const time"));
        await sleep(pause);
        await key("Enter");
        await until("the inside", async () => (seen = await ghost()).startsWith("const time"));
        await sleep(300);
        assert.ok((await ghost()).startsWith("const time"));
      }
    },
  ],
  [
    "the inside of brackets, with another extension that answers at once",
    async () => {
      await go({ ...before, code: "if (m) {\n  stop();\n}\n\nb();" }, { text: FILE });
      await vscode.commands.executeCommand("other.start");
      await keys("\nif (m) {\n", 80);
      await shows("stop();");
      await sleep(400);
      await shows("stop();");
      await vscode.commands.executeCommand("other.stop");
      await key("Tab");
      await until("the block", () => text().includes("  if (m) {\n    stop();\n  }\n  send(m);"));
      await shows("\n\n  b();");
    },
  ],
];

const DRAFT = path.join(folder, "drafts/now.mjs");
const draft = (file = DRAFT): string => fs.readFileSync(file, "utf8");
const other = (text = "OTHER();"): Thenable<void> => vscode.commands.executeCommand("other.start", { text });
/** Two places. The student writes the first one in another way, and goes on. */
async function diverge(more: object = {}): Promise<{ first: string; second: string; send(more: object): Promise<any> }> {
  // The agent knows everything that happened before. A message ends the wait.
  app.panel.onMessage({ type: "say", text: "I am here." });
  await pair(["wait"]);
  // What the test before this one wrote must not count here.
  await go({ ...before, code: "nothing();" }, { text: FILE });
  app.session!.isCopilotRunning = () => true;
  await go({ ...before, code: "const left = take(m);\nuse(left);" }, { text: FILE });
  const second = { id: `w${count}-b`, title: "After it", why: "A reason.", repo: "gateway", file: `src/b${count}.mjs`, ...before, code: "log(m);\nend(m);", ...more };
  fs.writeFileSync(path.join(folder, `gateway/src/b${count}.mjs`), FILE);
  const send = (change: object): Promise<any> => pair(["go"], [{ ...second, ...change }]);
  await send({});
  return { first: `w${count}`, second: second.id, send };
}

tests.push(
  [
    "the draft has the code of the place, without a tab, and with no answer before the student gives one",
    async () => {
      await pair(["plan"], plan);
      await go({ ...before, ask: "Who wins?", code: "answer();" }, { text: FILE });
      await until("the draft without code", () => draft().includes(`Draft for gateway/src/w${count}.mjs`));
      assert.match(draft(), /\/\/ The goal: Each client can send/);
      assert.match(draft(), /\/\/ Agreed: The gateway decides/);
      assert.doesNotMatch(draft(), /answer\(/);
      app.panel.onMessage({ type: "say", text: "The gateway." });
      await until("the draft with code", () => draft().endsWith("\n\nanswer();\n"));
      const isDraft = (uri: vscode.Uri): boolean => uri.fsPath.includes("/drafts/");
      // The text is on the disk a moment before the editor knows it.
      await until("the end of the save", () => vscode.workspace.textDocuments.every((d) => !isDraft(d.uri) || !d.isDirty));
      assert.deepEqual(vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputText && isDraft(t.input.uri)), []);
      assert.deepEqual(vscode.workspace.textDocuments.filter((d) => isDraft(d.uri)).map((d) => [d.uri.fsPath, d.isDirty, d.getText()]), [[DRAFT, false, draft()]]);
      assert.equal(await keyboardInEditor(), true);
      // VS Code can open a tab for a file that is not saved yet.
      await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(DRAFT), { background: true });
      await until("no tab", () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).every((t) => !(t.input instanceof vscode.TabInputText && isDraft(t.input.uri))));
      assert.deepEqual([fs.statSync(DRAFT).mode & 0o777, fs.statSync(path.dirname(DRAFT)).mode & 0o777], [0o600, 0o700]);

      await pair(["plan"], { ...plan, agreed: ["The client decides"] });
      await until("the new decision", () => draft().includes("// Agreed: The client decides"));
      assert.match(draft(), /answer\(\);/);
    },
  ],
  [
    "a place in another language has a draft of its own, and the setting removes all of them",
    async () => {
      await go({ code: "a = 1" }, { file: "src/x.py", text: "" });
      const python = path.join(folder, "drafts/now.py");
      await until("the new draft", () => /^# Draft for .*\n(#.*\n)+\na = 1\n$/.test(draft(python)));
      assert.match(draft(), /^\/\/[^\n]*$/);
      await setting("supercomplete.draftFile", false);
      await until("the end of the drafts", () => !fs.existsSync(path.dirname(python)));
      await setting("supercomplete.draftFile", undefined);
      await until("the draft again", () => draft(python).includes("a = 1"));
      // VS Code closes a document without a tab after some minutes. A new language closes it too.
      const opened = (): vscode.TextDocument => vscode.workspace.textDocuments.find((d) => d.uri.fsPath === python)!;
      await vscode.languages.setTextDocumentLanguage(opened(), "sql");
      await until("the draft one more time", () => draft(python).startsWith("-- Draft") && !opened().isDirty);
    },
  ],
  [
    "a place after other code is for Copilot: ours is silent, and Show the draft brings it back",
    async () => {
      const { second } = await diverge();
      await key("Enter");
      await keys("mine(m);");
      await other();
      const stop = await record();
      await vscode.commands.executeCommand("supercomplete.next");
      await until("the next place", () => editor().document.uri.fsPath.endsWith(`b${count}.mjs`));
      await shows("OTHER();");
      await sleep(500);
      const all = (await stop()).map((s) => s.grey);
      assert.deepEqual(all.filter((g) => g.includes("log(m)")), []);
      assert.match(await card(), /You changed something before this place\. Copilot adapts the code to it\. Show the draft/);
      const [finished, next] = (await drain()).slice(-2);
      assert.deepEqual([finished.type, finished.complete, finished.code, next.type], ["finished", false, "  mine(m);", "next"]);
      const look = await pair(["look"]);
      assert.deepEqual([look.place, look.suggestion], [second, "adapted: Copilot starts from this code"]);
      assert.match(draft(), /\n\nlog\(m\);\nend\(m\);\n$/);
      // The student types what is in the draft, and ours stays silent.
      await key("Enter");
      await keys("lo");
      await shows("OTHER();");
      // The code of the agent cannot show after other text.
      await keys("x");
      await until("no button", async () => !(await card()).includes("Show the draft"));
      assert.match(await card(), /Copilot adapts/);
      for (let i = 0; i < 3; i++) await key("Backspace");
      await shows("OTHER();");
      await click("Show the draft");
      await shows("log(m);\n  end(m);");
      await vscode.commands.executeCommand("other.stop");
      assert.equal((await card()).includes("Copilot"), false);
      assert.equal((await pair(["look"])).suggestion, "shows");
      await key("Tab");
      await until("the line in the card", async () => (await card()).includes("This is complete"));
    },
  ],
  [
    "an adapted place is complete when the text agrees, and a new pair go ends the mark",
    async () => {
      const { send, second } = await diverge();
      await key("Enter");
      await keys("mine(m);");
      await vscode.commands.executeCommand("supercomplete.next");
      await until("the next place", () => editor().document.uri.fsPath.endsWith(`b${count}.mjs`));
      await until("the line in the card", async () => (await card()).includes("Copilot adapts"));
      // The agent does not know yet what the student wrote, so this code can be wrong too.
      const third = { id: `w${count}-c`, title: "Later", why: "A reason.", repo: "gateway", file: "src/later.mjs", code: "later();" };
      const stale = await pair(["go"], [{ id: second, title: "After it", why: "A reason.", repo: "gateway", file: `src/b${count}.mjs`, ...before, code: "log(m, 0);" }, third]);
      assert.deepEqual([stale.place, stale.suggestion, stale.adapted], [second, "adapted: Copilot starts from this code", [third.id]]);
      assert.match(stale.notes.at(-1), new RegExp(`^${second}, ${third.id}: this code can be wrong. The user changed the code of w${count}, and you do not have`));
      app.panel.onMessage({ type: "say", text: "What now?" });
      const { events } = await pair(["wait"]);
      assert.deepEqual(events.slice(-3, -1).map((e: any) => [e.type, e.written]), [["finished", "other"], ["next", undefined]]);
      const answer = await send({ code: "log(m, 1);\nend(m);" });
      assert.deepEqual([answer.place, answer.suggestion, answer.notes], [second, "shows", undefined]);
      await shows("\n  log(m, 1);\n  end(m);");

      await diverge();
      await key("Enter");
      await keys("mine(m);");
      await vscode.commands.executeCommand("supercomplete.next");
      await until("the next place", async () => editor().document.uri.fsPath.endsWith(`b${count}.mjs`) && (await card()).includes("Copilot adapts"));
      await sleep(300);
      await key("Enter");
      await keys("log(m);\nend(m);");
      await until("the complete place", async () => (await card()).includes("This is complete"));
      assert.equal((await card()).includes("Copilot"), false);
    },
  ],
  [
    "a new name adapts only the places that use the old one, and without Copilot no place is adapted",
    async () => {
      for (const [isRunning, code, isAdapted] of [[true, "log(left);", true], [true, "log(leftover);", false], [false, "log(left);", false]] as const) {
        await diverge({ code });
        app.session!.isCopilotRunning = () => isRunning;
        await key("Enter");
        await keys("const rest = ");
        await shows("take(m);\n  use(rest);");
        await key("Tab");
        await until("the code", () => text().includes("use(rest);"));
        assert.equal("adapted" in (await pair(["look"])), false);
        await vscode.commands.executeCommand("supercomplete.next");
        await until("the next place", () => editor().document.uri.fsPath.endsWith(`b${count}.mjs`));
        await sleep(200);
        assert.equal((await pair(["look"])).suggestion, isAdapted ? "adapted: Copilot starts from this code" : "shows");
        if (!isAdapted) await shows(`\n  ${code}`);
      }
    },
  ],
  [
    "in an empty or a new file, ours shows also after other code",
    async () => {
      for (const content of ["\n", undefined]) {
        await diverge();
        const file = `src/empty${count}.mjs`;
        if (content !== undefined) fs.writeFileSync(path.join(folder, "gateway", file), content);
        await pair(["go"], { id: `w${count}-e`, title: "Empty", why: "A reason.", repo: "gateway", file, code: "log(m);" });
        await key("Enter");
        await keys("mine(m);");
        await vscode.commands.executeCommand("supercomplete.next");
        await until("the next place", () => editor().document.uri.fsPath.endsWith(file));
        await until("ours", async () => (seen = await ghost()).trim() === "log(m);");
        await keys("lo");
        await until("the rest", async () => (seen = await ghost()).trim() === "g(m);");
        assert.equal((await pair(["look"])).suggestion, "shows");
      }
    },
  ],
  [
    "Copilot can start later, and it can be off for a language: ours shows when it cannot help",
    async () => {
      await diverge();
      await other();
      app.session!.isCopilotRunning = () => false;
      await key("Enter");
      await keys("mine(m);");
      await vscode.commands.executeCommand("supercomplete.next");
      await until("the next place", () => editor().document.uri.fsPath.endsWith(`b${count}.mjs`));
      const ours = "\n  log(m);\n  end(m);";
      const adapts = async (wanted: boolean): Promise<void> => {
        await shows(wanted ? "OTHER();" : ours);
        await until("the card", async () => (await card()).includes("Copilot adapts") === wanted);
      };
      await adapts(false);
      app.session!.isCopilotRunning = () => true;
      app.session!.checkAgain();
      await adapts(true);
      await setting("github.copilot.enable", { "*": true, javascript: false });
      await adapts(false);
      await setting("github.copilot.enable", { "*": false, javascript: true });
      await adapts(true);
      await setting("github.copilot.enable", { "*": false });
      await adapts(false);
      await setting("github.copilot.enable", undefined);
      await adapts(true);
      await setting("supercomplete.draftFile", false);
      await adapts(false);
    },
  ],
  [
    "the first key on an empty line gets the indentation, in the same undo step, and no key gets lost",
    async () => {
      const typed = (line: string): string => FILE.replace("\n\n", `\n${line}\n`);
      await go({ ...before, code: "log(m);\nend(m);" }, { text: FILE });
      const start = now();
      for (const pause of [10, 10, 10, 10, 10, 10, 0, 0, 0, 40]) {
        const line = "mine(m, [1, 2]) + other(m);";
        await keys(line, pause);
        await has(typed(`  ${line}|`));
        for (let i = 0; i < 20 && text() !== FILE; i++) {
          await undo();
          await sleep(60);
          // The indentation does not stay alone. Without any pause, it comes only after the last key, as a step of its own.
          assert.ok(pause === 0 || text() === FILE || /^  m/.test(text().split("\n")[2]!), JSON.stringify(text()));
        }
        assert.equal(now(), start);
      }
      for (const first of ["x", "(", "'"]) {
        await keys(first);
        await until("the indentation", () => text().split("\n")[2]!.startsWith(`  ${first}`));
        await undo();
        await has(start);
      }
      // The other tools are asked after the indentation is there.
      await other();
      await sleep(400);
      await keys("z");
      await shows("OTHER();");
      await has(typed("  z|"));
      await vscode.commands.executeCommand("other.stop");
      await undo();
      await has(start);
      // The student's own code goes on in the grey text.
      await keys("lo", 10);
      await shows("g(m);\n  end(m);");
      await key("Tab");
      await until("the code", () => text() === typed("  log(m);\n  end(m);"));
    },
  ],
  [
    "a paste, a space and our own code get no more indentation",
    async () => {
      await go({ ...before, code: "log(m);" }, { text: FILE });
      const start = now();
      await vscode.commands.executeCommand("paste", { text: "mine(m);" });
      await until("the paste", () => text().includes("mine"));
      await sleep(200);
      assert.equal(text(), FILE.replace("\n\n", "\nmine(m);\n"));
      await undo();
      await has(start);
      await keys("  log");
      await sleep(200);
      assert.equal(text(), FILE.replace("\n\n", "\n  log\n"));
      await setting("editor.autoIndent", "none");
      await go({ ...before, code: "log(m);" }, { text: FILE });
      await keys("log");
      await sleep(200);
      assert.equal(text(), FILE.replace("\n\n", "\nlog\n"));
    },
  ],
  [
    "a key asks for a suggestion now: ours when it fits, and else from the others",
    async () => {
      await go({ ...before, code: "log(m);" }, { text: FILE });
      await shows("\n  log(m);");
      await key("Escape");
      await shows("");
      await other();
      await key("\\", { alt: true });
      await shows("\n  log(m);");
      await key("Escape");
      await key("ArrowUp");
      await shows("");
      await key("\\", { alt: true });
      await shows("OTHER();");
      assert.equal(text(), FILE);
    },
  ],
);

const only = process.env.SUPERCOMPLETE_ONLY;
if (only) tests.splice(0, tests.length, ...tests.filter(([name]) => name.includes(only)));

/** A test that failed must not change the next one. */
export async function cleanUp(): Promise<void> {
  for (const name of ["supercomplete.suggest", "editor.formatOnType", "editor.inlineSuggest.enabled", "supercomplete.draftFile", "github.copilot.enable", "editor.autoIndent"]) await setting(name, undefined);
  app.session!.isCopilotRunning = () => false;
  await vscode.commands.executeCommand("other.stop");
}

export async function prepare(value: App): Promise<void> {
  app = value;
  await until("a session", () => app.session && app.panel.isVisible);
}
