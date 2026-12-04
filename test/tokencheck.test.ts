import { test } from "node:test";
import assert from "node:assert/strict";
import { assess, idFromEvm, verdictOf, type TokenInfo } from "../src/tokencheck.ts";

const NOW = 1_800_000_000;
const plain: TokenInfo = {
  token_id: "0.0.11729994",
  symbol: "WADE",
  name: "Wader Demo Project",
  created_timestamp: String(NOW - 10 * 86_400),
  supply_type: "FINITE",
  custom_fees: { fixed_fees: [], fractional_fees: [] },
};
const codes = (t: TokenInfo) => assess(t, NOW).flags.map(f => f.code);

test("a plain project token with no special powers passes", () => {
  assert.deepEqual(codes(plain), []);
  assert.equal(verdictOf([assess(plain, NOW)]), "looks-fine");
});

test("the real WHBAR and USDC pass, copies of them don't", () => {
  assert.deepEqual(codes({ ...plain, token_id: "0.0.15058", symbol: "WHBAR", supply_key: { key: "x" }, supply_type: "INFINITE" }), [], "a wrapper mints by design");
  assert.deepEqual(codes({ ...plain, token_id: "0.0.429274", symbol: "USDC" }), []);
  assert.deepEqual(codes({ ...plain, token_id: "0.0.999", symbol: "USDC" }), ["copies-a-known-symbol"]);
  assert.deepEqual(codes({ ...plain, token_id: "0.0.999", symbol: "u.s.d.c" }), ["copies-a-known-symbol"]);
  const fake = assess({ ...plain, token_id: "0.0.999", symbol: "USDC" }, NOW);
  assert.match(fake.flags[0]!.text, /0\.0\.429274/);
  assert.equal(verdictOf([fake]), "danger");
});

test("issuer powers and fees are flagged", () => {
  assert.deepEqual(codes({ ...plain, wipe_key: { key: "x" } }), ["can-wipe"]);
  assert.deepEqual(codes({ ...plain, freeze_key: { key: "x" }, pause_key: { key: "x" } }), ["can-freeze", "can-pause"]);
  assert.deepEqual(codes({ ...plain, supply_key: { key: "x" }, supply_type: "INFINITE" }), ["can-mint-without-limit"]);
  assert.deepEqual(codes({ ...plain, supply_key: { key: "x" } }), [], "a capped supply is fine");
  assert.deepEqual(codes({ ...plain, custom_fees: { fixed_fees: [{}], fractional_fees: [] } }), ["transfer-fees"]);
});

test("a token made today is a warning, not a danger", () => {
  const young = assess({ ...plain, created_timestamp: String(NOW - 3600) }, NOW);
  assert.deepEqual(young.flags.map(f => f.code), ["new-token"]);
  assert.equal(verdictOf([young]), "caution");
});

test("long-zero EVM addresses map back to Hedera ids", () => {
  assert.equal(idFromEvm("0x0000000000000000000000000000000000003aD2"), "0.0.15058");
  assert.equal(idFromEvm("0x0000000000000000000000000000000000b2fd4a"), "0.0.11730250");
});
