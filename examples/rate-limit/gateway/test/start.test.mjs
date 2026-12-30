import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the gateway limits a client that sends too fast", async (t) => {
  const env = { ...process.env, PORT: "0", RATE_BURST: "2", RATE_PER_SECOND: "1" };
  const child = spawn(process.execPath, [fileURLToPath(new URL("../src/main.mjs", import.meta.url))], { env });
  t.after(() => child.kill());
  const port = await new Promise((resolve, reject) => {
    child.stdout.on("data", (text) => {
      const match = /port (\d+)/.exec(text);
      if (match) resolve(match[1]);
    });
    child.on("exit", () => reject(new Error("The gateway stopped.")));
  });
  const post = () => fetch(`http://127.0.0.1:${port}/`, { method: "POST", headers: { "x-client": "a" }, body: "x" });
  const answers = [await post(), await post(), await post()];
  assert.deepEqual(answers.map((a) => a.status), [202, 202, 429]);
  assert.equal(answers[2].headers.get("retry-after"), "1");
});
