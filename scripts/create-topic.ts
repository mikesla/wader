// One-off: creates the HCS topic for the agent's ledger and prints its id.
// Put the id into .env as LEDGER_TOPIC_ID.

import { agentClient, createLedgerTopic } from "../src/ledger.ts";

const agentId = process.env.AGENT_ID;
const agentKey = process.env.AGENT_KEY;
if (!agentId || !agentKey) throw new Error("AGENT_ID and AGENT_KEY are required");
if (process.env.LEDGER_TOPIC_ID) throw new Error(`LEDGER_TOPIC_ID is already set: ${process.env.LEDGER_TOPIC_ID}`);

const client = agentClient(agentId, agentKey);
try {
  console.log(await createLedgerTopic(client, agentKey));
} finally {
  client.close();
}
