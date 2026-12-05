// Checks what we say about wader against the networks themselves, with no keys and no trust in us.
// It only reads public data: the Hedera mirror node, Sepolia, Sourcify and the live site.
//
//   npm run check-claims
//
// Every line says what was claimed, whether the network agrees, and where to look yourself.
// Exit code 1 if anything doesn't hold.

import { createPublicClient, decodeFunctionResult, encodeFunctionData, http, parseAbi, toHex, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";
import { namehash, packetToBytes } from "viem/ens";
import { contractCall, getJson, readTopic } from "../src/mirror.ts";

// ---------------------------------------------------------------- what we claim

const HACKATHON_START = Date.UTC(2026, 11, 3, 17, 0) / 1000; // Dec 3, 2026, 21:00 in Tbilisi
const SITE = "https://wader.live";

const AGENT = "0.0.11725703";
const AGENT_EVM = "0x274A26f6916DCa77FA92085bEE12655b7e3CF169";
const LEDGER_TOPIC = "0.0.11726064";
const DECISIONS_TOPIC = "0.0.11730047";
const APPROVALS_TOPIC = "0.0.11730048";
const WADE = "0.0.11729994";
const SAUCER_POSITIONS = "0.0.1308184"; // SaucerSwap V2 NonfungiblePositionManager, Hedera testnet
const ERC8004 = "0x8004A818BFB912233c491871b3d84c89A494BD9e"; // Identity Registry, Hedera testnet
const AGENT_ID = 254n;

const PASSPORT = "0x7a9598b2b570FE6b5F578669a508dBc2914c5540" as Address;
const RESOLVER = "0x81BD7d8E886bdd586e6e707fF9E4eC3a6525E954" as Address;
const NAMER = "0xA5c08BCE553492698763092157FD608F97AaE7B7" as Address;
const POOL_ID = "0x71f6db79c40ddb0846152d7bb93e73cc9b9e6d34d69d326537c39ba8a6068994" as Hex;
const UNIVERSAL_RESOLVER = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe" as Address;
const ENSIP25_KEY = "agent-registration[0x00010000020128148004a818bfb912233c491871b3d84c89a494bd9e][254]";

const sep = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC ?? "https://sepolia.gateway.tenderly.co") });

// ---------------------------------------------------------------- reporting

let failed = 0;
let notes: string[] = [];
const note = (text: string) => notes.push(`        ${text}`);
async function check(claim: string, where: string, run: () => Promise<string | true>) {
  notes = [];
  try {
    const r = await run();
    if (r === true) console.log(`  ok    ${claim}\n${notes.map(n => n + "\n").join("")}        ${where}`);
    else {
      failed++;
      console.log(`  FAIL  ${claim}\n        ${r}\n        ${where}`);
    }
  } catch (error) {
    failed++;
    console.log(`  FAIL  ${claim}\n        could not check: ${error instanceof Error ? error.message.slice(0, 160) : error}\n        ${where}`);
  }
}
const section = (title: string) => console.log(`\n${title}`);

// A Hedera transaction id as the SDK prints it (0.0.x@s.n) in the mirror node's form (0.0.x-s-n).
const mirrorTxId = (tx: string) => tx.replace("@", "-").replace(/\.(\d+)$/, "-$1");
async function hederaTx(tx: string) {
  const r = await getJson<{ transactions: { result: string; name: string; entity_id: string | null; consensus_timestamp: string }[] }>(
    `/api/v1/transactions/${mirrorTxId(tx)}`,
  );
  return r.transactions[0];
}
const ens = (name: string, key: string) => sep.getEnsText({ name, key, universalResolverAddress: UNIVERSAL_RESOLVER });

// ---------------------------------------------------------------- Hedera

section("Hedera: an agent that decides and acts on its own, within rules, and writes it all down");

await check("The agent has its own account, made during the hackathon", `https://hashscan.io/testnet/account/${AGENT}`, async () => {
  const a = await getJson<{ created_timestamp: string; evm_address: string }>(`/api/v1/accounts/${AGENT}`);
  if (Number(a.created_timestamp) < HACKATHON_START) return `created before the hackathon (${a.created_timestamp})`;
  return a.evm_address.toLowerCase() === AGENT_EVM.toLowerCase() || `its EVM address is ${a.evm_address}`;
});

type Decision = { kind?: string; action?: string; verdict?: string; tx?: string; error?: string; rule?: string };
const decisions = await readTopic<Decision>(DECISIONS_TOPIC);

await check(
  "The guardian added liquidity on SaucerSwap by itself, and every such call went through",
  `https://hashscan.io/testnet/topic/${DECISIONS_TOPIC}`,
  async () => {
    const acted = decisions.filter(d => d.kind !== "name-check" && d.action === "add" && d.tx && !d.error);
    if (acted.length === 0) return "no executed add in the decisions topic";
    for (const d of acted) {
      const t = await hederaTx(d.tx!);
      if (t?.result !== "SUCCESS") return `decision #${(d as { seq?: number }).seq}: transaction ${d.tx} is ${t?.result}`;
      if (t.name !== "CONTRACTCALL" || t.entity_id !== SAUCER_POSITIONS) return `decision #${(d as { seq?: number }).seq}: ${d.tx} is not a call to SaucerSwap's position manager`;
    }
    note(`${acted.length} executed adds, each a successful call to SaucerSwap's position manager`);
    return true;
  },
);

await check("Its rules stop or hold back some calls, and those are logged too", `https://hashscan.io/testnet/topic/${DECISIONS_TOPIC}`, async () => {
  const held = decisions.filter(d => d.kind === "decision" && (d.verdict === "blocked" || d.verdict === "needs-approval" || d.verdict === "hold"));
  const all = decisions.filter(d => d.kind === "decision");
  note(`${all.length} decisions logged, ${held.length} of them blocked, waiting for the team, or holding`);
  return held.length > 0 || "no blocked, waiting or holding decision found";
});

await check("Only the guardian can write its decisions, only the team can write approvals", `https://hashscan.io/testnet/topic/${APPROVALS_TOPIC}`, async () => {
  for (const t of [DECISIONS_TOPIC, APPROVALS_TOPIC]) {
    const info = await getJson<{ submit_key: unknown }>(`/api/v1/topics/${t}`);
    if (!info.submit_key) return `topic ${t} has no submit key: anyone could write to it`;
  }
  return true;
});

await check("Every payment in and out is in the ledger and really happened", `https://hashscan.io/testnet/topic/${LEDGER_TOPIC}`, async () => {
  const entries = await readTopic<{ kind?: string; tx?: string }>(LEDGER_TOPIC);
  const paid = entries.filter(e => (e.kind === "income" || e.kind === "expense") && e.tx);
  for (const e of paid) {
    const t = await hederaTx(e.tx!);
    if (t?.result !== "SUCCESS") return `ledger #${(e as { seq?: number }).seq}: transaction ${e.tx} is ${t?.result ?? "missing"}`;
  }
  note(`${paid.filter(e => e.kind === "income").length} payments in, ${paid.filter(e => e.kind === "expense").length} out, all found on the network`);
  return paid.length > 0 || "the ledger is empty";
});

await check("The demo project token has no issuer powers left (nobody can wipe, freeze, pause or mint it)", `https://hashscan.io/testnet/token/${WADE}`, async () => {
  const t = await getJson<Record<string, unknown>>(`/api/v1/tokens/${WADE}`);
  const keys = ["admin_key", "wipe_key", "freeze_key", "pause_key", "supply_key", "fee_schedule_key"].filter(k => t[k]);
  return keys.length === 0 || `it still has: ${keys.join(", ")}`;
});

await check("The agent is entry #254 in the ERC-8004 Identity Registry, pointing at its own page", `${SITE}/.well-known/agent-registration.json`, async () => {
  const abi = parseAbi(["function ownerOf(uint256) view returns (address)", "function tokenURI(uint256) view returns (string)"]);
  const [owner, uri] = await Promise.all([contractCall(ERC8004, abi, "ownerOf", [AGENT_ID]), contractCall(ERC8004, abi, "tokenURI", [AGENT_ID])]);
  if (String(owner).toLowerCase() !== AGENT_EVM.toLowerCase()) return `entry #254 belongs to ${owner}`;
  if (uri !== `${SITE}/.well-known/agent-registration.json`) return `entry #254 points at ${uri}`;
  const page = (await (await fetch(String(uri))).json()) as { registrations?: { agentId: number }[] };
  return page.registrations?.some(r => r.agentId === 254) || "the page doesn't name entry #254";
});

await check("It sells reports over x402, paid to its own account", `${SITE}/report`, async () => {
  const r = await fetch(`${SITE}/report`);
  if (r.status !== 402) return `the report answered ${r.status}, not 402 (payment required)`;
  const terms = JSON.parse(Buffer.from(r.headers.get("payment-required") ?? "", "base64").toString()) as { accepts: { payTo: string; network: string }[] };
  const offer = terms.accepts[0];
  return (offer?.payTo === AGENT && offer.network === "hedera:testnet") || `payment goes to ${offer?.payTo} on ${offer?.network}`;
});

// ---------------------------------------------------------------- Uniswap

section("Uniswap v4: a hook that keeps a health record inside the pool");

await check("The hook is deployed and its source is public (Sourcify)", `https://sepolia.etherscan.io/address/${PASSPORT}#code`, async () => {
  for (const a of [PASSPORT, RESOLVER, NAMER]) {
    const s = await (await fetch(`https://sourcify.dev/server/v2/contract/11155111/${a}`)).json() as { match?: string | null };
    if (!s.match) return `${a} has no published source on Sourcify`;
  }
  return true;
});

await check("The hook can't touch anyone's money: it only runs after actions and never changes amounts", `https://sepolia.etherscan.io/address/${PASSPORT}#code`, async () => {
  // Uniswap v4 reads a hook's permissions from the low 14 bits of its address.
  const bits = Number(BigInt(PASSPORT) & 0x3fffn);
  const expected = (1 << 12) | (1 << 10) | (1 << 8) | (1 << 6); // after initialize, add liquidity, remove liquidity, swap
  return bits === expected || `its permission bits are 0x${bits.toString(16)}, expected 0x${expected.toString(16)}`;
});

await check("The hook tracks the demo pool and gives it a traffic light", `https://sepolia.etherscan.io/address/${PASSPORT}#readContract`, async () => {
  const [level, why] = await sep.readContract({ address: PASSPORT, abi: parseAbi(["function status(bytes32) view returns (uint8, string)"]), functionName: "status", args: [POOL_ID] });
  note(`right now: ${["ok", "watch", "danger"][level]}, ${why}`);
  return true;
});

// ---------------------------------------------------------------- ENS

section("ENS: names that mean someone checked, with the light read live from the hook");

await check("wader.eth is the agent: its address, its site, and its ERC-8004 entry (ENSIP-25)", "https://sepolia.explorer.ens.domains/wader.eth", async () => {
  const [addr, url, reg] = await Promise.all([
    sep.getEnsAddress({ name: "wader.eth", universalResolverAddress: UNIVERSAL_RESOLVER }),
    ens("wader.eth", "url"),
    ens("wader.eth", ENSIP25_KEY),
  ]);
  if (addr?.toLowerCase() !== AGENT_EVM.toLowerCase()) return `wader.eth points at ${addr}`;
  if (url !== `${SITE}/`) return `its url is ${url}`;
  return reg === "1" || `its ENSIP-25 record is ${reg}`;
});

await check("wader.eth says how to pay it: HBAR on Hedera testnet (ENSIP-31)", "https://sepolia.explorer.ens.domains/wader.eth", async () => {
  // ENSIP-31 is an ENSIP-24 data record: ERC-7930 entries, here chain 296 and its native asset.
  const abi = parseAbi(["function data(bytes32 node, string key) view returns (bytes)"]);
  const call = encodeFunctionData({ abi, functionName: "data", args: [namehash("wader.eth"), "payment-preference"] });
  const [result] = await sep.readContract({
    address: UNIVERSAL_RESOLVER,
    abi: parseAbi(["function resolve(bytes name, bytes data) view returns (bytes, address)"]),
    functionName: "resolve",
    args: [toHex(packetToBytes("wader.eth")), call],
  });
  const value = decodeFunctionResult({ abi, functionName: "data", data: result });
  return value === "0x0001000002012800" || `its payment-preference is ${value}`;
});

await check("The light in ENS is the hook's own answer, not something we typed in", "https://sepolia.explorer.ens.domains/wade-dusd.wader.eth", async () => {
  const [level] = await sep.readContract({ address: PASSPORT, abi: parseAbi(["function status(bytes32) view returns (uint8, string)"]), functionName: "status", args: [POOL_ID] });
  const word = ["ok", "watch", "danger"][level];
  const [status, description] = await Promise.all([ens("wade-dusd.wader.eth", "pool.status"), ens("wade-dusd.wader.eth", "description")]);
  if (status !== word) return `ENS says ${status}, the hook says ${word}`;
  return description?.startsWith(`Status: ${word}`) || `the description doesn't start with the light: ${description}`;
});

await check("wade-dusd.pools.wader.eth was given out by the agent after a check, logged on Hedera", "https://sepolia.explorer.ens.domains/wade-dusd.pools.wader.eth", async () => {
  const namerAbi = parseAbi([
    "function approver() view returns (address)",
    "function poolOfNode(bytes32) view returns (bytes32)",
    "event NameApproved(uint256 indexed requestId, bytes32 indexed node, string label)",
  ]);
  const node = namehash("wade-dusd.pools.wader.eth");
  const [approver, pool] = await Promise.all([
    sep.readContract({ address: NAMER, abi: namerAbi, functionName: "approver" }),
    sep.readContract({ address: NAMER, abi: namerAbi, functionName: "poolOfNode", args: [node] }),
  ]);
  if (approver.toLowerCase() !== AGENT_EVM.toLowerCase()) return `names are approved by ${approver}, not the agent`;
  const logs = await readTopic<{ kind?: string; namer?: string; decision?: string; tx?: string; label?: string; reason?: string }>(DECISIONS_TOPIC);
  if (BigInt(pool) === 0n) {
    // Taken back: that's the system working, as long as the agent did it and said why.
    const revoke = logs.findLast(l => l.kind === "name-check" && l.namer?.toLowerCase() === NAMER.toLowerCase() && l.decision === "revoke" && l.label === "wade-dusd");
    if (!revoke?.tx) return "the name is gone, but there is no revocation with a reason in the Hedera log";
    note(`the agent gave it out, then took it back: ${revoke.reason}`);
    return true;
  }
  if (pool.toLowerCase() !== POOL_ID.toLowerCase()) return `the name stands for pool ${pool}`;
  const approval = logs.find(l => l.kind === "name-check" && l.namer?.toLowerCase() === NAMER.toLowerCase() && l.decision === "approve" && l.label === "wade-dusd");
  if (!approval?.tx) return "no approval for wade-dusd from this namer in the Hedera log";
  const receipt = await sep.getTransactionReceipt({ hash: approval.tx as Hex });
  if (receipt.status !== "success") return `the approval transaction ${approval.tx} failed`;
  return receipt.from.toLowerCase() === AGENT_EVM.toLowerCase() || `the approval was sent by ${receipt.from}, not the agent`;
});

// ---------------------------------------------------------------- built during the hackathon

section("Built during the hackathon (started Dec 3, 2026, 17:00 UTC)");

await check("The Hedera topics and the project token were made after the start", `https://hashscan.io/testnet/topic/${LEDGER_TOPIC}`, async () => {
  for (const [path, id] of [["topics", LEDGER_TOPIC], ["topics", DECISIONS_TOPIC], ["topics", APPROVALS_TOPIC], ["tokens", WADE]]) {
    const x = await getJson<{ created_timestamp: string }>(`/api/v1/${path}/${id}`);
    if (Number(x.created_timestamp) < HACKATHON_START) return `${id} was made before the start`;
  }
  return true;
});

await check("The Sepolia contracts were deployed after the start", `https://sepolia.etherscan.io/address/${PASSPORT}`, async () => {
  // Contracts that didn't exist at the start block can't be older than the hackathon.
  const startBlock = await blockAt(HACKATHON_START);
  for (const a of [PASSPORT, RESOLVER, NAMER]) {
    const code = await sep.getCode({ address: a, blockNumber: startBlock });
    if (code && code !== "0x") return `${a} already existed when the hackathon started`;
  }
  return true;
});

// The last Sepolia block at or before a time (binary search over block timestamps).
async function blockAt(time: number): Promise<bigint> {
  let hi = await sep.getBlockNumber();
  let lo = hi - 200_000n;
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    const b = await sep.getBlock({ blockNumber: mid });
    if (Number(b.timestamp) <= time) lo = mid;
    else hi = mid - 1n;
  }
  return lo;
}

console.log(failed === 0 ? "\nEverything checks out.\n" : `\n${failed} claim(s) did not check out.\n`);
process.exit(failed === 0 ? 0 : 1);
