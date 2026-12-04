// The agent's paid service: one report per x402 payment in HBAR.

import Anthropic from "@anthropic-ai/sdk";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { loadBook } from "./book.ts";
import { HBAR_ASSET, NETWORK, formatHbar, serverConfig, v4Config } from "./config.ts";
import { payForInference, type Usage } from "./inference.ts";
import { factsBuyer } from "./inputs.ts";
import { agentClient, recordEntry, type Entry } from "./ledger.ts";
import { accountBalance, readTopic } from "./mirror.ts";
import { decide, type Limits, type Stance } from "./policy.ts";
import { DEFAULT_POOL, NotAPoolError, readPool } from "./pool.ts";
import { ReportFailedError, buildReport } from "./report.ts";
import { oncePerPayment } from "./replay.ts";

const config = serverConfig();

const facilitator = new HTTPFacilitatorClient({ url: config.facilitatorUrl });
const resourceServer = new x402ResourceServer(facilitator).register(NETWORK, new ExactHederaScheme());

const hedera = agentClient(config.agentId, config.agentKey);
const claude = new Anthropic();
const buyFacts = factsBuyer(config.agentId, config.agentKey, config.factsUrl, config.factsMaxTinybar);

// A failed ledger write is logged and never takes the report away from a buyer.
function record(entry: Entry): void {
  const sign = entry.kind === "income" ? "+" : "-";
  recordEntry(hedera, config.ledgerTopicId, entry)
    .then(seq => console.log(`ledger #${seq}: ${sign}${formatHbar(BigInt(entry.tinybar))} ${entry.what} ${entry.party}`))
    .catch(error => console.error("ledger write failed:", error, JSON.stringify(entry)));
}

// The model call has been made whether or not the buyer's payment settles,
// so the agent pays for it either way. Done after the buyer has the report.
function settleInference(usage: Usage): void {
  payForInference(hedera, config.agentId, config.inferencePayTo, usage, config.inferencePrices)
    .then(paid =>
      record({ v: 1, kind: "expense", what: "inference", tinybar: paid.tinybar, party: paid.to, tx: paid.tx, at: new Date().toISOString(), note: paid.note }),
    )
    .catch(error => console.error("inference payment failed:", error, JSON.stringify(usage)));
}

function recordInput(input: { tinybar: string; to: string; tx: string } | null): void {
  if (!input) return;
  record({ v: 1, kind: "expense", what: "pool-facts", tinybar: input.tinybar, party: input.to, tx: input.tx, at: new Date().toISOString() });
}

// Every settled payment goes into the ledger.
resourceServer.onAfterSettle(async ({ result, requirements }) => {
  if (!result.success) return;
  record({
    v: 1,
    kind: "income",
    what: "report",
    tinybar: result.amount ?? requirements.amount,
    party: result.payer ?? "unknown",
    tx: result.transaction,
    at: new Date().toISOString(),
  });
});

const app = express();
// Behind a hosting proxy the public URL is https; trust its forwarding headers
// so the 402 response names the address buyers actually call.
if (config.trustProxy) app.set("trust proxy", 1);

const limits: Limits = {
  basePrice: config.priceTinybar,
  comfort: config.comfortTinybar,
  floor: config.floorTinybar,
  maxMultiplier: config.maxMultiplier,
};

// The agent's current stance, from its balance on the mirror node. Cached
// briefly so a buyer sees the same price when quoted and when paying.
const STANCE_MS = 15_000;
let stanceCache: { at: number; balance: bigint; stance: Stance } | null = null;
async function currentStance(): Promise<{ balance: bigint; stance: Stance }> {
  if (stanceCache && Date.now() - stanceCache.at < STANCE_MS) return stanceCache;
  const balance = await accountBalance(config.agentId);
  const stance = decide(balance, limits);
  if (stanceCache && stanceCache.stance.mode !== stance.mode) {
    console.log(`stance: ${stanceCache.stance.mode} -> ${stance.mode} at balance ${formatHbar(balance)}`);
  }
  stanceCache = { at: Date.now(), balance, stance };
  return stanceCache;
}

async function info() {
  const { stance } = await currentStance();
  return {
    name: "wader-agent",
    account: config.agentId,
    network: NETWORK,
    ledgerTopic: config.ledgerTopicId,
    // Public WalletConnect (Reown) project id for the browser checkout; null when not set up.
    walletConnectProjectId: process.env.WALLETCONNECT_PROJECT_ID ?? null,
    pricing: {
      mode: stance.mode,
      basePrice: formatHbar(limits.basePrice),
      comfort: formatHbar(limits.comfort),
      floor: formatHbar(limits.floor),
      maxMultiplier: limits.maxMultiplier,
    },
    paid: {
      "GET /report?pool=0x...": {
        price: stance.price === null ? null : formatHbar(stance.price),
        what: "Health report on a thin SaucerSwap V2 pool (Hedera testnet) for the project behind it: depth by price move, 24-hour trading, liquidity provider yield, and a commentary",
        defaultPool: DEFAULT_POOL,
        // Uniswap v4 pools that use the PoolPassport hook can be named by their 32-byte pool id.
        uniswapV4: v4Config()
          ? { network: v4Config()!.network, passport: v4Config()!.passport, pool: "0x<64 hex pool id>" }
          : null,
        // How a lost response is handled, for buyers that retry.
        retries:
          "Retry-safe: the same paying account requesting the same URL within 10 minutes, or the same payment sent again within an hour, gets the first report back and is not charged again.",
      },
    },
  };
}

// A ready-made buyer script, with this service's own address filled in.
const buyerScript = readFileSync(new URL("../public/buy.mjs", import.meta.url), "utf8");
app.get("/buy.mjs", (req, res) => {
  res.type("text/javascript").send(buyerScript.replaceAll("__ORIGIN__", `${req.protocol}://${req.get("host")}`));
});

// An example agent that hires this one, as a starting point for integrations.
app.get("/liquidity-assistant.ts", (_req, res) => {
  res.type("text/plain").sendFile("liquidity-assistant.ts", { root: new URL("../examples", import.meta.url).pathname });
});

// The latest report sold, shown on the page as a sample. Kept on disk when a
// state directory is set, so a restart does not empty the page.
const STATE_DIR = process.env.STATE_DIR;
const LAST_REPORT_FILE = STATE_DIR ? `${STATE_DIR}/last-report.json` : null;
let lastReport: { at: string; report: unknown } | null = null;
if (LAST_REPORT_FILE && existsSync(LAST_REPORT_FILE)) {
  try {
    lastReport = JSON.parse(readFileSync(LAST_REPORT_FILE, "utf8"));
  } catch (error) {
    console.error("could not read the saved report:", error);
  }
}
function saveLastReport(report: unknown): void {
  lastReport = { at: new Date().toISOString(), report };
  if (LAST_REPORT_FILE) {
    try {
      writeFileSync(LAST_REPORT_FILE, JSON.stringify(lastReport));
    } catch (error) {
      console.error("could not save the report:", error);
    }
  }
}
app.get("/api/latest-report", (_req, res) => {
  if (!lastReport) {
    res.status(404).json({ error: "No report sold since the service started." });
    return;
  }
  res.json(lastReport);
});

// The liquidity guardian, as the page shows it: the project pool right now and the
// latest decisions from its HCS log. Cached briefly; everything here is public on chain.
let guardianCache: { at: number; body: unknown } | null = null;
app.get("/api/guardian", async (_req, res) => {
  const pool = process.env.PROJECT_POOL;
  const topic = process.env.DECISIONS_TOPIC_ID;
  if (!pool || !topic) {
    res.status(404).json({ error: "The guardian is not set up on this service." });
    return;
  }
  try {
    if (!guardianCache || Date.now() - guardianCache.at > 60_000) {
      const [facts, decisions] = await Promise.all([readPool(pool), readTopic<Record<string, unknown>>(topic, true, 40)]);
      guardianCache = {
        at: Date.now(),
        body: {
          pool: facts,
          decisions,
          decisionsTopic: topic,
          approvalsTopic: process.env.APPROVALS_TOPIC_ID ?? null,
          wadeToken: process.env.WADE_TOKEN_ID ?? null,
          pollMin: Number(process.env.GUARDIAN_POLL_MIN ?? 2),
        },
      };
    }
    res.json(guardianCache.body);
  } catch (error) {
    console.error("guardian view failed:", error);
    res.status(503).json({ error: "Could not read the pool or the decision log right now." });
  }
});

// The agent's ENS names (Sepolia), read live through the Universal Resolver the way any app
// would, so the page shows what's actually on chain. A few records per name, cached 10 minutes.
const ENS_NAMES: { name: string; role: string; keys: string[] }[] = [
  { name: "wader.eth", role: "the agent", keys: ["description", "agent-endpoint[x402]"] },
  { name: "guardian.wade-hbar.wader.eth", role: "the liquidity guardian", keys: ["description"] },
  { name: "wade-hbar.wader.eth", role: "demo pool on Hedera", keys: ["pool.where"] },
  { name: "wade-dusd.wader.eth", role: "demo pool on Uniswap v4", keys: ["pool.status", "pool.status-why", "pool.trades-24h"] },
  { name: "wade-dusd.pools.wader.eth", role: "a name the agent checked before giving it out", keys: ["pool.status", "pool.status-why", "pool.checked-by"] },
];
const UNIVERSAL_RESOLVER = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
let namesCache: { at: number; body: unknown } | null = null;
app.get("/api/names", async (_req, res) => {
  const rpc = process.env.V4_RPC_URL?.trim();
  if (!rpc) {
    res.status(404).json({ error: "ENS reads are not set up on this service." });
    return;
  }
  try {
    if (!namesCache || Date.now() - namesCache.at > 600_000) {
      const { createPublicClient, http } = await import("viem");
      const { sepolia } = await import("viem/chains");
      const chain = createPublicClient({ chain: sepolia, transport: http(rpc) });
      const names = await Promise.all(
        ENS_NAMES.map(async n => ({
          ...n,
          records: Object.fromEntries(
            await Promise.all(
              n.keys.map(async key => [
                key,
                await chain.getEnsText({ name: n.name, key, universalResolverAddress: UNIVERSAL_RESOLVER }).catch(() => null),
              ]),
            ),
          ),
        })),
      );
      namesCache = { at: Date.now(), body: { network: "sepolia", names, namer: process.env.NAMER_ADDRESS ?? null, readAt: new Date().toISOString() } };
    }
    res.json(namesCache.body);
  } catch (error) {
    console.error("names view failed:", error);
    res.status(503).json({ error: "Could not read ENS right now." });
  }
});

// The agent's picture, used by its ENS name and its ERC-8004 entry.
app.get("/avatar.svg", (_req, res) => {
  res.type("image/svg+xml").sendFile("avatar.svg", { root: new URL("../public", import.meta.url).pathname });
});

// ERC-8004 registration file: what the agent's entry in the Identity Registry points to.
// The registry lives on Hedera testnet (chain 296); the entry's id comes from ERC8004_AGENT_ID.
const ERC8004_REGISTRY = "0x8004A818BFB912233c491871b3d84c89A494BD9e";
app.get("/.well-known/agent-registration.json", (req, res) => {
  const site = `${req.protocol}://${req.get("host")}`;
  const agentId = process.env.ERC8004_AGENT_ID;
  res.json({
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: "wader",
    description:
      "Keeps an eye on thin pools of small token projects and adds liquidity from the project's own funds. Small moves on its own, bigger ones only with the team's ok. Every call it makes is logged on Hedera. It also sells pool reports over x402.",
    image: `${site}/avatar.svg`,
    services: [
      { name: "web", endpoint: `${site}/` },
      { name: "x402", endpoint: `${site}/report` },
      { name: "ENS", endpoint: "wader.eth" },
    ],
    x402Support: true,
    active: true,
    registrations: agentId ? [{ agentId: Number(agentId), agentRegistry: `eip155:296:${ERC8004_REGISTRY}` }] : [],
    supportedTrust: [],
  });
});

// The page for people; the same data for programs under /api.
app.get("/", (_req, res) => {
  res.sendFile("index.html", { root: new URL("../public", import.meta.url).pathname });
});
app.get("/api/info", async (_req, res) => {
  try {
    res.json(await info());
  } catch (error) {
    console.error("info failed:", error);
    res.status(503).json({ error: "The agent's balance could not be read from the mirror node." });
  }
});
app.get("/api/book", async (_req, res) => {
  try {
    res.json({ info: await info(), book: await loadBook(config.agentId, config.ledgerTopicId, config.ownAccounts) });
  } catch (error) {
    console.error("book failed:", error);
    res.status(503).json({ error: "The ledger could not be read from the mirror node." });
  }
});

// The same payment sent twice gets the first answer back, not a second run.
app.use("/report", oncePerPayment());

// While paused the agent quotes no price at all: the request stops here,
// before the payment step.
app.get("/report", async (_req, res, next) => {
  try {
    const { stance } = await currentStance();
    if (stance.mode === "paused") {
      res.status(503).json({ error: `The agent is not selling: its balance is below ${formatHbar(limits.floor)}.` });
      return;
    }
    next();
  } catch (error) {
    console.error("stance failed:", error);
    res.status(503).json({ error: "The agent's balance could not be read. You were not charged." });
  }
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
            price: async () => {
              const { stance } = await currentStance();
              // The guard above has already turned paused requests away.
              return { asset: HBAR_ASSET, amount: (stance.price ?? limits.basePrice).toString() };
            },
            maxTimeoutSeconds: 120,
          },
        ],
        description: "Health report on a thin SaucerSwap V2 pool (Hedera testnet)",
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
    const { report, input, usage } = await buildReport(claude, config.reportModel, buyFacts, pool, config.agentId);
    recordInput(input);
    saveLastReport(report);
    res.json(report);
    settleInference(usage);
  } catch (error) {
    if (error instanceof NotAPoolError) {
      res.status(400).json({ error: error.message });
      return;
    }
    // The agent may have paid for facts before the report failed; that is still its expense.
    if (error instanceof ReportFailedError) recordInput(error.input);
    console.error("report failed:", error);
    res.status(503).json({ error: "The report could not be built. You were not charged." });
  }
});

app.listen(config.port, () => {
  console.log(`wader-agent listening on http://localhost:${config.port}`);
  console.log(`account ${config.agentId}, price ${formatHbar(config.priceTinybar)}, facilitator ${config.facilitatorUrl}`);
  console.log(`buys pool facts at ${config.factsUrl}, at most ${formatHbar(config.factsMaxTinybar)} each`);
});
