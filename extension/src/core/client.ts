/** The side of `pair`: finds the session, asks it, and waits for events. */
import * as net from "node:net";
import * as path from "node:path";
import { asList, asText, type Raw } from "./json";
import { isRunning, readEntries, removeEntry, type Entry } from "./home";
import { isAlive } from "./link";
import { readLines, sendLine } from "./lines";
import { contains, realPathOr } from "./paths";

/** A window reload takes a few seconds. After this time, the session counts as closed. */
export const RELOAD_MS = 20_000;
const RETRY_MS = 250;
/** The extension says in this time if events wait. */
const ANSWER_MS = 1_000;

export class NoSession extends Error {}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The session that a command is for. `folder` comes from `--session`. */
export async function findSession(home: string, cwd: string, folder: string | undefined, reloadMs = RELOAD_MS): Promise<Entry> {
  const all = readEntries(home).filter((e) => {
    if (isRunning(e.pid)) return true;
    removeEntry(home, e.folder);
    return false;
  });
  let found = all;
  if (folder) {
    found = all.filter((e) => realPathOr(e.folder) === realPathOr(path.resolve(cwd, folder)));
    if (found.length === 0) throw new NoSession(`The session ${folder} is not open. Run "pair start ${folder}".`);
  } else {
    const here = realPathOr(cwd);
    const near = all.filter((e) => [e.folder, ...e.repos].some((f) => contains(realPathOr(f), here)));
    if (near.length > 0) found = near;
  }
  // A window that reloads does not answer for a moment.
  const end = Date.now() + reloadMs;
  for (;;) {
    const alive = await Promise.all(found.map((e) => isAlive(e.socket)));
    const open = found.filter((_, i) => alive[i]);
    const active = open.filter((e) => !e.ended);
    const best = active.length > 0 ? active : open;
    if (best.length === 1) return best[0]!;
    if (best.length > 1) {
      const list = best.sort((a, b) => a.title.localeCompare(b.title)).map((e) => `"${e.title}" (--session ${JSON.stringify(e.folder)})`).join(", ");
      throw new NoSession(`Several sessions are open: ${list}. Name one with --session.`);
    }
    if (found.length === 0 || Date.now() > end) throw new NoSession('No session is open. Run "pair start <folder>".');
    await sleep(RETRY_MS);
  }
}

/** Sends one command and gives the answer. */
export function ask(socketFile: string, message: Raw, timeoutMs = 30_000): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketFile, () => sendLine(socket, message));
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error(`VS Code did not answer in ${timeoutMs / 1000} seconds.`)));
    readLines(socket, (answer) => {
      resolve(answer);
      socket.end();
    });
    socket.on("error", reject);
    socket.on("close", () => reject(new Error("VS Code closed the connection. Try again.")));
  });
}

export interface Waited {
  output: Raw;
  /** Call it after the output is printed. Until then, the extension keeps the events. */
  printed(): Promise<void>;
}

/** Waits for events. It uses no timer while it is connected, so it can run for days. */
export function waitForEvents({ socket: file, pid }: Pick<Entry, "socket" | "pid">, timeoutMs?: number, reloadMs = RELOAD_MS): Promise<Waited> {
  return new Promise((resolve) => {
    const nothing = async (): Promise<void> => {};
    let socket: net.Socket;
    let lostAt: number | undefined;
    let isDone = false;
    const finish = (output: Raw, printed: Waited["printed"] = nothing): void => {
      if (isDone) return;
      isDone = true;
      clearTimeout(timer);
      if (printed === nothing) socket.destroySoon();
      resolve({ output, printed });
    };
    const nothingHappened = (): void => finish({ events: [], note: "The time is over. Nothing happened." });
    let isOver = false;
    let timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            isOver = true;
            // The extension answers with the events that wait, or it closes the connection.
            sendLine(socket, { bye: true });
            timer = setTimeout(nothingHappened, socket.readyState === "open" ? ANSWER_MS : 0);
          }, timeoutMs);
    const connect = (): void => {
      socket = net.connect(file, () => {
        lostAt = undefined;
        sendLine(socket, { command: "wait" });
      });
      const current = socket;
      readLines(current, (message) => {
        if (message.replaced) finish({ events: [], replaced: true, note: "Another pair wait took over. Do not start this one again." });
        else if (message.ended) finish({ events: [], ended: true, note: "The session has ended." });
        else if (message.events) {
          const events = asList(message.events) as Raw[];
          finish({ events }, () => {
            // The end of the connection tells that the extension read the confirmation.
            const closed = new Promise<void>((done) => current.once("close", () => done()));
            sendLine(current, { printed: events[events.length - 1]!.number });
            return Promise.race([closed, sleep(2_000)]);
          });
        }
      });
      current.on("error", () => {});
      current.on("close", () => {
        if (isDone) return;
        if (isOver) return nothingHappened();
        lostAt ??= Date.now();
        if (!isRunning(pid) || Date.now() - lostAt > reloadMs) return finish({ events: [{ type: "closed" }], note: 'VS Code closed the session. "pair start" opens it again.' });
        setTimeout(connect, RETRY_MS);
      });
    };
    connect();
  });
}

export function problemOf(answer: Raw): string | undefined {
  return answer.ok === true ? undefined : asText(answer.problem) || "VS Code gave no answer.";
}
