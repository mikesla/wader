import { test } from "node:test";
import assert from "node:assert/strict";
import { attribute, statement } from "../src/book.ts";
import type { StoredEntry } from "../src/ledger.ts";

const OWNER = "0.0.1";
const STRANGER = "0.0.9";
const SUPPLIER = "0.0.2";

let seq = 0;
const entry = (at: number, kind: "income" | "expense", what: string, party: string, tinybar: number): StoredEntry => ({
  v: 1,
  kind,
  what,
  tinybar: String(tinybar),
  party,
  tx: `tx${++seq}`,
  at: new Date(at * 1000).toISOString(),
  seq,
  consensusAt: `${at}.000000000`,
});

// Two sales a few minutes apart, each with its data and Claude costs around it.
const ledger = [
  entry(1000, "expense", "pool-facts", SUPPLIER, 5),
  entry(1002, "income", "report", OWNER, 50),
  entry(1003, "expense", "inference", OWNER, 2),
  entry(1600, "expense", "pool-facts", SUPPLIER, 5),
  entry(1601, "income", "report", STRANGER, 50),
  entry(1602, "expense", "inference", OWNER, 3),
  entry(1700, "expense", "retry-test", STRANGER, 100),
  entry(5000, "expense", "pool-facts", SUPPLIER, 5),
];
const entries = attribute(ledger, new Set([OWNER, SUPPLIER]));
const sideOf = (i: number) => entries[i]!.side;

test("a sale's own costs follow the sale, not the account they were paid to", () => {
  assert.deepEqual([0, 1, 2].map(sideOf), ["owner", "owner", "owner"]);
  // Paid to an owner account, yet a cost of serving someone else.
  assert.equal(entries[5]!.own, true);
  assert.notEqual(sideOf(5), "owner");
});

test("a purchase by a tester the agent paid is part of that check, with its costs", () => {
  assert.deepEqual([3, 4, 5, 6].map(sideOf), ["check", "check", "check", "check"]);
});

test("costs with no sale nearby are business costs", () => {
  assert.equal(sideOf(7), "outside");
  assert.equal(entries[7]!.forSale, undefined);
});

test("each cost names the sale it was spent on", () => {
  assert.equal(entries[0]!.forSale, entries[1]!.seq);
  assert.equal(entries[5]!.forSale, entries[4]!.seq);
});

test("the same buyer outside the check window is a real customer", () => {
  const later = attribute([...ledger, entry(9000, "income", "report", STRANGER, 50)], new Set([OWNER, SUPPLIER]));
  assert.equal(later.at(-1)!.side, "outside");
});

test("each side gets its own statement", () => {
  const outside = statement(entries, "outside", 4n);
  assert.deepEqual(outside, { revenue: "0", data: "5", claude: "0", tests: "0", fees: "4", net: "-9", sales: 0 });
  const checks = statement(entries, "check", 2n);
  assert.deepEqual(checks, { revenue: "50", data: "5", claude: "3", tests: "100", fees: "2", net: "-60", sales: 1 });
  const owner = statement(entries, "owner", 1n);
  assert.deepEqual(owner, { revenue: "50", data: "5", claude: "2", tests: "0", fees: "1", net: "42", sales: 1 });
});
