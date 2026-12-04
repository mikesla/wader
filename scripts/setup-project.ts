// One-off: sets up the demo "small project" on Hedera testnet, acting as its team
// (the OPERATOR account): a project token, a SaucerSwap V2 pool against HBAR, and
// a thin first position. Each step is skipped when its result is already in .env.
//
//   node --env-file=.env scripts/setup-project.ts

import { appendFileSync } from "node:fs";
import { Client, PrivateKey, TokenCreateTransaction, TokenSupplyType, TokenType } from "@hiero-ledger/sdk";
import { SAUCER, approve, associate, createPool, evm, getPool, mint, poolState, sqrtAtTick, wrapHbar } from "../src/saucer.ts";
import { getJson } from "../src/mirror.ts";

const FEE = 3000; // 0.30%, tick spacing 60
const SPACING = 60;
const DECIMALS = 8;
const UNIT = 10n ** BigInt(DECIMALS);
const SUPPLY = 100_000_000n * UNIT;
// Starting price: 100 WADE per HBAR (1 WADE = 0.01 HBAR).
const START_TICK = Math.round(Math.log(100) / Math.log(1.0001) / SPACING) * SPACING;
// A thin first position: 40 HBAR and 4,000 WADE, about ±45% around the price.
const SEED_WHBAR = 40n * UNIT;
const SEED_WADE = 4_000n * UNIT;
const SEED_WIDTH = 6000;

const env = process.env;
const team = env.OPERATOR_ID!;
const client = Client.forTestnet().setOperator(team, PrivateKey.fromStringDer(env.OPERATOR_KEY!));
const save = (name: string, value: string) => {
  appendFileSync(".env", `${name}=${value}\n`);
  env[name] = value;
  console.log(`${name}=${value}`);
};

try {
  if (!env.WADE_TOKEN_ID) {
    const tx = await new TokenCreateTransaction()
      .setTokenName("Wader Demo Project")
      .setTokenSymbol("WADE")
      .setTokenType(TokenType.FungibleCommon)
      .setDecimals(DECIMALS)
      .setInitialSupply(SUPPLY)
      .setSupplyType(TokenSupplyType.Finite)
      .setMaxSupply(SUPPLY)
      .setTreasuryAccountId(team)
      .setTokenMemo("Demo token of a small project for wader's liquidity guardian")
      .execute(client);
    const receipt = await tx.getReceipt(client);
    appendFileSync(".env", "\n# Demo project: token and SaucerSwap V2 pool (scripts/setup-project.ts)\n");
    save("WADE_TOKEN_ID", receipt.tokenId!.toString());
  }
  const wade = env.WADE_TOKEN_ID!;
  const whbar = SAUCER.whbarToken;

  const added = await associate(client, team, [whbar, SAUCER.positionNft]);
  if (added.length) console.log("associated team with", added.join(", "));

  // Pool tokens are ordered by EVM address.
  const [token0, token1] = BigInt(evm(whbar)) < BigInt(evm(wade)) ? [whbar, wade] : [wade, whbar];
  const wadeIsToken1 = token1 === wade;
  const tick = wadeIsToken1 ? START_TICK : -START_TICK;

  if (!env.PROJECT_POOL) {
    let pool = await getPool(token0, token1, FEE);
    if (!pool) {
      const done = await createPool(client, token0, token1, FEE, sqrtAtTick(tick));
      console.log("pool created in", done.tx);
      for (let i = 0; i < 10 && !pool; i++) {
        await new Promise(r => setTimeout(r, 3000));
        pool = await getPool(token0, token1, FEE);
      }
    }
    if (!pool) throw new Error("pool not visible on the mirror node yet; run again");
    save("PROJECT_POOL", pool);
  }

  if (!env.PROJECT_SEEDED) {
    // Wrap only what is missing, so a rerun does not wrap twice.
    const held = await getJson<{ tokens: { balance: number }[] }>(`/api/v1/accounts/${team}/tokens?token.id=${whbar}`);
    const have = BigInt(held.tokens[0]?.balance ?? 0);
    if (have < SEED_WHBAR) await wrapHbar(client, SEED_WHBAR - have);
    // An allowance may not exceed the token's maximum supply.
    for (const token of [whbar, wade]) {
      await approve(client, team, token, SAUCER.positionManager, SUPPLY);
      await approve(client, team, token, SAUCER.router, SUPPLY);
    }
    const state = await poolState(env.PROJECT_POOL as `0x${string}`);
    const center = Math.round(state.tick / SPACING) * SPACING;
    const [amount0, amount1] = wadeIsToken1 ? [SEED_WHBAR, SEED_WADE] : [SEED_WADE, SEED_WHBAR];
    const done = await mint(client, {
      token0,
      token1,
      fee: FEE,
      tickLower: center - SEED_WIDTH,
      tickUpper: center + SEED_WIDTH,
      amount0,
      amount1,
      recipient: team,
      slippage: 1, // first position: take whatever split the pool needs
    });
    console.log(`seed position #${done.tokenId}: liquidity ${done.liquidity}, used ${done.amount0} / ${done.amount1}, tx ${done.tx}`);
    save("PROJECT_SEEDED", String(done.tokenId));
  }

  const state = await poolState(env.PROJECT_POOL as `0x${string}`);
  console.log("pool", env.PROJECT_POOL, "tick", state.tick, "liquidity", state.liquidity.toString(), "token0", token0, "token1", token1);
} finally {
  client.close();
}
