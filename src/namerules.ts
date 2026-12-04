// Hard rules for giving out a name under pools.wader.eth. They run before Claude is asked and
// settle every clear case; Claude only sees what passes them, and only its "approve" lets a
// name through.

export type Token = { address: string; symbol: string; name: string };
export type Facts = {
  label: string;
  automatic: string;
  tokens: Token[];
  ageMin: number;
  totalTrades: number;
  liquidity: string;
};
export type Verdict = { decision: "approve" | "reject" | "ask-owner"; reason: string; rule?: string };

// Symbols scammers copy. A token using one of these needs the owner's yes, whatever else
// looks fine, unless its address is a known real one (none are listed for Sepolia yet).
export const PROTECTED = ["usdc", "usdt", "dai", "weth", "eth", "wbtc", "btc", "hbar", "whbar", "link", "uni", "ens", "steth", "pyusd"];
export const KNOWN_REAL: Record<string, string[]> = {};

export function rules(f: Facts, minAgeMin: number): Verdict | null {
  if (f.liquidity === "0") return { decision: "reject", rule: "no-liquidity", reason: "The pool has no liquidity, so there is nothing to vouch for yet." };
  if (f.totalTrades < 1) return { decision: "reject", rule: "no-trades", reason: "Nobody has traded in this pool yet. Ask again once it has some activity." };
  if (f.ageMin < minAgeMin) {
    return { decision: "reject", rule: "too-new", reason: `The pool is ${f.ageMin} minutes old. Names go to pools at least ${minAgeMin} minutes old.` };
  }
  for (const t of f.tokens) {
    const s = t.symbol.toLowerCase().replace(/[^a-z0-9]/g, "");
    const real = (KNOWN_REAL[s] ?? []).map(a => a.toLowerCase());
    if (PROTECTED.includes(s) && !real.includes(t.address.toLowerCase())) {
      return {
        decision: "ask-owner",
        rule: "protected-symbol",
        reason: `${t.symbol} is a symbol scammers like to copy, and ${t.address} is not a known real ${t.symbol}. The owner has to look at this one.`,
      };
    }
  }
  return null;
}
