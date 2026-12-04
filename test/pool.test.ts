import { test } from "node:test";
import assert from "node:assert/strict";
import { priceFromSqrt, summarize, type Swap } from "../src/pool.ts";

const Q96 = 2n ** 96n;
// sqrtPriceX96 for a raw token1/token0 ratio that is a perfect square.
const sqrtFor = (root: bigint) => root * Q96;

test("price accounts for token decimals", () => {
  // Raw ratio 4 with 6 and 8 decimals: 4 * 10^(6-8) = 0.04.
  assert.equal(priceFromSqrt(sqrtFor(2n), 6, 8), 0.04);
  assert.equal(priceFromSqrt(sqrtFor(2n), 6, 6), 4);
});

test("an empty window has no prices and zero volume", () => {
  const s = summarize([], 3000, 6, 8);
  assert.equal(s.swaps, 0);
  assert.equal(s.volume0, "0");
  assert.equal(s.priceOpen, null);
  assert.equal(s.changePct, null);
  assert.equal(s.largestMoveBps, null);
});

test("volume counts both directions; the fee is charged on the token paid in", () => {
  const swaps: Swap[] = [
    // Trader pays 100 token0, receives 390 token1.
    { timestamp: "1.0", amount0: 100_000_000n, amount1: -39_000_000_000n, sqrtPriceX96: sqrtFor(2n) },
    // Trader pays 500 token1, receives 120 token0.
    { timestamp: "2.0", amount0: -120_000_000n, amount1: 50_000_000_000n, sqrtPriceX96: sqrtFor(3n) },
  ];
  const s = summarize(swaps, 3000, 6, 8);
  assert.equal(s.swaps, 2);
  assert.equal(s.volume0, "220");
  assert.equal(s.volume1, "890");
  assert.equal(s.paidIn0, "100");
  assert.equal(s.paidIn1, "500");
  assert.equal(s.fees0, "0.3");
  assert.equal(s.fees1, "1.5");
  assert.equal(s.priceOpen, 0.04);
  assert.equal(s.priceClose, 0.09);
  assert.equal(s.priceHigh, 0.09);
  assert.equal(s.priceLow, 0.04);
  assert.equal(Math.round(s.changePct!), 125);
  assert.equal(s.largestMoveBps, 12500);
});
