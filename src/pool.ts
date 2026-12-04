// Facts about one SaucerSwap V2 pool on Hedera testnet over a time window.
// Numbers only: no opinions are formed here.

import { decodeEventLog, formatUnits, parseAbi, toEventSelector, type Hex } from "viem";
import { MIRROR_URL, contractCall, contractId, contractLogs } from "./mirror.ts";

// SaucerSwap V2 factory on Hedera testnet (0.0.1197038).
export const FACTORY = "0x00000000000000000000000000000000001243ee";
export const FACTORY_ID = "0.0.1197038";
// USDC / WHBAR, 0.30% fee.
export const DEFAULT_POOL = "0x914b98992d7ed602d1f5d9084ece8160fc0e741a";

const MAX_SWAPS = 2000;

const poolAbi = parseAbi([
  "function factory() view returns (address)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function fee() view returns (uint24)",
  "function liquidity() view returns (uint128)",
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
]);
const erc20Abi = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);
const SWAP_TOPIC = toEventSelector("Swap(address,address,int256,int256,uint160,uint128,int24)");

export type Token = { address: string; symbol: string; decimals: number };
export type Swap = { timestamp: string; amount0: bigint; amount1: bigint; sqrtPriceX96: bigint };

export type PoolFacts = {
  pool: { address: string; contractId: string; factory: string; feePct: number };
  token0: Token;
  token1: Token;
  now: { price: number; priceUnit: string; tick: number; liquidity: string; depth0: string; depth1: string };
  window: {
    hours: number;
    from: string;
    to: string;
    swaps: number;
    truncated: boolean;
    volume0: string;
    volume1: string;
    fees0: string;
    fees1: string;
    priceOpen: number | null;
    priceClose: number | null;
    priceHigh: number | null;
    priceLow: number | null;
    changePct: number | null;
    largestMoveBps: number | null;
  };
  source: { mirror: string; logsQuery: string; readAt: string };
};

export class NotAPoolError extends Error {}

// Price of token0 in units of token1, adjusted for decimals.
export function priceFromSqrt(sqrtPriceX96: bigint, decimals0: number, decimals1: number): number {
  const ratio = Number(sqrtPriceX96) / 2 ** 96;
  return ratio * ratio * 10 ** (decimals0 - decimals1);
}

export function summarize(swaps: Swap[], feePpm: number, decimals0: number, decimals1: number) {
  let volume0 = 0n;
  let volume1 = 0n;
  let fees0 = 0n;
  let fees1 = 0n;
  const prices: number[] = [];
  let largestMoveBps: number | null = null;
  for (const swap of swaps) {
    volume0 += swap.amount0 < 0n ? -swap.amount0 : swap.amount0;
    volume1 += swap.amount1 < 0n ? -swap.amount1 : swap.amount1;
    // The trader pays the fee on the token going into the pool (positive amount).
    if (swap.amount0 > 0n) fees0 += (swap.amount0 * BigInt(feePpm)) / 1_000_000n;
    if (swap.amount1 > 0n) fees1 += (swap.amount1 * BigInt(feePpm)) / 1_000_000n;
    const price = priceFromSqrt(swap.sqrtPriceX96, decimals0, decimals1);
    const previous = prices.at(-1);
    if (previous !== undefined && previous > 0) {
      const move = Math.abs(price / previous - 1) * 10_000;
      if (largestMoveBps === null || move > largestMoveBps) largestMoveBps = move;
    }
    prices.push(price);
  }
  const open = prices[0] ?? null;
  const close = prices.at(-1) ?? null;
  return {
    swaps: swaps.length,
    volume0: formatUnits(volume0, decimals0),
    volume1: formatUnits(volume1, decimals1),
    fees0: formatUnits(fees0, decimals0),
    fees1: formatUnits(fees1, decimals1),
    priceOpen: open,
    priceClose: close,
    priceHigh: prices.length ? Math.max(...prices) : null,
    priceLow: prices.length ? Math.min(...prices) : null,
    changePct: open && close ? (close / open - 1) * 100 : null,
    largestMoveBps: largestMoveBps === null ? null : Math.round(largestMoveBps * 100) / 100,
  };
}

async function readToken(address: string): Promise<Token> {
  const [symbol, decimals] = await Promise.all([
    contractCall(address, erc20Abi, "symbol"),
    contractCall(address, erc20Abi, "decimals"),
  ]);
  return { address, symbol: String(symbol), decimals: Number(decimals) };
}

export async function readPool(address: string, hours = 24): Promise<PoolFacts> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new NotAPoolError("Pool must be a 0x address");
  const pool = address.toLowerCase();

  let factory: string;
  try {
    factory = String(await contractCall(pool, poolAbi, "factory")).toLowerCase();
  } catch {
    throw new NotAPoolError("No SaucerSwap V2 pool at this address");
  }
  if (factory !== FACTORY) throw new NotAPoolError("This pool does not belong to the SaucerSwap V2 factory");

  const [token0Address, token1Address, fee, liquidity, slot0, id] = await Promise.all([
    contractCall(pool, poolAbi, "token0"),
    contractCall(pool, poolAbi, "token1"),
    contractCall(pool, poolAbi, "fee"),
    contractCall(pool, poolAbi, "liquidity"),
    contractCall(pool, poolAbi, "slot0"),
    contractId(pool),
  ]);
  const [token0, token1] = await Promise.all([readToken(String(token0Address)), readToken(String(token1Address))]);
  const [sqrtPriceX96, tick] = slot0 as readonly [bigint, number];
  const feePpm = Number(fee);

  const toSec = Math.floor(Date.now() / 1000);
  const fromSec = toSec - hours * 3600;
  const { logs, truncated } = await contractLogs(pool, SWAP_TOPIC, fromSec, toSec, MAX_SWAPS);
  const swaps: Swap[] = logs.map(log => {
    const { args } = decodeEventLog({ abi: poolAbi, eventName: "Swap", topics: log.topics as [Hex, ...Hex[]], data: log.data });
    return { timestamp: log.timestamp, amount0: args.amount0, amount1: args.amount1, sqrtPriceX96: args.sqrtPriceX96 };
  });

  // Tokens that the pool would hold if all active liquidity sat at the current price.
  const L = liquidity as bigint;
  const Q96 = 2n ** 96n;
  const depth0 = sqrtPriceX96 > 0n ? (L * Q96) / sqrtPriceX96 : 0n;
  const depth1 = (L * sqrtPriceX96) / Q96;

  return {
    pool: { address: pool, contractId: id, factory: FACTORY_ID, feePct: feePpm / 10_000 },
    token0,
    token1,
    now: {
      price: priceFromSqrt(sqrtPriceX96, token0.decimals, token1.decimals),
      priceUnit: `${token1.symbol} per ${token0.symbol}`,
      tick: Number(tick),
      liquidity: L.toString(),
      depth0: formatUnits(depth0, token0.decimals),
      depth1: formatUnits(depth1, token1.decimals),
    },
    window: {
      hours,
      from: new Date(fromSec * 1000).toISOString(),
      to: new Date(toSec * 1000).toISOString(),
      truncated,
      ...summarize(swaps, feePpm, token0.decimals, token1.decimals),
    },
    source: {
      mirror: MIRROR_URL,
      logsQuery: `/api/v1/contracts/${pool}/results/logs?topic0=${SWAP_TOPIC}&timestamp=gte:${fromSec}&timestamp=lte:${toSec}`,
      readAt: new Date().toISOString(),
    },
  };
}
