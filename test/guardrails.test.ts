import { test } from "node:test";
import assert from "node:assert/strict";
import { judge, protectFromScam, type Limits, type Proposal, type Treasury } from "../src/guardrails.ts";

const H = 100_000_000n;
const limits: Limits = {
  maxPerAction: 10n * H,
  maxPerDay: 30n * H,
  maxShareInPoolPct: 60,
  approvalAbove: 5n * H,
  minWidthPct: 2,
  maxWidthPct: 50,
};
const treasury: Treasury = { freeValue: 80n * H, inPoolValue: 0n, addedLast24h: 0n, positions: [7n] };
const add = (value: bigint, widthPct = 10) => ({ action: "add" as const, valueTinybar: value, widthPct, reason: "r" });

test("holding is always allowed", () => {
  assert.deepEqual(judge({ action: "hold", reason: "r" }, treasury, limits), { verdict: "hold" });
});

test("a small add within every limit is executed", () => {
  assert.deepEqual(judge(add(3n * H), treasury, limits), { verdict: "execute" });
  assert.deepEqual(judge(add(5n * H), treasury, limits), { verdict: "execute" }, "the threshold itself is allowed");
});

test("a larger add waits for the owner", () => {
  assert.deepEqual(judge(add(8n * H), treasury, limits), { verdict: "needs-approval", rule: "above-approval-threshold" });
});

test("hard limits block, whatever the model says", () => {
  assert.equal((judge(add(11n * H), treasury, limits) as { rule: string }).rule, "max-per-action");
  assert.equal(
    (judge(add(4n * H), { ...treasury, addedLast24h: 28n * H }, limits) as { rule: string }).rule,
    "max-per-day",
  );
  assert.equal((judge(add(4n * H), { ...treasury, freeValue: 3n * H }, limits) as { rule: string }).rule, "not-enough-funds");
  assert.equal(
    (judge(add(4n * H), { ...treasury, freeValue: 20n * H, inPoolValue: 30n * H }, limits) as { rule: string }).rule,
    "max-share-in-pool",
  );
  assert.equal((judge(add(3n * H, 1), treasury, limits) as { rule: string }).rule, "range-width");
  assert.equal((judge(add(3n * H, 80), treasury, limits) as { rule: string }).rule, "range-width");
  assert.equal((judge(add(0n), treasury, limits) as { rule: string }).rule, "non-positive-size");
});

test("no adds into a pool whose token the scam check calls dangerous", () => {
  assert.equal((judge(add(3n * H), treasury, limits, "danger") as { rule: string }).rule, "token-risk");
  assert.deepEqual(judge(add(3n * H), treasury, limits, "caution"), { verdict: "execute" }, "a warning alone does not block");
  assert.deepEqual(judge({ action: "remove", positionId: 7n, reason: "r" }, treasury, limits, "danger"), {
    verdict: "needs-approval",
    rule: "removal",
  }, "getting out stays possible");
});

test("removing a position always needs the owner, and only for positions the agent holds", () => {
  assert.deepEqual(judge({ action: "remove", positionId: 7n, reason: "r" }, treasury, limits), {
    verdict: "needs-approval",
    rule: "removal",
  });
  assert.equal((judge({ action: "remove", positionId: 9n, reason: "r" }, treasury, limits) as { rule: string }).rule, "unknown-position");
});

test("a token that turns dangerous makes the guardian ask to take money out", () => {
  const positions = [{ id: 7n, valueTinybar: 3n * H }, { id: 9n, valueTinybar: 5n * H }];
  const proposed: Proposal = { action: "add", valueTinybar: 2n * H, widthPct: 10, reason: "deepen" };
  const p = protectFromScam(proposed, "danger", positions, "WADE the issuer can take tokens out of anyone's account");
  assert.equal(p.action, "remove");
  assert.equal(p.action === "remove" && p.positionId, 9n, "the biggest position first");
  assert.match(p.reason, /issuer can take tokens/);
  // It still needs the owner's yes.
  assert.deepEqual(judge(p, { ...treasury, positions: [7n, 9n] }, limits, "danger"), { verdict: "needs-approval", rule: "removal" });
});

test("no danger, or nothing in the pool: the proposal stays as it was", () => {
  const proposed: Proposal = { action: "add", valueTinybar: 2n * H, widthPct: 10, reason: "deepen" };
  assert.equal(protectFromScam(proposed, "caution", [{ id: 7n, valueTinybar: H }], ""), proposed);
  assert.equal(protectFromScam(proposed, "danger", [], ""), proposed);
});

test("while liquidity is being pulled out, even a small add waits for the owner", () => {
  assert.deepEqual(judge(add(2n * H), treasury, limits, "looks-fine", "danger"), { verdict: "needs-approval", rule: "liquidity-pulled" });
  assert.deepEqual(judge(add(2n * H), treasury, limits, "looks-fine", "watch"), { verdict: "execute" });
  // Hard limits still come first.
  assert.equal(judge(add(20n * H), treasury, limits, "looks-fine", "danger").verdict, "blocked");
});
