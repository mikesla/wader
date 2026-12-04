// The liquidity guardian: watches a small project's thin SaucerSwap pool and looks after it
// with the project's treasury. Each cycle it buys fresh pool data over x402, asks Claude what
// to do, lets the guardrails decide, acts in SaucerSwap, and logs the decision to HCS,
// including decisions the guardrails blocked or left for the owner.
//
//   node --env-file=.env src/guardian.ts          # runs every GUARDIAN_INTERVAL_MIN minutes
//   node --env-file=.env src/guardian.ts --once   # one cycle

import Anthropic from "@anthropic-ai/sdk";
import { Client, PrivateKey, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import type { Hex } from "viem";
import { payForInference, type Usage } from "./inference.ts";
import { factsBuyer } from "./inputs.ts";
import { BURN_TOPIC } from "./liquidity.ts";
import { judge, protectFromScam, type Limits, type Proposal, type Treasury, type Verdict } from "./guardrails.ts";
import { recordEntry } from "./ledger.ts";
import { MIRROR_URL, accountBalance, contractLogs, getJson, readTopic, type TopicMessage } from "./mirror.ts";
import { SWAP_TOPIC, readPool, type PoolFacts } from "./pool.ts";
import { SAUCER, amountsFor, amountsForValue, mint, poolState, position, withdraw, wrapHbar } from "./saucer.ts";

const H = 100_000_000n;
const SPACING = 60;
const FEE = 3000;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name} in the environment`);
  return value;
}

const config = {
  agentId: required("AGENT_ID"),
  agentKey: required("AGENT_KEY"),
  // The agent's key is ECDSA, so it has its own EVM address; positions are sent there.
  agentEvm: required("AGENT_EVM_ADDRESS"),
  ledgerTopic: required("LEDGER_TOPIC_ID"),
  decisionsTopic: required("DECISIONS_TOPIC_ID"),
  approvalsTopic: required("APPROVALS_TOPIC_ID"),
  wade: required("WADE_TOKEN_ID"),
  pool: required("PROJECT_POOL") as Hex,
  factsUrl: process.env.FACTS_URL ?? "http://localhost:4021/pool-facts",
  inferencePayTo: required("INFERENCE_PAY_TO"),
  model: process.env.GUARDIAN_MODEL ?? process.env.REPORT_MODEL ?? "claude-haiku-5-5",
  // It wakes up when the pool moves: every poll it checks, for free, whether there were new
  // trades or a new approval since its last decision, and only then runs a full (paid) cycle.
  pollMin: Number(process.env.GUARDIAN_POLL_MIN ?? 2),
  // With nothing happening it still takes a look this often.
  heartbeatHours: Number(process.env.GUARDIAN_HEARTBEAT_HOURS ?? 6),
  // HBAR kept aside for fees; never counted as free treasury.
  reserve: BigInt(process.env.GUARDIAN_RESERVE_TINYBAR ?? 10n * H),
};

export const limits: Limits = {
  maxPerAction: BigInt(process.env.GUARD_MAX_PER_ACTION ?? 10n * H),
  maxPerDay: BigInt(process.env.GUARD_MAX_PER_DAY ?? 30n * H),
  maxShareInPoolPct: Number(process.env.GUARD_MAX_SHARE_PCT ?? 60),
  approvalAbove: BigInt(process.env.GUARD_APPROVAL_ABOVE ?? 5n * H),
  minWidthPct: 2,
  maxWidthPct: 50,
};

const client = Client.forTestnet().setOperator(config.agentId, PrivateKey.fromStringDer(config.agentKey));
const claude = new Anthropic();
const buyFacts = factsBuyer(config.agentId, config.agentKey, config.factsUrl, 10_000_000n);

// ---------------------------------------------------------------- logs on HCS

type DecisionLog = {
  v: 1;
  kind: "decision" | "approved-execution";
  at: string;
  action: "hold" | "add" | "remove";
  valueHbar?: number;
  widthPct?: number;
  positionId?: string;
  verdict: Verdict["verdict"];
  rule?: string;
  detail?: string;
  reason: string;
  facts?: { price: number; up1Pct: number; down1Pct: number; largestMoveBps: number | null; swaps: number; light?: string };
  tx?: string;
  approves?: number;
  error?: string;
};

async function logDecision(entry: DecisionLog): Promise<number> {
  let text = JSON.stringify(entry);
  // One HCS message holds 1024 bytes: shorten the reason if needed.
  while (Buffer.byteLength(text, "utf8") > 1024 && entry.reason.length > 20) {
    entry = { ...entry, reason: entry.reason.slice(0, Math.floor(entry.reason.length * 0.8)) + "…" };
    text = JSON.stringify(entry);
  }
  const tx = await new TopicMessageSubmitTransaction().setTopicId(config.decisionsTopic).setMessage(text).execute(client);
  const receipt = await tx.getReceipt(client);
  return Number(receipt.topicSequenceNumber);
}

type Message<T> = TopicMessage<T>;

// ---------------------------------------------------------------- treasury

async function tokenBalance(token: string): Promise<bigint> {
  const r = await getJson<{ tokens: { balance: number }[] }>(`/api/v1/accounts/${config.agentId}/tokens?token.id=${token}`);
  return BigInt(r.tokens[0]?.balance ?? 0);
}

async function positionIds(): Promise<bigint[]> {
  const r = await getJson<{ nfts: { serial_number: number }[] }>(`/api/v1/accounts/${config.agentId}/nfts?token.id=${SAUCER.positionNft}&limit=100`);
  return r.nfts.map(n => BigInt(n.serial_number));
}

type Snapshot = {
  treasury: Treasury;
  hbar: bigint;
  whbar: bigint;
  wade: bigint;
  sqrtPriceX96: bigint;
  tick: number;
  positions: { id: bigint; tickLower: number; tickUpper: number; liquidity: bigint; valueTinybar: bigint }[];
};

// WHBAR is token0 and WADE token1 of the project pool (checked at setup).
function wadeToTinybar(wade: bigint, sqrtPriceX96: bigint): bigint {
  return (wade * 2n ** 192n) / (sqrtPriceX96 * sqrtPriceX96);
}

async function snapshot(decisions: Message<DecisionLog>[]): Promise<Snapshot> {
  const [hbar, whbar, wade, state, ids] = await Promise.all([
    accountBalance(config.agentId),
    tokenBalance(SAUCER.whbarToken),
    tokenBalance(config.wade),
    poolState(config.pool),
    positionIds(),
  ]);
  const positions = [];
  for (const id of ids) {
    const p = await position(id);
    if (p.liquidity === 0n) continue;
    const { amount0, amount1 } = amountsFor(p.liquidity, state.sqrtPriceX96, p.tickLower, p.tickUpper);
    positions.push({ id, tickLower: p.tickLower, tickUpper: p.tickUpper, liquidity: p.liquidity, valueTinybar: amount0 + wadeToTinybar(amount1, state.sqrtPriceX96) });
  }
  const free = (hbar > config.reserve ? hbar - config.reserve : 0n) + whbar + wadeToTinybar(wade, state.sqrtPriceX96);
  const since = Date.now() / 1000 - 86_400;
  const addedLast24h = decisions
    .filter(d => d.action === "add" && d.tx && !d.error && Number(d.consensusAt) >= since)
    .reduce((sum, d) => sum + BigInt(Math.round((d.valueHbar ?? 0) * 1e8)), 0n);
  return {
    treasury: { freeValue: free, inPoolValue: positions.reduce((s, p) => s + p.valueTinybar, 0n), addedLast24h, positions: positions.map(p => p.id) },
    hbar,
    whbar,
    wade,
    sqrtPriceX96: state.sqrtPriceX96,
    tick: state.tick,
    positions,
  };
}

// ---------------------------------------------------------------- deciding

const SYSTEM = `You are the liquidity guardian of a small token project. The project's pool on SaucerSwap (Hedera testnet) is thin, and you manage the project's treasury to keep it healthy for traders without wasting the treasury.

Each cycle you get fresh facts about the pool (bought over x402), the treasury, the agent's own positions and the guardrail limits. Decide one action:
- "add": put liquidity into the pool around the current price. Choose its size in HBAR value and its range width in percent either side of the price. Narrow ranges deepen the price where it trades now but stop helping once the price leaves them; wide ranges help across bigger moves but add less depth per HBAR.
- "remove": take one of the agent's positions out, for example when it sits far outside the price and does nothing.
- "hold": do nothing.

How to judge:
- Depth matters relative to the trades the pool sees. If the largest trades of the window move the price several percent, or the 2% depth is smaller than a typical large trade, the pool needs more depth.
- If the pool already absorbs its trades within about 1%, adding more mostly idles the treasury: hold.
- Positions far out of range earn nothing and support nothing.
- Stay inside the limits you are given; anything outside them is refused by code anyway. Above the approval threshold the owner must approve, so only go there when the case is strong.
- With no trades in the window there is little evidence: prefer small steps or holding.
- "liquidityLight" says whether someone has been pulling liquidity out of the pool in the last hour or day. "danger" can mean a rug pull is under way: say so, and don't push money in; code makes any add wait for the owner then. "watch" is worth a mention.
- "scamCheck" says what the public token records show. If a token is flagged as dangerous, code will refuse any add anyway; say so plainly and hold. Warnings (a new token, issuer powers) are worth a mention but not a reason to stop on their own.

Use only the numbers given. Explain the call in two or three short sentences, the way you would tell the team in a chat: plain everyday words, round the numbers, and never mention field names like largestMoveBps or depth tables.`;

const decideTool: Anthropic.Tool = {
  name: "decide",
  description: "Record the guardian's decision for this cycle.",
  input_schema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["hold", "add", "remove"] },
      sizeHbar: { type: "number", description: "For add: value to put in, in HBAR." },
      widthPct: { type: "number", description: "For add: range width in percent either side of the price." },
      positionId: { type: "string", description: "For remove: the position id." },
      reason: { type: "string", description: "Two or three sentences for the project team." },
    },
    required: ["action", "reason"],
  },
};

function summary(f: PoolFacts, s: Snapshot) {
  return {
    pool: { pair: `${f.token0.symbol}/${f.token1.symbol}`, price: f.now.price, priceUnit: f.now.priceUnit },
    depth: f.depth.map(d => ({ movePct: d.movePct, upValueHbar: d.up.valueInToken1 / f.now.price, downValueHbar: d.down.valueInToken1 / f.now.price })),
    window: {
      hours: f.window.hours,
      swaps: f.window.swaps,
      largestMoveBps: f.window.largestMoveBps,
      medianMoveBps: f.window.medianMoveBps,
      largestPaidInHbar: f.window.largestPaidIn0,
      largestPaidInWade: f.window.largestPaidIn1,
      changePct: f.window.changePct,
    },
    health: f.health,
    scamCheck: f.tokenCheck,
    liquidityLight: f.liquidityStatus,
    treasury: {
      freeHbarValue: Number(s.treasury.freeValue) / 1e8,
      inPoolHbarValue: Number(s.treasury.inPoolValue) / 1e8,
      addedLast24hHbar: Number(s.treasury.addedLast24h) / 1e8,
    },
    positions: s.positions.map(p => ({
      id: p.id.toString(),
      valueHbar: Number(p.valueTinybar) / 1e8,
      inRange: s.tick >= p.tickLower && s.tick < p.tickUpper,
      rangePct: [((1.0001 ** (p.tickLower - s.tick)) - 1) * 100, ((1.0001 ** (p.tickUpper - s.tick)) - 1) * 100].map(x => Math.round(x * 10) / 10),
    })),
    limits: {
      maxPerActionHbar: Number(limits.maxPerAction) / 1e8,
      maxPerDayHbar: Number(limits.maxPerDay) / 1e8,
      maxShareInPoolPct: limits.maxShareInPoolPct,
      approvalAboveHbar: Number(limits.approvalAbove) / 1e8,
      widthPct: [limits.minWidthPct, limits.maxWidthPct],
    },
  };
}

async function decide(f: PoolFacts, s: Snapshot): Promise<{ proposal: Proposal; usage: Usage }> {
  const response = await claude.messages.create({
    model: config.model,
    max_tokens: 4000,
    system: SYSTEM,
    tools: [decideTool],
    tool_choice: { type: "tool", name: "decide" },
    messages: [{ role: "user", content: JSON.stringify(summary(f, s), null, 2) }],
  });
  const usage = { model: config.model, inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens };
  const call = response.content.find(b => b.type === "tool_use");
  const input = (call?.type === "tool_use" ? call.input : {}) as { action?: string; sizeHbar?: number; widthPct?: number; positionId?: string; reason?: string };
  const reason = typeof input.reason === "string" && input.reason ? input.reason : "No reason given.";
  if (input.action === "add" && typeof input.sizeHbar === "number" && typeof input.widthPct === "number") {
    return { proposal: { action: "add", valueTinybar: BigInt(Math.round(input.sizeHbar * 1e8)), widthPct: input.widthPct, reason }, usage };
  }
  if (input.action === "remove" && typeof input.positionId === "string" && /^\d+$/.test(input.positionId)) {
    return { proposal: { action: "remove", positionId: BigInt(input.positionId), reason }, usage };
  }
  return { proposal: { action: "hold", reason }, usage };
}

// ---------------------------------------------------------------- acting

async function addLiquidity(s: Snapshot, valueTinybar: bigint, widthPct: number): Promise<string> {
  const center = Math.round(s.tick / SPACING) * SPACING;
  const half = Math.max(SPACING, Math.round(Math.log(1 + widthPct / 100) / Math.log(1.0001) / SPACING) * SPACING);
  const tickLower = center - half;
  const tickUpper = center + half;
  let { amount0, amount1 } = amountsForValue(valueTinybar, s.sqrtPriceX96, tickLower, tickUpper);
  if (amount1 > s.wade) {
    // Not enough of the project token for this split: scale the whole position down.
    amount0 = (amount0 * s.wade) / amount1;
    amount1 = s.wade;
  }
  if (amount0 > s.whbar) {
    const missing = amount0 - s.whbar;
    if (s.hbar - missing < config.reserve) throw new Error("not enough HBAR outside the fee reserve to wrap");
    await wrapHbar(client, missing);
  }
  const done = await mint(client, {
    token0: SAUCER.whbarToken,
    token1: config.wade,
    fee: FEE,
    tickLower,
    tickUpper,
    amount0,
    amount1,
    recipient: config.agentEvm,
  });
  return done.tx;
}

async function removeLiquidity(id: bigint): Promise<string> {
  const p = await position(id);
  const done = await withdraw(client, id, p.liquidity, config.agentEvm);
  return done.tx;
}

async function act(p: Proposal, s: Snapshot): Promise<string | undefined> {
  if (p.action === "add") return addLiquidity(s, p.valueTinybar, p.widthPct);
  if (p.action === "remove") return removeLiquidity(p.positionId);
  return undefined;
}

// ---------------------------------------------------------------- costs into the agent's ledger

async function recordCosts(paidFacts: { tinybar: string; to: string; tx: string } | null, usage: Usage | null) {
  const at = () => new Date().toISOString();
  if (paidFacts) {
    await recordEntry(client, config.ledgerTopic, { v: 1, kind: "expense", what: "pool-facts", tinybar: paidFacts.tinybar, party: paidFacts.to, tx: paidFacts.tx, at: at(), note: "guardian cycle" });
  }
  if (usage) {
    const paid = await payForInference(client, config.agentId, config.inferencePayTo, usage, {
      input: Number(process.env.INFERENCE_USD_PER_MTOK_IN ?? 0.1),
      output: Number(process.env.INFERENCE_USD_PER_MTOK_OUT ?? 0.5),
    });
    await recordEntry(client, config.ledgerTopic, { v: 1, kind: "expense", what: "inference", tinybar: paid.tinybar, party: paid.to, tx: paid.tx, at: at(), note: `guardian: ${paid.note}` });
  }
}

// ---------------------------------------------------------------- one cycle

type Approval = { approve?: number };

function factsOf(f: PoolFacts): DecisionLog["facts"] {
  const one = f.depth.find(d => d.movePct === 1);
  return {
    price: f.now.price,
    up1Pct: one ? one.up.valueInToken1 / f.now.price : 0,
    down1Pct: one ? one.down.valueInToken1 / f.now.price : 0,
    largestMoveBps: f.window.largestMoveBps,
    swaps: f.window.swaps,
    light: f.liquidityStatus ? `${f.liquidityStatus.level}: ${f.liquidityStatus.why}` : undefined,
  };
}

export async function cycle(): Promise<void> {
  const decisions = await readTopic<DecisionLog>(config.decisionsTopic);

  // 1. Carry out what the owner has approved since the last cycle.
  const approvals = await readTopic<Approval>(config.approvalsTopic);
  const done = new Set(decisions.filter(d => d.approves != null).map(d => d.approves!));
  for (const a of approvals) {
    if (a.approve == null || done.has(a.approve)) continue;
    const pending = decisions.find(d => d.seq === a.approve && d.verdict === "needs-approval");
    if (!pending) continue;
    if (Date.now() / 1000 - Number(pending.consensusAt) > 2 * 3600) continue; // stale: the pool has moved on
    const s = await snapshot(decisions);
    const proposal: Proposal =
      pending.action === "add"
        ? { action: "add", valueTinybar: BigInt(Math.round((pending.valueHbar ?? 0) * 1e8)), widthPct: pending.widthPct ?? 10, reason: pending.reason }
        : { action: "remove", positionId: BigInt(pending.positionId ?? "0"), reason: pending.reason };
    // The approval lifts the approval rule only: every hard limit is checked again now.
    const verdict = judge(proposal, s.treasury, { ...limits, approvalAbove: limits.maxPerAction }, (await readPool(config.pool)).tokenCheck.verdict, "ok");
    const log: DecisionLog = { v: 1, kind: "approved-execution", at: new Date().toISOString(), action: pending.action, valueHbar: pending.valueHbar, widthPct: pending.widthPct, positionId: pending.positionId, verdict: verdict.verdict, reason: `Approved by the owner (decision #${pending.seq}).`, approves: pending.seq };
    if (verdict.verdict === "blocked") Object.assign(log, { rule: verdict.rule, detail: verdict.detail });
    else {
      try {
        log.tx = await act(proposal, s);
      } catch (error) {
        log.error = error instanceof Error ? error.message.slice(0, 200) : String(error);
      }
    }
    console.log(`approved #${pending.seq}:`, log.tx ?? log.error ?? log.rule, "-> log #" + (await logDecision(log)));
  }

  // 2. Look at the pool and decide.
  const { facts, paid } = await buyFacts(config.pool);
  const pool = facts as PoolFacts;
  const s = await snapshot(await readTopic<DecisionLog>(config.decisionsTopic));
  const decided = await decide(pool, s);
  const usage = decided.usage;
  const risk = pool.tokenCheck?.verdict ?? "looks-fine";
  const dangers = (pool.tokenCheck?.tokens ?? []).flatMap(t => t.flags.filter(f => f.level === "danger").map(f => `${t.symbol} ${f.text}`));
  const proposal = protectFromScam(decided.proposal, risk, s.positions, dangers.join("; "));
  const light = pool.liquidityStatus?.level ?? "ok";
  const verdict = judge(proposal, s.treasury, limits, risk, light);
  const log: DecisionLog = {
    v: 1,
    kind: "decision",
    at: new Date().toISOString(),
    action: proposal.action,
    verdict: verdict.verdict,
    reason: proposal.reason,
    facts: factsOf(pool),
  };
  if (proposal.action === "add") Object.assign(log, { valueHbar: Number(proposal.valueTinybar) / 1e8, widthPct: proposal.widthPct });
  if (proposal.action === "remove") log.positionId = proposal.positionId.toString();
  if (verdict.verdict === "blocked" || verdict.verdict === "needs-approval") log.rule = verdict.rule;
  if (verdict.verdict === "blocked") log.detail = verdict.detail;
  if (verdict.verdict === "execute") {
    try {
      log.tx = await act(proposal, s);
    } catch (error) {
      log.error = error instanceof Error ? error.message.slice(0, 200) : String(error);
    }
  }
  const seq = await logDecision(log);
  console.log(`decision #${seq}: ${proposal.action} -> ${verdict.verdict}${log.rule ? ` (${log.rule})` : ""}${log.tx ? ` tx ${log.tx}` : ""}${log.error ? ` error ${log.error}` : ""}`);
  await recordCosts(paid, usage).catch(error => console.error("recording costs failed:", error));
}

// Why to run a cycle now, or null to stay asleep. Only free mirror-node reads.
export async function reasonToWake(): Promise<string | null> {
  const [last] = await readTopic<DecisionLog>(config.decisionsTopic, true, 1);
  if (!last) return "first look";
  const since = Math.floor(Number(last.consensusAt)) + 1;
  const now = Math.floor(Date.now() / 1000);
  const { logs } = await contractLogs(config.pool, SWAP_TOPIC, since, now, 1);
  if (logs.length > 0) return "new trades in the pool";
  const burns = await contractLogs(config.pool, BURN_TOPIC, since, now, 1);
  if (burns.logs.length > 0) return "someone took liquidity out of the pool";
  // An issuer can change a token after we checked it: new keys, new fees, a pause.
  for (const token of [SAUCER.whbarToken, config.wade]) {
    const t = await getJson<{ symbol: string; modified_timestamp: string }>(`/api/v1/tokens/${token}`);
    if (Number(t.modified_timestamp) > Number(last.consensusAt)) return `${t.symbol}'s settings changed`;
  }
  const [approval] = await readTopic<Approval>(config.approvalsTopic, true, 1);
  if (approval && Number(approval.consensusAt) > Number(last.consensusAt)) return "a new approval from the team";
  if (now - Number(last.consensusAt) > config.heartbeatHours * 3600) return "regular check";
  return null;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const once = process.argv.includes("--once");
  console.log(`guardian for pool ${config.pool}: checks every ${config.pollMin} min, acts on new trades or approvals, looks anyway every ${config.heartbeatHours} h (mirror ${MIRROR_URL})`);
  if (once) {
    await cycle().catch(error => console.error("cycle failed:", error));
    client.close();
  } else {
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const why = await reasonToWake();
        if (why) {
          console.log(`waking up: ${why}`);
          await cycle();
        }
      } catch (error) {
        console.error("cycle failed:", error);
      } finally {
        busy = false;
      }
    };
    await tick();
    setInterval(tick, config.pollMin * 60_000);
  }
}
