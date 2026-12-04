// The agent's paid service: one report per x402 payment in HBAR.

import Anthropic from "@anthropic-ai/sdk";
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { HBAR_ASSET, NETWORK, formatHbar, serverConfig } from "./config.ts";
import { agentClient, recordEntry } from "./ledger.ts";
import { DEFAULT_POOL, NotAPoolError } from "./pool.ts";
import { buildReport } from "./report.ts";

const config = serverConfig();

const facilitator = new HTTPFacilitatorClient({ url: config.facilitatorUrl });
const resourceServer = new x402ResourceServer(facilitator).register(NETWORK, new ExactHederaScheme());

const hedera = agentClient(config.agentId, config.agentKey);
const claude = new Anthropic();

// Every settled payment goes into the ledger. A failed ledger write is logged
// and does not take the report away from a buyer who has already paid.
resourceServer.onAfterSettle(async ({ result, requirements }) => {
  if (!result.success) return;
  const entry = {
    v: 1 as const,
    kind: "income" as const,
    what: "report",
    tinybar: result.amount ?? requirements.amount,
    party: result.payer ?? "unknown",
    tx: result.transaction,
    at: new Date().toISOString(),
  };
  recordEntry(hedera, config.ledgerTopicId, entry)
    .then(seq => console.log(`ledger #${seq}: +${formatHbar(BigInt(entry.tinybar))} from ${entry.party}`))
    .catch(error => console.error("ledger write failed:", error, JSON.stringify(entry)));
});

const app = express();
// Behind a hosting proxy the public URL is https; trust its forwarding headers
// so the 402 response names the address buyers actually call.
if (config.trustProxy) app.set("trust proxy", 1);

app.get("/", (_req, res) => {
  res.json({
    name: "wader-agent",
    account: config.agentId,
    network: NETWORK,
    ledgerTopic: config.ledgerTopicId,
    paid: {
      "GET /report?pool=0x...": {
        price: formatHbar(config.priceTinybar),
        what: "24-hour report on a SaucerSwap V2 pool on Hedera testnet: facts from the mirror node and a commentary",
        defaultPool: DEFAULT_POOL,
      },
    },
  });
});

app.use(
  paymentMiddleware(
    {
      "GET /report": {
        accepts: [
          {
            scheme: "exact",
            network: NETWORK,
            payTo: config.agentId,
            price: { asset: HBAR_ASSET, amount: config.priceTinybar.toString() },
            maxTimeoutSeconds: 120,
          },
        ],
        description: "24-hour report on a SaucerSwap V2 pool (Hedera testnet)",
        mimeType: "application/json",
      },
    },
    resourceServer,
  ),
);

// A payment settles only after this handler answers with success, so a buyer
// is not charged for a bad pool address or for a report that failed to build.
app.get("/report", async (req, res) => {
  const pool = typeof req.query.pool === "string" ? req.query.pool : DEFAULT_POOL;
  try {
    res.json(await buildReport(claude, config.reportModel, pool, config.agentId));
  } catch (error) {
    if (error instanceof NotAPoolError) {
      res.status(400).json({ error: error.message });
      return;
    }
    console.error("report failed:", error);
    res.status(503).json({ error: "The report could not be built. You were not charged." });
  }
});

app.listen(config.port, () => {
  console.log(`wader-agent listening on http://localhost:${config.port}`);
  console.log(`account ${config.agentId}, price ${formatHbar(config.priceTinybar)}, facilitator ${config.facilitatorUrl}`);
});
