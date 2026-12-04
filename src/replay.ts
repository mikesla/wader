// One payment buys one piece of work. A buyer who lost the response and sends
// the same paid request again gets the same answer back, and the agent does
// not redo (and pay again for) the work. A copy still in progress is refused.

import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

const PAYMENT_HEADERS = ["payment-signature", "x-payment"];

type Seen = { state: "pending" } | { state: "done"; at: number; body: unknown; settlement: string | null };

export function oncePerPayment(keepMs = 60 * 60 * 1000) {
  const seen = new Map<string, Seen>();

  const forget = () => {
    const cutoff = Date.now() - keepMs;
    for (const [key, entry] of seen) if (entry.state === "done" && entry.at < cutoff) seen.delete(key);
  };

  return (req: Request, res: Response, next: NextFunction) => {
    const header = PAYMENT_HEADERS.map(name => req.get(name)).find(Boolean);
    if (!header) {
      next();
      return;
    }
    forget();
    const key = createHash("sha256").update(header).digest("hex");
    const entry = seen.get(key);

    if (entry?.state === "pending") {
      res.status(409).json({ error: "This payment is already being processed. Retry in a few seconds." });
      return;
    }
    if (entry?.state === "done") {
      if (entry.settlement) res.set("PAYMENT-RESPONSE", entry.settlement);
      res.set("X-Replayed", "true").json(entry.body);
      return;
    }

    seen.set(key, { state: "pending" });
    let body: unknown;
    const json = res.json.bind(res);
    res.json = (value: unknown) => {
      body = value;
      return json(value);
    };
    res.on("close", () => {
      const settlement = res.get("PAYMENT-RESPONSE") ?? null;
      // Keep only work that was delivered and paid for; anything else may be retried.
      if (res.statusCode === 200 && settlement && body !== undefined) {
        seen.set(key, { state: "done", at: Date.now(), body, settlement: String(settlement) });
      } else {
        seen.delete(key);
      }
    });
    next();
  };
}
