// A sold report: pool facts read from the chain plus a short commentary by Claude.
// The commentary may only restate the facts; the facts are what a buyer can verify.

import Anthropic from "@anthropic-ai/sdk";
import { readPool, type PoolFacts } from "./pool.ts";

export type Report = {
  kind: "pool-report";
  facts: PoolFacts;
  commentary: string;
  commentaryBy: string;
  verify: string;
  soldBy: string;
};

const SYSTEM = `You write the commentary section of a paid report about one liquidity pool on a decentralized exchange.

The reader is a trader or another software agent deciding whether this pool is a sensible place to trade or to provide liquidity right now. They receive the same JSON facts you do, right next to your text, so repeating every number is useless to them. What they need from you is what the numbers add up to: how active the pool is, how deep it is compared with the trading it sees, how much the price moved and how abruptly, and what fee income that activity produced.

Rules that keep the report trustworthy:
- Use only the facts in the JSON. Do not bring in outside knowledge about the tokens, the exchange or the market, and do not guess at causes.
- Every number you mention must appear in the facts or follow from them by simple arithmetic.
- This pool lives on a test network. Its tokens have no real value; say so once if you mention value.
- If the window has no swaps, or the data is marked truncated, say that plainly and draw no conclusions the data cannot carry.
- Do not give investment advice or tell the reader what to do.

Write 90 to 150 words of plain prose in English. No headings, no lists, no markdown.`;

export async function commentOn(client: Anthropic, model: string, facts: PoolFacts): Promise<string> {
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
  return text;
}

export async function buildReport(client: Anthropic, model: string, pool: string, soldBy: string): Promise<Report> {
  const facts = await readPool(pool);
  const commentary = await commentOn(client, model, facts);
  return {
    kind: "pool-report",
    facts,
    commentary,
    commentaryBy: model,
    verify: `Every number under "facts" comes from ${facts.source.mirror}: contract calls to ${facts.pool.address} and its Swap logs at facts.source.logsQuery.`,
    soldBy,
  };
}
