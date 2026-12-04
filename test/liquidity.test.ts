import { test } from "node:test";
import assert from "node:assert/strict";
import { health, sumChanges } from "../src/liquidity.ts";

const E18 = 10n ** 18n;
const DAY = 86_400;

// Same cases as the hook's tests (hook/test/PoolPassport.t.sol), so both lights agree.
test("the rules match the hook's", () => {
  assert.deepEqual(health(E18, 0n, 0n, 3600, 5), { level: "watch", why: "the pool is less than a day old" });
  assert.deepEqual(health(E18, 0n, 0n, 2 * DAY, 1), { level: "ok", why: "nothing unusual in the last day" });
  assert.deepEqual(health(E18, 0n, 0n, 2 * DAY, 0), { level: "watch", why: "no trades in the last day" });
  assert.deepEqual(health((6n * E18) / 10n, (4n * E18) / 10n, (4n * E18) / 10n, 2 * DAY, 1), {
    level: "danger",
    why: "40% of the liquidity was taken out in the last hour",
  });
  assert.deepEqual(health((7n * E18) / 10n, (1n * E18) / 10n, (3n * E18) / 10n, 2 * DAY, 1), {
    level: "watch",
    why: "30% of the liquidity was taken out in the last day",
  });
  assert.deepEqual(health((4n * E18) / 10n, (1n * E18) / 10n, (6n * E18) / 10n, 2 * DAY, 1), {
    level: "danger",
    why: "60% of the liquidity was taken out in the last day",
  });
  assert.deepEqual(health(0n, 0n, 0n, 2 * DAY, 1), { level: "danger", why: "no liquidity left at the price" });
});

test("only changes near the price count, and only inside the window", () => {
  const now = 1_800_000_000;
  const at = (agoSec: number, amount: bigint, tickLower = -120, tickUpper = 120) => ({ at: now - agoSec, amount, tickLower, tickUpper });
  const burns = [
    at(600, 10n), // in the last hour
    at(5 * 3600, 20n), // earlier today
    at(2 * DAY, 40n), // yesterday's, out of the window
    at(600, 80n, 6000, 6060), // far from the price
  ];
  const mints = [at(3600 * 3, 7n), at(600, 9n, 6000, 6060)];
  assert.deepEqual(sumChanges(mints, burns, 0, now), { removedLastHour: 10n, removedLastDay: 30n, addedLastDay: 7n });
});
