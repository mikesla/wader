import { test } from "node:test";
import assert from "node:assert/strict";
import { depthDown, depthUp, median, ticksForMove, type DepthState, type TickNet } from "../src/depth.ts";

const L = 1_000_000_000_000n;
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual / expected - 1) < 1e-9, `${actual} is not close to ${expected}`);

// One position from tick -6000 to 6000, price at tick 0 (sqrt price 1), no fee.
const wide: TickNet[] = [
  { tick: -6000, liquidityNet: L },
  { tick: 6000, liquidityNet: -L },
];
const state: DepthState = { tick: 0, sqrtPrice: 1, liquidity: L, feePpm: 0 };

test("inside one range the depth follows the constant-liquidity formulas", () => {
  const up = depthUp(state, wide, 1);
  near(up.amountIn, Number(L) * (Math.sqrt(1.01) - 1));
  near(up.amountOut, Number(L) * (1 - 1 / Math.sqrt(1.01)));
  assert.equal(up.exhausted, false);
  const down = depthDown(state, wide, 1);
  near(down.amountIn, Number(L) * (1 / Math.sqrt(0.99) - 1));
  near(down.amountOut, Number(L) * (1 - Math.sqrt(0.99)));
  assert.equal(down.exhausted, false);
});

test("the fee is added on top of what moves the price", () => {
  const withFee = depthUp({ ...state, feePpm: 3000 }, wide, 1);
  near(withFee.amountIn, (Number(L) * (Math.sqrt(1.01) - 1)) / 0.997);
  // What comes out depends on the price move only, not on the fee.
  near(withFee.amountOut, depthUp(state, wide, 1).amountOut);
});

test("a deeper move costs more", () => {
  assert.ok(depthUp(state, wide, 5).amountIn > depthUp(state, wide, 2).amountIn);
  assert.ok(depthDown(state, wide, 5).amountIn > depthDown(state, wide, 2).amountIn);
});

test("liquidity that ends before the target is reported as exhausted", () => {
  // The only position ends at tick 60, about 0.6% above the price.
  const narrow: TickNet[] = [
    { tick: -60, liquidityNet: L },
    { tick: 60, liquidityNet: -L },
  ];
  const up = depthUp(state, narrow, 1);
  near(up.amountIn, Number(L) * (Math.pow(1.0001, 30) - 1));
  assert.equal(up.exhausted, true);
  const down = depthDown(state, narrow, 1);
  near(down.amountIn, Number(L) * (1 / Math.pow(1.0001, -30) - 1));
  assert.equal(down.exhausted, true);
});

test("a second position further out adds its liquidity once its tick is crossed", () => {
  const stacked: TickNet[] = [
    { tick: -6000, liquidityNet: L },
    { tick: 60, liquidityNet: L },
    { tick: 6000, liquidityNet: -2n * L },
  ];
  const boundary = Math.pow(1.0001, 30);
  const target = Math.sqrt(1.02);
  const up = depthUp(state, stacked, 2);
  near(up.amountIn, Number(L) * (boundary - 1) + 2 * Number(L) * (target - boundary));
  near(up.amountOut, Number(L) * (1 - 1 / boundary) + 2 * Number(L) * (1 / boundary - 1 / target));
  assert.equal(up.exhausted, false);
});

test("helpers", () => {
  assert.equal(ticksForMove(10), 955);
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
});
