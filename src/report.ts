// A sold report: pool facts read from the chain plus a short commentary by Claude.
// The commentary may only restate the facts; the facts are what a buyer can verify.

import Anthropic from "@anthropic-ai/sdk";
import type { Usage } from "./inference.ts";
import type { FactsBuyer, Purchase } from "./inputs.ts";
import type { PoolFacts } from "./pool.ts";
import type { V4PoolFacts } from "./v4pool.ts";

export type Report = {
  kind: "pool-health-report";
  facts: PoolFacts | V4PoolFacts;
  commentary: string;
  commentaryBy: string;
  verify: string;
  soldBy: string;
};

const SYSTEM = `You write the commentary section of a paid report on the health of one liquidity pool on a decentralized exchange.

The reader is the team of a small token project that runs a thin pool, or a software agent acting for such a team. Their worry is practical: can people trade our token without wrecking the price, and is it worth anyone's while to provide liquidity here. They receive the same JSON facts you do, right next to your text, so repeating every number is useless to them. Tell them what the numbers add up to.

What the facts mean:
- "depth" lists what a trader must pay in, fee included, to move the price by 1, 2, 5 and 10 percent. "up" is paid in token1 and makes token0 dearer; "down" is paid in token0. "receive" is what the trader gets back in the other token for that payment, so a question about buying a given amount of a token is answered from "receive". The two sides are in different tokens, so compare them only through "valueInToken1", never through "pay". "exhausted": true means the pool runs out of liquidity before the price gets that far, so beyond that point the price is unsupported.
- "window" is the trading of the last hours: how many swaps, how large the typical and the largest payment were, and how far single swaps actually moved the price (median and largest move, in basis points).
- "health.largestTradeVsDepth2Pct" compares the largest payment seen with the 2% depth on its side: above 1, that one trade was bigger than what the pool absorbs within 2%.
- "health.liquidityMultipleFor1PctMove" is roughly how many times the active liquidity would have to grow for the largest move of the window to stay within 1%. 1 means it already does.
- "health.turnoverPct" and "health.feeYieldPct" are the window's volume and fees as a percentage of everything the pool holds. The fee yield is what liquidity providers earned in this window; do not annualize it.
- Fees are charged on the token a trader pays in, so fees0 and fees1 follow from paidIn0 and paidIn1, not from the two-way volume.

Facts with source.kind "uniswap-v4-pool-passport" come from a Uniswap v4 pool whose own hook, PoolPassport, records every trade; nobody can edit them, the project included. Say so once, since it is why the numbers can be trusted. These facts have no depth table: describe price impact from "window.largestMoveBps" and the hourly series, and from "now.activeReserves0/1", which count only the liquidity active at the current price. "health" ratios are relative to that active liquidity.

If "tokenCheck.verdict" is "danger" or "caution", start with that, in plain words: which token, and what the issuer can do or what it pretends to be. A danger flag matters more than anything about depth. For a SaucerSwap pool, "liquidityStatus" is the same traffic light, worked out from the pool's own Mint and Burn events; treat it the same way. For a Uniswap v4 pool, "status" is the hook's own traffic light (a sudden pull or slow drain of liquidity, a new or quiet pool): if it is "danger" or "watch", say so first too, with its reason.

Rules that keep the report trustworthy:
- Use only the facts in the JSON. Do not bring in outside knowledge about the tokens, the exchange or the market, and do not guess at causes.
- Every number you mention must appear in the facts or follow from them by simple arithmetic.
- You may say what the numbers imply for the pool, for example that it is thin for the trades it sees or lopsided between the two directions. Do not tell the reader to buy, sell or invest.
- This pool lives on a test network. Its tokens have no real value; say so once if you mention value.
- If the window has no swaps, or "truncated" or "depthTruncated" is true, say that plainly and draw no conclusions the data cannot carry.

Write 110 to 170 words in English, the way you would explain it to the team in a chat: plain everyday words, short sentences, rounded numbers, no field names, no jargon. No headings, no lists, no markdown.`;

export async function commentOn(
  client: Anthropic,
  model: string,
  facts: PoolFacts | V4PoolFacts,
): Promise<{ text: string; usage: Usage }> {
  const response = await client.messages.create({
    model,
    max_tokens: 4000,
    system: SYSTEM,
    messages: [{ role: "user", content: JSON.stringify(facts, null, 2) }],
  });
  const text = response.content
    .filter(block => block.type === "text")
    .map(block => block.text)
    .join("")
    .trim();
  if (!text) throw new Error(`Claude returned no commentary (stop reason: ${response.stop_reason})`);
  return {
    text,
    usage: { model, inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens },
  };
}

// Returns the report together with what it cost the agent: what was paid for
// the input and how much model use the commentary took.
export async function buildReport(
  client: Anthropic,
  model: string,
  buyFacts: FactsBuyer,
  pool: string,
  soldBy: string,
): Promise<{ report: Report; input: Purchase["paid"]; usage: Usage }> {
  const { facts, paid } = await buyFacts(pool);
  let commentary: string;
  let usage: Usage;
  try {
    ({ text: commentary, usage } = await commentOn(client, model, facts));
  } catch (error) {
    throw new ReportFailedError("The commentary could not be written", paid, { cause: error });
  }
  const report: Report = {
    kind: "pool-health-report",
    facts,
    commentary,
    commentaryBy: model,
    verify: howToVerify(facts),
    soldBy,
  };
  return { report, input: paid, usage };
}

// The report failed after the agent had already paid for its input.
export class ReportFailedError extends Error {
  input: Purchase["paid"];
  constructor(message: string, input: Purchase["paid"], options?: ErrorOptions) {
    super(message, options);
    this.input = input;
  }
}

function isV4(facts: PoolFacts | V4PoolFacts): facts is V4PoolFacts {
  return "kind" in facts.source && facts.source.kind === "uniswap-v4-pool-passport";
}

function howToVerify(facts: PoolFacts | V4PoolFacts): string {
  if (isV4(facts)) {
    const s = facts.source;
    return `Every number under "facts" comes from the PoolPassport hook at ${s.passport} on chain ${s.chainId}, read at block ${s.blockNumber}: ${s.calls.join(", ")}.`;
  }
  return `Every number under "facts" comes from ${facts.source.mirror}: contract calls to ${facts.pool.address} (state, liquidity by tick, token balances) and its Swap logs at facts.source.logsQuery.`;
}
