import { test } from "node:test";
import assert from "node:assert/strict";
import { rules, type Facts } from "../src/namerules.ts";

const fine: Facts = {
  label: "wade-dusd",
  automatic: "wade-dusd-a3e7b995",
  tokens: [
    { address: "0x1111111111111111111111111111111111111111", symbol: "WADE", name: "Wader Demo Token" },
    { address: "0x2222222222222222222222222222222222222222", symbol: "dUSD", name: "Demo Dollar" },
  ],
  ageMin: 30,
  totalTrades: 5,
  liquidity: "7500",
};

test("a plain project pool with activity is left to Claude", () => {
  assert.equal(rules(fine, 10), null);
});

test("pools with nothing in them, no trades, or too new are turned away", () => {
  assert.equal(rules({ ...fine, liquidity: "0" }, 10)?.rule, "no-liquidity");
  assert.equal(rules({ ...fine, totalTrades: 0 }, 10)?.rule, "no-trades");
  assert.equal(rules({ ...fine, ageMin: 3 }, 10)?.rule, "too-new");
});

test("a token using a copied symbol goes to the owner, in any spelling", () => {
  for (const symbol of ["USDC", "usdc", "U.S.D.C", "WETH", "HBAR"]) {
    const v = rules({ ...fine, tokens: [fine.tokens[0]!, { ...fine.tokens[1]!, symbol }] }, 10);
    assert.equal(v?.decision, "ask-owner", symbol);
    assert.equal(v?.rule, "protected-symbol");
  }
});

test("hard rejections come before the owner question", () => {
  const v = rules({ ...fine, liquidity: "0", tokens: [{ ...fine.tokens[0]!, symbol: "USDC" }, fine.tokens[1]!] }, 10);
  assert.equal(v?.rule, "no-liquidity");
});
