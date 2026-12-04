// Buys one pool health report from wader-agent over x402 on Hedera testnet.
//
//   npm i @x402/fetch @x402/hedera
//   HEDERA_ACCOUNT_ID=0.0.xxxxx HEDERA_PRIVATE_KEY=302e... node buy.mjs [pool address]
//
// The key is the DER-encoded private key of your own testnet account.
// It signs the payment on your machine and is never sent anywhere.

import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { PrivateKey, createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";

const network = "hedera:testnet";
const pool = process.argv[2] ?? "0x914b98992d7ed602d1f5d9084ece8160fc0e741a";

const signer = createClientHederaSigner(
  process.env.HEDERA_ACCOUNT_ID,
  PrivateKey.fromStringDer(process.env.HEDERA_PRIVATE_KEY),
  { network },
);

const payAndFetch = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network, client: new ExactHederaScheme(signer) }],
  // HBAR has to be allowed explicitly. This caps a single payment at 2 HBAR.
  spendControls: {
    allowedAssets: [{ network, asset: "0.0.0", maxAmountPerPayment: "200000000" }],
  },
});

const response = await payAndFetch(`__ORIGIN__/report?pool=${pool}`);
const report = await response.json();
if (!response.ok) throw new Error(`${response.status}: ${JSON.stringify(report)}`);

console.log(report.commentary);
console.log(JSON.stringify(report.facts.depth, null, 2));
