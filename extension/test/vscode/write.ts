/** The student writes code with the grey suggestions, with real keys. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { ask } from "../../src/core/client";
import { socketPath } from "../../src/core/home";
import type { App } from "../../src/extension";
import { base, folder, pair, pending, plan, sleep, until as wait } from "./pair";
import { ghost, key, keyboardInBox, keyboardInEditor, keys, press, record, webview } from "./window";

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
  // At a question, the student writes an answer first.
  const isRight = async (): Promise<boolean> => (place.ask ? keyboardInBox() : keyboardInEditor());
  await until("the place", async () => editor()?.document.uri.fsPath === full && (await isRight()) && app.session!.mark?.key.endsWith(file));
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
/** The agent reads the events, as after a `pair wait` in the background. */
const read = (): Promise<any> => pair(["wait", "--timeout", "1"]);
const click = async (label: string): Promise<void> => {
  const page = await webview("textarea");
  await until(`the button ${label}`, () => page.evaluate(`(() => { const b = [...doc.querySelectorAll("button")].find((b) => b.textContent === ${JSON.stringify(label)} && b.offsetParent && !b.disabled); b?.click(); return !!b; })()`));
};
const card = async (): Promise<string> => (await webview("textarea")).evaluate("doc.querySelector('.place').textContent");
const setting = (name: string, value: unknown): Thenable<void> => vscode.workspace.getConfiguration().update(name, value, vscode.ConfigurationTarget.Global);

/** Forgets the place and finds it again, as after "Reload Window". */
async function reload(kept?: unknown): Promise<void> {
  const session = app.session as any;
  if (kept) session.state.kept = kept;
  session.suggester.set(undefined);
  session.checkAgain();
  const { current } = session.state;
  session.editor.markAgain(current, session.repoOf(current));
  session.suggester.arrive();
  await sleep(500);
}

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
      const answer = await pair(["go"], { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file: `src/w${count}.mjs`, ...before, code: "if (!allowed) return zz.no(m);", continues: true });
      assert.equal(answer.suggestion, "shows");
      await shows("\n  if (!allowed) return zz.no(m);");
      await key("Tab");
      await until("both", () => text().includes("  const { allowed } = zz.ok(m);\n  if (!allowed) return zz.no(m);\n  send(m);"));
      const [finished] = await drain();
      assert.deepEqual([finished.type, finished.complete, finished.place], ["finished", true, `w${count}`]);
    },
  ],
  [
    "new code for a place where the student took a block already: it is refused, and nothing comes twice",
    async () => {
      await go({ ...before, code: "type(m);\n\nuse(m);" }, { text: FILE });
      await shows("\n  type(m);\n\n  ");
      await key("Tab");
      await shows("use(m);");
      const taken = text();
      const file = `src/w${count}.mjs`;
      const again = { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file, ...before };
      const next = { ...again, id: `w${count}-next`, title: "The next" };
      const refused = await pair(["go"], [{ ...again, code: "type(m, 2);\n\nuse(m, 2);" }, next]);
      assert.match(refused.suggestion, /^refused/);
      assert.deepEqual(refused.theirs, { code: "  type(m);\n\n  ", at: { text: "type(m);", line: 4 }, lines: 3 });
      assert.match(refused.notes[0], /"continues": true.*"where": "replace", "at": \{"text":"type\(m\);","line":4\}, "lines": 3/);
      assert.deepEqual(refused.next, [next.id], "the other places are there");
      assert.equal(text(), taken);
      await shows("use(m);");
      // The same code again is no new code.
      assert.equal((await pair(["go"], { ...again, code: "type(m);\n\nuse(m);" })).suggestion, "shows");
      // Code that starts with theirs goes on from there.
      assert.equal((await pair(["go"], { ...again, code: "type(m);\n\nuse(m, 1);" })).suggestion, "shows");
      await shows("use(m, 1);");
      // The answer to the refusal changes their line. The student decides with Tab.
      const change = { ...again, code: "type(m, 2);\n\nuse(m, 2);", where: "replace", at: refused.theirs.at, lines: refused.theirs.lines };
      const changed = await pair(["go"], change);
      assert.equal(changed.suggestion, "shows", JSON.stringify(changed));
      assert.equal(changed.notes, undefined);
      assert.deepEqual(app.session!.mark!.old, { from: 3, to: 5 });
      await shows("\n  type(m, 2);\n\n  ");
      await key("Tab");
      await shows("use(m, 2);");
      // The agent sends the current place again with others, as it often does.
      assert.equal((await pair(["go"], [change, next])).suggestion, "shows");
      await shows("use(m, 2);");
      await key("Tab");
      await until("each line one time", () => text().match(/type\(/g)?.length === 1 && text().match(/use\(/g)?.length === 1 && text().includes("  type(m, 2);\n\n  use(m, 2);"));
    },
  ],
  [
    "the student takes more of the old code before the agent answers the refusal",
    async () => {
      await go({ ...before, code: "one(m);\n\ntwo(m);\n\nthree(m);" }, { text: FILE });
      await key("Tab");
      await shows("two(m);\n\n  ");
      const again = { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file: `src/w${count}.mjs`, ...before };
      const first = await pair(["go"], { ...again, code: "one(m, 2);\n\ntwo(m, 2);" });
      assert.equal(first.theirs.lines, 3);
      await key("Tab");
      await shows("three(m);");
      const rest = await pair(["go"], { ...again, code: "two(m, 2);", continues: true });
      assert.deepEqual([rest.theirs?.code, rest.theirs?.lines], ["  one(m);\n\n  two(m);\n\n  ", 5]);
      const all = { ...again, code: "one(m, 2);\n\ntwo(m, 2);", where: "replace", at: first.theirs.at };
      await key("Tab");
      await until("three", () => text().includes("three(m);"));
      // The same place again says nothing about the lines.
      await pair(["go"], { ...again, code: "one(m);\n\ntwo(m);\n\nthree(m);" });
      const old = await pair(["go"], { ...all, lines: rest.theirs.lines });
      assert.equal(old.theirs?.lines, 5);
      assert.equal((await pair(["go"], { ...all, lines: 5 })).suggestion, "shows");
      await key("Tab");
      await shows("two(m, 2);");
      await key("Tab");
      await until("the new code", () => text() === "function run(m) {\n  open();\n\n  one(m, 2);\n\n  two(m, 2);\n  send(m);\n}\n");
    },
  ],
  [
    "a deletion: Tab deletes the marked lines, and one undo brings them back",
    async () => {
      const gone = "function run(m) {\n  open();\n\n}\n";
      const place = { at: { text: "send(m);", line: 4 }, where: "delete" };
      await go(place, { text: FILE });
      await until("the mark", () => app.session!.mark!.old?.from === 3 && app.session!.mark!.old.to === 3);
      assert.equal(await ghost(), "");
      assert.equal((await pair(["look"])).suggestion, "shows");
      await drain();
      await sleep(300);
      await key("Tab");
      await until("no line", () => text() === gone);
      await until("no mark", () => app.session!.mark?.old === undefined);
      const [event] = await drain();
      assert.deepEqual([event.type, event.complete, "code" in event], ["finished", true, false]);
      assert.equal((await pair(["look"])).suggestion, "complete: the lines are gone");
      // Tab is the usual Tab again.
      await key("Tab");
      await until("a tab", () => text() !== gone && text().replace(/[ \t]/g, "") === gone.replace(/[ \t]/g, ""));
      await undo();
      await until("no tab", () => text() === gone);
      await undo();
      await until("the line", () => text() === FILE);
      await until("the mark again", () => app.session!.mark!.old?.from === 3);
      await sleep(300);
      await key("Tab");
      await until("no line again", () => text() === gone);
    },
  ],
  [
    "a deletion of several lines, at the end of a file, in parts, and only at the place",
    async () => {
      const lines = "a();\nb();\n\nc();";
      await go({ at: { text: "b();", line: 2 }, where: "delete", lines: 3 }, { text: lines });
      await until("the mark", () => app.session!.mark!.old?.from === 1 && app.session!.mark!.old.to === 3);
      await sleep(300);
      await key("Tab");
      await until("the rest", () => text() === "a();");
      await undo();
      await until("the lines", () => text() === lines);
      await until("the mark again", () => app.session!.mark!.old?.from === 1 && app.session!.mark!.old.to === 3);
      // Away from the lines, Tab is the usual Tab.
      editor().selection = new vscode.Selection(0, 0, 0, 0);
      await sleep(300);
      await key("Tab");
      await until("a tab", () => /^\s+a\(\);\nb/.test(text()));
      await undo();
      // One line by hand, and the rest with Tab.
      editor().selection = new vscode.Selection(1, 0, 1, 0);
      await vscode.commands.executeCommand("editor.action.deleteLines");
      await until("two lines", () => text() === "a();\n\nc();");
      await until("the mark of the rest", () => app.session!.mark!.old?.from === 2);
      assert.equal((await pair(["look"])).written, "part");
      editor().selection = new vscode.Selection(2, 2, 2, 2);
      await sleep(300);
      await key("Tab");
      await until("one line", () => text().trim() === "a();");
      assert.equal((await pair(["look"])).written, "all");
    },
  ],
  [
    "the student keeps a line in another version: the same place again does not mark it, for a deletion and a replace",
    async () => {
      for (const place of [{ where: "delete" }, { where: "replace", code: "stop(m);" }]) {
        await go({ at: { text: "send(m);", line: 4 }, ...place }, { text: FILE });
        await until("the mark", () => app.session!.mark!.old?.from === 3);
        editor().selection = new vscode.Selection(3, 2, 3, 2);
        await sleep(300);
        await keys("await ");
        const mine = FILE.replace("send(m);", "await send(m);");
        await until("the text", () => text() === mine);
        await pair(["go"], { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file: `src/w${count}.mjs`, at: { text: "send(m);", line: 4 }, ...place });
        await sleep(300);
        assert.equal(app.session!.mark!.old, undefined);
        assert.equal((await pair(["look"])).written, "other");
        assert.equal(text(), mine);
      }
    },
  ],
  [
    "the place becomes a deletion while the cursor is in its lines",
    async () => {
      const place = { at: { text: "send(m);", line: 4 }, where: "replace", code: "stop(m);" };
      await go(place, { text: FILE });
      await shows("\n  stop(m);");
      await pair(["go"], { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file: `src/w${count}.mjs`, at: place.at, where: "delete" });
      await shows("");
      await sleep(300);
      await key("Tab");
      await until("no line", () => text() === "function run(m) {\n  open();\n\n}\n");
    },
  ],
  [
    "new code for a file that the student closed",
    async () => {
      await go({ ...before, code: "one(m);\n\ntwo(m);" }, { text: FILE });
      await shows("\n  one(m);\n\n  ");
      await key("Tab");
      await shows("two(m);");
      const { document } = editor();
      await document.save();
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      // VS Code keeps the file for 3 minutes, or until 50 others are open.
      for (let i = 0; i < 60; i++) {
        const small = path.join(base, `small-${i}.txt`);
        fs.writeFileSync(small, "x");
        await vscode.workspace.openTextDocument(small);
      }
      await wait("a closed file", () => document.isClosed, undefined, 60_000);
      const again = { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file: `src/w${count}.mjs`, ...before };
      const refused = await pair(["go"], { ...again, code: "one(m, 2);\n\ntwo(m, 2);" });
      assert.match(refused.suggestion, /^refused/);
      assert.equal((await pair(["go"], { ...again, code: "two(m, 2);", continues: true })).suggestion, "shows");
      app.panel.onMessage({ type: "go" });
      await wait("the file", async () => editor()?.document.uri.fsPath === document.uri.fsPath && (await keyboardInEditor()));
      await until("the rest", async () => (seen = await ghost()).includes("two(m, 2);"));
      await key("Tab");
      await until("each line one time", () => text().includes("two(m, 2);") && text().match(/one\(/g)?.length === 1 && text().match(/two\(/g)?.length === 1);
    },
  ],
  [
    "the rest can look like the start with other names, and it can have the TODO comment again",
    async () => {
      const first = { ...before, todo: "check the limit", code: "const first = read(m);\nuse(first);" };
      await go(first, { text: FILE });
      await key("Enter");
      await keys("// TODO: check the limit");
      await key("Enter");
      await keys("const first = read(m);");
      await key("Enter");
      await keys("keep(first);");
      await key("Escape");
      const again = { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file: `src/w${count}.mjs`, ...first };
      const answer = await pair(["go"], { ...again, code: "const second = read(m);\nuse(second);", continues: true });
      assert.equal(answer.suggestion, "shows", JSON.stringify(answer));
      await shows("\n  const second = read(m);\n  use(second);");
      await key("Tab");
      const all = "  // TODO: check the limit\n  const first = read(m);\n  keep(first);\n  const second = read(m);\n  use(second);\n  send(m);";
      await until("all lines", () => text().includes(all));
      // The same place again, after the rest is there.
      await pair(["go"], { ...again, code: "const second = read(m);\nuse(second);", continues: true });
      await sleep(300);
      assert.equal(await ghost(), "");
      assert.ok(text().includes(all));
      assert.equal((await pair(["look"])).suggestion, "complete: all code is there");
      await reload();
      assert.equal(await ghost(), "");
      assert.equal((await pair(["look"])).written, "all");
    },
  ],
  [
    "a reload finds the rest between brackets again, and it shows nothing when the text is another one",
    async () => {
      await go({ ...before, code: "if (m) {\n  one(m);\n}" }, { text: FILE });
      await key("Enter");
      await keys("if (m) {");
      await key("Enter");
      await keys("mine(m);");
      await key("Escape");
      const again = { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file: `src/w${count}.mjs`, ...before, code: "two(m);\n}", continues: true };
      assert.equal((await pair(["go"], again)).suggestion, "shows");
      const grey = "\n    two(m);";
      await until("the rest", async () => (seen = await ghost()).startsWith(grey));
      await sleep(700);
      await reload();
      await until("the rest again", async () => (seen = await ghost()).startsWith(grey));
      await key("Tab");
      const all = "  if (m) {\n    mine(m);\n    two(m);\n  }\n  send(m);";
      await until("all lines", () => text().includes(all));
      await sleep(700);
      await reload();
      assert.equal(await ghost(), "");
      assert.equal((await pair(["look"])).written, "all");
      // Something else changed the file.
      const { kept } = (app.session as any).state;
      await reload({ ...kept, hash: "other" });
      assert.equal(await ghost(), "");
      assert.ok(text().includes(all));
    },
  ],
  [
    "a reload after an own version, and after the end of the session: new code does not come beside it",
    async () => {
      for (const again of [reload, async () => {
        await pair(["end"]);
        await sleep(300);
        app.session!.hello();
        await sleep(500);
      }]) {
        await go({ ...before, code: "one(m);\n\ntwo(m);" }, { text: FILE });
        await key("Enter");
        await keys("one(m, 9);");
        await key("Escape");
        await sleep(700);
        await again();
        assert.equal((await pair(["look"])).written, "other");
        const place = { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file: `src/w${count}.mjs`, ...before };
        const refused = await pair(["go"], { ...place, code: "one(m, 3);\n\ntwo(m, 3);" });
        assert.equal(refused.theirs?.code, "  one(m, 9);", JSON.stringify(refused));
      }
    },
  ],
  [
    "the rest in a new file goes on after the student saves it at once",
    async () => {
      const file = `src/w${count + 1}.mjs`;
      await go({ code: "one();\n\ntwo();" }, { file });
      await key("Tab");
      await shows("two();");
      const answer = await pair(["go"], { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file, code: "three();\n\nfour();", continues: true });
      assert.equal(answer.suggestion, "shows", JSON.stringify(answer));
      await until("the rest", async () => (seen = await ghost()).includes("three();"));
      await key("Tab");
      await key("s", { cmd: true });
      // VS Code opens another document for the saved file, and its first grey text can still be from the old one.
      await until("a file on the disk", () => fs.existsSync(path.join(folder, "gateway", file)) && editor()?.document.isUntitled === false);
      await sleep(300);
      await until("the last block", async () => (seen = await ghost()).includes("four();"));
      await key("Tab");
      await until("each line one time", () => ["one", "three", "four"].every((name) => text().split(`${name}();`).length === 2));
    },
  ],
  [
    "the agent corrects only the line number: the mark and the grey text go to that line",
    async () => {
      const lines = "a();\nx();\nb();\nx();\n";
      for (const more of [{ where: "delete" }, { where: "before", code: "new(m);" }]) {
        await go({ at: { text: "x();", line: 2 }, ...more }, { text: lines });
        const again = { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file: `src/w${count}.mjs`, at: { text: "x();", line: 4 }, ...more };
        assert.equal((await pair(["go"], again)).suggestion, "shows");
        app.panel.onMessage({ type: "go" });
        await until("the cursor", () => editor().selection.active.line >= 2);
        await sleep(400);
        await key("Tab");
        const wanted = more.where === "delete" ? "a();\nx();\nb();\n" : "a();\nx();\nb();\nnew(m);\nx();\n";
        await until("the change at the right line", () => text() === wanted);
      }
    },
  ],
  [
    "a reload in the middle of a deletion marks no other lines",
    async () => {
      const lines = "a();\nb();\nc();\nz();\nb();\n";
      await go({ at: { text: "b();", line: 2 }, where: "delete", lines: 2 }, { text: lines });
      await until("the mark", () => app.session!.mark!.old?.to === 2);
      editor().selection = new vscode.Selection(1, 0, 1, 0);
      await vscode.commands.executeCommand("editor.action.deleteLines");
      await until("three lines", () => text() === "a();\nc();\nz();\nb();\n");
      await sleep(700);
      const { kept } = (app.session as any).state;
      await reload();
      assert.deepEqual(app.session!.mark!.old, { from: 1, to: 1 });
      await reload({ ...kept, hash: "other" });
      assert.equal(app.session!.mark?.old, undefined);
    },
  ],
  [
    "a deletion with a question: the mark comes after the answer",
    async () => {
      await go({ at: { text: "send(m);", line: 4 }, where: "delete", ask: "Do we still need it?" }, { text: FILE });
      await until("the question", async () => (await card()).includes("Do we still need it?"));
      assert.equal(app.session!.mark!.old, undefined);
      await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
      await until("the keyboard in the editor", keyboardInEditor);
      await sleep(300);
      await key("Tab");
      await until("a tab", () => /send\(m\);\s*\n/.test(text()) && text() !== FILE);
      await undo();
      await click("Show me");
      await until("the mark", () => app.session!.mark!.old?.from === 3);
      await until("the keyboard in the editor", keyboardInEditor);
      await sleep(300);
      await key("Tab");
      await until("no line", () => text() === "function run(m) {\n  open();\n\n}\n");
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
    "a key decision: the student answers in the text box, and the grey text waits for the reply",
    async () => {
      const answer = await go({ ...before, ask: "Who wins?", code: "a();" }, { text: FILE });
      assert.equal(answer.place, `w${count - 1}`);
      await until("the question", async () => (await card()).includes("Who wins?"));
      const page = await webview("textarea");
      const hint = (): Promise<string> => page.evaluate("doc.querySelector('textarea').placeholder");
      assert.equal(await hint(), "Answer, or ask something");
      assert.equal(await ghost(), "");
      assert.match((await pair(["look"])).suggestion, /^waits/);
      await drain();
      await page.send("Input.insertText", { text: "The gateway." });
      await press(page, "Enter");
      const [event] = await drain();
      assert.deepEqual([event.type, event.text, event.answers], ["message", "The gateway.", `w${count}`]);
      assert.equal(text(), FILE);
      await until("the note", async () => (await card()).includes("The code shows when Claude replies."));
      assert.equal(await hint(), "Write to Claude");
      // This crosses with the answer, so it is not a reply to it.
      await pair(["say"], "Look at the empty line first.");
      await sleep(300);
      assert.equal(await ghost(), "");
      await read();
      await pair(["say"], "Good.");
      await shows("\n  a();");
      await until("the keyboard in the editor", keyboardInEditor);
      assert.equal((await card()).includes("Show me"), false);
      // The question goes into the conversation when the student goes on. The card shows it before that.
      const asked = (): Promise<string> => page.evaluate("[...doc.querySelectorAll('.asked')].filter((n) => n.offsetParent).pop()?.textContent ?? ''");
      assert.notEqual(await asked(), "Who wins?");
      app.panel.onMessage({ type: "next" });
      await until("the question in the conversation", async () => (await asked()) === "Who wins?");
      const finished = (await drain()).filter((e) => e.type === "finished").pop();
      assert.equal(finished.question, "answered");
    },
  ],
  [
    "a key decision: a question back keeps the code away, and new code after an answer shows at once",
    async () => {
      await go({ ...before, ask: "Which code wins?", code: "a();" }, { text: FILE });
      app.panel.onMessage({ type: "say", text: "Which codes are there?" });
      await read();
      await pair(["say", "--keep-question"], "There are two: a and b.");
      await until("the open question", () => app.panel.state.place?.isHidden && !app.panel.state.place.isAnswered);
      await sleep(300);
      assert.equal(await ghost(), "");
      assert.equal(await keyboardInBox(), true);
      // Without a new message, a message of the agent is not a reply.
      await pair(["say"], "I like a.");
      await sleep(300);
      assert.equal(await ghost(), "");
      app.panel.onMessage({ type: "say", text: "Then b." });
      const again = { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file: `src/w${count}.mjs`, ...before, ask: "Which code wins?" };
      assert.match((await pair(["go"], { ...again, code: "a(1);" })).suggestion, /^waits/);
      await read();
      assert.match((await pair(["go"], { ...again, code: "a(1);" })).suggestion, /^waits/);
      assert.equal((await pair(["go"], { ...again, code: "b();" })).suggestion, "shows");
      await shows("\n  b();");
      await until("the keyboard in the editor", keyboardInEditor);
    },
  ],
  [
    "a key decision: a reworded question, no question, and Next before the reply",
    async () => {
      const again = (change: object): object => ({ id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file: `src/w${count}.mjs`, ...before, ask: "a or b?", code: "a();", ...change });
      await go({ ...before, ask: "a or b?", code: "a();" }, { text: FILE });
      app.panel.onMessage({ type: "say", text: "b" });
      await read();
      assert.match((await pair(["go"], again({ ask: "a or b? You said b.", code: "b();" }))).suggestion, /^waits/);
      await pair(["say"], "Good.");
      await shows("\n  b();");
      await until("the keyboard in the editor", keyboardInEditor);
      // Another question after that hides the code again.
      assert.match((await pair(["go"], again({ ask: "And c?", code: "b();" }))).suggestion, /^waits/);

      await go({ ...before, ask: "a or b?", code: "a();" }, { text: FILE });
      app.panel.onMessage({ type: "say", text: "b" });
      await read();
      await pair(["go"], again({ ask: "", code: "b();" }));
      await shows("\n  b();");
      await until("the keyboard in the editor", keyboardInEditor);

      await go({ ...before, ask: "a or b?", code: "a();" }, { text: FILE });
      app.panel.onMessage({ type: "say", text: "b" });
      await read();
      assert.equal(app.panel.state.place!.isHidden, true);
      app.panel.onMessage({ type: "next" });
      await until("the code of the place that they left", () => !app.panel.state.place!.isHidden && app.panel.state.waits);
      await pair(["say"], "Good.");
      await sleep(400);
      assert.equal(await keyboardInBox(), true);
      assert.equal(app.panel.state.offered, false);

      // They leave without an answer, and write after that.
      await go({ ...before, ask: "a or b?", code: "a();" }, { text: FILE });
      app.panel.onMessage({ type: "next" });
      await until("the wait", () => app.panel.state.waits);
      app.panel.onMessage({ type: "say", text: "Are you there?" });
      await until("the code", () => !app.panel.state.place!.isHidden);
    },
  ],
  [
    "a key decision: the reply does not take the student away from another file, or from a message",
    async () => {
      await go({ ...before, ask: "Who wins now?", code: "a();" }, { text: FILE });
      const place = editor().document.uri;
      app.panel.onMessage({ type: "say", text: "I look at the config first." });
      await read();
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(folder, "gateway/src/config.mjs")), { preview: false });
      await pair(["say"], "Good.");
      await until("the offer", () => app.panel.state.offered && !app.panel.state.place!.isHidden);
      assert.match(editor().document.uri.fsPath, /config\.mjs$/);
      await click("Go there");
      await until("the place", () => editor().document.uri.fsPath === place.fsPath);
      await shows("\n  a();");

      await go({ ...before, ask: "Who wins then?", code: "a();" }, { text: FILE });
      const page = await webview("textarea");
      app.panel.onMessage({ type: "say", text: "The gateway." });
      await read();
      await page.send("Input.insertText", { text: "And" });
      await sleep(200);
      await pair(["say"], "Good.");
      await shows("\n  a();");
      assert.equal(await keyboardInBox(), true);
      await page.evaluate("(() => { const box = doc.querySelector('textarea'); box.value = ''; box.dispatchEvent(new Event('input')); })()");
    },
  ],
  [
    "a replacement that starts with the old text is complete, and the next block follows",
    async () => {
      const file = "function run(m) {\n  const a = load(m)\n  return a\n}\n";
      await go({ at: { text: "const a = load(m)", line: 2 }, where: "replace", lines: 1, code: "const a = load(m) ?? none(m)\n\nlog(a)" }, { text: file });
      await shows("\n  const a = load(m) ?? none(m)\n\n  ");
      await key("Tab");
      await shows("log(a)");
      await undo();
      await until("the old line", () => text() === file);
      assert.deepEqual(app.session!.mark!.old, { from: 1, to: 1 });
      await shows("\n  const a = load(m) ?? none(m)\n\n  ");
      await drain();
      await key("Tab");
      await shows("log(a)");
      await key("Tab");
      await has("function run(m) {\n  const a = load(m) ?? none(m)\n\n  log(a)|\n  return a\n}\n");
      const finished = (await drain()).filter((e) => e.type === "finished");
      assert.deepEqual(finished.map((e) => [e.complete, "code" in e]), [[true, false]]);
    },
  ],
  [
    "a replacement never leaves the old line beside the new one",
    async () => {
      const place = { at: { text: "send(m);", line: 4 }, where: "replace", lines: 1, code: "check(m, 1);" };
      await go(place, { text: FILE });
      await shows("\n  check(m, 1);");
      await keys("c");
      // This changes the old line, so there is nothing to replace.
      await shows("");
      await key("Backspace");
      await shows("\n  check(m, 1);");
      await keys(" ");
      await shows("\n  check(m, 1);");
      await key("Tab");
      await has("function run(m) {\n  open();\n\n  check(m, 1);|\n}\n");
      await until("the end", () => app.panel.state.place!.isFinished);
    },
  ],
  [
    "similar code beside the place is not the code of the place",
    async () => {
      const file = "const [open, setOpen] = useState(false);\nconst [busy, setBusy] = useState(false);\nrun();\n";
      await go({ at: { text: "const [open, setOpen] = useState(false);", line: 1 }, code: "const [error, setError] = useState(false);" }, { text: file });
      await shows("\nconst [error, setError] = useState(false);");
      assert.equal(app.panel.state.place!.isFinished, false);
    },
  ],
  [
    "a new file in a repository behind a link goes on after the save",
    async () => {
      const real = path.join(base, "elsewhere");
      const link = path.join(folder, "gateway");
      fs.renameSync(link, real);
      fs.symlinkSync(real, link);
      try {
        await go({ code: "export const a = 1;\n\nexport const b = 2;\n" }, { file: "src/linked.mjs" });
        await shows("export const a = 1;\n\n");
        await key("Tab");
        await shows("export const b = 2;");
        await vscode.commands.executeCommand("workbench.action.files.save");
        await until("the file", () => !editor().document.isUntitled);
        await shows("export const b = 2;");
        await key("Tab");
        await until("the end", () => app.panel.state.place!.isFinished);
        const { changes } = await pair(["look"]);
        assert.equal(changes.match(/^\+\+\+ .*linked\.mjs$/gm).length, 1);
      } finally {
        fs.rmSync(link);
        fs.renameSync(real, link);
      }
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
let files = 0;
/** One more file for VS Code to open. */
async function small(): Promise<string> {
  const file = path.join(base, `small-${++files}.txt`);
  await fs.promises.writeFile(file, "x");
  return file;
}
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
      await read();
      assert.doesNotMatch(draft(), /answer\(/);
      await pair(["say"], "Good.");
      await until("the draft with code", () => draft().endsWith("\n\nanswer();\n"));
      const isDraft = (uri: vscode.Uri): boolean => uri.fsPath.includes("/drafts/");
      // The text is on the disk a moment before the editor knows it.
      await until("the end of the save", () => vscode.workspace.textDocuments.every((d) => !isDraft(d.uri) || !d.isDirty));
      assert.deepEqual(vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputText && isDraft(t.input.uri)), []);
      assert.deepEqual(vscode.workspace.textDocuments.filter((d) => isDraft(d.uri)).map((d) => [d.uri.fsPath, d.isDirty, d.getText()]), [[DRAFT, false, draft()]]);
      await until("the keyboard in the editor", keyboardInEditor);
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
    "VS Code closes the draft at any moment, and the draft still gets each change",
    async () => {
      await go({ ...before, code: "answer();" }, { text: FILE });
      // VS Code closes the oldest document without a tab when there are too many.
      const fill = async (): Promise<void> => {
        for (let k = 0; k < 60; k++) await vscode.workspace.openTextDocument(await small());
      };
      for (const pause of [0, 0, 300, 600, 750]) {
        // The file is new each time, so the same document gets edits soon after it opens.
        await setting("supercomplete.draftFile", false);
        await until("the end of the draft", () => !fs.existsSync(DRAFT));
        await setting("supercomplete.draftFile", undefined);
        await until("the new draft", () => draft().includes("answer();"));
        const filled = fill();
        await sleep(pause);
        const agreed = `Round ${++files}`;
        await pair(["plan"], { ...plan, agreed: [agreed] });
        await until("the change", () => draft().includes(agreed));
        await filled;
        await until("the change, still", () => draft().includes(agreed));
      }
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
      // The student writes nothing, and the agent still gets the events. Without them, the mark would stay each time.
      const { events } = await pair(["wait"]);
      assert.deepEqual(events.slice(-2).map((e: any) => [e.type, e.written]), [["finished", "other"], ["next", undefined]]);
      assert.deepEqual((await pair(["wait", "--timeout", "0.3"])).events, []);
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

// Its draft has no extension, so it comes after the tests of the drafts.
tests.push(
  [
    "the agent does not get what the student writes in a file with secrets",
    async () => {
      await go({ at: { text: "PORT=1", line: 1 }, code: "API_KEY=your-key" }, { file: ".env", text: "PORT=1\n" });
      await drain();
      await key("Enter");
      await keys("API_KEY=my-real-secret");
      await until("the text", () => text().includes("my-real-secret"));
      const look = await pair(["look"]);
      assert.equal(look.written, "other");
      const more = { id: `w${count}`, title: "A place", why: "A reason.", repo: "gateway", file: ".env", at: { text: "PORT=1", line: 1 }, code: "OTHER=1" };
      const refused = await pair(["go"], more);
      assert.match(refused.suggestion, /^refused/);
      assert.deepEqual(refused.theirs, { line: 2, lines: 1 });
      app.panel.onMessage({ type: "suggest" });
      app.panel.onMessage({ type: "next" });
      const events = await drain();
      assert.deepEqual(events.filter((e) => e.written).map((e) => [e.type, e.written]), [["suggest", "other"], ["finished", "other"]]);
      assert.doesNotMatch(JSON.stringify([look, refused, events]), /my-real/);
      const onDisk = (): string => fs.readFileSync(path.join(folder, "state.json"), "utf8");
      assert.doesNotMatch(onDisk(), /my-real/);
      await go({ at: { text: "PORT=1", line: 1 }, where: "delete", lines: 2 }, { file: ".env" });
      await until("the mark", () => app.session!.mark?.old?.to === 1);
      await sleep(700);
      assert.doesNotMatch(onDisk(), /my-real/);
    },
  ],
);

const only = process.env.SUPERCOMPLETE_ONLY;
if (only) tests.splice(0, tests.length, ...tests.filter(([name]) => new RegExp(only).test(name)));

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
