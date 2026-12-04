import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { oncePerPayment } from "../src/replay.ts";

// A stand-in for the paid route: counts runs, settles unless told to fail.
async function withApp(fn: (url: string, runs: () => number) => Promise<void>) {
  let runs = 0;
  const app = express();
  app.use("/work", oncePerPayment());
  app.get("/work", (req, res) => {
    runs += 1;
    if (req.query.fail) {
      res.status(503).json({ error: "failed" });
      return;
    }
    res.set("PAYMENT-RESPONSE", "settled").json({ run: runs });
  });
  const server = app.listen(0);
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}/work`, () => runs);
  } finally {
    server.close();
  }
}

const paid = (signature: string) => ({ headers: { "payment-signature": signature } });

test("the same payment twice runs the work once and returns the same answer", () =>
  withApp(async (url, runs) => {
    const first = await fetch(url, paid("a"));
    assert.deepEqual(await first.json(), { run: 1 });
    const again = await fetch(url, paid("a"));
    assert.equal(again.status, 200);
    assert.equal(again.headers.get("x-replayed"), "true");
    assert.equal(again.headers.get("payment-response"), "settled");
    assert.deepEqual(await again.json(), { run: 1 });
    assert.equal(runs(), 1);
  }));

test("a different payment runs the work again", () =>
  withApp(async (url, runs) => {
    await (await fetch(url, paid("a"))).text();
    assert.deepEqual(await (await fetch(url, paid("b"))).json(), { run: 2 });
    assert.equal(runs(), 2);
  }));

test("work that failed is not remembered, so the same payment can try again", () =>
  withApp(async (url, runs) => {
    assert.equal((await fetch(`${url}?fail=1`, paid("a"))).status, 503);
    assert.equal((await fetch(`${url}?fail=1`, paid("a"))).status, 503);
    assert.equal(runs(), 2);
  }));

test("requests without a payment pass straight through", () =>
  withApp(async (url, runs) => {
    await (await fetch(url)).text();
    await (await fetch(url)).text();
    assert.equal(runs(), 2);
  }));
