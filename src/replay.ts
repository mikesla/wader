// One purchase buys one piece of work.
//
// A buyer who lost the response may send the request again, either with the
// same payment or, like most x402 clients, with a fresh one. Both are treated
// as a retry: the first answer goes back, the new payment is never settled,
// and the agent does not redo (and pay again for) the work.
//
// A retry is recognised by the payment itself (same signature), or by the same
// paying account asking for the same URL within a short window. A copy still
// in progress is refused.

import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { Transaction, TransferTransaction } from "@hiero-ledger/sdk";

const PAYMENT_HEADERS = ["payment-signature", "x-payment"];

type Seen = { state: "pending" } | { state: "done"; at: number; body: unknown; settlement: string | null };

// The account an x402 Hedera payment takes HBAR from, or null if unknown.
export function payerFromPayment(header: string): string | null {
  try {
    const payment = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as {
      payload?: { transaction?: unknown };
    };
    const encoded = payment.payload?.transaction;
    if (typeof encoded !== "string") return null;
    const transaction = Transaction.fromBytes(Buffer.from(encoded, "base64"));
    if (!(transaction instanceof TransferTransaction)) return null;
    for (const [account, amount] of transaction.hbarTransfers) {
      if (amount.isNegative()) return account.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export type ReplayOptions = {
  // How long a delivered answer is kept for a repeat of the same payment.
  keepMs?: number;
  // How long the same payer asking for the same URL counts as a retry.
  retryWindowMs?: number;
  payerOf?: (header: string) => string | null;
};

export function oncePerPayment(options: ReplayOptions = {}) {
  const keepMs = options.keepMs ?? 60 * 60 * 1000;
  const retryWindowMs = options.retryWindowMs ?? 10 * 60 * 1000;
  const payerOf = options.payerOf ?? payerFromPayment;
  const seen = new Map<string, Seen>();

  const fresh = (key: string, windowMs: number): Seen | undefined => {
    const entry = seen.get(key);
    if (entry?.state === "done" && entry.at < Date.now() - windowMs) {
      seen.delete(key);
      return undefined;
    }
    return entry;
  };

  return (req: Request, res: Response, next: NextFunction) => {
    const header = PAYMENT_HEADERS.map(name => req.get(name)).find(Boolean);
    if (!header) {
      next();
      return;
    }
    const keys: string[] = [`payment:${createHash("sha256").update(header).digest("hex")}`];
    const payer = payerOf(header);
    if (payer) keys.push(`payer:${payer}:${req.originalUrl}`);

    const entries = [fresh(keys[0]!, keepMs), keys[1] ? fresh(keys[1], retryWindowMs) : undefined];
    if (entries.some(entry => entry?.state === "pending")) {
      res.status(409).json({ error: "This purchase is already being processed. Retry in a few seconds." });
      return;
    }
    const done = entries.find((entry): entry is Extract<Seen, { state: "done" }> => entry?.state === "done");
    if (done) {
      // The earlier purchase already paid for this; the new payment is not settled.
      if (done.settlement) res.set("PAYMENT-RESPONSE", done.settlement);
      res.set("X-Replayed", "true").json(done.body);
      return;
    }

    for (const key of keys) seen.set(key, { state: "pending" });
    let body: unknown;
    const json = res.json.bind(res);
    res.json = (value: unknown) => {
      body = value;
      return json(value);
    };
    res.on("close", () => {
      const settlement = res.get("PAYMENT-RESPONSE") ?? null;
      // Keep only work that was delivered and paid for; anything else may be retried.
      for (const key of keys) {
        if (res.statusCode === 200 && settlement && body !== undefined) {
          seen.set(key, { state: "done", at: Date.now(), body, settlement: String(settlement) });
        } else {
          seen.delete(key);
        }
      }
    });
    next();
  };
}
