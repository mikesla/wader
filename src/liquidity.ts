// The liquidity traffic light for SaucerSwap pools on Hedera. SaucerSwap V2 is a Uniswap v3 fork
// with no hooks, so nothing inside the pool counts withdrawals. Instead the agent reads the pool's
// own Mint and Burn events from the mirror node and applies the same rules as the PoolPassport
// hook on Sepolia (hook/src/PoolPassport.sol, health()). Anyone can redo the sum from the same
// public events.

import { decodeEventLog, parseAbi, toEventSelector, type Hex } from "viem";
import { contractLogs, getJson } from "./mirror.ts";

export type Level = "ok" | "watch" | "danger";
export type LiquidityStatus = {
  level: Level;
  why: string;
  // Liquidity units added and taken out by positions around the price, as in the hook.
  removedLastHour: string;
  removedLastDay: string;
  addedLastDay: string;
  // Burn events seen in the last day, near the price or not.
  withdrawalsLastDay: number;
};

const abi = parseAbi([
  "event Mint(address sender, address indexed owner, int24 indexed tickLower, int24 indexed tickUpper, uint128 amount, uint256 amount0, uint256 amount1)",
  "event Burn(address indexed owner, int24 indexed tickLower, int24 indexed tickUpper, uint128 amount, uint256 amount0, uint256 amount1)",
]);
export const MINT_TOPIC = toEventSelector("Mint(address,address,int24,int24,uint128,uint256,uint256)");
export const BURN_TOPIC = toEventSelector("Burn(address,int24,int24,uint128,uint256,uint256)");

/** The hook's rules, word for word: a sudden pull, a slow drain over the day, a new or quiet pool. */
export function health(liquidity: bigint, removedLastHour: bigint, removedLastDay: bigint, ageSeconds: number, tradesLastDay: number): { level: Level; why: string } {
  if (liquidity === 0n) return { level: "danger", why: "no liquidity left at the price" };
  const hourPct = (removedLastHour * 100n) / (liquidity + removedLastHour);
  const dayPct = (removedLastDay * 100n) / (liquidity + removedLastDay);
  if (hourPct >= 30n) return { level: "danger", why: `${hourPct}% of the liquidity was taken out in the last hour` };
  if (dayPct >= 50n) return { level: "danger", why: `${dayPct}% of the liquidity was taken out in the last day` };
  if (dayPct >= 20n) return { level: "watch", why: `${dayPct}% of the liquidity was taken out in the last day` };
  if (ageSeconds < 86_400) return { level: "watch", why: "the pool is less than a day old" };
  if (tradesLastDay === 0) return { level: "watch", why: "no trades in the last day" };
  return { level: "ok", why: "nothing unusual in the last day" };
}

type Change = { at: number; amount: bigint; tickLower: number; tickUpper: number };

/** Sums what was added and taken out near `tick` over the last hour and day. Pure. */
export function sumChanges(mints: Change[], burns: Change[], tick: number, nowSec: number) {
  const near = (c: Change) => c.tickLower <= tick && tick < c.tickUpper;
  const since = (c: Change, sec: number) => c.at > nowSec - sec;
  const sum = (list: Change[]) => list.reduce((s, c) => s + c.amount, 0n);
  return {
    removedLastHour: sum(burns.filter(c => near(c) && since(c, 3600))),
    removedLastDay: sum(burns.filter(c => near(c) && since(c, 86_400))),
    addedLastDay: sum(mints.filter(c => near(c) && since(c, 86_400))),
  };
}

async function changes(pool: string, topic: Hex, eventName: "Mint" | "Burn", fromSec: number, toSec: number): Promise<Change[]> {
  const { logs } = await contractLogs(pool, topic, fromSec, toSec, 1000);
  return logs.map(log => {
    const { args } = decodeEventLog({ abi, eventName, topics: log.topics as [Hex, ...Hex[]], data: log.data });
    return { at: Number(log.timestamp), amount: args.amount, tickLower: args.tickLower, tickUpper: args.tickUpper };
  });
}

/**
 * The traffic light for one SaucerSwap V2 pool. `tick` and `liquidity` are the pool's now; positions
 * are judged by whether they straddle today's price, which is close enough over a day.
 */
export async function liquidityStatus(pool: string, tick: number, liquidity: bigint, tradesLastDay: number): Promise<LiquidityStatus> {
  const now = Math.floor(Date.now() / 1000);
  const [mints, burns, contract] = await Promise.all([
    changes(pool, MINT_TOPIC, "Mint", now - 86_400, now),
    changes(pool, BURN_TOPIC, "Burn", now - 86_400, now),
    getJson<{ created_timestamp: string }>(`/api/v1/contracts/${pool}`),
  ]);
  const s = sumChanges(mints, burns, tick, now);
  const verdict = health(liquidity, s.removedLastHour, s.removedLastDay, now - Number(contract.created_timestamp), tradesLastDay);
  return {
    ...verdict,
    removedLastHour: s.removedLastHour.toString(),
    removedLastDay: s.removedLastDay.toString(),
    addedLastDay: s.addedLastDay.toString(),
    withdrawalsLastDay: burns.length,
  };
}
