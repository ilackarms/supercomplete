import assert from "node:assert/strict";
import { test } from "node:test";

const { default: createLimiter } = await import("../src/limiter.mjs");

/** 3 messages at once, then 2 for each second. */
function setUp(options = {}) {
  const clock = { ms: 1_000_000 };
  const limiter = createLimiter({ burst: 3, perSecond: 2, now: () => clock.ms, ...options });
  const passed = (client, tries) => Array.from({ length: tries }, () => limiter.check(client).allowed).filter(Boolean).length;
  return { clock, limiter, passed };
}

test("a client can send a burst, and then it must wait", () => {
  const { passed, limiter } = setUp();
  assert.equal(passed("a", 10), 3);
  const { allowed, waitMs } = limiter.check("a");
  assert.equal(allowed, false);
  assert.ok(waitMs > 0 && waitMs <= 500, `waitMs is ${waitMs}`);
});

test("clients do not share an allowance", () => {
  const { passed } = setUp();
  passed("a", 10);
  assert.equal(passed("b", 10), 3);
});

test("the wait is true: earlier fails, and on time passes", () => {
  const { clock, limiter, passed } = setUp();
  passed("a", 3);
  const { waitMs } = limiter.check("a");
  clock.ms += Math.floor(waitMs) - 1;
  assert.equal(limiter.check("a").allowed, false);
  clock.ms += 2;
  assert.deepEqual(limiter.check("a"), { allowed: true, waitMs: 0 });
});

test("a refused message does not make the wait longer", () => {
  const { clock, passed } = setUp();
  passed("a", 3);
  for (let i = 0; i < 9; i++) {
    clock.ms += 50;
    passed("a", 5);
  }
  clock.ms += 51;
  assert.equal(passed("a", 1), 1);
});

test("over a long time the average holds, for even and for uneven traffic", () => {
  const { clock, passed } = setUp();
  let total = 0;
  for (let ms = 0; ms < 60_000; ms += 70) {
    clock.ms += 70;
    total += passed("a", 1 + (ms % 3));
  }
  assert.ok(total >= 118 && total <= 124, `${total} messages passed in one minute`);
});

test("a long pause gives one burst, not more", () => {
  const { clock, passed } = setUp();
  passed("a", 3);
  clock.ms += 86_400_000;
  assert.equal(passed("a", 100), 3);
});

test("a clock that goes back gives no free messages and does not lock the client out", () => {
  const { clock, passed } = setUp();
  passed("a", 3);
  clock.ms -= 3_600_000;
  assert.equal(passed("a", 5), 0);
  clock.ms += 2_000;
  assert.ok(passed("a", 5) >= 1);
});
