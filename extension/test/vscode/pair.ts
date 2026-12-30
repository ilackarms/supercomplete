/** Runs the real command `pair`, as an agent does. */
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export const base = process.env.SUPERCOMPLETE_BASE!;
export const folder = path.join(base, "sessions/rate-limit");

export interface Run {
  child: ChildProcess;
  done: Promise<any>;
}

export function run(args: string[], input: unknown = "", program = path.join(base, "h/bin/pair")): Run {
  const env = { ...process.env, PATH: "/usr/bin:/bin" };
  const child = spawn(program, args, { cwd: folder, env });
  child.stdin.on("error", () => {});
  child.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
  let text = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (text += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk) => (text += chunk));
  const done = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", () => {
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error(`pair ${args.join(" ")} printed: ${text}`));
      }
    });
  });
  return { child, done };
}

export async function pair(args: string[], input?: unknown): Promise<any> {
  const answer = await run(args, input).done;
  if (answer.ok === false) throw new Error(answer.problem);
  return answer;
}

/** The events that no `pair wait` has printed. Most of them wait for one that wakes the agent. */
export const pending = (): any[] => JSON.parse(fs.readFileSync(path.join(folder, "state.json"), "utf8")).events;

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(what: string, check: () => unknown, more: () => string = () => "", ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      if (await check()) return;
      last = undefined;
    } catch (error) {
      last = error;
    }
    await sleep(40);
  }
  throw new Error(`Not reached: ${what}. ${last ?? ""}\n${more()}`);
}

export const plan = {
  goal: "Each client can send a short burst and then a steady number of messages.",
  parts: [
    { id: "decide", title: "Decide if a message may leave", repo: "gateway", state: "now", to: ["refuse"], details: ["Wire it into the request path", "Count for each client"] },
    { id: "refuse", title: "Refuse, and say when to come back", repo: "gateway", state: "later", to: ["again"] },
    { id: "again", title: "Wait, then try again in order", repo: "agent", state: "later" },
  ],
  agreed: ["The gateway decides, not the client"],
  open: ["When do we forget a client?"],
};

export const places = {
  loop: {
    id: "gateway-loop",
    title: "Call the new decision",
    why: "Every message comes through here, so this is where the gateway can stop one.",
    repo: "gateway",
    file: "src/gateway.mjs",
    at: { text: "deliver(message);", line: 25 },
    where: "before",
    ask: "What must the client know when we refuse?",
    code: "const { allowed } = limiter.check(message.client);",
  },
  send: {
    id: "send",
    title: "Try again after a refusal",
    why: "The agent gives up after one answer that is not good.",
    repo: "agent",
    file: "src/send.mjs",
    at: { text: "const answer = await post(body);", line: 20 },
    where: "replace",
    lines: 2,
  },
  limiter: { id: "limiter", title: "Write the limiter", why: "It counts for each client.", repo: "gateway", file: "src/limiter.mjs" },
};
