// The owner approves one of the guardian's decisions that waits for approval.
// The approval is a message in the approvals topic, which only the owner's key can write to;
// the guardian picks it up on its next cycle.
//
//   node --env-file=.env scripts/approve.ts <decision number>

import { Client, PrivateKey, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";

const seq = Number(process.argv[2]);
if (!Number.isInteger(seq) || seq <= 0) throw new Error("Usage: node --env-file=.env scripts/approve.ts <decision number>");

const client = Client.forTestnet().setOperator(process.env.OPERATOR_ID!, PrivateKey.fromStringDer(process.env.OPERATOR_KEY!));
try {
  const tx = await new TopicMessageSubmitTransaction()
    .setTopicId(process.env.APPROVALS_TOPIC_ID!)
    .setMessage(JSON.stringify({ approve: seq, at: new Date().toISOString() }))
    .execute(client);
  const receipt = await tx.getReceipt(client);
  console.log(`approved decision #${seq} (approvals message #${receipt.topicSequenceNumber})`);
} finally {
  client.close();
}
