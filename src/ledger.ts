// The agent's income and expense book, kept as messages in an HCS topic.
// Anyone can read it back from a mirror node; only the agent's key can write.

import { Client, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";

export const MIRROR_URL = "https://testnet.mirrornode.hedera.com";

export type Entry = {
  v: 1;
  kind: "income" | "expense";
  // What the money was for, e.g. "report".
  what: string;
  // Amount in tinybars, as a decimal string.
  tinybar: string;
  // The other side: who paid the agent, or whom the agent paid.
  party: string;
  // Hedera transaction id of the payment itself.
  tx: string;
  at: string;
  // Optional detail, e.g. how an amount was worked out.
  note?: string;
};

export type StoredEntry = Entry & { seq: number; consensusAt: string };

export function agentClient(agentId: string, agentKey: string): Client {
  return Client.forTestnet().setOperator(agentId, PrivateKey.fromStringDer(agentKey));
}

export async function createLedgerTopic(client: Client, agentKey: string): Promise<string> {
  const key = PrivateKey.fromStringDer(agentKey).publicKey;
  const tx = await new TopicCreateTransaction()
    .setTopicMemo("wader-agent ledger")
    .setSubmitKey(key)
    .execute(client);
  const receipt = await tx.getReceipt(client);
  if (!receipt.topicId) throw new Error("Topic creation returned no topic id");
  return receipt.topicId.toString();
}

export function encodeEntry(entry: Entry): string {
  const text = JSON.stringify(entry);
  if (Buffer.byteLength(text, "utf8") > 1024) throw new Error("Ledger entry exceeds one HCS message");
  return text;
}

export function decodeEntry(text: string): Entry {
  const data = JSON.parse(text) as Partial<Entry>;
  if (data.v !== 1) throw new Error(`Unknown ledger entry version: ${String(data.v)}`);
  if (data.kind !== "income" && data.kind !== "expense") throw new Error("Bad ledger entry kind");
  for (const field of ["what", "tinybar", "party", "tx", "at"] as const) {
    if (typeof data[field] !== "string") throw new Error(`Ledger entry lacks ${field}`);
  }
  if (data.note !== undefined && typeof data.note !== "string") throw new Error("Ledger note is not text");
  if (!/^\d+$/.test(data.tinybar!)) throw new Error("Ledger amount is not a whole number of tinybars");
  return data as Entry;
}

export async function recordEntry(client: Client, topicId: string, entry: Entry): Promise<number> {
  const tx = await new TopicMessageSubmitTransaction()
    .setTopicId(topicId)
    .setMessage(encodeEntry(entry))
    .execute(client);
  const receipt = await tx.getReceipt(client);
  return Number(receipt.topicSequenceNumber);
}

// Reads the whole book from the mirror node, oldest first. Messages that are
// not valid entries are skipped: the topic is public to read, not to trust blindly.
export async function readLedger(topicId: string): Promise<StoredEntry[]> {
  const entries: StoredEntry[] = [];
  let path: string | null = `/api/v1/topics/${topicId}/messages?limit=100&order=asc`;
  while (path) {
    const response = await fetch(MIRROR_URL + path);
    if (!response.ok) throw new Error(`Mirror node answered ${response.status}`);
    const page = (await response.json()) as {
      messages: { sequence_number: number; consensus_timestamp: string; message: string }[];
      links?: { next?: string | null };
    };
    for (const m of page.messages) {
      try {
        const entry = decodeEntry(Buffer.from(m.message, "base64").toString("utf8"));
        entries.push({ ...entry, seq: m.sequence_number, consensusAt: m.consensus_timestamp });
      } catch {
        // Not one of ours.
      }
    }
    path = page.links?.next ?? null;
  }
  return entries;
}

export function totals(entries: Entry[]): { income: bigint; expense: bigint; net: bigint } {
  let income = 0n;
  let expense = 0n;
  for (const e of entries) {
    if (e.kind === "income") income += BigInt(e.tinybar);
    else expense += BigInt(e.tinybar);
  }
  return { income, expense, net: income - expense };
}
