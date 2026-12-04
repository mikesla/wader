// What the agent buys to do its work. Each report needs pool facts; the agent
// pays a facts service for them over x402 from its own account.

import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { PrivateKey, createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { HBAR_ASSET, NETWORK } from "./config.ts";
import { NotAPoolError, type PoolFacts } from "./pool.ts";
import type { V4PoolFacts } from "./v4pool.ts";

export type Purchase = {
  facts: PoolFacts | V4PoolFacts;
  // What the agent paid, or null when the seller charged nothing.
  paid: { tinybar: string; to: string; tx: string } | null;
};

export type FactsBuyer = (pool: string) => Promise<Purchase>;

export function factsBuyer(agentId: string, agentKey: string, factsUrl: string, maxTinybar: bigint): FactsBuyer {
  const signer = createClientHederaSigner(agentId, PrivateKey.fromStringDer(agentKey), { network: NETWORK });

  return async pool => {
    // A client per purchase, so the terms seen by its hook belong to this purchase only.
    let terms: { amount: string; payTo: string } | null = null;
    const client = x402Client
      .fromConfig({
        schemes: [{ network: NETWORK, client: new ExactHederaScheme(signer) }],
        spendControls: {
          allowedAssets: [{ network: NETWORK, asset: HBAR_ASSET, maxAmountPerPayment: maxTinybar.toString() }],
        },
      })
      .onAfterPaymentCreation(async ({ selectedRequirements }) => {
        terms = { amount: selectedRequirements.amount, payTo: selectedRequirements.payTo };
      });

    const url = new URL(factsUrl);
    url.searchParams.set("pool", pool);
    const response = await wrapFetchWithPayment(fetch, client)(url, { method: "GET" });

    if (response.status === 400) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      throw new NotAPoolError(body.error ?? "The facts service rejected this pool");
    }
    if (!response.ok) throw new Error(`The facts service answered ${response.status}`);

    const facts = (await response.json()) as PoolFacts | V4PoolFacts;
    if (typeof facts?.pool !== "object" || typeof facts?.window?.swaps !== "number") {
      throw new Error("The facts service returned something that is not pool facts");
    }

    const header = response.headers.get("PAYMENT-RESPONSE");
    const settled = header ? decodePaymentResponseHeader(header) : null;
    const seen = terms as { amount: string; payTo: string } | null;
    const paid =
      settled?.success && seen ? { tinybar: settled.amount ?? seen.amount, to: seen.payTo, tx: settled.transaction } : null;
    return { facts, paid };
  };
}
