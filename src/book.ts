// The agent's books as shown to the public: the ledger from HCS next to what
// the chain itself says about the account, so the two can be compared.
//
// The books are split in two. Outside customers are the business. The owner's
// own test purchases are shown apart with what it cost to serve them, so they
// neither inflate revenue nor hide inside the costs.

import { readLedger, totals, type StoredEntry } from "./ledger.ts";
import { accountBalance, feesPaidBy } from "./mirror.ts";

// outside: real customers. owner: the owner's own test purchases.
// check: a test of this service that the agent paid for, including the purchases
// the tester made from the agent as part of it; that money is the agent's own coming back.
export type Side = "outside" | "owner" | "check";

export type Statement = {
  revenue: string;
  data: string;
  claude: string;
  // Paid checks of the agent's own service (outside side only).
  tests: string;
  // Estimated: network fees split by each side's share of ledger entries.
  fees: string;
  net: string;
  sales: number;
};

export type BookEntry = StoredEntry & {
  // own: the other side of this entry is one of the owner's accounts.
  own: boolean;
  // Which side of the business the entry belongs to.
  side: Side;
  // For a cost: the sequence number of the sale it was spent on, if any.
  forSale?: number;
};

export type Book = {
  agent: string;
  topic: string;
  outside: Statement;
  owner: Statement;
  // Paid tests of the service: tests is what was paid, revenue what came back.
  checks: Statement;
  // From the account itself.
  balance: string;
  networkFees: string;
  // What is left after the ledger and the fees are taken out of the balance:
  // money the owner put in to start the agent.
  funding: string;
  entries: BookEntry[];
  readAt: string;
};

// A cost belongs to the sale it was spent on: the closest sale within this window.
const MATCH_WINDOW_SEC = 180;
// A purchase by a tester the agent paid counts as part of that test within this window.
const CHECK_WINDOW_SEC = 600;

const seconds = (e: StoredEntry) => Number(e.consensusAt);

export function attribute(entries: StoredEntry[], ownAccounts: Set<string>): BookEntry[] {
  const sales = entries.filter(e => e.kind === "income" && e.what === "report");
  const checks = entries.filter(e => e.kind === "expense" && e.what === "retry-test");
  const saleSide = (sale: StoredEntry): Side => {
    if (ownAccounts.has(sale.party)) return "owner";
    const commissioned = checks.some(c => c.party === sale.party && Math.abs(seconds(c) - seconds(sale)) <= CHECK_WINDOW_SEC);
    return commissioned ? "check" : "outside";
  };
  return entries.map(e => {
    const own = ownAccounts.has(e.party);
    if (e.kind === "income") return { ...e, own, side: saleSide(e) };
    if (e.what === "pool-facts" || e.what === "inference") {
      let best: StoredEntry | null = null;
      for (const sale of sales) {
        const gap = Math.abs(seconds(sale) - seconds(e));
        if (gap <= MATCH_WINDOW_SEC && (!best || gap < Math.abs(seconds(best) - seconds(e)))) best = sale;
      }
      // A cost with no sale next to it (a failed or abandoned report) is a business cost.
      const side: Side = best ? saleSide(best) : "outside";
      return best ? { ...e, own, side, forSale: best.seq } : { ...e, own, side };
    }
    return { ...e, own, side: e.what === "retry-test" ? "check" : "outside" };
  });
}

export function statement(entries: BookEntry[], side: Side, fees: bigint): Statement {
  let revenue = 0n, data = 0n, claude = 0n, tests = 0n, sales = 0;
  for (const e of entries) {
    if (e.side !== side) continue;
    const amount = BigInt(e.tinybar);
    if (e.kind === "income") {
      revenue += amount;
      sales += 1;
    } else if (e.what === "pool-facts") data += amount;
    else if (e.what === "inference") claude += amount;
    else tests += amount;
  }
  return {
    revenue: revenue.toString(),
    data: data.toString(),
    claude: claude.toString(),
    tests: tests.toString(),
    fees: fees.toString(),
    net: (revenue - data - claude - tests - fees).toString(),
    sales,
  };
}

const CACHE_MS = 15_000;
let cached: { at: number; book: Book } | null = null;

export async function loadBook(agent: string, topic: string, ownAccounts: string[]): Promise<Book> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.book;
  const [ledger, balance, fees] = await Promise.all([readLedger(topic), accountBalance(agent), feesPaidBy(agent)]);
  const { income, expense } = totals(ledger);
  const entries = attribute(ledger, new Set(ownAccounts));

  // Every ledger entry costs the agent about the same in network fees (an HCS
  // message, and for Claude also a transfer), so fees follow the entry count.
  const feeShare = (side: Side) =>
    entries.length ? (fees * BigInt(entries.filter(e => e.side === side).length)) / BigInt(entries.length) : 0n;
  const ownerFees = feeShare("owner");
  const checkFees = feeShare("check");

  const book: Book = {
    agent,
    topic,
    outside: statement(entries, "outside", fees - ownerFees - checkFees),
    owner: statement(entries, "owner", ownerFees),
    checks: statement(entries, "check", checkFees),
    balance: balance.toString(),
    networkFees: fees.toString(),
    funding: (balance - income + expense + fees).toString(),
    entries: entries.slice().reverse(),
    readAt: new Date().toISOString(),
  };
  cached = { at: Date.now(), book };
  return book;
}
