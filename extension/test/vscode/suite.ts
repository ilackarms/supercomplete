import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { App } from "../../src/extension";
import { base, folder, pair, pending, places, plan, run as start, sleep, until as wait, type Run } from "./pair";
import { ghost, key, keyboardInBox, keyboardInEditor, press, type, webview } from "./window";
import * as write from "./write";

const file = (name: string): string => path.join(folder, name);
const talk = (): any[] => fs.readFileSync(file("talk.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const active = (): vscode.TextEditor => vscode.window.activeTextEditor!;
const activeFile = (): string => path.relative(folder, active()?.document.uri.fsPath ?? "/");
const panelPage = (): ReturnType<typeof webview> => webview("textarea");
const click = async (label: string): Promise<void> => {
  const page = await panelPage();
  const found = await page.evaluate(`(() => { const b = [...doc.querySelectorAll("button")].find((b) => b.textContent === ${JSON.stringify(label)} && b.offsetParent && !b.disabled); b?.click(); return !!b; })()`);
  assert.equal(found, true, `There is no button "${label}".`);
};

let app: App;

const until = (what: string, check: () => unknown): Promise<void> =>
  wait(what, check, () => `${JSON.stringify(app.panel.items.slice(-4))}\n${JSON.stringify(app.panel.state)}\n${activeFile()}`);

async function listen(): Promise<Run> {
  const run = start(["wait"]);
  await until("a pair wait", () => app.panel.state.link === "listening");
  return run;
}
const events = async (run: Run): Promise<any[]> => (await run.done).events;

async function openFile(name: string, line: number): Promise<vscode.TextEditor> {
  const editor = await vscode.window.showTextDocument(vscode.Uri.file(file(name)), { preview: false });
  editor.selection = new vscode.Selection(line - 1, 0, line - 1, 0);
  await until("the keyboard in the editor", keyboardInEditor);
  // VS Code sets the cursor in its own time.
  await sleep(200);
  return editor;
}

const first: [string, () => Promise<void>][] = [
  [
    "the window opens with the repositories and the panel, and says what is missing",
    async () => {
      await until("a session", () => app.session && app.panel.isVisible);
      assert.deepEqual(vscode.workspace.workspaceFolders!.map((f) => f.name), ["gateway", "agent"]);
      assert.match(JSON.stringify(app.panel.items[0]), /console \(.*rate-limit\/console\)/);
      const page = await panelPage();
      await until("the link status", async () => (await page.evaluate("doc.querySelector('.link').textContent")).startsWith("Claude is not connectedWrite “continue” in the chat"));
      assert.equal(await page.evaluate("doc.querySelector('.buttons .main').disabled"), true);
    },
  ],
  [
    "the plan shows in small form, and as a picture only when the student asks",
    async () => {
      await pair(["plan"], plan);
      const page = await panelPage();
      await until("the plan", async () => (await page.evaluate("doc.querySelectorAll('.parts li').length")) === 3);
      assert.equal(await page.evaluate("doc.querySelector('.parts .now .details').children.length"), 2);
      assert.equal(app.panel.state.link, "working");
      assert.equal(app.page.isVisible, false);
      await click("Open the picture");
      await until("the picture", async () => (await (await webview(".sketch")).evaluate("doc.querySelectorAll('svg path').length")) === 2);
      await assert.rejects(pair(["plan"], { goal: "x", parts: [] }), /The plan did not change\. parts needs 2 to 6/);
      assert.equal(app.panel.state.plan!.goal, plan.goal);
    },
  ],
  [
    "a place waits for Start, and Start goes there with the mark and the cursor",
    async () => {
      const answer = await pair(["go"], [places.loop, places.send]);
      assert.deepEqual(answer.next, ["gateway-loop", "send"]);
      assert.equal(answer.place, null);
      assert.equal("suggestion" in answer, false);
      assert.match(answer.notes[0], /line 23/);
      assert.equal(app.panel.state.place, undefined);
      const waiting = await listen();
      await click("Start");
      assert.deepEqual((await events(waiting)).map((e) => e.type), ["started"]);
      await until("the place", () => activeFile() === "gateway/src/gateway.mjs" && app.session!.mark);
      assert.deepEqual(app.session!.mark!.range, { from: 24, to: 24 });
      const page = await panelPage();
      // The place has a question, and the student answers it first.
      await until("the keyboard in the text box", keyboardInBox);
      // "before" gives the empty line above the place.
      await until("the cursor", () => active().selection.active.line === 23);
      await until("the card", async () => (await page.evaluate("doc.querySelector('.place').textContent")).includes("What must the client know when we refuse?"));
      assert.equal(vscode.workspace.getConfiguration("editor").get("smoothScrolling"), true);
    },
  ],
  [
    "Next goes at once when the place is ready, and else as soon as it comes",
    async () => {
      const waiting = await listen();
      await click("Next");
      await until("the second place", () => activeFile() === "agent/src/send.mjs" && app.session!.mark?.range.from === 22);
      assert.deepEqual(app.session!.mark!.range, { from: 22, to: 23 });
      // The agent knows since the start that no more places come after this one, so these events wait.
      await sleep(500);
      assert.equal(app.panel.state.link, "listening");
      await click("Next");
      const all = await events(waiting);
      assert.deepEqual(all.map((e) => [e.type, e.place]), [["finished", "gateway-loop"], ["next", "gateway-loop"], ["finished", "send"], ["next", "send"]]);
      assert.deepEqual([all[0].complete, all[1].to, all[3].to], [false, "send", undefined]);
      const page = await panelPage();
      await until("the note", async () => (await page.evaluate("doc.querySelector('.place').textContent")) === "Claude prepares the next place");
      const answer = await pair(["go"], places.limiter);
      assert.equal(answer.moved, true);
      assert.match(answer.notes[0], /does not exist yet/);
      await until("the new file", () => activeFile() === "gateway/src/limiter.mjs");
      assert.equal(active().document.isUntitled, true);
      assert.equal(fs.existsSync(file("gateway/src/limiter.mjs")), false);
    },
  ],
  [
    "the view does not move while the student types, and a button goes there",
    async () => {
      await click("Next");
      await openFile("gateway/src/config.mjs", 1);
      await type("x");
      await until("the text", () => active().document.isDirty);
      await sleep(4_200);
      const before = active().selection.active;
      await pair(["go"], places.loop);
      await until("the offer", () => app.panel.state.offered);
      assert.equal(activeFile(), "gateway/src/config.mjs");
      assert.deepEqual(active().selection.active, before);
      assert.equal(await keyboardInEditor(), true);
      await click("Go there");
      await until("the place", () => activeFile() === "gateway/src/gateway.mjs" && !app.panel.state.offered);
      const config = vscode.workspace.textDocuments.find((d) => d.uri.fsPath.endsWith("config.mjs"))!;
      await vscode.window.showTextDocument(config);
      await vscode.commands.executeCommand("workbench.action.files.revert");
    },
  ],
  [
    "a message goes to the chat as it was written, with the place where the student is",
    async () => {
      await openFile("gateway/src/gateway.mjs", 25);
      const waiting = await listen();
      const page = await panelPage();
      await vscode.commands.executeCommand("supercomplete.write");
      const isInBox = (): Promise<boolean> => page.evaluate("doc.activeElement?.tagName === 'TEXTAREA'");
      await until("the keyboard in the text box", isInBox);
      const long = `"quotes" 'and' \`ticks\` 👩‍💻 ${"é🙂 ".repeat(9_000)}`;
      assert.ok(Buffer.byteLength(long) > 50_000);
      await page.send("Input.insertText", { text: long });
      await press(page, "Enter", true);
      await page.send("Input.insertText", { text: "two" });
      await press(page, "Enter");
      const event = (await events(waiting)).pop();
      assert.equal(event.text, `${long}\ntwo`);
      assert.equal(event.at, "gateway/src/gateway.mjs:25");
      assert.equal(talk().pop().text, event.text);
      assert.equal(await isInBox(), true);
      assert.equal(await page.evaluate("doc.querySelector('textarea').value"), "");
      await until("the status", async () => (await page.evaluate("doc.querySelector('.link').textContent")) === "Claude is working");
    },
  ],
  [
    "a new place does not take the keyboard from a message that the student writes",
    async () => {
      await click("Next");
      const page = await panelPage();
      await vscode.commands.executeCommand("supercomplete.write");
      await until("the text box", () => page.evaluate("doc.activeElement?.tagName === 'TEXTAREA'"));
      await page.send("Input.insertText", { text: "half a" });
      await sleep(100);
      await pair(["go"], places.send);
      await until("the place", () => activeFile() === "agent/src/send.mjs");
      await sleep(300);
      assert.equal(await keyboardInEditor(), false);
      assert.equal(await page.evaluate("doc.querySelector('textarea').value"), "half a");
      await page.evaluate("(() => { const box = doc.querySelector('textarea'); box.value = ''; box.dispatchEvent(new Event('input')); })()");
    },
  ],
  [
    "an answer shows as text, and it cannot make HTML, images or command links",
    async () => {
      await pair(["say"], 'Because `deliver` is here. <img src=x onerror=alert(1)> [x](command:workbench.action.quit) ![x](https://evil.example/a) <b>b</b>');
      const page = await panelPage();
      await until("the answer", async () => (await page.evaluate("doc.querySelector('.talk').textContent")).includes("<b>b</b>"));
      assert.equal(await page.evaluate("doc.querySelectorAll('.talk img, .talk b, .talk a[href^=command]').length"), 0);
      assert.equal(await page.evaluate("[...doc.querySelectorAll('.talk .agent')].pop().querySelector('code').textContent"), "deliver");
    },
  ],
  [
    "look shows the screen and only what changed since the last look",
    async () => {
      const editor = await openFile("agent/src/send.mjs", 24);
      await pair(["look"]);
      await type("  // my line\n");
      await until("the text", () => editor.document.isDirty);
      editor.selection = new vscode.Selection(0, 0, 1, 0);
      await sleep(200);
      const look = await pair(["look"]);
      assert.equal(look.file, "agent/src/send.mjs");
      assert.equal(look.place, "send");
      assert.deepEqual(look.notSaved.sort(), ["agent/src/send.mjs", "gateway/src/limiter.mjs"]);
      assert.match(look.changes, /\+ +\/\/ my line/);
      assert.match(look.visible, /^ *1  \/\*\* The gateway did not accept/);
      assert.equal(look.selection.text, "/** The gateway did not accept a message. */\n");
      assert.equal((await pair(["look"])).changes, "");
      await vscode.commands.executeCommand("workbench.action.files.revert");
    },
  ],
  [
    "Suggest something is an event with the place and the cursor",
    async () => {
      await openFile("agent/src/send.mjs", 23);
      const waiting = await listen();
      await click("Suggest something");
      const event = (await events(waiting)).pop();
      assert.deepEqual([event.type, event.place, event.at], ["suggest", "send", "agent/src/send.mjs:23"]);
    },
  ],
  [
    "a place outside the repositories is refused",
    async () => {
      for (const change of [{ file: "../../x" }, { file: "/etc/hosts" }, { repo: "console" }, { repo: "home" }]) {
        await assert.rejects(pair(["go"], { ...places.send, id: "bad", ...change }), /The places did not change/);
      }
      const { notes } = await pair(["go"], { ...places.send, at: { text: "gone();", line: 3 } });
      assert.match(notes[0], /has no line with the text/);
      await pair(["go"], places.send);
    },
  ],
  [
    "the end stops a wait, and start opens the session again",
    async () => {
      const waiting = await listen();
      await until("the draft", () => fs.existsSync(file("drafts/now.mjs")));
      await pair(["end"]);
      assert.equal((await waiting.done).ended, true);
      await until("the end of the drafts", () => !fs.existsSync(file("drafts")));
      const page = await panelPage();
      await until("the end", async () => (await page.evaluate("doc.querySelector('.link').textContent")).startsWith("The session has ended"));
      assert.equal(app.session!.mark, undefined);
      await assert.rejects(pair(["say"], "Hi"), /The session has ended/);
      // The answer to "pair start".
      const hello = app.session!.hello() as { missing: object };
      assert.deepEqual(Object.keys(hello.missing), ["console"]);
      await pair(["say"], "Welcome back");
      // The next window must find the code of the student, and go on after it.
      fs.writeFileSync(file("gateway/src/late.mjs"), "a();\nz();\n");
      await pair(["go"], { id: "late", title: "Late", why: "A reason.", repo: "gateway", file: "src/late.mjs", at: { text: "z();", line: 2 }, where: "before", code: "b();\n\nc();" });
      await click("Next");
      await until("the draft after the end", () => fs.readFileSync(file("drafts/now.mjs"), "utf8").endsWith("\n\nb();\n\nc();\n"));
      await until("the grey text", async () => (await ghost()) === "\nb();\n\n");
      await key("Tab");
      await until("the next block", async () => (await ghost()) === "c();");
      await vscode.commands.executeCommand("workbench.action.files.save");
      await until("the save", () => fs.readFileSync(file("gateway/src/late.mjs"), "utf8") === "a();\nb();\n\nz();\n" || !active().document.isDirty);
      // The next window must find this event.
      app.panel.onMessage({ type: "say", text: "Are you there?" });
    },
  ],
];

const again: [string, () => Promise<void>][] = [
  [
    "a new window has the plan, the place, the conversation and the events that wait",
    async () => {
      await until("a session", () => app.session && app.panel.isVisible);
      const { state, items } = app.panel;
      assert.equal(state.started, true);
      assert.equal(state.plan!.parts.length, 3);
      assert.equal(state.place!.title, "Late");
      assert.equal(state.link, "away");
      assert.ok(items.length > 6);
      await until("the draft in the new window", () => vscode.workspace.textDocuments.some((d) => d.uri.fsPath === file("drafts/now.mjs") && !d.isDirty && d.getText().endsWith("\n\nb();\n\nc();\n")));
      assert.equal((await pair(["wait"])).events.pop().text, "Are you there?");
      const index = items.findIndex((i) => i.type === "place");
      app.panel.onMessage({ type: "place", index });
      await until("the first place", () => activeFile() === "gateway/src/gateway.mjs");
      // Escape in the text box goes back to the code.
      const page = await panelPage();
      await page.evaluate("(() => { const box = doc.querySelector('textarea'); box.focus(); box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); })()");
      await until("the last place", () => activeFile() === "gateway/src/late.mjs");
      await until("the rest of the code", async () => (await ghost()).trim() === "c();");
      await until("the keyboard in the editor", keyboardInEditor);
      await key("Tab");
      await until("the code", () => active().document.getText().replace(/ +$/gm, "") === "a();\nb();\n\nc();\nz();\n");
      await until("the event", () => pending().length > 0);
      assert.deepEqual(pending().map((e) => [e.type, e.complete]), [["finished", true]]);
    },
  ],
];

const command: [string, () => Promise<void>][] = [
  [
    "a window without a session opens one from the list",
    async () => {
      assert.equal(app.session, undefined);
      const other = path.join(base, "sessions/other");
      fs.mkdirSync(other);
      const repos = [{ id: "gateway", path: "../rate-limit/gateway" }, { id: "gone", path: "gone" }];
      fs.writeFileSync(path.join(other, "session.json"), JSON.stringify({ version: 1, title: "Another change", repos }));
      const window = vscode.window as unknown as Record<string, unknown>;
      const commands = vscode.commands as unknown as Record<string, unknown>;
      const old = { pick: window.showQuickPick, execute: commands.executeCommand };
      const opened: unknown[][] = [];
      let labels: string[] = [];
      window.showQuickPick = async (all: any[]) => {
        labels = all.map((c) => c.label);
        return all[0];
      };
      commands.executeCommand = async (name: string, ...args: unknown[]) =>
        name === "vscode.openFolder" ? void opened.push(args) : (old.execute as (...a: unknown[]) => unknown).call(vscode.commands, name, ...args);
      try {
        await vscode.commands.executeCommand("supercomplete.open");
      } finally {
        window.showQuickPick = old.pick;
        commands.executeCommand = old.execute;
      }
      assert.deepEqual(labels.slice(0, 2), ["Another change", "Limit how fast a client can send"]);
      const [uri, how] = opened[0] as [vscode.Uri, { forceNewWindow: boolean }];
      assert.equal(uri.fsPath, path.join(other, "other.code-workspace"));
      assert.equal(how.forceNewWindow, true);
      assert.deepEqual(JSON.parse(fs.readFileSync(uri.fsPath, "utf8")).folders, [{ name: "gateway", path: file("gateway") }]);
    },
  ],
];

export async function run(): Promise<void> {
  app = await vscode.extensions.getExtension<App>("ilackarms.supercomplete")!.activate();
  let failed = 0;
  if (process.env.SUPERCOMPLETE_PHASE === "write") await write.prepare(app);
  for (const [name, test] of { first, again, command, write: write.tests }[process.env.SUPERCOMPLETE_PHASE!]!) {
    try {
      await test();
      console.log(`ok - ${name}`);
    } catch (error) {
      failed++;
      console.log(`not ok - ${name}`);
      for (const line of String((error as Error).stack).split("\n").slice(0, 30)) console.log(`| ${line.slice(0, 600)}`);
    }
    if (process.env.SUPERCOMPLETE_PHASE === "write") await write.cleanUp();
  }
  if (failed > 0) throw new Error(`${failed} tests failed.`);
}
