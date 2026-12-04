// Acting in SaucerSwap V2 (a Uniswap v3 fork) on Hedera testnet: pools, positions, swaps.
// Contracts are called with native Hedera transactions; arguments are ABI-encoded with viem.
// Fees: creating a pool and every mint charge a USD-pegged fee in HBAR, sent as the call's value;
// each such call goes through multicall([..., refundETH()]) so any extra comes back.

import {
  AccountAllowanceApproveTransaction,
  AccountId,
  Client,
  ContractExecuteTransaction,
  ContractId,
  Hbar,
  TokenAssociateTransaction,
  TokenId,
  TransferTransaction,
} from "@hiero-ledger/sdk";
import { decodeFunctionResult, encodeFunctionData, encodePacked, parseAbi, type Hex } from "viem";
import { contractCall, getJson } from "./mirror.ts";

export const SAUCER = {
  factory: "0.0.1197038",
  positionManager: "0.0.1308184",
  router: "0.0.1414040",
  // Positions are NFTs of this token; an account must be associated with it to hold one.
  positionNft: "0.0.1310436",
  // WHBAR: the token is 0.0.15058, minted by its treasury contract 0.0.15057 (checked on the mirror node).
  whbarContract: "0.0.15057",
  whbarToken: "0.0.15058",
};

/**
 * An address for a recipient: an EVM address as given, or a Hedera id as its long-zero address.
 * Accounts with an ECDSA key have their own EVM address (alias); for those, HTS transfers to the
 * long-zero form fail with INVALID_ALIAS_KEY, so pass the alias.
 */
export function to(recipient: string): Hex {
  return recipient.startsWith("0x") ? (recipient as Hex) : evm(recipient);
}

/** Long-zero EVM address of a Hedera entity (account, token or contract). */
export function evm(id: string): Hex {
  const [shard, realm, num] = id.split(".").map(BigInt) as [bigint, bigint, bigint];
  const hex = shard.toString(16).padStart(8, "0") + realm.toString(16).padStart(16, "0") + num.toString(16).padStart(16, "0");
  return `0x${hex}` as Hex;
}

const factoryAbi = parseAbi([
  "function poolCreateFee() view returns (uint256)",
  "function mintFee() view returns (uint256)",
  "function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)",
]);
const poolAbi = parseAbi([
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool)",
  "function liquidity() view returns (uint128)",
]);
export const positionManagerAbi = parseAbi([
  "function createAndInitializePoolIfNecessary(address token0, address token1, uint24 fee, uint160 sqrtPriceX96) payable returns (address)",
  "struct MintParams { address token0; address token1; uint24 fee; int24 tickLower; int24 tickUpper; uint256 amount0Desired; uint256 amount1Desired; uint256 amount0Min; uint256 amount1Min; address recipient; uint256 deadline; }",
  "function mint(MintParams params) payable returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)",
  "struct DecreaseLiquidityParams { uint256 tokenId; uint128 liquidity; uint256 amount0Min; uint256 amount1Min; uint256 deadline; }",
  "function decreaseLiquidity(DecreaseLiquidityParams params) payable returns (uint256 amount0, uint256 amount1)",
  "struct CollectParams { uint256 tokenId; address recipient; uint128 amount0Max; uint128 amount1Max; }",
  "function collect(CollectParams params) payable returns (uint256 amount0, uint256 amount1)",
  "function burn(uint256 tokenId) payable",
  "function refundETH() payable",
  "function multicall(bytes[] data) payable returns (bytes[] results)",
  // SaucerSwap's positions() leaves out Uniswap's nonce and operator: ten words.
  "function positions(uint256 tokenId) view returns (address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128, uint128 tokensOwed0, uint128 tokensOwed1)",
]);
const routerAbi = parseAbi([
  "struct ExactInputParams { bytes path; address recipient; uint256 deadline; uint256 amountIn; uint256 amountOutMinimum; }",
  "function exactInput(ExactInputParams params) payable returns (uint256 amountOut)",
]);
const whbarAbi = parseAbi(["function deposit() payable", "function withdraw(uint256 wad)"]);

const Q96 = 2n ** 96n;
const MAX_U128 = 2n ** 128n - 1n;
const deadline = () => BigInt(Math.floor(Date.now() / 1000) + 600);

export type Executed = { tx: string; result: Hex };

/** Calls a contract with a native Hedera transaction and returns its output. */
export async function execute(client: Client, contractId: string, data: Hex, gas: number, valueTinybar = 0n): Promise<Executed> {
  const tx = new ContractExecuteTransaction()
    .setContractId(ContractId.fromString(contractId))
    .setGas(gas)
    .setFunctionParameters(Buffer.from(data.slice(2), "hex"));
  if (valueTinybar > 0n) tx.setPayableAmount(Hbar.fromTinybars(valueTinybar.toString()));
  const response = await tx.execute(client);
  const record = await response.getRecord(client);
  const bytes = record.contractFunctionResult?.bytes ?? new Uint8Array();
  return { tx: response.transactionId.toString(), result: `0x${Buffer.from(bytes).toString("hex")}` as Hex };
}

/** A USD-pegged fee in tinycents, in tinybars at the network rate plus a margin (refunded if unused). */
export async function tinycentsToTinybar(tinycents: bigint, margin = 1.05): Promise<bigint> {
  const { current_rate: r } = await getJson<{ current_rate: { cent_equivalent: number; hbar_equivalent: number } }>(
    "/api/v1/network/exchangerate",
  );
  return BigInt(Math.ceil((Number(tinycents) * r.hbar_equivalent * margin) / r.cent_equivalent));
}

export async function associate(client: Client, accountId: string, tokenIds: string[]): Promise<string[]> {
  const have = await getJson<{ tokens: { token_id: string }[] }>(`/api/v1/accounts/${accountId}/tokens?limit=100`)
    .then(r => new Set(r.tokens.map(t => t.token_id)))
    .catch(() => new Set<string>());
  const missing = tokenIds.filter(t => !have.has(t));
  if (missing.length === 0) return [];
  const tx = await new TokenAssociateTransaction()
    .setAccountId(accountId)
    .setTokenIds(missing.map(t => TokenId.fromString(t)))
    .execute(client);
  await tx.getReceipt(client);
  return missing;
}

export async function approve(client: Client, owner: string, tokenId: string, spenderContract: string, amount: bigint): Promise<void> {
  const tx = await new AccountAllowanceApproveTransaction()
    .approveTokenAllowance(tokenId, owner, AccountId.fromString(spenderContract), amount)
    .execute(client);
  await tx.getReceipt(client);
}

export async function transferToken(client: Client, tokenId: string, from: string, to: string, amount: bigint): Promise<string> {
  const tx = await new TransferTransaction()
    .addTokenTransfer(tokenId, from, -amount)
    .addTokenTransfer(tokenId, to, amount)
    .execute(client);
  await tx.getReceipt(client);
  return tx.transactionId.toString();
}

/** Wraps HBAR into WHBAR for the calling account. */
export async function wrapHbar(client: Client, tinybar: bigint): Promise<Executed> {
  return execute(client, SAUCER.whbarContract, encodeFunctionData({ abi: whbarAbi, functionName: "deposit" }), 200_000, tinybar);
}

// ---------------------------------------------------------------- reads

export async function getPool(tokenA: string, tokenB: string, fee: number): Promise<Hex | null> {
  const address = (await contractCall(evm(SAUCER.factory), factoryAbi, "getPool", [evm(tokenA), evm(tokenB), fee])) as Hex;
  return BigInt(address) === 0n ? null : address;
}

export async function poolState(pool: Hex): Promise<{ sqrtPriceX96: bigint; tick: number; liquidity: bigint }> {
  const [slot0, liquidity] = await Promise.all([contractCall(pool, poolAbi, "slot0"), contractCall(pool, poolAbi, "liquidity")]);
  const [sqrtPriceX96, tick] = slot0 as readonly [bigint, number];
  return { sqrtPriceX96, tick: Number(tick), liquidity: liquidity as bigint };
}

export type Position = { tokenId: bigint; tickLower: number; tickUpper: number; liquidity: bigint; owed0: bigint; owed1: bigint };

export async function position(tokenId: bigint): Promise<Position> {
  const p = (await contractCall(evm(SAUCER.positionManager), positionManagerAbi, "positions", [tokenId])) as readonly unknown[];
  return {
    tokenId,
    tickLower: Number(p[3]),
    tickUpper: Number(p[4]),
    liquidity: p[5] as bigint,
    owed0: p[8] as bigint,
    owed1: p[9] as bigint,
  };
}

// ---------------------------------------------------------------- math

export function sqrtAtTick(tick: number): bigint {
  return BigInt(Math.floor(Math.sqrt(1.0001 ** tick) * 2 ** 96));
}

/** Token amounts that `liquidity` holds in [tickLower, tickUpper] at the given price. */
export function amountsFor(liquidity: bigint, sqrtPriceX96: bigint, tickLower: number, tickUpper: number) {
  const a = sqrtAtTick(tickLower);
  const b = sqrtAtTick(tickUpper);
  const p = sqrtPriceX96 < a ? a : sqrtPriceX96 > b ? b : sqrtPriceX96;
  return { amount0: (liquidity * Q96 * (b - p)) / (p * b), amount1: (liquidity * (p - a)) / Q96 };
}

/** Amounts for a position worth `value0` (raw token0 units) in the range, split as the range needs. */
export function amountsForValue(value0: bigint, sqrtPriceX96: bigint, tickLower: number, tickUpper: number) {
  const unit = 10n ** 18n;
  const { amount0, amount1 } = amountsFor(unit, sqrtPriceX96, tickLower, tickUpper);
  // token1 in token0 terms: amount1 / price, price = (sqrtP / Q96)^2
  const worth = amount0 + (amount1 * Q96 * Q96) / (sqrtPriceX96 * sqrtPriceX96);
  if (worth === 0n) return { amount0: 0n, amount1: 0n };
  return { amount0: (amount0 * value0) / worth, amount1: (amount1 * value0) / worth };
}

// ---------------------------------------------------------------- writes

export async function createPool(client: Client, token0: string, token1: string, fee: number, sqrtPriceX96: bigint): Promise<Executed> {
  const feeTinycents = (await contractCall(evm(SAUCER.factory), factoryAbi, "poolCreateFee")) as bigint;
  const value = await tinycentsToTinybar(feeTinycents);
  const data = encodeFunctionData({
    abi: positionManagerAbi,
    functionName: "multicall",
    args: [
      [
        encodeFunctionData({
          abi: positionManagerAbi,
          functionName: "createAndInitializePoolIfNecessary",
          args: [evm(token0), evm(token1), fee, sqrtPriceX96],
        }),
        encodeFunctionData({ abi: positionManagerAbi, functionName: "refundETH" }),
      ],
    ],
  });
  return execute(client, SAUCER.positionManager, data, 12_000_000, value);
}

export type MintArgs = {
  token0: string;
  token1: string;
  fee: number;
  tickLower: number;
  tickUpper: number;
  amount0: bigint;
  amount1: bigint;
  recipient: string;
  slippage?: number;
};

export async function mint(client: Client, args: MintArgs): Promise<Executed & { tokenId: bigint; liquidity: bigint; amount0: bigint; amount1: bigint }> {
  const keep = BigInt(Math.round((1 - (args.slippage ?? 0.05)) * 10_000));
  const feeTinycents = (await contractCall(evm(SAUCER.factory), factoryAbi, "mintFee")) as bigint;
  const value = await tinycentsToTinybar(feeTinycents);
  const data = encodeFunctionData({
    abi: positionManagerAbi,
    functionName: "multicall",
    args: [
      [
        encodeFunctionData({
          abi: positionManagerAbi,
          functionName: "mint",
          args: [
            {
              token0: evm(args.token0),
              token1: evm(args.token1),
              fee: args.fee,
              tickLower: args.tickLower,
              tickUpper: args.tickUpper,
              amount0Desired: args.amount0,
              amount1Desired: args.amount1,
              amount0Min: (args.amount0 * keep) / 10_000n,
              amount1Min: (args.amount1 * keep) / 10_000n,
              recipient: to(args.recipient),
              deadline: deadline(),
            },
          ],
        }),
        encodeFunctionData({ abi: positionManagerAbi, functionName: "refundETH" }),
      ],
    ],
  });
  const done = await execute(client, SAUCER.positionManager, data, 3_000_000, value);
  const [results] = [decodeFunctionResult({ abi: positionManagerAbi, functionName: "multicall", data: done.result })];
  const [tokenId, liquidity, amount0, amount1] = decodeFunctionResult({
    abi: positionManagerAbi,
    functionName: "mint",
    data: (results as readonly Hex[])[0]!,
  });
  return { ...done, tokenId, liquidity, amount0, amount1 };
}

/** Takes `liquidity` out of a position and collects everything owed (principal and fees). */
export async function withdraw(client: Client, tokenId: bigint, liquidity: bigint, recipient: string, burnIfEmpty = true) {
  const calls: Hex[] = [];
  if (liquidity > 0n) {
    calls.push(
      encodeFunctionData({
        abi: positionManagerAbi,
        functionName: "decreaseLiquidity",
        args: [{ tokenId, liquidity, amount0Min: 0n, amount1Min: 0n, deadline: deadline() }],
      }),
    );
  }
  calls.push(
    encodeFunctionData({
      abi: positionManagerAbi,
      functionName: "collect",
      args: [{ tokenId, recipient: to(recipient), amount0Max: MAX_U128, amount1Max: MAX_U128 }],
    }),
  );
  const before = await position(tokenId);
  if (burnIfEmpty && liquidity >= before.liquidity) calls.push(encodeFunctionData({ abi: positionManagerAbi, functionName: "burn", args: [tokenId] }));
  const done = await execute(client, SAUCER.positionManager, encodeFunctionData({ abi: positionManagerAbi, functionName: "multicall", args: [calls] }), 2_000_000);
  const results = decodeFunctionResult({ abi: positionManagerAbi, functionName: "multicall", data: done.result }) as readonly Hex[];
  const [amount0, amount1] = decodeFunctionResult({ abi: positionManagerAbi, functionName: "collect", data: results[liquidity > 0n ? 1 : 0]! });
  return { ...done, amount0, amount1 };
}

/** Exact-input swap through the router; the trader must have approved the router for tokenIn. */
export async function swap(client: Client, tokenIn: string, tokenOut: string, fee: number, amountIn: bigint, recipient: string, amountOutMin = 0n) {
  const path = encodePacked(["address", "uint24", "address"], [evm(tokenIn), fee, evm(tokenOut)]);
  const data = encodeFunctionData({
    abi: routerAbi,
    functionName: "exactInput",
    args: [{ path, recipient: to(recipient), deadline: deadline(), amountIn, amountOutMinimum: amountOutMin }],
  });
  // Hedera charges at least 80% of the gas limit, so keep it tight: a swap uses about 130k.
  const done = await execute(client, SAUCER.router, data, 400_000);
  const amountOut = decodeFunctionResult({ abi: routerAbi, functionName: "exactInput", data: done.result });
  return { ...done, amountOut };
}
