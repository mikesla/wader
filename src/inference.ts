// What the agent's model calls cost, and paying that cost from the agent's
// own account. The model provider is billed in dollars by the owner, who is
// then repaid in HBAR at the network's exchange rate, at cost.

import { Client, Hbar, TransferTransaction } from "@hiero-ledger/sdk";
import { getJson } from "./mirror.ts";

export type Usage = { model: string; inputTokens: number; outputTokens: number };
// Dollars per million tokens.
export type TokenPrices = { input: number; output: number };
// The network's official rate: this many cents buy this many hbars.
export type Rate = { cents: bigint; hbars: bigint };

// Cost in millionths of a dollar, rounded up.
export function costMicroUsd(usage: Usage, prices: TokenPrices): bigint {
  return BigInt(Math.ceil(usage.inputTokens * prices.input + usage.outputTokens * prices.output));
}

// Millionths of a dollar to tinybars, rounded up.
export function toTinybar(microUsd: bigint, rate: Rate): bigint {
  // microUsd / 10^4 = cents; cents * hbars / rate.cents = hbars; * 10^8 = tinybars.
  const numerator = microUsd * rate.hbars * 10_000n;
  return (numerator + rate.cents - 1n) / rate.cents;
}

export async function currentRate(): Promise<Rate> {
  const body = await getJson<{ current_rate: { cent_equivalent: number; hbar_equivalent: number } }>(
    "/api/v1/network/exchangerate",
  );
  return { cents: BigInt(body.current_rate.cent_equivalent), hbars: BigInt(body.current_rate.hbar_equivalent) };
}

export type InferencePayment = { tinybar: string; to: string; tx: string; note: string };

export async function payForInference(
  client: Client,
  agentId: string,
  payTo: string,
  usage: Usage,
  prices: TokenPrices,
): Promise<InferencePayment> {
  const microUsd = costMicroUsd(usage, prices);
  const rate = await currentRate();
  const tinybar = toTinybar(microUsd, rate);
  const amount = Hbar.fromTinybars(tinybar.toString());
  const tx = await new TransferTransaction()
    .addHbarTransfer(agentId, amount.negated())
    .addHbarTransfer(payTo, amount)
    .setTransactionMemo("inference at cost")
    .execute(client);
  await tx.getReceipt(client);
  const usd = (Number(microUsd) / 1_000_000).toFixed(6);
  const hbarUsd = (Number(rate.cents) / Number(rate.hbars) / 100).toFixed(5);
  return {
    tinybar: tinybar.toString(),
    to: payTo,
    tx: tx.transactionId.toString(),
    note: `${usage.model}: ${usage.inputTokens} in + ${usage.outputTokens} out tokens = $${usd} at $${hbarUsd}/HBAR`,
  };
}
