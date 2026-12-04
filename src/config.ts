// Settings read from the environment. Run with `node --env-file=.env`.

export const NETWORK = "hedera:testnet";
export const HBAR_ASSET = "0.0.0";
export const TINYBAR_PER_HBAR = 100_000_000n;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name} in the environment`);
  return value;
}

export function serverConfig() {
  return {
    agentId: required("AGENT_ID"),
    agentKey: required("AGENT_KEY"),
    ledgerTopicId: required("LEDGER_TOPIC_ID"),
    port: Number(process.env.PORT ?? 4020),
    trustProxy: process.env.TRUST_PROXY === "1",
    // Read by the Anthropic SDK itself; checked here so a missing key fails at start.
    anthropicKey: required("ANTHROPIC_API_KEY"),
    reportModel: process.env.REPORT_MODEL ?? "claude-haiku-5-5",
    // Accounts that belong to the agent's owner. Payments from them are test
    // purchases, not revenue, and the books show them apart.
    ownAccounts: (process.env.OWN_ACCOUNTS ?? "")
      .split(",")
      .map(id => id.trim())
      .filter(Boolean),
    // The agent repays the owner for model use at cost, to this account.
    // Prices are dollars per million tokens of the report model (defaults: Claude Haiku 5.5).
    inferencePayTo: required("INFERENCE_PAY_TO"),
    inferencePrices: {
      input: Number(process.env.INFERENCE_USD_PER_MTOK_IN ?? 0.1),
      output: Number(process.env.INFERENCE_USD_PER_MTOK_OUT ?? 0.5),
    },
    // Where the agent buys pool facts, and the most it pays for one purchase (default 0.1 HBAR).
    factsUrl: process.env.FACTS_URL ?? "http://localhost:4021/pool-facts",
    factsMaxTinybar: BigInt(process.env.FACTS_MAX_TINYBAR ?? 10_000_000),
    facilitatorUrl: process.env.FACILITATOR_URL ?? "https://api.testnet.blocky402.com",
    // Price of one report, in tinybars. Default: 0.5 HBAR.
    priceTinybar: BigInt(process.env.PRICE_TINYBAR ?? 50_000_000),
    // Pricing by balance (see policy.ts). Defaults: base price at 10 HBAR and above,
    // up to 3x the price as the balance falls to 2 HBAR, no sales below that.
    comfortTinybar: BigInt(process.env.COMFORT_TINYBAR ?? 1_000_000_000),
    floorTinybar: BigInt(process.env.FLOOR_TINYBAR ?? 200_000_000),
    maxMultiplier: Number(process.env.MAX_PRICE_MULTIPLIER ?? 3),
  };
}

// A Uniswap v4 network where pools use the PoolPassport hook; null when not set up.
export function v4Config() {
  const rpcUrl = process.env.V4_RPC_URL?.trim();
  const passport = process.env.PASSPORT_ADDRESS?.trim();
  if (!rpcUrl || !passport) return null;
  return { rpcUrl, passport: passport as `0x${string}`, network: process.env.V4_NETWORK ?? "unknown" };
}

export function supplierConfig() {
  return {
    supplierId: required("SUPPLIER_ID"),
    port: Number(process.env.SUPPLIER_PORT ?? 4021),
    trustProxy: process.env.TRUST_PROXY === "1",
    facilitatorUrl: process.env.FACILITATOR_URL ?? "https://api.testnet.blocky402.com",
    // Price of one set of pool facts, in tinybars. Default: 0.05 HBAR.
    priceTinybar: BigInt(process.env.SUPPLIER_PRICE_TINYBAR ?? 5_000_000),
  };
}

export function buyerConfig() {
  return {
    buyerId: required("TRADER_1_ID"),
    buyerKey: required("TRADER_1_KEY"),
    url: process.env.REPORT_URL ?? `http://localhost:${process.env.PORT ?? 4020}/report`,
    // The most the buyer agrees to pay for one request, in tinybars. Default: 1 HBAR.
    maxTinybar: BigInt(process.env.BUYER_MAX_TINYBAR ?? 100_000_000),
  };
}

export function formatHbar(tinybar: bigint): string {
  const sign = tinybar < 0n ? "-" : "";
  const abs = tinybar < 0n ? -tinybar : tinybar;
  const whole = abs / TINYBAR_PER_HBAR;
  const frac = (abs % TINYBAR_PER_HBAR).toString().padStart(8, "0").replace(/0+$/, "");
  return `${sign}${whole}${frac ? "." + frac : ""} HBAR`;
}
