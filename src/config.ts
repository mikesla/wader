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
    reportModel: process.env.REPORT_MODEL ?? "claude-opus-5-5",
    facilitatorUrl: process.env.FACILITATOR_URL ?? "https://api.testnet.blocky402.com",
    // Price of one report, in tinybars. Default: 0.5 HBAR.
    priceTinybar: BigInt(process.env.PRICE_TINYBAR ?? 50_000_000),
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
