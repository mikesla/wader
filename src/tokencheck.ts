// Scam check for Hedera tokens (HTS). Everything here is public on the mirror node: which
// powers the issuer kept over the token, whether transfers carry hidden fees, how old it is,
// and whether its symbol copies a well-known token. Used by the guardian before it puts the
// project's money into a pool, and by the pool reports.

import { getJson } from "./mirror.ts";

export type Flag = { level: "danger" | "warning"; code: string; text: string };
export type TokenCheck = { id: string; symbol: string; name: string; flags: Flag[] };
export type PoolCheck = { verdict: "looks-fine" | "caution" | "danger"; tokens: TokenCheck[] };

// Symbols scammers copy, with the real token on Hedera testnet where we know it.
// WHBAR 0.0.15058: its treasury is the WHBAR contract 0.0.15057 (checked on the mirror node).
// USDC 0.0.429274: the testnet USDC named in the official @x402/hedera package.
export const REAL: Record<string, string[]> = {
  whbar: ["0.0.15058"],
  hbar: ["0.0.15058"],
  usdc: ["0.0.429274"],
  usdt: [],
  dai: [],
  weth: [],
  eth: [],
  wbtc: [],
  btc: [],
  link: [],
};

export type TokenInfo = {
  token_id: string;
  symbol: string;
  name: string;
  created_timestamp: string;
  supply_type?: string;
  wipe_key?: unknown;
  freeze_key?: unknown;
  pause_key?: unknown;
  supply_key?: unknown;
  admin_key?: unknown;
  custom_fees?: { fixed_fees?: unknown[]; fractional_fees?: unknown[] };
};

/** Judges one token from its mirror-node record. Pure, so it can be tested without a network. */
export function assess(t: TokenInfo, nowSec = Date.now() / 1000): TokenCheck {
  const flags: Flag[] = [];
  const clean = t.symbol.toLowerCase().replace(/[^a-z0-9]/g, "");
  const real = REAL[clean];
  // A known real token is judged by its id alone: wrappers like WHBAR mint by design.
  if (real?.includes(t.token_id)) return { id: t.token_id, symbol: t.symbol, name: t.name, flags };
  if (real) {
    flags.push({
      level: "danger",
      code: "copies-a-known-symbol",
      text: real.length
        ? `calls itself ${t.symbol}, but the real ${t.symbol} on Hedera testnet is ${real.join(", ")}`
        : `calls itself ${t.symbol}, a symbol scammers like to copy, and we can't confirm it's the real one`,
    });
  }
  if (t.wipe_key) flags.push({ level: "danger", code: "can-wipe", text: "the issuer can take tokens out of anyone's account" });
  if (t.freeze_key) flags.push({ level: "warning", code: "can-freeze", text: "the issuer can freeze accounts holding it" });
  if (t.pause_key) flags.push({ level: "warning", code: "can-pause", text: "the issuer can stop all transfers" });
  if (t.supply_key && t.supply_type !== "FINITE") {
    flags.push({ level: "warning", code: "can-mint-without-limit", text: "the issuer can mint more with no cap" });
  }
  const fees = (t.custom_fees?.fixed_fees?.length ?? 0) + (t.custom_fees?.fractional_fees?.length ?? 0);
  if (fees > 0) flags.push({ level: "warning", code: "transfer-fees", text: "transfers carry fees set by the issuer" });
  const ageDays = (nowSec - Number(t.created_timestamp)) / 86_400;
  if (ageDays < 1) flags.push({ level: "warning", code: "new-token", text: "created less than a day ago" });
  return { id: t.token_id, symbol: t.symbol, name: t.name, flags };
}

export function verdictOf(tokens: TokenCheck[]): PoolCheck["verdict"] {
  const all = tokens.flatMap(t => t.flags);
  if (all.some(f => f.level === "danger")) return "danger";
  return all.length ? "caution" : "looks-fine";
}

/** Hedera id of a token from its long-zero EVM address. */
export function idFromEvm(address: string): string {
  return `0.0.${BigInt(address) & ((1n << 64n) - 1n)}`;
}

export async function checkTokens(evmAddresses: string[]): Promise<PoolCheck> {
  const tokens = await Promise.all(
    evmAddresses.map(async a => assess(await getJson<TokenInfo>(`/api/v1/tokens/${idFromEvm(a)}`))),
  );
  return { verdict: verdictOf(tokens), tokens };
}
