// The owner says yes to a name request the agent passed on ("ask-owner"). The yes is a message
// in the approvals topic, which only the owner's key can write to; the name checker picks it up
// on its next pass and gives the name out.
//
//   node --env-file=.env scripts/approve-name.ts <request number>

import { Client, PrivateKey, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";

const id = Number(process.argv[2]);
if (!Number.isInteger(id) || id < 0) throw new Error("Usage: node --env-file=.env scripts/approve-name.ts <request number>");

const client = Client.forTestnet().setOperator(process.env.OPERATOR_ID!, PrivateKey.fromStringDer(process.env.OPERATOR_KEY!));
try {
  const tx = await new TopicMessageSubmitTransaction()
    .setTopicId(process.env.APPROVALS_TOPIC_ID!)
    .setMessage(JSON.stringify({ approveName: id, at: new Date().toISOString() }))
    .execute(client);
  const receipt = await tx.getReceipt(client);
  console.log(`said yes to name request #${id} (approvals message #${receipt.topicSequenceNumber})`);
} finally {
  client.close();
}
