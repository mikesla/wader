// How the agent prices its work depending on how much money it has.
// Above the comfort level it sells at the base price. As the balance falls
// toward the floor the price rises, to rebuild the reserve. Below the floor
// it stops selling: it could no longer be sure to pay for its own inputs.

export type Limits = {
  basePrice: bigint;
  // Balance at or above which the base price applies.
  comfort: bigint;
  // Balance below which the agent stops selling.
  floor: bigint;
  // Price at the floor, as a multiple of the base price.
  maxMultiplier: number;
};

export type Stance =
  | { mode: "normal"; price: bigint }
  | { mode: "lean"; price: bigint }
  | { mode: "paused"; price: null };

// Prices move in steps of 0.05 HBAR so a quote stays valid while a buyer pays.
const STEP = 5_000_000n;

export function decide(balance: bigint, limits: Limits): Stance {
  if (balance < limits.floor) return { mode: "paused", price: null };
  if (balance >= limits.comfort) return { mode: "normal", price: limits.basePrice };

  // Share of the way from comfort down to the floor, in parts per million.
  const span = limits.comfort - limits.floor;
  const depth = ((limits.comfort - balance) * 1_000_000n) / span;
  const extra = BigInt(Math.round((limits.maxMultiplier - 1) * 1_000_000));
  const raw = limits.basePrice + (limits.basePrice * extra * depth) / 1_000_000_000_000n;
  const stepped = ((raw + STEP - 1n) / STEP) * STEP;
  // A shortfall too small to move the price by a step is still normal.
  if (stepped === limits.basePrice) return { mode: "normal", price: stepped };
  return { mode: "lean", price: stepped };
}
