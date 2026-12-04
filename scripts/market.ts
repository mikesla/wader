// Simulated market for the demo: the project team's account (OPERATOR) trades WADE in the
// project pool, mostly small trades and now and then a large one, so the guardian has live
// activity to react to. This is not organic trading and is labelled as such everywhere.
//
//   node --env-file=.env scripts/market.ts [--trades 6] [--every 0]   # every: minutes between trades, 0 = back to back

import { Client, PrivateKey } from "@hiero-ledger/sdk";
import { SAUCER, swap, wrapHbar } from "../src/saucer.ts";
import { getJson } from "../src/mirror.ts";

const env = process.env;
const team = env.OPERATOR_ID!;
const wade = env.WADE_TOKEN_ID!;
const client = Client.forTestnet().setOperator(team, PrivateKey.fromStringDer(env.OPERATOR_KEY!));
const arg = (name: string, fallback: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const trades = arg("trades", 6);
const everyMin = arg("every", 0);
const FEE = 3000;
const H = 100_000_000;

async function balance(token: string): Promise<bigint> {
  const r = await getJson<{ tokens: { balance: number }[] }>(`/api/v1/accounts/${team}/tokens?token.id=${token}`);
  return BigInt(r.tokens[0]?.balance ?? 0);
}

// Trade size in HBAR value: mostly small, one in five large.
function size(): number {
  return Math.random() < 0.2 ? 4 + Math.random() * 6 : 0.2 + Math.random() * 1.8;
}

try {
  for (let i = 0; i < trades; i++) {
    const hbarValue = size();
    const buyWade = Math.random() < 0.5;
    if (buyWade) {
      const amount = BigInt(Math.round(hbarValue * H));
      const have = await balance(SAUCER.whbarToken);
      if (have < amount) await wrapHbar(client, amount - have);
      const done = await swap(client, SAUCER.whbarToken, wade, FEE, amount, team);
      console.log(`buy WADE with ${hbarValue.toFixed(2)} HBAR -> ${Number(done.amountOut) / H} WADE  ${done.tx}`);
    } else {
      // WADE is worth about 0.01 HBAR: sell the same value in WADE.
      const amount = BigInt(Math.round(hbarValue * 100 * H));
      const done = await swap(client, wade, SAUCER.whbarToken, FEE, amount, team);
      console.log(`sell ${(hbarValue * 100).toFixed(0)} WADE -> ${Number(done.amountOut) / H} WHBAR  ${done.tx}`);
    }
    if (everyMin > 0 && i < trades - 1) await new Promise(r => setTimeout(r, everyMin * 60_000 * (0.5 + Math.random())));
  }
} finally {
  client.close();
}
