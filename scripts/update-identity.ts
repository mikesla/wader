// Points the agent's ERC-8004 entry (Hedera testnet) at a new registration file URL, from the
// agent's own account.
//
//   node --env-file=.env scripts/update-identity.ts https://wader.live/.well-known/agent-registration.json

import { Client, PrivateKey } from "@hiero-ledger/sdk";
import { encodeFunctionData, parseAbi } from "viem";
import { execute } from "../src/saucer.ts";

const REGISTRY = "0.0.7919997"; // 0x8004A818BFB912233c491871b3d84c89A494BD9e on Hedera testnet
const uri = process.argv[2];
const agentId = BigInt(process.env.ERC8004_AGENT_ID ?? "");
if (!uri?.startsWith("https://")) throw new Error("Usage: node --env-file=.env scripts/update-identity.ts <https url>");
const abi = parseAbi(["function setAgentURI(uint256 agentId, string newURI)"]);

const client = Client.forTestnet().setOperator(process.env.AGENT_ID!, PrivateKey.fromStringDer(process.env.AGENT_KEY!));
try {
  const done = await execute(client, REGISTRY, encodeFunctionData({ abi, functionName: "setAgentURI", args: [agentId, uri] }), 200_000);
  console.log(`agent ${agentId} now points to ${uri} (${done.tx})`);
} finally {
  client.close();
}
