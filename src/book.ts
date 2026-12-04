// The agent's books as shown to the public: the ledger from HCS next to what
// the chain itself says about the account, so the two can be compared.

import { readLedger, totals, type StoredEntry } from "./ledger.ts";
import { accountBalance, feesPaidBy } from "./mirror.ts";

export type Book = {
  agent: string;
  topic: string;
  // From the ledger topic. Income is split by who paid: anyone else, or the
  // owner's own accounts (test purchases, which are not revenue).
  incomeExternal: string;
  incomeOwn: string;
  expense: string;
  // From the account itself.
  balance: string;
  networkFees: string;
  // What is left after the ledger and the fees are taken out of the balance:
  // money the owner put in to start the agent.
  funding: string;
  // own: the other side of this entry is one of the owner's accounts.
  entries: (StoredEntry & { own: boolean })[];
  readAt: string;
};

const CACHE_MS = 15_000;
let cached: { at: number; book: Book } | null = null;

export async function loadBook(agent: string, topic: string, ownAccounts: string[]): Promise<Book> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.book;
  const [entries, balance, fees] = await Promise.all([readLedger(topic), accountBalance(agent), feesPaidBy(agent)]);
  const { income, expense } = totals(entries);
  const own = new Set(ownAccounts);
  let incomeOwn = 0n;
  for (const e of entries) {
    if (e.kind === "income" && own.has(e.party)) incomeOwn += BigInt(e.tinybar);
  }
  const book: Book = {
    agent,
    topic,
    incomeExternal: (income - incomeOwn).toString(),
    incomeOwn: incomeOwn.toString(),
    expense: expense.toString(),
    balance: balance.toString(),
    networkFees: fees.toString(),
    funding: (balance - income + expense + fees).toString(),
    entries: entries
      .slice()
      .reverse()
      .map(e => ({ ...e, own: own.has(e.party) })),
    readAt: new Date().toISOString(),
  };
  cached = { at: Date.now(), book };
  return book;
}
