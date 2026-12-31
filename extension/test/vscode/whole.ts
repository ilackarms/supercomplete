/** The way of an agent from the start to the end, from outside of VS Code: open, wait, reload, close. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { base, folder, pair, places, plan, run, sleep, until } from "./pair";
import { webview, workbench } from "./window";

const code = path.join(base, "code");
const open = ["start", folder, "--code", code, "--code-arg", `--remote-debugging-port=${process.env.SUPERCOMPLETE_PORT}`];
const ok = (text: string): void => console.log(`ok - ${text}`);
const entry = (): any => {
  const name = fs.readdirSync(path.join(base, "h")).find((n) => /^[0-9a-f]{10}\.json$/.test(n));
  return JSON.parse(fs.readFileSync(path.join(base, "h", name!), "utf8"));
};
const linkIs = (text: string) => async (): Promise<boolean> => (await (await webview("textarea")).evaluate("doc.querySelector('.link').textContent")).startsWith(text);
const click = async (name: string): Promise<void> => (await webview("textarea")).evaluate(`doc.querySelector('.buttons ${name}').click()`);

/** The number of the socket file. It changes when the extension listens again. */
function socketId(): number | undefined {
  const name = fs.readdirSync(path.join(base, "h")).find((n) => n.endsWith(".sock"));
  return name === undefined ? undefined : fs.statSync(path.join(base, "h", name)).ino;
}

/** Runs "Reload Window" from the command palette. */
async function reload(): Promise<void> {
  const window = await workbench();
  await window.evaluate("document.querySelector('.monaco-workbench .part.sidebar .monaco-list')?.focus()");
  const key = async (key: string, code: number, text?: string): Promise<void> => {
    for (const type of ["keyDown", "keyUp"]) await window.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code, ...(text && { text }) });
  };
  await key("F1", 112);
  await until("the command palette", () => window.evaluate("document.activeElement?.closest('.quick-input-widget') !== null"));
  await window.send("Input.insertText", { text: "Developer: Reload Window" });
  await until("the command", () => window.evaluate("document.querySelector('.quick-input-list .monaco-list-row.focused')?.textContent.includes('Reload Window')"));
  // The window goes away before it answers.
  void key("Enter", 13, "\r").catch(() => {});
}

/** The main processes of VS Code with the profile of this test. */
function mainProcesses(): string[] {
  const { stdout } = spawnSync("pgrep", ["-f", `/MacOS/[^/]+ --user-data-dir ${base}/p/`], { encoding: "utf8" });
  return stdout.split("\n").filter(Boolean);
}

async function main(): Promise<void> {
  const hello = await run(open, "", path.join(base, "pair")).done;
  assert.equal(hello.ok, true, JSON.stringify(hello));
  assert.deepEqual(Object.keys(hello.repos), ["gateway", "agent"]);
  ok("pair start opens VS Code with the installed extension, and returns when it is ready");

  await pair(["plan"], plan);
  await pair(["go"], places.loop);
  const waiting = run(["wait"]);
  await until("a pair wait", linkIs("Claude is listening"));
  const { pid } = entry();
  // The window reloads. The pair wait must live, and connect again.
  const before = socketId();
  await reload();
  await until("a new socket", () => socketId() !== before, undefined, 30_000);
  await until("a pair wait after the reload", linkIs("Claude is listening"), undefined, 30_000);
  assert.equal(entry().pid, pid);
  await click(".main");
  assert.deepEqual((await waiting.done).events.map((e: any) => e.type), ["started"]);
  ok("a pair wait lives through a reload of the window, and gets the next event");

  const again = await run(open).done;
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.started, true);
  assert.equal(entry().pid, pid);
  ok("pair start with the window open returns at once and keeps the session");
  // The second start is a VS Code process that gives its work to the first one. If the first one is gone, it opens a window.
  await until("one VS Code process", () => mainProcesses().length === 1);

  const last = run(["wait"]);
  await until("a pair wait", linkIs("Claude is listening"));
  process.kill(pid);
  const closed = Date.now();
  assert.deepEqual((await last.done).events, [{ type: "closed" }]);
  assert.ok(Date.now() - closed < 15_000);
  ok("a pair wait ends with closed when VS Code closes");
  await sleep(3_000);
  assert.deepEqual(mainProcesses(), []);
  assert.match((await run(["look"]).done).problem, /No session is open/);

  // The last active window has another profile, and a new window takes that profile. The extension is not in it.
  const other = path.join(base, "sessions/other");
  fs.cpSync(folder, other, { recursive: true });
  for (const name of fs.readdirSync(other)) if (/\.code-workspace$|^state\.json$|^talk\.jsonl$|^drafts$/.test(name)) fs.rmSync(path.join(other, name), { recursive: true });
  const program = path.join(base, "pair");
  spawnSync(code, ["--profile", "At work", path.join(base, "empty")], { stdio: "ignore" });
  await until("the window with the other profile", () => mainProcesses().length === 1, undefined, 30_000);
  await sleep(8_000);
  const begin = Date.now();
  const wrong = await run(["start", other, "--code", code], "", program).done;
  assert.equal(wrong.ok, false, JSON.stringify(wrong));
  assert.match(wrong.problem, /in the profile "At work", and the extension "Supercomplete" is not installed in that profile/);
  assert.ok(wrong.problem.endsWith(`: pair start ${other} --code-arg --profile --code-arg Default`), wrong.problem);
  assert.ok(Date.now() - begin < 30_000, "the answer comes before the time is over");
  ok("pair start names the profile of the window when the extension is not in it");
  for (const pid of mainProcesses()) process.kill(Number(pid));
  await until("no VS Code process", () => mainProcesses().length === 0, undefined, 20_000);
  const right = await run(["start", other, "--code", code, "--code-arg", "--profile", "--code-arg", "Default"], "", program).done;
  assert.equal(right.ok, true, JSON.stringify(right));
  ok("the command in that message opens the session");
  for (const pid of mainProcesses()) process.kill(Number(pid));
  await until("no VS Code process", () => mainProcesses().length === 0, undefined, 20_000);
}

main().catch((error) => {
  console.log(`not ok - ${error.stack}`);
  for (const pid of mainProcesses()) process.kill(Number(pid));
  process.exitCode = 1;
});
