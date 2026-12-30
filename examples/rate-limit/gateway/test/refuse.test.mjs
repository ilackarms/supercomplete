import assert from "node:assert/strict";
import { test } from "node:test";
import { createGateway } from "../src/gateway.mjs";

function setUp(waitMs) {
  const delivered = [];
  const asked = [];
  const limiter = {
    check(client) {
      asked.push(client);
      return client === "busy" ? { allowed: false, waitMs } : { allowed: true, waitMs: 0 };
    },
  };
  return { gateway: createGateway({ deliver: (m) => delivered.push(m), maxBytes: 10, limiter }), delivered, asked };
}

const waitOf = (answer) => {
  const headers = new Headers(answer.headers);
  return headers.get("retry-after");
};

test("a refused message is not delivered", () => {
  const { gateway, delivered } = setUp(3000);
  const answer = gateway.receive({ client: "busy", body: "hello" });
  assert.equal(answer.status, 429);
  assert.equal(waitOf(answer), "3");
  assert.equal(delivered.length, 0);
});

test("the answer never names a shorter time than the real wait", () => {
  for (const [waitMs, seconds] of [[1, "1"], [999, "1"], [1001, "2"], [2000, "2"]]) {
    assert.equal(waitOf(setUp(waitMs).gateway.receive({ client: "busy", body: "x" })), seconds, `${waitMs} ms`);
  }
});

test("another client still gets through", () => {
  const { gateway, delivered } = setUp(3000);
  gateway.receive({ client: "busy", body: "x" });
  assert.equal(gateway.receive({ client: "calm", body: "y" }).status, 202);
  assert.deepEqual(delivered.map((m) => m.client), ["calm"]);
});

test("a message that is wrong in itself does not use the allowance", () => {
  const { gateway, asked } = setUp(3000);
  gateway.receive({ client: "calm", body: "much too large" });
  gateway.receive({ body: "x" });
  assert.deepEqual(asked, []);
});
