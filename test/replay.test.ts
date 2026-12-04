import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { AccountId, Hbar, PrivateKey, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { oncePerPayment, payerFromPayment, type ReplayOptions } from "../src/replay.ts";

// Test payments look like "payer:signature"; the payer is the part before the colon.
const stubPayer = (header: string) => (header.includes(":") ? header.split(":")[0]! : null);

// A stand-in for the paid route: counts runs, settles unless told to fail.
async function withApp(fn: (url: string, runs: () => number) => Promise<void>, options: ReplayOptions = {}) {
  let runs = 0;
  const app = express();
  app.use("/work", oncePerPayment({ payerOf: stubPayer, ...options }));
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

test("the same payer retrying the same request with a new payment gets the first answer", () =>
  withApp(async (url, runs) => {
    await (await fetch(url, paid("alice:1"))).text();
    const retry = await fetch(url, paid("alice:2"));
    assert.equal(retry.headers.get("x-replayed"), "true");
    assert.deepEqual(await retry.json(), { run: 1 });
    assert.equal(runs(), 1);
  }));

test("another payer, or the same payer asking for something else, is a new purchase", () =>
  withApp(async (url, runs) => {
    await (await fetch(url, paid("alice:1"))).text();
    assert.deepEqual(await (await fetch(url, paid("bob:1"))).json(), { run: 2 });
    assert.deepEqual(await (await fetch(`${url}?pool=other`, paid("alice:2"))).json(), { run: 3 });
    assert.equal(runs(), 3);
  }));

test("after the retry window the same payer buys again", () =>
  withApp(
    async (url, runs) => {
      await (await fetch(url, paid("alice:1"))).text();
      await new Promise(resolve => setTimeout(resolve, 30));
      assert.deepEqual(await (await fetch(url, paid("alice:2"))).json(), { run: 2 });
      assert.equal(runs(), 2);
    },
    { retryWindowMs: 10 },
  ));

test("a payment without a known payer is told apart by its signature only", () =>
  withApp(async (url, runs) => {
    await (await fetch(url, paid("a"))).text();
    assert.deepEqual(await (await fetch(url, paid("b"))).json(), { run: 2 });
    assert.equal(runs(), 2);
  }));

test("work that failed is not remembered, so the purchase can be tried again", () =>
  withApp(async (url, runs) => {
    assert.equal((await fetch(`${url}?fail=1`, paid("alice:1"))).status, 503);
    assert.equal((await fetch(`${url}?fail=1`, paid("alice:2"))).status, 503);
    assert.equal(runs(), 2);
  }));

test("requests without a payment pass straight through", () =>
  withApp(async (url, runs) => {
    await (await fetch(url)).text();
    await (await fetch(url)).text();
    assert.equal(runs(), 2);
  }));

test("the payer is read from the transfer inside an x402 Hedera payment", async () => {
  const payer = AccountId.fromString("0.0.1001");
  const transfer = new TransferTransaction()
    .addHbarTransfer(payer, Hbar.fromTinybars(-5))
    .addHbarTransfer(AccountId.fromString("0.0.2002"), Hbar.fromTinybars(5))
    .setTransactionId(TransactionId.generate(AccountId.fromString("0.0.3003")))
    .setNodeAccountIds([AccountId.fromString("0.0.3")])
    .freeze();
  const signed = await transfer.sign(PrivateKey.generateED25519());
  const header = Buffer.from(
    JSON.stringify({ x402Version: 2, payload: { transaction: Buffer.from(signed.toBytes()).toString("base64") } }),
  ).toString("base64");
  assert.equal(payerFromPayment(header), "0.0.1001");
  assert.equal(payerFromPayment("not a payment"), null);
});
