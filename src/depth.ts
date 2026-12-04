// How much has to be paid into a concentrated-liquidity pool to move its price
// by a given percentage. Pure arithmetic over the pool's liquidity distribution.
//
// Price here is the pool's own: token1 per token0, in raw units. "Up" means
// token0 gets more expensive, which happens when traders pay token1 in.

export type TickNet = { tick: number; liquidityNet: bigint };

export type DepthState = {
  // Current tick and the square root of the current raw price.
  tick: number;
  sqrtPrice: number;
  // Liquidity active at the current price.
  liquidity: bigint;
  // Pool fee in parts per million.
  feePpm: number;
};

export type Depth = {
  // Raw amount of the input token, fee included.
  amountIn: number;
  // Raw amount of the other token the trader receives for it.
  amountOut: number;
  // True when the pool ran out of liquidity before the price got there:
  // past that point the price moves without anything more being paid.
  exhausted: boolean;
};

const sqrtAtTick = (tick: number) => Math.pow(1.0001, tick / 2);

// Paying token1 in to push the price up by `movePct` percent.
export function depthUp(state: DepthState, ticks: TickNet[], movePct: number): Depth {
  const target = state.sqrtPrice * Math.sqrt(1 + movePct / 100);
  const above = ticks.filter(t => t.tick > state.tick).sort((a, b) => a.tick - b.tick);
  let current = state.sqrtPrice;
  let liquidity = state.liquidity;
  let amount = 0;
  let out = 0;
  let exhausted = false;
  for (const t of above) {
    if (current >= target) break;
    const boundary = sqrtAtTick(t.tick);
    const end = Math.min(boundary, target);
    if (liquidity <= 0n) exhausted = true;
    else if (end > current) {
      amount += Number(liquidity) * (end - current);
      out += Number(liquidity) * (1 / current - 1 / end);
    }
    current = Math.max(current, end);
    if (boundary <= target) liquidity += t.liquidityNet;
  }
  if (current < target) {
    if (liquidity <= 0n) exhausted = true;
    else {
      amount += Number(liquidity) * (target - current);
      out += Number(liquidity) * (1 / current - 1 / target);
    }
  }
  return { amountIn: amount / (1 - state.feePpm / 1_000_000), amountOut: out, exhausted };
}

// Paying token0 in to push the price down by `movePct` percent.
export function depthDown(state: DepthState, ticks: TickNet[], movePct: number): Depth {
  const target = state.sqrtPrice * Math.sqrt(1 - movePct / 100);
  const below = ticks.filter(t => t.tick <= state.tick).sort((a, b) => b.tick - a.tick);
  let current = state.sqrtPrice;
  let liquidity = state.liquidity;
  let amount = 0;
  let out = 0;
  let exhausted = false;
  for (const t of below) {
    if (current <= target) break;
    const boundary = sqrtAtTick(t.tick);
    const end = Math.max(boundary, target);
    if (liquidity <= 0n) exhausted = true;
    else if (end < current) {
      amount += Number(liquidity) * (1 / end - 1 / current);
      out += Number(liquidity) * (current - end);
    }
    current = Math.min(current, end);
    // Crossing a tick downward removes what crossing it upward would add.
    if (boundary >= target) liquidity -= t.liquidityNet;
  }
  if (current > target) {
    if (liquidity <= 0n) exhausted = true;
    else {
      amount += Number(liquidity) * (1 / target - 1 / current);
      out += Number(liquidity) * (current - target);
    }
  }
  return { amountIn: amount / (1 - state.feePpm / 1_000_000), amountOut: out, exhausted };
}

// Ticks to look at on each side of the current one to cover a move of `movePct` percent.
export function ticksForMove(movePct: number): number {
  return Math.ceil(Math.log(1 + movePct / 100) / Math.log(1.0001)) + 1;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
