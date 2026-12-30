import assert from "node:assert/strict";
import { test } from "node:test";
import { createGateway } from "../src/gateway.mjs";

function setUp(limiter) {
  const delivered = [];
  const gateway = createGateway({ deliver: (m) => delivered.push(m), maxBytes: 10, limiter });
  return { gateway, delivered };
}

test("delivers a normal message", () => {
  const { gateway, delivered } = setUp();
  assert.equal(gateway.receive({ client: "a", body: "hello" }).status, 202);
  assert.equal(delivered.length, 1);
});

test("refuses a message without a client, and a message that is too large", () => {
  const { gateway, delivered } = setUp();
  assert.equal(gateway.receive({ body: "hello" }).status, 400);
  assert.equal(gateway.receive({ client: "a", body: "hello hello" }).status, 413);
  assert.equal(delivered.length, 0);
});
