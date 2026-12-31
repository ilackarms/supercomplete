import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { afterEach, test } from "node:test";
import { ask, findSession, waitForEvents } from "../../src/core/client";
import { installCommand, prepareHome, readEntries, socketPath, writeEntry } from "../../src/core/home";
import { Events, Link, QUIET_MS, type LinkStatus, type PairEvent } from "../../src/core/link";
import type { Place } from "../../src/core/plan";
import { lowAfter, wakes, type Prepared } from "../../src/core/wake";
import { tempFolder, write } from "./helpers";

const program = path.join(__dirname, "../pair.js");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Open sockets and programs keep the test process alive, so each test closes its own. */
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((clean) => clean()));

/** So many places that wait. */
const places = (count: number): Place[] => Array.from({ length: count }, (_, i) => ({ id: `p${i}` }) as Place);

interface Window {
  home: string;
  folder: string;
  link: Link;
  statuses: LinkStatus[];
  /** How many places wait. The test changes it as a session does. */
  prepared: Prepared;
  waiting(): readonly PairEvent[];
  reload(): Promise<void>;
}

/** The side of VS Code, without VS Code. The events are on the disk of the real one, so here they stay in memory. */
async function open(home = tempFolder(), pid = process.pid, name = "s", repos: string[] = []): Promise<Window> {
  prepareHome(home);
  const folder = path.join(home, "sessions", name);
  fs.mkdirSync(folder, { recursive: true });
  let saved: PairEvent[] = [];
  let last = 0;
  const statuses: LinkStatus[] = [];
  const prepared: Prepared = { next: places(3), wantsNext: false, low: 0 };
  const connect = async (): Promise<Link> => {
    const events = new Events(saved, last, (waiting, number) => {
      if (number > last) prepared.low = lowAfter(number, prepared);
      saved = structuredClone(waiting);
      last = number;
    });
    const run = (command: string, input: Record<string, unknown>): object => {
      if (command === "fail") throw new Error("No.");
      return { command, ...input };
    };
    const link = new Link({ socket: socketPath(home, folder), events, wakes: (all) => wakes(all, prepared), run, onStatus: (s) => statuses.push(s) });
    await link.listen();
    writeEntry(home, { folder, title: name, repos, socket: "", pid, ended: false });
    return link;
  };
  const window: Window = {
    home,
    folder,
    link: await connect(),
    statuses,
    prepared,
    waiting: () => saved,
    async reload() {
      window.link.close();
      await sleep(400);
      window.link = await connect();
    },
  };
  cleanups.push(() => window.link.close());
  return window;
}

interface Run {
  child: ChildProcess;
  done: Promise<{ code: number | null; text: string; json: any }>;
}

function pair(window: { home: string }, args: string[], input = "", env: NodeJS.ProcessEnv = {}): Run {
  const child = spawn(process.execPath, [program, ...args], { cwd: window.home, env: { ...process.env, SUPERCOMPLETE_HOME: window.home, ...env } });
  child.stdin.on("error", () => {});
  child.stdin.end(input);
  let text = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (text += chunk));
  const done = new Promise<{ code: number | null; text: string; json: any }>((resolve) =>
    child.on("close", (code) => {
      let json;
      try {
        json = JSON.parse(text);
      } catch {}
      resolve({ code, text, json });
    }),
  );
  cleanups.push(() => child.kill());
  return { child, done };
}

async function listening(window: Window): Promise<void> {
  for (let i = 0; i < 250 && window.link.status !== "listening"; i++) await sleep(20);
  assert.equal(window.link.status, "listening");
}
const types = (result: { json: any }): string[] => result.json.events.map((e: PairEvent) => e.type);

test("events before anyone waits come at once, and only one time", async () => {
  const w = await open();
  w.link.emit("started");
  w.link.emit("message", { text: "Hello" });
  assert.deepEqual(types(await pair(w, ["wait"]).done), ["started", "message"]);
  assert.equal(w.waiting().length, 0);
  assert.deepEqual((await pair(w, ["wait", "--timeout", "0.3"]).done).json.events, []);
  assert.equal(w.link.status, "working");
});

test("events that come close together arrive together, and a message arrives at once", async () => {
  const w = await open();
  const first = pair(w, ["wait"]);
  await listening(w);
  w.link.emit("suggest");
  w.link.emit("next");
  assert.deepEqual(types(await first.done), ["suggest", "next"]);
  const started = waitForEvents({ socket: socketPath(w.home, w.folder), pid: process.pid });
  await listening(w);
  const sent = performance.now();
  w.link.emit("message", { text: "Hi" });
  const { output, printed } = await started;
  assert.ok(performance.now() - sent < 200);
  assert.equal((output.events as unknown[]).length, 1);
  await printed();
  assert.equal(w.waiting().length, 0);
});

test("an event that does not wake the agent comes with the next one that does, also after a reload", async () => {
  const w = await open();
  const waiting = pair(w, ["wait"]);
  await listening(w);
  w.link.emit("finished");
  w.link.emit("next");
  await sleep(500);
  assert.equal(w.link.status, "listening");
  waiting.child.kill();
  await waiting.done;
  assert.equal(w.waiting().length, 2);
  await w.reload();
  const later = pair(w, ["wait"]);
  await listening(w);
  await sleep(500);
  assert.equal(w.link.status, "listening");
  w.link.emit("message", { text: "Hi" });
  const { json } = await later.done;
  assert.deepEqual(types({ json }), ["finished", "next", "message"]);
  assert.deepEqual(Object.keys(json.events[0]), ["number", "time", "type"]);
});

test("few places wake the agent one time, and a student who cannot go on wakes it always", async () => {
  const w = await open();
  const wait = (): Promise<{ json: any }> => pair(w, ["wait"]).done;
  w.prepared.next = places(1);
  w.link.emit("next");
  assert.deepEqual(types(await wait()), ["next"]);
  w.link.emit("finished");
  w.prepared.next = [];
  w.link.emit("next");
  const quiet = wait();
  await listening(w);
  await sleep(500);
  assert.equal(w.link.status, "listening");
  w.prepared.wantsNext = true;
  w.link.emit("next");
  assert.deepEqual(types(await quiet), ["finished", "next", "next"]);
  // The agent sends one place, and then the next event wakes it again.
  Object.assign(w.prepared, { next: places(1), wantsNext: false, low: 0 });
  w.link.emit("finished");
  assert.deepEqual(types(await wait()), ["finished"]);
});

test("at the end of its time, a wait prints the events that did not wake the agent, and only one time", async () => {
  const w = await open();
  w.link.emit("finished");
  w.link.emit("next");
  const { json } = await pair(w, ["wait", "--timeout", "0.5"]).done;
  assert.deepEqual(types({ json }), ["finished", "next"]);
  assert.equal(json.note, undefined);
  assert.equal(w.waiting().length, 0);
  const empty = (await pair(w, ["wait", "--timeout", "0.3"]).done).json;
  assert.deepEqual([empty.events, empty.note], [[], "The time is over. Nothing happened."]);
  // The program of an older version leaves at once, and the events stay.
  w.link.emit("finished");
  const old = net.connect(socketPath(w.home, w.folder));
  old.write('{"command":"wait"}\n');
  await listening(w);
  old.write('{"bye":true}\n');
  old.destroy();
  await sleep(300);
  assert.equal(w.waiting().length, 1);
  assert.deepEqual(types(await pair(w, ["wait", "--timeout", "0.3"]).done), ["finished"]);
});

test("a second wait replaces the first one, which ends with a clear message", async () => {
  const w = await open();
  const first = pair(w, ["wait"]);
  await listening(w);
  const second = pair(w, ["wait"]);
  const old = await first.done;
  assert.equal(old.json.replaced, true);
  assert.match(old.json.note, /Do not start this one again/);
  assert.equal(old.code, 0);
  assert.equal(w.link.status, "listening");
  w.link.emit("message", { text: "Hi" });
  assert.deepEqual(types(await second.done), ["message"]);
});

test("a wait that dies before it prints loses no event", async () => {
  const w = await open();
  const first = pair(w, ["wait"]);
  await listening(w);
  first.child.kill("SIGKILL");
  await first.done;
  await sleep(50);
  assert.equal(w.link.status, "away");
  w.link.emit("message", { text: "one" });

  // This one gets the event, and it is gone before it can confirm.
  const got = await waitForEvents({ socket: socketPath(w.home, w.folder), pid: process.pid });
  assert.equal((got.output.events as unknown[]).length, 1);
  assert.equal(w.waiting().length, 1);
  const second = pair(w, ["wait"]);
  await sleep(300);
  assert.equal(w.waiting().length, 1);
  second.child.kill("SIGKILL");
  await second.done;
  await got.printed();
  assert.equal(w.waiting().length, 0);
});

test("a wait whose output nobody can read does not confirm", async () => {
  const w = await open();
  const first = pair(w, ["wait"]);
  await listening(w);
  first.child.stdout!.destroy();
  await sleep(50);
  w.link.emit("message", { text: "x".repeat(200_000) });
  await first.done;
  await sleep(50);
  assert.equal(w.waiting().length, 1);
  assert.deepEqual(types(await pair(w, ["wait"]).done), ["message"]);
});

test("a wait connects again after a reload of the window", async () => {
  const w = await open();
  const waiting = pair(w, ["wait"]);
  await listening(w);
  await w.reload();
  await listening(w);
  w.link.emit("message", { text: "after" });
  assert.equal((await waiting.done).json.events[0].text, "after");
});

test("a wait ends with closed when VS Code is gone", async () => {
  const code = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  cleanups.push(() => code.kill());
  const w = await open(undefined, code.pid);
  const waiting = pair(w, ["wait"]);
  await listening(w);
  const gone = new Promise((resolve) => code.on("exit", resolve));
  code.kill();
  await gone;
  w.link.close();
  assert.deepEqual(types(await waiting.done), ["closed"]);
  assert.match((await pair(w, ["look"]).done).json.problem, /No session is open/);
  assert.deepEqual(readEntries(w.home), []);
});

test("a wait ends with closed when only the window closed", async () => {
  const w = await open();
  const waiting = waitForEvents({ socket: socketPath(w.home, w.folder), pid: process.pid }, undefined, 600);
  await listening(w);
  w.link.close();
  assert.deepEqual((await waiting).output.events, [{ type: "closed" }]);
});

test("a message with quotes, line breaks, emoji and 50 KB arrives as it was, in both directions", async () => {
  const w = await open();
  const text = `"It's" \\n \`$HOME\`\r\n\ttab 👩‍💻 \u2028 é ${"ü🙂\n".repeat(10_000)}`;
  assert.ok(Buffer.byteLength(text) > 50_000);
  w.link.emit("message", { text });
  assert.equal((await pair(w, ["wait"]).done).json.events[0].text, text);
  assert.equal((await pair(w, ["say"], text).done).json.text, text);
});

test("a wait costs no processor time, and hours change nothing", async (t) => {
  const w = await open();
  const waiting = pair(w, ["wait"]);
  await listening(w);
  await sleep(500);
  const cpu = (): Promise<string> => new Promise((resolve) => execFile("ps", ["-o", "time=", "-p", String(waiting.child.pid)], (_, out) => resolve(out.trim())));
  const before = await cpu();
  const own = process.cpuUsage();
  await sleep(3_000);
  assert.equal(await cpu(), before);
  const { user, system } = process.cpuUsage(own);
  assert.ok(user + system < 100_000, `${user + system} microseconds in 3 seconds`);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.timers.tick(12 * 3_600_000);
  assert.equal(w.link.status, "listening");
  w.link.emit("message", { text: "Good morning" });
  t.mock.timers.reset();
  assert.equal((await waiting.done).json.events[0].text, "Good morning");
});

test("the status follows the agent", async (t) => {
  const w = await open();
  assert.equal(w.link.status, "away");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const socket = socketPath(w.home, w.folder);
  await ask(socket, { command: "look" });
  t.mock.timers.tick(QUIET_MS - 1);
  assert.equal(w.link.status, "working");
  t.mock.timers.tick(1);
  assert.equal(w.link.status, "quiet");
  await ask(socket, { command: "look" });
  assert.equal(w.link.status, "working");
  assert.deepEqual(w.statuses, ["working", "quiet", "working"]);
});

test("the end of the session ends a wait, and a new wait ends at once", async () => {
  const w = await open();
  const waiting = pair(w, ["wait"]);
  await listening(w);
  w.link.end();
  assert.equal((await waiting.done).json.ended, true);
  assert.equal((await pair(w, ["wait"]).done).json.ended, true);
});

test("pair takes the session of the folder, or the only one, and else it asks for one", async () => {
  const home = tempFolder();
  const repo = path.join(home, "code/a");
  fs.mkdirSync(repo, { recursive: true });
  const a = await open(home, process.pid, "a", [repo]);
  assert.equal((await findSession(home, "/", undefined)).title, "a");
  const b = await open(home, process.pid, "b");
  await assert.rejects(findSession(home, "/", undefined), /Several sessions are open: .*"a".*"b".*--session/);
  assert.equal((await findSession(home, repo, undefined)).title, "a");
  assert.equal((await findSession(home, b.folder, undefined)).title, "b");
  assert.equal((await findSession(home, "/", b.folder)).title, "b");
  await assert.rejects(findSession(home, "/", "/nowhere"), /is not open/);
  a.link.close();
  assert.equal((await findSession(home, "/", undefined)).title, "b");
});

test("a second window cannot take the session, and a socket that a crash left behind does not matter", async () => {
  const w = await open();
  const socket = socketPath(w.home, w.folder);
  const options = { socket, events: new Events([], 0, () => {}), wakes: () => true, run: () => ({}), onStatus: () => {} };
  await assert.rejects(new Link(options).listen(), /Another window/);
  assert.equal(fs.statSync(socket).mode & 0o777, 0o600);
  assert.equal(fs.statSync(w.home).mode & 0o777, 0o700);
  w.link.close();
  fs.rmSync(socket, { force: true });
  write(socket, "");
  const link = new Link(options);
  await link.listen();
  link.close();
});

test("each command prints JSON and says in plain words what is wrong", async () => {
  const w = await open();
  const cases: [string[], string, RegExp][] = [
    [["plan"], "", /Standard input is empty/],
    [["go"], "{", /The input is not JSON/],
    [["dance"], "", /There is no command "dance"/],
    [["look", "--fast"], "", /There is no option --fast/],
    [["look", "x"], "", /has no argument "x"/],
    [["wait", "--timeout", "soon"], "", /needs a number/],
    [["start"], "", /Name one session folder/],
    [["start", "/nowhere"], "", /There is no session\.json/],
  ];
  for (const [args, input, reason] of cases) {
    const { code, json } = await pair(w, args, input).done;
    assert.equal(json.ok, false);
    assert.match(json.problem, reason);
    assert.notEqual(code, 0);
  }
  assert.match((await pair(w, ["go", "--help"]).done).text, /"where": "before"/);
  assert.match((await pair(w, []).done).text, /pair start <folder>/);
});

test("the launcher works without node on the PATH, and with strange folder names", async () => {
  const home = path.join(tempFolder(), "it's a home");
  prepareHome(home);
  const pairFile = installCommand(home, program, process.execPath, { SUPERCOMPLETE_HOME: home });
  const run = (file: string): Promise<string> =>
    new Promise((resolve) => execFile(file, ["look"], { cwd: "/", env: { PATH: "/usr/bin:/bin", HOME: home } }, (_, out) => resolve(out)));
  assert.match(await run(pairFile), /No session is open/);
  installCommand(home, program, "/nowhere/Code", {});
  assert.match(await run(pairFile), /Open VS Code one time/);
});

test("pair start opens the workspace file with the given program and a clean environment", async () => {
  const w = await open(undefined, process.pid, "start");
  write(path.join(w.folder, "session.json"), JSON.stringify({ version: 1, title: "T", repos: [{ id: "r", path: "." }] }));
  const seen = path.join(w.home, "seen");
  const code = write(path.join(w.home, "my code"), `#!/bin/sh\nprintf '%s|' "$@" "$ELECTRON_RUN_AS_NODE" "$CLAUDECODE" > '${seen}'\n`);
  fs.chmodSync(code, 0o755);
  const { json } = await pair(w, ["start", w.folder, "--code", code, "--code-arg", "--profile-x"], "", { CLAUDECODE: "1" }).done;
  assert.deepEqual(json, { ok: true, command: "start" });
  assert.equal(fs.readFileSync(seen, "utf8"), `--profile-x|${path.join(w.folder, "start.code-workspace")}|||`);

  w.link.close();
  const late = await pair(w, ["start", w.folder, "--code", code, "--timeout", "0.5"]).done;
  assert.match(late.json.problem, /the user must trust the folder first/);
});
