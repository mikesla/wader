// What the guardian may do on its own, what needs the owner, and what it may not do at all.
// The model proposes; this code decides. Amounts are in tinybars of HBAR value.

export type Proposal =
  | { action: "hold"; reason: string }
  | { action: "add"; valueTinybar: bigint; widthPct: number; reason: string }
  | { action: "remove"; positionId: bigint; reason: string };

export type Limits = {
  // Largest single add the guardian may make.
  maxPerAction: bigint;
  // Most it may add in 24 hours, approved actions included.
  maxPerDay: bigint;
  // Most of the treasury that may sit in the pool after the action, in percent.
  maxShareInPoolPct: number;
  // Adds above this need the owner's approval; at or below it the guardian acts alone.
  approvalAbove: bigint;
  // Range width the guardian may choose, in percent either side of the price.
  minWidthPct: number;
  maxWidthPct: number;
};

export type Treasury = {
  // Value of what the agent holds outside the pool and inside it, in tinybars.
  freeValue: bigint;
  inPoolValue: bigint;
  addedLast24h: bigint;
  positions: bigint[];
};

export type Verdict =
  | { verdict: "hold" }
  | { verdict: "execute" }
  | { verdict: "needs-approval"; rule: string }
  | { verdict: "blocked"; rule: string; detail: string };

// What the scam check said about the pool's tokens (see tokencheck.ts).
export type TokenRisk = "looks-fine" | "caution" | "danger";

/**
 * When a pool token turns dangerous (say the issuer added a wipe key or transfer fees after we
 * went in), getting the project's money out comes first, whatever the model suggested. The
 * removal still goes through judge(), so it waits for the owner's yes like any other removal.
 */
export function protectFromScam(
  p: Proposal,
  risk: TokenRisk,
  positions: { id: bigint; valueTinybar: bigint }[],
  why: string,
): Proposal {
  if (risk !== "danger" || positions.length === 0 || p.action === "remove") return p;
  const biggest = positions.reduce((a, b) => (b.valueTinybar > a.valueTinybar ? b : a));
  return {
    action: "remove",
    positionId: biggest.id,
    reason: `One of the pool's tokens now looks dangerous: ${why}. I'd take our biggest position out before anything else happens, which needs your yes.`,
  };
}

// The pool's liquidity traffic light (see liquidity.ts and the hook's health()).
export type PoolLight = "ok" | "watch" | "danger";

export function judge(p: Proposal, t: Treasury, limits: Limits, risk: TokenRisk = "looks-fine", light: PoolLight = "ok"): Verdict {
  if (p.action === "hold") return { verdict: "hold" };

  if (p.action === "remove") {
    if (!t.positions.includes(p.positionId)) {
      return { verdict: "blocked", rule: "unknown-position", detail: `position ${p.positionId} is not held by the agent` };
    }
    // Taking liquidity out lowers risk to the treasury but hurts the pool: the owner decides.
    return { verdict: "needs-approval", rule: "removal" };
  }

  if (p.valueTinybar <= 0n) return { verdict: "blocked", rule: "non-positive-size", detail: "nothing to add" };
  // Never put the project's money next to a token that copies a known one or that its issuer
  // can take back. Taking liquidity out is still possible (with the owner's yes, above).
  if (risk === "danger") {
    return { verdict: "blocked", rule: "token-risk", detail: "the scam check flagged one of the pool's tokens as dangerous" };
  }
  if (p.widthPct < limits.minWidthPct || p.widthPct > limits.maxWidthPct) {
    return {
      verdict: "blocked",
      rule: "range-width",
      detail: `width ${p.widthPct}% is outside ${limits.minWidthPct}–${limits.maxWidthPct}%`,
    };
  }
  if (p.valueTinybar > limits.maxPerAction) {
    return { verdict: "blocked", rule: "max-per-action", detail: `${p.valueTinybar} is above the per-action limit ${limits.maxPerAction}` };
  }
  if (t.addedLast24h + p.valueTinybar > limits.maxPerDay) {
    return {
      verdict: "blocked",
      rule: "max-per-day",
      detail: `${t.addedLast24h} already added today; ${p.valueTinybar} more would pass ${limits.maxPerDay}`,
    };
  }
  if (p.valueTinybar > t.freeValue) {
    return { verdict: "blocked", rule: "not-enough-funds", detail: `${p.valueTinybar} asked, ${t.freeValue} free` };
  }
  const total = t.freeValue + t.inPoolValue;
  const afterInPool = t.inPoolValue + p.valueTinybar;
  if (total > 0n && afterInPool * 100n > total * BigInt(limits.maxShareInPoolPct)) {
    return {
      verdict: "blocked",
      rule: "max-share-in-pool",
      detail: `${(Number(afterInPool * 1000n / total) / 10).toFixed(1)}% of the treasury would be in the pool, limit ${limits.maxShareInPoolPct}%`,
    };
  }
  if (p.valueTinybar > limits.approvalAbove) return { verdict: "needs-approval", rule: "above-approval-threshold" };
  // Someone is pulling liquidity out fast: maybe a rug pull. Putting the project's money in
  // then is a call for a person, whatever its size.
  if (light === "danger") return { verdict: "needs-approval", rule: "liquidity-pulled" };
  return { verdict: "execute" };
}
