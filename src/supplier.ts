// A separate paid service: sells raw facts about a SaucerSwap V2 pool for HBAR
// over x402. The agent buys its input here; anyone else can buy it too.

import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { HBAR_ASSET, NETWORK, formatHbar, supplierConfig, v4Config } from "./config.ts";
import { DEFAULT_POOL, NotAPoolError, readPool } from "./pool.ts";
import { isV4PoolId, readV4Pool } from "./v4pool.ts";

const config = supplierConfig();
const v4 = v4Config();

const facilitator = new HTTPFacilitatorClient({ url: config.facilitatorUrl });
const resourceServer = new x402ResourceServer(facilitator).register(NETWORK, new ExactHederaScheme());

const app = express();
if (config.trustProxy) app.set("trust proxy", 1);

app.get("/", (_req, res) => {
  res.json({
    name: "wader-pool-facts",
    account: config.supplierId,
    network: NETWORK,
    paid: {
      "GET /pool-facts?pool=0x...": {
        price: formatHbar(config.priceTinybar),
        what: "Health facts about a SaucerSwap V2 pool on Hedera testnet, read from the mirror node: depth by price move, 24-hour trading, liquidity provider yield",
        defaultPool: DEFAULT_POOL,
      },
    },
  });
});

app.use(
  paymentMiddleware(
    {
      "GET /pool-facts": {
        accepts: [
          {
            scheme: "exact",
            network: NETWORK,
            payTo: config.supplierId,
            price: { asset: HBAR_ASSET, amount: config.priceTinybar.toString() },
            maxTimeoutSeconds: 120,
          },
        ],
        description: "Health facts about a SaucerSwap V2 pool (Hedera testnet)",
        mimeType: "application/json",
      },
    },
    resourceServer,
  ),
);

app.get("/pool-facts", async (req, res) => {
  const pool = typeof req.query.pool === "string" ? req.query.pool : DEFAULT_POOL;
  try {
    if (isV4PoolId(pool)) {
      if (!v4) throw new NotAPoolError("Uniswap v4 pools are not set up on this service");
      res.json(await readV4Pool(v4, pool));
      return;
    }
    res.json(await readPool(pool));
  } catch (error) {
    if (error instanceof NotAPoolError) {
      res.status(400).json({ error: error.message });
      return;
    }
    console.error("pool facts failed:", error);
    res.status(503).json({ error: "The facts could not be read. You were not charged." });
  }
});

app.listen(config.port, () => {
  console.log(`wader-pool-facts listening on http://localhost:${config.port}`);
  console.log(`account ${config.supplierId}, price ${formatHbar(config.priceTinybar)}`);
});
