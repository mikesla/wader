// The name checker: wader's reputation keeper for pools.wader.eth.
//
// Anyone can ask PoolNamer (Sepolia) for a name for a pool that uses the PoolPassport hook. The
// contract already makes sure the name is made of pieces of the pool's automatic name. This agent
// does the part code can't: it looks at the tokens and the pool, asks Claude whether anything
// looks deceptive, and lets hard rules decide. Then it approves or rejects on Sepolia with its
// own key and writes the decision, with its reasons, to its HCS log on Hedera. Names whose pool
// later turns red on the hook's traffic light (liquidity pulled out at once or drained bit by
// bit) are taken back the same way.
//
//   node --env-file=.env src/namecheck.ts          # keeps checking
//   node --env-file=.env src/namecheck.ts --once   # one pass

import Anthropic from "@anthropic-ai/sdk";
import { Client, PrivateKey, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { createPublicClient, createWalletClient, http, parseAbi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { readTopic } from "./mirror.ts";
import { rules, type Facts, type Token, type Verdict } from "./namerules.ts";

function required(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing ${name} in the environment`);
  return v;
}

const config = {
  rpc: process.env.V4_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com",
  namer: required("NAMER_ADDRESS") as Address,
  passport: required("PASSPORT_ADDRESS") as Address,
  agentId: required("AGENT_ID"),
  agentKey: required("AGENT_KEY"),
  decisionsTopic: required("DECISIONS_TOPIC_ID"),
  approvalsTopic: required("APPROVALS_TOPIC_ID"),
  model: process.env.GUARDIAN_MODEL ?? process.env.REPORT_MODEL ?? "claude-haiku-5-5",
  pollMin: Number(process.env.NAMECHECK_POLL_MIN ?? 2),
  // A pool must be at least this old, and have traded, before it gets a name.
  minAgeMin: Number(process.env.NAMECHECK_MIN_AGE_MIN ?? 10),
};

const namerAbi = parseAbi([
  "function requestCount() view returns (uint256)",
  "function requests(uint256) view returns (bytes32 pool, string label, address requester, uint8 status)",
  "function approve(uint256 requestId)",
  "function reject(uint256 requestId, string reason)",
  "function revoke(bytes32 node, string reason)",
  "function automaticLabel(bytes32 pool) view returns (string)",
  "event NameApproved(uint256 indexed requestId, bytes32 indexed node, string label)",
  "function poolOfNode(bytes32 node) view returns (bytes32)",
]);
const passportAbi = parseAbi([
  "function keyOf(bytes32 id) view returns (address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks)",
  "function pools(bytes32 id) view returns (uint64 trackedSince, uint64 lastSwapAt, uint64 totalSwaps, uint160 lastSqrtPriceX96)",
  "function status(bytes32 id) view returns (uint8 level, string why)",
]);
const stateAbi = parseAbi(["function getLiquidity(bytes32 id) view returns (uint128)"]);
const erc20Abi = parseAbi(["function symbol() view returns (string)", "function name() view returns (string)"]);
const POOL_MANAGER = "0xE03A1074c86CFeDd5C142C4F04F1a1536e203543" as Address;

const rawKey = `0x${PrivateKey.fromStringDer(config.agentKey).toStringRaw()}` as Hex;
const account = privateKeyToAccount(rawKey);
const chain = createPublicClient({ chain: sepolia, transport: http(config.rpc) });
const wallet = createWalletClient({ chain: sepolia, transport: http(config.rpc), account });
const hedera = Client.forTestnet().setOperator(config.agentId, PrivateKey.fromStringDer(config.agentKey));
const claude = new Anthropic();

// ---------------------------------------------------------------- facts

async function token(address: Address): Promise<Token> {
  if (BigInt(address) === 0n) return { address, symbol: "ETH", name: "Ether" };
  const [symbol, name] = await Promise.all([
    chain.readContract({ address, abi: erc20Abi, functionName: "symbol" }).catch(() => ""),
    chain.readContract({ address, abi: erc20Abi, functionName: "name" }).catch(() => ""),
  ]);
  return { address, symbol, name };
}

async function factsOf(pool: Hex, label: string): Promise<Facts> {
  const [key, record, automatic] = await Promise.all([
    chain.readContract({ address: config.passport, abi: passportAbi, functionName: "keyOf", args: [pool] }),
    chain.readContract({ address: config.passport, abi: passportAbi, functionName: "pools", args: [pool] }),
    chain.readContract({ address: config.namer, abi: namerAbi, functionName: "automaticLabel", args: [pool] }),
  ]);
  const liquidity = await liquidityOf(pool);
  const tokens = await Promise.all([token(key[0]), token(key[1])]);
  return {
    label,
    automatic,
    tokens,
    ageMin: Math.round((Date.now() / 1000 - Number(record[0])) / 60),
    totalTrades: Number(record[2]),
    liquidity: liquidity.toString(),
  };
}

// StateView-free read of the pool's active liquidity through the PoolManager's extsload.
async function liquidityOf(pool: Hex): Promise<bigint> {
  // StateLibrary: pools mapping at slot 6, liquidity at offset 3 of the pool's state.
  const { keccak256, encodeAbiParameters, pad, toHex } = await import("viem");
  const base = BigInt(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [pool, 6n])));
  const slot = pad(toHex(base + 3n), { size: 32 });
  const word = await chain.readContract({ address: POOL_MANAGER, abi: parseAbi(["function extsload(bytes32) view returns (bytes32)"]), functionName: "extsload", args: [slot] });
  return BigInt(word) & ((1n << 128n) - 1n);
}

// ---------------------------------------------------------------- judging

const SYSTEM = `You check name requests for pools.wader.eth. Every name under wader.eth carries the promise that it was checked and isn't a scam, so be careful with it.

You get a requested name, the pool's full automatic name, both tokens (address, symbol, name), the pool's age, trade count and liquidity. The name is already known to be made of pieces of the automatic name.

Look for signs a token is pretending to be something it isn't: a name or symbol that imitates a well-known token or project (for example "USD Coin", "Tether", "Wrapped Ether", lookalike spellings, extra dots or suffixes), names that promise returns or use urgency, or a symbol and name that don't fit together. A plain unknown project token is fine.

Answer with the decide tool. Approve only when nothing looks off. Ask the owner when you are unsure. Reject when it clearly imitates something. Give the reason in one or two plain sentences a person would understand.`;

const decideTool: Anthropic.Tool = {
  name: "decide",
  description: "Record the decision on this name request.",
  input_schema: {
    type: "object",
    properties: {
      decision: { type: "string", enum: ["approve", "reject", "ask-owner"] },
      reason: { type: "string" },
    },
    required: ["decision", "reason"],
  },
};

async function askClaude(f: Facts): Promise<Verdict> {
  const response = await claude.messages.create({
    model: config.model,
    max_tokens: 2000,
    system: SYSTEM,
    tools: [decideTool],
    tool_choice: { type: "tool", name: "decide" },
    messages: [{ role: "user", content: JSON.stringify(f, null, 2) }],
  });
  const call = response.content.find(b => b.type === "tool_use");
  const input = (call?.type === "tool_use" ? call.input : {}) as { decision?: string; reason?: string };
  const decision = input.decision === "approve" || input.decision === "reject" ? input.decision : "ask-owner";
  return { decision, reason: input.reason || "No reason given." };
}

// ---------------------------------------------------------------- logging and acting

// NAMECHECK_DRY=1 prints decisions instead of writing them to HCS (for rehearsals on a fork).
const DRY = process.env.NAMECHECK_DRY === "1";

async function log(entry: Record<string, unknown>): Promise<number> {
  let text = JSON.stringify({ v: 1, kind: "name-check", namer: config.namer, at: new Date().toISOString(), ...entry });
  if (DRY) {
    console.log("[dry run, not written to HCS]", text);
    return 0;
  }
  if (Buffer.byteLength(text) > 1024) text = text.slice(0, 1000) + '"}';
  const tx = await new TopicMessageSubmitTransaction().setTopicId(config.decisionsTopic).setMessage(text).execute(hedera);
  return Number((await tx.getReceipt(hedera)).topicSequenceNumber);
}

async function send(functionName: "approve" | "reject" | "revoke", args: readonly unknown[]): Promise<Hex> {
  const hash = await wallet.writeContract({ address: config.namer, abi: namerAbi, functionName, args } as never);
  const receipt = await chain.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${functionName} reverted in ${hash}`);
  return hash;
}

type CheckLog = { kind?: string; namer?: string; requestId?: number; decision?: string; tx?: string; approves?: number; consensusAt?: string };

// Request numbers start from 0 in every PoolNamer, so a decision or an approval only counts for
// the namer it names. Old entries without a namer belong to an earlier contract.
const forThisNamer = (namer?: string) => namer?.toLowerCase() === config.namer.toLowerCase();

export async function pass(): Promise<void> {
  const logs = await readTopic<CheckLog>(config.decisionsTopic);
  const checked = logs.filter(l => l.kind === "name-check" && forThisNamer(l.namer));
  const decided = new Map<number, CheckLog>();
  for (const l of checked) if (l.requestId != null && l.decision) decided.set(l.requestId, l);

  // 1. Requests the owner said yes to: a yes for this namer, sent after the agent asked.
  const approvals = await readTopic<{ approveName?: number; namer?: string; consensusAt?: string }>(config.approvalsTopic);
  for (const a of approvals) {
    const id = a.approveName;
    if (id == null || !forThisNamer(a.namer)) continue;
    const prev = decided.get(id);
    if (!prev || prev.decision !== "ask-owner") continue;
    if (Number(a.consensusAt) <= Number(prev.consensusAt)) continue;
    const [, label, , status] = await chain.readContract({ address: config.namer, abi: namerAbi, functionName: "requests", args: [BigInt(id)] });
    if (status !== 1) continue;
    try {
      const tx = await send("approve", [BigInt(id)]);
      const seq = await log({ requestId: id, label, decision: "approve", reason: "The owner looked at it and said yes.", tx });
      decided.set(id, { decision: "approve" });
      console.log(`request #${id} "${label}": approved by the owner -> log #${seq}`);
    } catch (error) {
      console.error(`approving #${id} failed:`, error);
    }
  }

  // 2. New requests.
  const count = Number(await chain.readContract({ address: config.namer, abi: namerAbi, functionName: "requestCount" }));
  for (let id = 0; id < count; id++) {
    if (decided.has(id)) continue;
    const [pool, label, requester, status] = await chain.readContract({ address: config.namer, abi: namerAbi, functionName: "requests", args: [BigInt(id)] });
    if (status !== 1) continue; // already decided on chain
    const facts = await factsOf(pool, label);
    const verdict = rules(facts, config.minAgeMin) ?? (await askClaude(facts));
    let tx: string | undefined;
    let error: string | undefined;
    try {
      if (verdict.decision === "approve") tx = await send("approve", [BigInt(id)]);
      if (verdict.decision === "reject") tx = await send("reject", [BigInt(id), verdict.reason.slice(0, 200)]);
    } catch (e) {
      error = e instanceof Error ? e.message.slice(0, 160) : String(e);
    }
    const seq = await log({
      requestId: id,
      label,
      pool,
      requester,
      decision: verdict.decision,
      rule: verdict.rule,
      reason: verdict.reason,
      tokens: facts.tokens.map(t => `${t.symbol} ${t.address}`),
      tx,
      error,
    });
    console.log(`request #${id} "${label}": ${verdict.decision}${verdict.rule ? ` (${verdict.rule})` : ""}${tx ? ` ${tx}` : ""}${error ? ` error ${error}` : ""} -> log #${seq}`);
  }

  // 3. Named pools whose hook turns red (liquidity pulled or drained) lose their name.
  const named = await chain.getContractEvents({ address: config.namer, abi: namerAbi, eventName: "NameApproved", fromBlock: "earliest" }).catch(() => []);
  for (const e of named) {
    const node = e.args.node as Hex;
    const pool = await chain.readContract({ address: config.namer, abi: namerAbi, functionName: "poolOfNode", args: [node] });
    if (BigInt(pool) === 0n) continue; // already revoked
    // The hook's traffic light: a sudden pull or a slow drain of liquidity turns it red.
    const [level, why] = await chain.readContract({ address: config.passport, abi: passportAbi, functionName: "status", args: [pool] });
    if (level < 2) continue;
    const reason = `The pool's own hook says: ${why}. A name under wader.eth shouldn't vouch for that, so it's taken back.`;
    try {
      const tx = await send("revoke", [node, reason]);
      const seq = await log({ label: e.args.label, pool, decision: "revoke", reason, tx });
      console.log(`revoked ${e.args.label}: ${tx} -> log #${seq}`);
    } catch (err) {
      console.error(`revoking ${e.args.label} failed:`, err);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(`name checker for ${config.namer} as ${account.address}, every ${config.pollMin} min`);
  const run = () => pass().catch(error => console.error("pass failed:", error));
  await run();
  if (process.argv.includes("--once")) hedera.close();
  else setInterval(run, config.pollMin * 60_000);
}
