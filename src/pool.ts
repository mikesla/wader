// Facts about one SaucerSwap V2 pool on Hedera testnet: what it holds, how far
// a trade moves its price, what happened in it over a time window, and a few
// ratios a small project needs to judge a thin pool. Numbers only: no opinions
// are formed here.

import { liquidityStatus, type LiquidityStatus } from "./liquidity.ts";
import { decodeEventLog, formatUnits, parseAbi, toEventSelector, type Hex } from "viem";
import { depthDown, depthUp, median, ticksForMove, type DepthState, type TickNet } from "./depth.ts";
import { MIRROR_URL, contractCall, contractId, contractLogs } from "./mirror.ts";
import { checkTokens, type PoolCheck } from "./tokencheck.ts";

// SaucerSwap V2 factory on Hedera testnet (0.0.1197038).
export const FACTORY = "0x00000000000000000000000000000000001243ee";
export const FACTORY_ID = "0.0.1197038";
// USDC / WHBAR, 0.30% fee.
export const DEFAULT_POOL = "0x914b98992d7ed602d1f5d9084ece8160fc0e741a";

const MAX_SWAPS = 2000;
// Price moves the depth table covers, in percent, and how many initialized
// ticks around the price are read to compute it.
const DEPTH_MOVES = [1, 2, 5, 10];
const MAX_TICKS = 150;

const poolAbi = parseAbi([
  "function factory() view returns (address)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function fee() view returns (uint24)",
  "function liquidity() view returns (uint128)",
  "function tickSpacing() view returns (int24)",
  "function tickBitmap(int16 wordPosition) view returns (uint256)",
  "function ticks(int24 tick) view returns (uint128 liquidityGross, int128 liquidityNet, uint256 feeGrowthOutside0X128, uint256 feeGrowthOutside1X128, int56 tickCumulativeOutside, uint160 secondsPerLiquidityOutsideX128, uint32 secondsOutside, bool initialized)",
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
]);
const erc20Abi = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address owner) view returns (uint256)",
]);
export const SWAP_TOPIC = toEventSelector("Swap(address,address,int256,int256,uint160,uint128,int24)");

export type Token = { address: string; symbol: string; decimals: number };
export type Swap = { timestamp: string; amount0: bigint; amount1: bigint; sqrtPriceX96: bigint };

export type PoolFacts = {
  pool: { address: string; contractId: string; factory: string; feePct: number };
  token0: Token;
  token1: Token;
  now: { price: number; priceUnit: string; tick: number; liquidity: string; reserves0: string; reserves1: string };
  // What must be paid in, fee included, to move the price by each percentage.
  // Up: token0 gets dearer, traders pay token1. Down: traders pay token0.
  // exhausted: the pool runs out of liquidity before the price gets that far.
  depth: {
    movePct: number;
    // valueInToken1 puts both sides in the same unit so they can be compared.
    // receive is what the trader gets back for paying that much.
    up: { pay: number; token: string; receive: number; receiveToken: string; valueInToken1: number; exhausted: boolean };
    down: { pay: number; token: string; receive: number; receiveToken: string; valueInToken1: number; exhausted: boolean };
  }[];
  depthTruncated: boolean;
  // Scam check of both tokens: copied symbols, issuer powers, transfer fees, age.
  tokenCheck: PoolCheck;
  // Traffic light for liquidity pulled out, from the pool's Mint and Burn events (see liquidity.ts).
  liquidityStatus: LiquidityStatus;
  window: {
    hours: number;
    from: string;
    to: string;
    swaps: number;
    truncated: boolean;
    // Both directions together.
    volume0: string;
    volume1: string;
    // Only what traders paid into the pool; fees are charged on this side.
    paidIn0: string;
    paidIn1: string;
    fees0: string;
    fees1: string;
    priceOpen: number | null;
    priceClose: number | null;
    priceHigh: number | null;
    priceLow: number | null;
    changePct: number | null;
    largestMoveBps: number | null;
    medianMoveBps: number | null;
    // Size of a typical and of the largest single payment into the pool, per token.
    medianPaidIn0: number | null;
    medianPaidIn1: number | null;
    largestPaidIn0: number | null;
    largestPaidIn1: number | null;
  };
  // Ratios for judging a thin pool. Values are in token1 terms at the current price.
  health: {
    // Everything the pool holds, valued in token1.
    tvlInToken1: number;
    // Window volume paid in, as a percentage of what the pool holds.
    turnoverPct: number;
    // Fees of the window as a percentage of what the pool holds: what liquidity providers earned.
    feeYieldPct: number;
    // Largest single payment of the window against the 2% depth on its side (1 = equal).
    largestTradeVsDepth2Pct: { payingToken0: number | null; payingToken1: number | null };
    // Roughly how many times the active liquidity would have to grow for the
    // largest price move of the window to stay within 1%. 1 means it already does.
    liquidityMultipleFor1PctMove: number | null;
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
  let paidIn0 = 0n;
  let paidIn1 = 0n;
  const prices: number[] = [];
  const moves: number[] = [];
  const in0: number[] = [];
  const in1: number[] = [];
  let largestMoveBps: number | null = null;
  for (const swap of swaps) {
    volume0 += swap.amount0 < 0n ? -swap.amount0 : swap.amount0;
    volume1 += swap.amount1 < 0n ? -swap.amount1 : swap.amount1;
    // A positive amount is the token going into the pool.
    if (swap.amount0 > 0n) {
      paidIn0 += swap.amount0;
      in0.push(Number(formatUnits(swap.amount0, decimals0)));
    }
    if (swap.amount1 > 0n) {
      paidIn1 += swap.amount1;
      in1.push(Number(formatUnits(swap.amount1, decimals1)));
    }
    const price = priceFromSqrt(swap.sqrtPriceX96, decimals0, decimals1);
    const previous = prices.at(-1);
    if (previous !== undefined && previous > 0) {
      const move = Math.abs(price / previous - 1) * 10_000;
      moves.push(move);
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
    paidIn0: formatUnits(paidIn0, decimals0),
    paidIn1: formatUnits(paidIn1, decimals1),
    // The trader pays the fee on the token paid in.
    fees0: formatUnits((paidIn0 * BigInt(feePpm)) / 1_000_000n, decimals0),
    fees1: formatUnits((paidIn1 * BigInt(feePpm)) / 1_000_000n, decimals1),
    priceOpen: open,
    priceClose: close,
    priceHigh: prices.length ? Math.max(...prices) : null,
    priceLow: prices.length ? Math.min(...prices) : null,
    changePct: open && close ? (close / open - 1) * 100 : null,
    largestMoveBps: largestMoveBps === null ? null : Math.round(largestMoveBps * 100) / 100,
    medianMoveBps: moves.length ? Math.round(median(moves)! * 100) / 100 : null,
    medianPaidIn0: median(in0),
    medianPaidIn1: median(in1),
    largestPaidIn0: in0.length ? Math.max(...in0) : null,
    largestPaidIn1: in1.length ? Math.max(...in1) : null,
  };
}

async function readToken(address: string): Promise<Token> {
  const [symbol, decimals] = await Promise.all([
    contractCall(address, erc20Abi, "symbol"),
    contractCall(address, erc20Abi, "decimals"),
  ]);
  return { address, symbol: String(symbol), decimals: Number(decimals) };
}

const sig = (value: number) => Number(value.toPrecision(6));

// Initialized ticks close enough to the price to matter for the depth table.
async function readTicks(pool: string, tick: number, spacing: number): Promise<{ ticks: TickNet[]; truncated: boolean }> {
  const reach = ticksForMove(Math.max(...DEPTH_MOVES)) + spacing;
  const compressed = Math.floor(tick / spacing);
  const word = compressed >> 8;
  const wordsEachSide = Math.ceil(reach / (256 * spacing)) + 1;
  const words: number[] = [];
  for (let w = word - wordsEachSide; w <= word + wordsEachSide; w++) words.push(w);
  const bitmaps = await Promise.all(words.map(w => contractCall(pool, poolAbi, "tickBitmap", [w])));

  let initialized: number[] = [];
  words.forEach((w, i) => {
    const bits = bitmaps[i] as bigint;
    if (bits === 0n) return;
    for (let b = 0; b < 256; b++) {
      if ((bits >> BigInt(b)) & 1n) initialized.push((w * 256 + b) * spacing);
    }
  });
  initialized = initialized.filter(t => Math.abs(t - tick) <= reach);
  const truncated = initialized.length > MAX_TICKS;
  if (truncated) {
    initialized = initialized.sort((a, b) => Math.abs(a - tick) - Math.abs(b - tick)).slice(0, MAX_TICKS);
  }

  const ticks: TickNet[] = [];
  for (let i = 0; i < initialized.length; i += 10) {
    const batch = initialized.slice(i, i + 10);
    const results = await Promise.all(batch.map(t => contractCall(pool, poolAbi, "ticks", [t])));
    batch.forEach((t, k) => ticks.push({ tick: t, liquidityNet: (results[k] as readonly [bigint, bigint])[1] }));
  }
  return { ticks, truncated };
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

  const [token0Address, token1Address, fee, liquidity, slot0, spacing, id] = await Promise.all([
    contractCall(pool, poolAbi, "token0"),
    contractCall(pool, poolAbi, "token1"),
    contractCall(pool, poolAbi, "fee"),
    contractCall(pool, poolAbi, "liquidity"),
    contractCall(pool, poolAbi, "slot0"),
    contractCall(pool, poolAbi, "tickSpacing"),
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

  const L = liquidity as bigint;
  const tradesLastDay = swaps.filter(sw => Number(sw.timestamp) > toSec - 86_400).length;
  const [balance0, balance1, tickData, tokenCheck, liquidityState] = await Promise.all([
    contractCall(token0.address, erc20Abi, "balanceOf", [pool]),
    contractCall(token1.address, erc20Abi, "balanceOf", [pool]),
    readTicks(pool, Number(tick), Number(spacing)),
    checkTokens([token0.address, token1.address]),
    liquidityStatus(pool, Number(tick), L, tradesLastDay),
  ]);
  const reserves0 = Number(formatUnits(balance0 as bigint, token0.decimals));
  const reserves1 = Number(formatUnits(balance1 as bigint, token1.decimals));
  const price = priceFromSqrt(sqrtPriceX96, token0.decimals, token1.decimals);

  const state: DepthState = { tick: Number(tick), sqrtPrice: Number(sqrtPriceX96) / 2 ** 96, liquidity: L, feePpm };
  const depth = DEPTH_MOVES.map(movePct => {
    const up = depthUp(state, tickData.ticks, movePct);
    const down = depthDown(state, tickData.ticks, movePct);
    return {
      movePct,
      up: {
        pay: sig(up.amountIn / 10 ** token1.decimals),
        token: token1.symbol,
        receive: sig(up.amountOut / 10 ** token0.decimals),
        receiveToken: token0.symbol,
        valueInToken1: sig(up.amountIn / 10 ** token1.decimals),
        exhausted: up.exhausted,
      },
      down: {
        pay: sig(down.amountIn / 10 ** token0.decimals),
        token: token0.symbol,
        receive: sig(down.amountOut / 10 ** token1.decimals),
        receiveToken: token1.symbol,
        valueInToken1: sig((down.amountIn / 10 ** token0.decimals) * price),
        exhausted: down.exhausted,
      },
    };
  });

  const stats = summarize(swaps, feePpm, token0.decimals, token1.decimals);
  const tvl = reserves0 * price + reserves1;
  const inToken1 = (amount0: string, amount1: string) => Number(amount0) * price + Number(amount1);
  const depth2 = depth.find(row => row.movePct === 2)!;
  const ratio = (trade: number | null, against: number) => (trade === null || against <= 0 ? null : sig(trade / against));

  return {
    pool: { address: pool, contractId: id, factory: FACTORY_ID, feePct: feePpm / 10_000 },
    token0,
    token1,
    now: {
      price,
      priceUnit: `${token1.symbol} per ${token0.symbol}`,
      tick: Number(tick),
      liquidity: L.toString(),
      reserves0: String(reserves0),
      reserves1: String(reserves1),
    },
    depth,
    depthTruncated: tickData.truncated,
    tokenCheck,
    liquidityStatus: liquidityState,
    health: {
      tvlInToken1: sig(tvl),
      turnoverPct: tvl > 0 ? sig((inToken1(stats.paidIn0, stats.paidIn1) / tvl) * 100) : 0,
      feeYieldPct: tvl > 0 ? sig((inToken1(stats.fees0, stats.fees1) / tvl) * 100) : 0,
      largestTradeVsDepth2Pct: {
        payingToken0: ratio(stats.largestPaidIn0, depth2.down.pay),
        payingToken1: ratio(stats.largestPaidIn1, depth2.up.pay),
      },
      liquidityMultipleFor1PctMove:
        stats.largestMoveBps === null ? null : Math.max(1, Math.round(stats.largestMoveBps / 10) / 10),
    },
    window: {
      hours,
      from: new Date(fromSec * 1000).toISOString(),
      to: new Date(toSec * 1000).toISOString(),
      truncated,
      ...stats,
    },
    source: {
      mirror: MIRROR_URL,
      logsQuery: `/api/v1/contracts/${pool}/results/logs?topic0=${SWAP_TOPIC}&timestamp=gte:${fromSec}&timestamp=lte:${toSec}`,
      readAt: new Date().toISOString(),
    },
  };
}
