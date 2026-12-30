import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.mjs";

test("the limit has defaults and can be set", () => {
  const usual = loadConfig({});
  assert.equal(usual.rateBurst, 20);
  assert.equal(usual.ratePerSecond, 5);
  const own = loadConfig({ RATE_BURST: "3", RATE_PER_SECOND: "2" });
  assert.equal(own.rateBurst, 3);
  assert.equal(own.ratePerSecond, 2);
});

test("a wrong value stops the start", () => {
  assert.throws(() => loadConfig({ RATE_BURST: "many" }), /RATE_BURST/);
  assert.throws(() => loadConfig({ RATE_PER_SECOND: "-1" }), /RATE_PER_SECOND/);
});
