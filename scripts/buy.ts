// Test buyer: pays for one report over x402 and prints the result.

import { decodePaymentResponseHeader, wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { PrivateKey, createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { HBAR_ASSET, NETWORK, buyerConfig, formatHbar } from "../src/config.ts";

const config = buyerConfig();

const signer = createClientHederaSigner(config.buyerId, PrivateKey.fromStringDer(config.buyerKey), {
  network: NETWORK,
});

const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: NETWORK, client: new ExactHederaScheme(signer) }],
  // HBAR is not a default asset, so it has to be allowed explicitly, with a cap.
  spendControls: {
    allowedAssets: [{ network: NETWORK, asset: HBAR_ASSET, maxAmountPerPayment: config.maxTinybar.toString() }],
  },
});

console.log(`buyer ${config.buyerId} -> ${config.url} (cap ${formatHbar(config.maxTinybar)})`);

const response = await fetchWithPayment(config.url, { method: "GET" });
console.log("status:", response.status);

const header = response.headers.get("PAYMENT-RESPONSE");
if (header) {
  const settled = decodePaymentResponseHeader(header);
  console.log("settlement:", JSON.stringify(settled, null, 2));
  if (settled.transaction) {
    console.log(`hashscan: https://hashscan.io/testnet/transaction/${settled.transaction}`);
  }
}

console.log("body:", await response.text());
if (!response.ok) process.exitCode = 1;
