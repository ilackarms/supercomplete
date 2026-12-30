import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Outbox } from "../src/outbox.mjs";

test("messages arrive in their order, also when one of them waits", async () => {
  const arrived = [];
  const outbox = new Outbox(async (body) => {
    if (body === "1") await sleep(20);
    arrived.push(body);
  });
  for (const body of ["1", "2", "3"]) outbox.add(body);
  await outbox.flush();
  assert.deepEqual(arrived, ["1", "2", "3"]);
  assert.equal(outbox.size, 0);
});

test("two calls of flush do not send a message two times or out of order", async () => {
  const arrived = [];
  const outbox = new Outbox(async (body) => {
    await sleep(body === "1" ? 15 : 1);
    arrived.push(body);
  });
  outbox.add("1");
  outbox.add("2");
  const first = outbox.flush();
  outbox.add("3");
  await Promise.all([first, outbox.flush()]);
  assert.deepEqual(arrived, ["1", "2", "3"]);
});

test("a message that cannot be sent is not lost, and neither are those after it", async () => {
  let works = false;
  const arrived = [];
  const outbox = new Outbox(async (body) => {
    if (body === "2" && !works) throw new Error("The gateway refused it.");
    arrived.push(body);
  });
  for (const body of ["1", "2", "3"]) outbox.add(body);
  await assert.rejects(outbox.flush(), /refused/);
  assert.equal(outbox.size, 2);
  works = true;
  await outbox.flush();
  assert.deepEqual(arrived, ["1", "2", "3"]);
});
