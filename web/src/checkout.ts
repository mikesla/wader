// Browser checkout: pay for one report from a HashPack wallet over x402.
//
// The x402 client libraries are not used here: they pin a different version of
// the Hedera SDK than the wallet library, and two copies of the SDK break each
// other. The client side of the protocol is small, so it is written out below
// following @x402/hedera's own client (cryptoTransfer method).

import { DAppConnector, HederaChainId, HederaJsonRpcMethod, HederaSessionEvent } from "@hashgraph/hedera-wallet-connect";
import { AccountId, Hbar, LedgerId, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";

type Requirements = {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra?: { feePayer?: string; assetTransferMethod?: string };
};
type PaymentRequired = {
  x402Version: number;
  resource: unknown;
  accepts: Requirements[];
  extensions?: Record<string, unknown>;
};

const NETWORK = "hedera:testnet";
// The wallet signs one transaction body, so the transfer is built for one node only.
const NODE = AccountId.fromString("0.0.3");
const SCAN = "https://hashscan.io/testnet";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
const encodeJson = (value: unknown) => toBase64(new TextEncoder().encode(JSON.stringify(value)));
function decodeJson<T>(base64: string): T {
  const binary = atob(base64);
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

function status(text: string, kind: "info" | "error" | "ok" = "info") {
  const el = $("status");
  el.textContent = text;
  el.dataset.kind = kind;
}

function hbar(tinybar: string): string {
  return Hbar.fromTinybars(tinybar).toString();
}

let connector: DAppConnector | null = null;

async function connect(projectId: string) {
  status("Opening the wallet connection…");
  if (!connector) {
    connector = new DAppConnector(
      {
        name: "wader-agent",
        description: "Pool health reports for small projects, paid over x402",
        url: location.origin,
        icons: [`${location.origin}/favicon.ico`],
      },
      LedgerId.TESTNET,
      projectId,
      Object.values(HederaJsonRpcMethod),
      [HederaSessionEvent.ChainChanged, HederaSessionEvent.AccountsChanged],
      [HederaChainId.Testnet],
    );
    await connector.init({ logger: "error" });
  }
  if (connector.signers.length === 0) await connector.openModal();
  const signer = connector.signers[0];
  if (!signer) throw new Error("The wallet did not share an account.");
  $("account").textContent = signer.getAccountId().toString();
  $("connect").hidden = true;
  $<HTMLButtonElement>("buy").disabled = false;
  status("Connected. Choose a pool and buy.", "ok");
}

async function buy() {
  const signer = connector?.signers[0];
  if (!signer) throw new Error("Connect a wallet first.");
  const payer = signer.getAccountId();
  const pool = ($("pool") as HTMLInputElement).value.trim();
  const url = `/report${pool ? `?pool=${encodeURIComponent(pool)}` : ""}`;

  status("Asking the agent for its price…");
  const quote = await fetch(url);
  if (quote.status !== 402) {
    const body = await quote.json().catch(() => ({}));
    throw new Error((body as { error?: string }).error ?? `The agent answered ${quote.status} instead of a price.`);
  }
  const header = quote.headers.get("PAYMENT-REQUIRED");
  if (!header) throw new Error("The agent did not send its payment terms.");
  const required = decodeJson<PaymentRequired>(header);
  const terms = required.accepts.find(
    r => r.scheme === "exact" && r.network === NETWORK && r.asset === "0.0.0" && (r.extra?.assetTransferMethod ?? "cryptoTransfer") === "cryptoTransfer",
  );
  if (!terms) throw new Error("The agent offered no way to pay in HBAR on Hedera testnet.");
  const feePayer = terms.extra?.feePayer;
  if (!feePayer) throw new Error("The payment terms name no fee payer.");

  // The buyer moves the price to the agent; the facilitator pays the network fee.
  const amount = BigInt(terms.amount);
  const transfer = new TransferTransaction()
    .addHbarTransfer(payer, Hbar.fromTinybars((-amount).toString()))
    .addHbarTransfer(AccountId.fromString(terms.payTo), Hbar.fromTinybars(amount.toString()))
    .setTransactionId(TransactionId.generate(AccountId.fromString(feePayer)))
    .setNodeAccountIds([NODE])
    .freeze();

  status(`Confirm the payment of ${hbar(terms.amount)} to ${terms.payTo} in HashPack…`);
  const signed = await signer.signTransaction(transfer);

  const payment = {
    x402Version: required.x402Version,
    payload: { transaction: toBase64(signed.toBytes()) },
    resource: required.resource,
    accepted: terms,
    ...(required.extensions ? { extensions: required.extensions } : {}),
  };

  status("Paid. The agent is writing the report…");
  const response = await fetch(url, { headers: { "PAYMENT-SIGNATURE": encodeJson(payment) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((body as { error?: string }).error ?? `The agent answered ${response.status}. You were not charged.`);
  }

  const settlement = response.headers.get("PAYMENT-RESPONSE");
  const tx = settlement ? decodeJson<{ transaction?: string }>(settlement).transaction : undefined;
  show(body as Report, tx);
  status("Done.", "ok");
}

type Side = { pay: number; token: string; exhausted: boolean };
type Report = {
  commentary: string;
  facts: {
    token0: { symbol: string };
    token1: { symbol: string };
    pool: { address: string };
    depth: { movePct: number; up: Side; down: Side }[];
  };
};

function show(report: Report, tx: string | undefined) {
  $("result").hidden = false;
  const f = report.facts;
  $("pair").textContent = `${f.token0.symbol} / ${f.token1.symbol} · ${f.pool.address}`;
  $("commentary").textContent = report.commentary;
  const rows = $("depth");
  rows.replaceChildren();
  const side = (s: Side) => `${s.pay.toLocaleString("en-US")} ${s.token}${s.exhausted ? " (runs out)" : ""}`;
  for (const d of f.depth) {
    const row = (rows as HTMLTableSectionElement).insertRow();
    row.insertCell().textContent = `${d.movePct}%`;
    row.insertCell().textContent = side(d.up);
    row.insertCell().textContent = side(d.down);
  }
  const link = $("tx") as HTMLAnchorElement;
  if (tx) {
    link.textContent = tx;
    link.href = `${SCAN}/transaction/${encodeURIComponent(tx)}`;
  } else {
    link.textContent = "not reported";
    link.removeAttribute("href");
  }
  $("raw").textContent = JSON.stringify(report, null, 2);
}

async function main() {
  const info = (await (await fetch("/api/info")).json()) as {
    walletConnectProjectId?: string | null;
    paid: Record<string, { price: string | null; defaultPool: string }>;
  };
  const offer = Object.values(info.paid)[0];
  if (offer) {
    $("price").textContent = offer.price ?? "not selling right now";
    ($("pool") as HTMLInputElement).placeholder = offer.defaultPool;
  }
  const projectId = info.walletConnectProjectId;
  if (!projectId) {
    status("Wallet payments are not configured on this server yet.", "error");
    return;
  }
  const guard = (fn: () => Promise<void>) => () =>
    fn().catch(error => status(error instanceof Error ? error.message : String(error), "error"));
  $("connect").addEventListener("click", guard(() => connect(projectId)));
  $("buy").addEventListener("click", guard(buy));
  $("connect").removeAttribute("disabled");
  status("Connect HashPack to start.");
}

main().catch(error => status(String(error), "error"));
