/** Writes the whole change of the example, as an agent and a student do it: with `pair` and with keys. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { base, folder, pair, pending, plan, run, sleep, until } from "./pair";
import { ghost, key, keyboardInBox, keyboardInEditor, keys, webview, workbench } from "./window";

const shots = process.env.SUPERCOMPLETE_SHOTS;
const theme = process.env.SUPERCOMPLETE_THEME ?? "";

const CODE = {
  loop: `const { allowed, waitMs } = limiter.check(message.client);
if (!allowed) {
  const seconds = Math.ceil(waitMs / 1000);
  return { status: 429, headers: { "retry-after": String(seconds) }, text: "Too many messages." };
}
`,
  limiter: `/** Each client can send a burst, and then a steady number of messages. */
export default function createLimiter({ burst, perSecond, now = Date.now }) {
  const clients = new Map();

  return {
    check(client) {
      const time = now();
      const last = clients.get(client) ?? { left: burst, time };
      const passed = Math.max(0, time - last.time);
      const left = Math.min(burst, last.left + (passed / 1000) * perSecond);

      const allowed = left >= 1;
      clients.set(client, { left: allowed ? left - 1 : left, time });
      return { allowed, waitMs: allowed ? 0 : ((1 - left) / perSecond) * 1000 };
    },
  };
}
`,
  config: `rateBurst: wholeNumber(env, "RATE_BURST", 20),
ratePerSecond: wholeNumber(env, "RATE_PER_SECOND", 5),
`,
  wait: `
/** The gateway says how many seconds to wait. Without a sensible number, one second is enough. */
function waitOf(header) {
  const seconds = Number(header);
  const isSensible = seconds > 0 && seconds <= 60;
  return (isSensible ? seconds : 1) * 1000;
}
`,
  send: `for (let tries = 1; ; tries++) {
  const answer = await post(body);
  if (answer.status === 202) return;
  if (answer.status !== 429 || tries >= maxTries) throw new SendError(answer.text, answer.status);
  await sleep(waitOf(answer.headers["retry-after"]));
}
`,
  flush: `const turn = this.#turn.then(() => this.#sendAll());
this.#turn = turn.catch(() => {});
await turn;
`,
  sendAll: `/** Sends one message after the other. A message leaves the list only when it arrived. */
async #sendAll() {
  while (this.#waiting.length > 0) {
    await this.#send(this.#waiting[0]);
    this.#waiting.shift();
  }
}

`,
};

const place = (id: string, title: string, why: string, file: string, more: object): object => {
  const [repo, ...rest] = file.split("/");
  return { id, title, why, repo, file: rest.join("/"), ...more };
};
const at = (text: string, line: number): object => ({ at: { text, line } });

const places = [
  place("loop", "Ask the limiter before the delivery", "Every message comes through here, so this is where the gateway can stop one.", "gateway/src/gateway.mjs", {
    ...at("deliver(message);", 25),
    where: "before",
    ask: "What must the client know when we refuse? I would send only the time to wait.",
    code: CODE.loop,
  }),
  place("limiter", "Count for each client", "A full bucket gives the burst. It fills again with the steady rate.", "gateway/src/limiter.mjs", { code: CODE.limiter }),
  place("forget", "A note for later", "The map grows with each new client. We agreed to look at that at the end.", "gateway/src/limiter.mjs", {
    ...at("const clients = new Map();", 3),
    where: "before",
    todo: "forget a client that is quiet for a long time",
  }),
  place("config", "Make the limit a setting", "The defaults are the numbers that we agreed on.", "gateway/src/config.mjs", { ...at('maxBytes: wholeNumber(env, "MAX_BYTES", 65536),', 5), code: CODE.config }),
  place("import", "Wire it into the start", "The program makes the limiter, and the gateway only uses it.", "gateway/src/main.mjs", { ...at('import { createGateway } from "./gateway.mjs";', 3), code: 'import createLimiter from "./limiter.mjs";' }),
  place("wire", "Give the limiter to the gateway", "Now the gateway stops a client that is too fast.", "gateway/src/main.mjs", {
    ...at("maxBytes: config.maxBytes,", 8),
    code: "limiter: createLimiter({ burst: config.rateBurst, perSecond: config.ratePerSecond }),",
  }),
  place("send", "Try again after a refusal", "Only a refusal for speed gets better with time. Each other error stays an error.", "agent/src/send.mjs", {
    ...at("const answer = await post(body);", 23),
    where: "replace",
    lines: 2,
    code: CODE.send,
  }),
  place("wait", "Read the time to wait", "The answer can have no time or a strange one.", "agent/src/send.mjs", { ...at("const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));", 10), code: CODE.wait }),
  place("flush", "Send one after the other", "The messages must arrive in their order, so a second flush waits for the first one.", "agent/src/outbox.mjs", {
    ...at("const bodies = this.#waiting;", 21),
    where: "replace",
    lines: 3,
    code: CODE.flush,
  }),
  place("turn", "Remember whose turn it is", "Each flush starts when the one before it is over.", "agent/src/outbox.mjs", { ...at("#send;", 4), code: "#turn = Promise.resolve();" }),
  place("all", "Keep a message until it arrived", "If one fails, it stays first in the list, and nothing after it leaves.", "agent/src/outbox.mjs", {
    ...at("/** Sends everything that waits. */", 19),
    where: "before",
    code: CODE.sendAll,
  }),
] as { id: string; file: string; repo: string; ask?: string }[];

const click = async (label: string): Promise<void> => {
  const page = await webview("textarea");
  await until(`the button ${label}`, () => page.evaluate(`(() => { const b = [...doc.querySelectorAll("button")].find((b) => b.textContent === ${JSON.stringify(label)} && b.offsetParent && !b.disabled); b?.click(); return !!b; })()`));
};
const isGrey = (text: string) => async (): Promise<boolean> => (await ghost()).includes(text);

async function shot(name: string): Promise<void> {
  if (!shots) return;
  await sleep(700);
  const { data } = await (await workbench()).send("Page.captureScreenshot", { format: "png" });
  fs.mkdirSync(shots, { recursive: true });
  fs.writeFileSync(path.join(shots, `${name}-${theme || "dark"}.png`), Buffer.from(data, "base64"));
}

/** From the moment when the file of the place is in front to the grey text, measured in the page. */
async function measure(file: string): Promise<() => Promise<{ arrived: number; grey: number }>> {
  const window = await workbench();
  await window.evaluate(`(() => {
    const seen = (globalThis.arrival = {});
    const timer = setInterval(() => {
      const name = document.querySelector(".editor-instance") && document.querySelector(".tab.active .label-name")?.textContent;
      if (!seen.arrived && name === ${JSON.stringify(path.basename(file))} && document.querySelector(".editor-instance .view-line")) seen.arrived = Date.now();
      if (document.querySelector(".editor-instance .ghost-text-decoration, .editor-instance .ghost-text")) { seen.grey = Date.now(); clearInterval(timer); }
    }, 2);
  })()`);
  return () => window.evaluate("globalThis.arrival");
}

async function main(): Promise<void> {
  const code = path.join(base, "code");
  const hello = await run(["start", folder, "--code", code, "--code-arg", `--remote-debugging-port=${process.env.SUPERCOMPLETE_PORT}`], "", path.join(base, "pair")).done;
  assert.equal(hello.ok, true, JSON.stringify(hello));
  await pair(["plan"], plan);

  await pair(["go"], places.slice(0, 4));
  const times: { id: string; fromClick: number; fromArrival: number }[] = [];
  let open = run(["wait"]);
  /** The agent: it waits, and sends the next places when a place is complete or the student goes on. */
  const events: any[] = [];
  const happened = (type: string, id: string): any => [...events, ...pending()].find((e) => e.type === type && e.place === id);
  let wakes = 0;
  const agent = (async () => {
    for (;;) {
      const { events: got, ended } = await open.done;
      if (ended) return;
      events.push(...got);
      wakes++;
      if (got.some((e: any) => e.type === "suggest")) {
        await pair(["go"], { ...places.find((p) => p.id === "wait"), code: "return Math.min(Math.max(seconds, 1), 60) * 1000;\n}", continues: true });
        await pair(["say"], "Good, that is shorter. I go on from your line.");
      }
      // Few places wait, or none. The student is at the place after the last "next".
      const here = got.filter((e: any) => e.type === "next" && e.to).pop()?.to;
      const next = here && places.slice(places.findIndex((p) => p.id === here) + 1).slice(0, 3);
      if (next?.length) await pair(["go"], next);
      open = run(["wait"]);
    }
  })();

  for (const [i, { id, repo, file, ask }] of places.entries()) {
    const time = await measure(file);
    const start = Date.now();
    await click(i === 0 ? "Start" : "Next");
    if (ask) {
      const page = await webview("textarea");
      await until("the question", () => page.evaluate("doc.querySelector('.ask .show') !== null"));
      await until("the keyboard in the text box", keyboardInBox);
      await page.evaluate("doc.querySelector('textarea').focus()");
      await sleep(400);
      assert.equal(await ghost(), "");
      await shot("4-decision-before");
      await page.send("Input.insertText", { text: "Yes, only the time. It must not name a shorter time than the real one." });
      await page.evaluate("doc.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))");
      await until("the agent with the answer", () => events.some((e) => e.type === "message" && e.answers === id));
      assert.equal(await ghost(), "");
      await pair(["say"], "Then the answer has `retry-after` in whole seconds, rounded up.");
      await until("the grey text after the reply", isGrey("allowed"));
      await until("the keyboard in the editor", keyboardInEditor);
      await shot("5-decision-after");
    } else {
      await until(`the grey text at ${id}`, async () => (await ghost()) !== "", undefined, 15_000);
      const { arrived, grey } = await time();
      times.push({ id, fromClick: grey - start, fromArrival: grey - arrived });
    }
    await sleep(150);
    if (id === "limiter") {
      await shot("1-grey");
      await key("Tab");
      await until("the next block", isGrey("check(client)"));
      await shot("2-after-tab");
      await keys("return {\ncheck(client) {\n");
      await until("the inside of the method", isGrey("const time = now();"));
    }
    if (id === "send") await shot("3-replace");
    if (id === "wait") {
      // The student writes it in another way. The agent goes on from there.
      await key("Tab");
      await key("z", { cmd: true });
      await until("the grey text again", isGrey("function waitOf"));
      await keys("\n\nfunction waitOf(header) {\nconst seconds = Number(header) || 1;", 15);
      await click("Suggest something");
      await until("the version of the student at the agent", () => happened("suggest", id));
      assert.match(happened("suggest", id).code, /\|\| 1;\n}$/);
      await until("the new code of the agent", isGrey("Math.min"));
      await shot("6-goes-on-from-the-student");
    }
    // Tab until nothing is left.
    for (let tab = 0; tab < 12 && (await ghost()) !== ""; tab++) {
      const before = await ghost();
      await key("Tab");
      await until("another grey text", async () => (await ghost()) !== before);
      await sleep(120);
    }
    await key("s", { cmd: true });
    // The first save of a new file opens it again, and VS Code then sets the cursor once more.
    await until(`the saved file of ${id}`, () => fs.existsSync(path.join(folder, repo, file)));
    await sleep(100);
    await until(`the end of ${id}`, () => happened("finished", id), () => JSON.stringify(events.slice(-3)));
    if (i < places.length - 1) await until("the next place", async () => (await (await webview("textarea")).evaluate("doc.querySelector('.place').textContent")).includes("The next place is ready"));
  }
  await sleep(500);
  await pair(["end"]);
  await agent;
  for (const repo of ["gateway", "agent"]) {
    const { status, stdout } = spawnSync(process.execPath, ["--test"], { cwd: path.join(folder, repo), encoding: "utf8" });
    if (status !== 0) for (const f of fs.readdirSync(path.join(folder, repo, "src"))) console.log(`| ${f}\n| ${fs.readFileSync(path.join(folder, repo, "src", f), "utf8").replaceAll("\n", "\n| ")}`);
    assert.equal(status, 0, stdout.slice(-3_000));
    console.log(`ok - the tests of ${repo} pass after the session (${/# pass (\d+)/.exec(stdout)?.[1] ?? /pass (\d+)/.exec(stdout)?.[1]} tests)`);
  }
  console.log(`# ${places.length} places woke the agent ${wakes} times`);
  console.log(`# milliseconds to the grey text, from the file in front / from the click: ${times.map((t) => `${t.id} ${t.fromArrival}/${t.fromClick}`).join(", ")}`);
}

main()
  .catch((error) => {
    console.log(`not ok - ${error.stack}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    const { stdout } = spawnSync("pgrep", ["-f", `/MacOS/[^/]+ --user-data-dir ${base}/p/`], { encoding: "utf8" });
    for (const pid of stdout.split("\n").filter(Boolean)) process.kill(Number(pid));
    await sleep(2_000);
    process.exit();
  });
