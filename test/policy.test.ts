import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, type Limits } from "../src/policy.ts";

const HBAR = 100_000_000n;
const limits: Limits = { basePrice: HBAR / 2n, comfort: 10n * HBAR, floor: 2n * HBAR, maxMultiplier: 3 };

test("at or above the comfort level the base price applies", () => {
  assert.deepEqual(decide(10n * HBAR, limits), { mode: "normal", price: HBAR / 2n });
  assert.deepEqual(decide(500n * HBAR, limits), { mode: "normal", price: HBAR / 2n });
});

test("below the floor the agent stops selling", () => {
  assert.deepEqual(decide(2n * HBAR - 1n, limits), { mode: "paused", price: null });
  assert.deepEqual(decide(0n, limits), { mode: "paused", price: null });
});

test("between the two the price rises as the balance falls", () => {
  // Halfway down: base * 2 = 1 HBAR.
  assert.deepEqual(decide(6n * HBAR, limits), { mode: "lean", price: HBAR });
  // At the floor itself: base * 3 = 1.5 HBAR.
  assert.deepEqual(decide(2n * HBAR, limits), { mode: "lean", price: (3n * HBAR) / 2n });
  let previous = 0n;
  for (let b = 10n * HBAR; b >= 2n * HBAR; b -= HBAR / 4n) {
    const price = decide(b, limits).price!;
    assert.ok(price >= previous, `price must not fall as balance falls (${b})`);
    assert.equal(price % 5_000_000n, 0n);
    previous = price;
  }
});

test("a shortfall is rounded up to the next price step", () => {
  // One tinybar short moves nothing; a real shortfall moves the price a whole step.
  assert.deepEqual(decide(10n * HBAR - 1n, limits), { mode: "normal", price: HBAR / 2n });
  assert.deepEqual(decide((99n * HBAR) / 10n, limits), { mode: "lean", price: HBAR / 2n + 5_000_000n });
});
