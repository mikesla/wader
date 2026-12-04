// One-off: registers the agent in the ERC-8004 Identity Registry on Hedera testnet, from the
// agent's own account. The entry points to the agent's registration file on its site.
//
//   node --env-file=.env scripts/register-identity.ts

import { appendFileSync } from "node:fs";
import { Client, PrivateKey } from "@hiero-ledger/sdk";
import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import { execute } from "../src/saucer.ts";

const REGISTRY = "0.0.7919997"; // 0x8004A818BFB912233c491871b3d84c89A494BD9e on Hedera testnet
const AGENT_URI = "https://134.209.89.233.sslip.io/.well-known/agent-registration.json";
const abi = parseAbi(["function register(string agentURI) returns (uint256 agentId)"]);

if (process.env.ERC8004_AGENT_ID) throw new Error(`already registered as agent ${process.env.ERC8004_AGENT_ID}`);
const client = Client.forTestnet().setOperator(process.env.AGENT_ID!, PrivateKey.fromStringDer(process.env.AGENT_KEY!));
try {
  const done = await execute(client, REGISTRY, encodeFunctionData({ abi, functionName: "register", args: [AGENT_URI] }), 300_000);
  const agentId = decodeFunctionResult({ abi, functionName: "register", data: done.result });
  appendFileSync(".env", `\n# ERC-8004 identity on Hedera testnet (scripts/register-identity.ts)\nERC8004_AGENT_ID=${agentId}\n`);
  console.log(`registered as agent ${agentId} in ${done.tx}`);
} finally {
  client.close();
}
