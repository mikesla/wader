// Prints the agent's ledger as read back from the mirror node.

import { formatHbar } from "../src/config.ts";
import { readLedger, totals } from "../src/ledger.ts";

const topicId = process.env.LEDGER_TOPIC_ID;
if (!topicId) throw new Error("LEDGER_TOPIC_ID is required");

const entries = await readLedger(topicId);
for (const e of entries) {
  const sign = e.kind === "income" ? "+" : "-";
  console.log(`#${e.seq} ${e.at} ${sign}${formatHbar(BigInt(e.tinybar))} ${e.what} ${e.party} ${e.tx}`);
}
const t = totals(entries);
console.log(`topic ${topicId}: ${entries.length} entries`);
console.log(`income ${formatHbar(t.income)}, expense ${formatHbar(t.expense)}, net ${formatHbar(t.net)}`);
