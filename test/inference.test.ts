import { test } from "node:test";
import assert from "node:assert/strict";
import { costMicroUsd, toTinybar } from "../src/inference.ts";

test("cost follows the token prices and rounds up", () => {
  const prices = { input: 0.1, output: 0.5 };
  // 1116 * 0.10 + 839 * 0.50 = 531.1 millionths of a dollar.
  assert.equal(costMicroUsd({ model: "m", inputTokens: 1116, outputTokens: 839 }, prices), 532n);
  assert.equal(costMicroUsd({ model: "m", inputTokens: 0, outputTokens: 0 }, prices), 0n);
});

test("dollars convert to tinybars at the network rate, rounded up", () => {
  // 12 cents buy 1 hbar, so one dollar is 8.333... hbars.
  const rate = { cents: 12n, hbars: 1n };
  assert.equal(toTinybar(1_000_000n, rate), 833_333_334n);
  // $0.12 is exactly one hbar.
  assert.equal(toTinybar(120_000n, rate), 100_000_000n);
  assert.equal(toTinybar(0n, rate), 0n);
});
