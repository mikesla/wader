// Facts about a Uniswap v4 pool that uses the PoolPassport hook (hook/src/PoolPassport.sol).
// Everything comes from the hook's own records and the pool's state, read at one block,
// so a buyer can repeat the same calls at that block and get the same numbers.

import { createPublicClient, formatUnits, http, parseAbi, type Address, type Hex } from "viem";
import { poolPassportAbi } from "./passport-abi.ts";
import { NotAPoolError } from "./pool.ts";

const erc20Abi = parseAbi(["function symbol() view returns (string)", "function decimals() view returns (uint8)"]);
const HOURS = 24;
const sig = (value: number) => Number(value.toPrecision(6));

export type V4Config = { rpcUrl: string; passport: Address; network: string };

export type V4PoolFacts = {
  source: {
    kind: "uniswap-v4-pool-passport";
    network: string;
    chainId: number;
    passport: Address;
    blockNumber: string;
    calls: string[];
    readAt: string;
  };
  pool: { id: Hex; feePct: number; tickSpacing: number };
  token0: { address: Address; symbol: string; decimals: number };
  token1: { address: Address; symbol: string; decimals: number };
  now: {
    price: number;
    priceUnit: string;
    tick: number;
    activeLiquidity: string;
    // What the liquidity active at the current price amounts to, per token. Liquidity
    // placed in other price ranges is not counted.
    activeReserves0: number;
    activeReserves1: number;
    trackedSince: string;
    lastSwapAt: string | null;
    totalSwaps: number;
  };
  window: {
    hours: number;
    swaps: number;
    liquidityChanges: number;
    // Liquidity units added and taken out around the price, as the hook counted them.
    liquidityAdded: string;
    liquidityRemoved: string;
    paidIn0: number;
    paidIn1: number;
    paidOut0: number;
    paidOut1: number;
    fees0: number;
    fees1: number;
    largestMoveBps: number;
  };
  hourly: { hour: string; swaps: number; largestMoveBps: number; paidIn0: number; paidIn1: number }[];
  // The hook's own traffic light: a sudden pull or a slow drain of liquidity, a new or quiet pool.
  status: { level: "ok" | "watch" | "danger"; why: string };
  health: {
    // Active reserves valued in token1 at the current price.
    activeValueInToken1: number;
    turnoverPct: number;
    feeYieldPct: number;
  };
};

export function isV4PoolId(pool: string): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(pool);
}

export async function readV4Pool(config: V4Config, poolId: string): Promise<V4PoolFacts> {
  if (!isV4PoolId(poolId)) throw new NotAPoolError("A Uniswap v4 pool id is 0x followed by 64 hex digits");
  const id = poolId.toLowerCase() as Hex;
  const client = createPublicClient({ transport: http(config.rpcUrl) });
  const blockNumber = await client.getBlockNumber();
  const at = { address: config.passport, abi: poolPassportAbi, blockNumber } as const;

  let snapshot;
  try {
    snapshot = await client.readContract({ ...at, functionName: "snapshot", args: [id, HOURS] });
  } catch {
    throw new NotAPoolError("This pool is not tracked by the PoolPassport hook");
  }
  const [hourly, key, chainId, [level, why]] = await Promise.all([
    client.readContract({ ...at, functionName: "hourly", args: [id, HOURS] }),
    client.readContract({ ...at, functionName: "keyOf", args: [id] }),
    client.getChainId(),
    client.readContract({ ...at, functionName: "status", args: [id] }),
  ]);
  const [currency0, currency1, , tickSpacing] = key;
  const token = async (address: Address) => {
    const [symbol, decimals] = await Promise.all([
      client.readContract({ address, abi: erc20Abi, functionName: "symbol", blockNumber }),
      client.readContract({ address, abi: erc20Abi, functionName: "decimals", blockNumber }),
    ]);
    return { address, symbol, decimals: Number(decimals) };
  };
  const [token0, token1] = await Promise.all([token(currency0), token(currency1)]);
  const amount0 = (raw: bigint) => Number(formatUnits(raw, token0.decimals));
  const amount1 = (raw: bigint) => Number(formatUnits(raw, token1.decimals));

  const sqrt = Number(snapshot.sqrtPriceX96) / 2 ** 96;
  const price = sqrt * sqrt * 10 ** (token0.decimals - token1.decimals);
  const liquidity = Number(snapshot.liquidity);
  const activeReserves0 = sqrt > 0 ? liquidity / sqrt / 10 ** token0.decimals : 0;
  const activeReserves1 = (liquidity * sqrt) / 10 ** token1.decimals;
  const activeValue = activeReserves0 * price + activeReserves1;
  const inToken1 = (a0: number, a1: number) => a0 * price + a1;

  const paidIn0 = amount0(snapshot.paidIn0);
  const paidIn1 = amount1(snapshot.paidIn1);
  const fees0 = amount0(snapshot.fees0);
  const fees1 = amount1(snapshot.fees1);

  return {
    source: {
      kind: "uniswap-v4-pool-passport",
      network: config.network,
      chainId,
      passport: config.passport,
      blockNumber: blockNumber.toString(),
      calls: [`snapshot(${id}, ${HOURS})`, `hourly(${id}, ${HOURS})`, `keyOf(${id})`, `status(${id})`],
      readAt: new Date().toISOString(),
    },
    pool: { id, feePct: snapshot.lpFee / 10_000, tickSpacing: Number(tickSpacing) },
    token0,
    token1,
    now: {
      price,
      priceUnit: `${token1.symbol} per ${token0.symbol}`,
      tick: Number(snapshot.tick),
      activeLiquidity: snapshot.liquidity.toString(),
      activeReserves0: sig(activeReserves0),
      activeReserves1: sig(activeReserves1),
      trackedSince: new Date(Number(snapshot.trackedSince) * 1000).toISOString(),
      lastSwapAt: snapshot.lastSwapAt > 0n ? new Date(Number(snapshot.lastSwapAt) * 1000).toISOString() : null,
      totalSwaps: Number(snapshot.totalSwaps),
    },
    window: {
      hours: HOURS,
      swaps: snapshot.swaps,
      liquidityChanges: snapshot.liquidityChanges,
      liquidityAdded: snapshot.liquidityAdded.toString(),
      liquidityRemoved: snapshot.liquidityRemoved.toString(),
      paidIn0: sig(paidIn0),
      paidIn1: sig(paidIn1),
      paidOut0: sig(amount0(snapshot.paidOut0)),
      paidOut1: sig(amount1(snapshot.paidOut1)),
      fees0: sig(fees0),
      fees1: sig(fees1),
      largestMoveBps: snapshot.maxMoveBps,
    },
    hourly: hourly
      .filter(h => h.swaps > 0)
      .map(h => ({
        hour: new Date(h.hour * 3600 * 1000).toISOString(),
        swaps: h.swaps,
        largestMoveBps: h.maxMoveBps,
        paidIn0: sig(amount0(h.paidIn0)),
        paidIn1: sig(amount1(h.paidIn1)),
      })),
    status: { level: level === 0 ? "ok" : level === 1 ? "watch" : "danger", why },
    health: {
      activeValueInToken1: sig(activeValue),
      turnoverPct: activeValue > 0 ? sig((inToken1(paidIn0, paidIn1) / activeValue) * 100) : 0,
      feeYieldPct: activeValue > 0 ? sig((inToken1(fees0, fees1) / activeValue) * 100) : 0,
    },
  };
}
