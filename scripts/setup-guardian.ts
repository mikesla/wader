// One-off: prepares the agent to guard the project pool.
// - an HCS topic for the guardian's decisions (only the agent can write)
// - an HCS topic for the owner's approvals (only the owner can write)
// - token associations and SaucerSwap allowances for the agent
// - optionally, the project treasury handed to the agent by the owner:
//
//   node --env-file=.env scripts/setup-guardian.ts [--wade 8000] [--hbar 40]

import { appendFileSync } from "node:fs";
import { Client, Hbar, PrivateKey, TopicCreateTransaction, TransferTransaction } from "@hiero-ledger/sdk";
import { SAUCER, approve, associate, transferToken } from "../src/saucer.ts";

const env = process.env;
const agentKey = PrivateKey.fromStringDer(env.AGENT_KEY!);
const ownerKey = PrivateKey.fromStringDer(env.OPERATOR_KEY!);
const agent = Client.forTestnet().setOperator(env.AGENT_ID!, agentKey);
const owner = Client.forTestnet().setOperator(env.OPERATOR_ID!, ownerKey);
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : 0;
};
const save = (name: string, value: string) => {
  appendFileSync(".env", `${name}=${value}\n`);
  env[name] = value;
  console.log(`${name}=${value}`);
};
const SUPPLY = 100_000_000n * 10n ** 8n;

try {
  if (!env.DECISIONS_TOPIC_ID) {
    appendFileSync(".env", "\n# Liquidity guardian (scripts/setup-guardian.ts)\n");
    const tx = await new TopicCreateTransaction().setTopicMemo("wader guardian decisions").setSubmitKey(agentKey.publicKey).execute(agent);
    save("DECISIONS_TOPIC_ID", (await tx.getReceipt(agent)).topicId!.toString());
  }
  if (!env.APPROVALS_TOPIC_ID) {
    const tx = await new TopicCreateTransaction().setTopicMemo("wader guardian approvals by the owner").setSubmitKey(ownerKey.publicKey).execute(owner);
    save("APPROVALS_TOPIC_ID", (await tx.getReceipt(owner)).topicId!.toString());
  }

  const added = await associate(agent, env.AGENT_ID!, [env.WADE_TOKEN_ID!, SAUCER.whbarToken, SAUCER.positionNft]);
  if (added.length) console.log("agent associated with", added.join(", "));
  for (const token of [env.WADE_TOKEN_ID!, SAUCER.whbarToken]) {
    await approve(agent, env.AGENT_ID!, token, SAUCER.positionManager, SUPPLY);
  }
  console.log("agent allowances set for the position manager");

  const wade = arg("wade");
  if (wade > 0) {
    const tx = await transferToken(owner, env.WADE_TOKEN_ID!, env.OPERATOR_ID!, env.AGENT_ID!, BigInt(Math.round(wade * 1e8)));
    console.log(`owner sent ${wade} WADE to the agent: ${tx}`);
  }
  const hbar = arg("hbar");
  if (hbar > 0) {
    const tx = await new TransferTransaction()
      .addHbarTransfer(env.OPERATOR_ID!, new Hbar(-hbar))
      .addHbarTransfer(env.AGENT_ID!, new Hbar(hbar))
      .setTransactionMemo("project treasury for the liquidity guardian")
      .execute(owner);
    await tx.getReceipt(owner);
    console.log(`owner sent ${hbar} HBAR to the agent: ${tx.transactionId}`);
  }
} finally {
  agent.close();
  owner.close();
}
