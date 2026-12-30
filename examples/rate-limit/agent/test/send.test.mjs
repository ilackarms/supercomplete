import assert from "node:assert/strict";
import { test } from "node:test";
import { send, SendError } from "../src/send.mjs";

const accepted = { status: 202, headers: {}, text: "Accepted." };
const busy = (seconds) => ({ status: 429, headers: seconds === undefined ? {} : { "retry-after": seconds }, text: "Too many messages." });

/** Gives the answers one after the other. The last one repeats. */
function setUp(...answers) {
  const sent = [];
  const waits = [];
  const post = async (body) => {
    sent.push(body);
    return answers[Math.min(sent.length, answers.length) - 1];
  };
  const sleep = async (ms) => void waits.push(ms);
  return { sent, waits, options: { post, sleep } };
}

test("a message that passes is sent one time", async () => {
  const { sent, waits, options } = setUp(accepted);
  await send("hello", options);
  assert.deepEqual(sent, ["hello"]);
  assert.deepEqual(waits, []);
});

test("a refused message waits at least the time in the answer, and then passes", async () => {
  const { sent, waits, options } = setUp(busy("2"), busy("1"), accepted);
  await send("hello", options);
  assert.deepEqual(sent, ["hello", "hello", "hello"]);
  assert.equal(waits.length, 2);
  assert.ok(waits[0] >= 2000 && waits[0] <= 3000, `the first wait is ${waits[0]} ms`);
  assert.ok(waits[1] >= 1000 && waits[1] <= 2000, `the second wait is ${waits[1]} ms`);
});

test("it gives up after maxTries, and says why", async () => {
  const { sent, waits, options } = setUp(busy("1"));
  await assert.rejects(send("hello", { ...options, maxTries: 3 }), (error) => error instanceof SendError && error.status === 429);
  assert.equal(sent.length, 3);
  assert.equal(waits.length, 2);
});

test("another error is not tried again", async () => {
  const { sent, options } = setUp({ status: 413, headers: {}, text: "The message is too large." });
  await assert.rejects(send("hello", options), /too large/);
  assert.equal(sent.length, 1);
});

test("a missing or strange time still gives a sensible wait", async () => {
  for (const seconds of [undefined, "", "soon", "-5", "999999999"]) {
    const { waits, options } = setUp(busy(seconds), accepted);
    await send("hello", options);
    assert.ok(waits[0] > 0 && waits[0] <= 60_000, `retry-after ${seconds} gives a wait of ${waits[0]} ms`);
  }
});
