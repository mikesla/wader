# wader

When a small project launches a token, its pool is thin, and buyers can't tell an honest project from a scam. Uniswap and wallets put the same "unknown token" warning on both. The honest project has no way to prove anything.

wader gives such a pool a name that means "checked, and not drained", and an agent that looks after it.

1. A Uniswap v4 hook inside the pool counts every trade and every bit of liquidity taken out, and turns that into a traffic light. The pool does the counting, so nobody can fake the numbers, me included.
2. The agent gives the pool an ENS name like `wade-dusd.pools.wader.eth`, after checking its tokens. If the hook goes red, the agent takes the name back. Anyone, person or program, can check a pool just by its name.
3. The agent also keeps the project's pool on Hedera healthy: it adds liquidity from the project's funds when the pool gets too thin. Small moves on its own, big ones only with the team's yes. Every decision goes to a public log on Hedera.

Say you see a token called WADE. You look up `wade-dusd.pools.wader.eth` and it says "Status: ok, nothing unusual in the last day". If the team pulls half the liquidity out, the light turns red and the name is gone.

None of these pieces is new by itself. I haven't found anyone putting them together like this.

Live: [wader.live](https://wader.live) · [wader.eth](https://sepolia.explorer.ens.domains/wader.eth) · agent account [0.0.11725703](https://hashscan.io/testnet/account/0.0.11725703)

It all runs on testnets (Hedera testnet and Sepolia). The trades in the demo pools come from my own scripts, so the agent has something to react to.

## For the prizes

Hedera, Smartest DeFi Agent

| Asked for | Where |
|---|---|
| An agent that decides and does a DeFi action on Hedera | The guardian adds liquidity on SaucerSwap V2 by itself: [`cycle()`](src/guardian.ts#L328), its calls in [topic 0.0.11730047](https://hashscan.io/testnet/topic/0.0.11730047) |
| How it decides | [below](#how-the-agent-decides) |
| Guardrails and human approval | [`judge()`](src/guardrails.ts#L63); approvals go to [topic 0.0.11730048](https://hashscan.io/testnet/topic/0.0.11730048), which only the team's key can write to |
| Pays for its data over x402 | buys pool data from a separate seller, [`src/supplier.ts`](src/supplier.ts) |
| Earns from other agents | sells pool reports over x402, [`src/server.ts`](src/server.ts#L312) |
| Money on record | [ledger topic 0.0.11726064](https://hashscan.io/testnet/topic/0.0.11726064) |
| Identity | ERC-8004 entry #254 on Hedera testnet, linked from `wader.eth` |

Uniswap, Build with Uniswap

| Asked for | Where |
|---|---|
| A v4 hook | [`hook/src/PoolPassport.sol`](hook/src/PoolPassport.sol), deployed on Sepolia at [`0x7a9598b2…4c5540`](https://sepolia.etherscan.io/address/0x7a9598b2b570FE6b5F578669a508dBc2914c5540#code), source verified |
| Tests | [`hook/test/`](hook/test), 40 tests |
| Feedback | [`FEEDBACK.md`](FEEDBACK.md) |

ENS, Best Integration of AI Agents with ENSv2

| Asked for | Where |
|---|---|
| An agent you can find, check and pay by name | `wader.eth`: address, site, ERC-8004 link (ENSIP-25), `agent-endpoint[x402]` (ENSIP-26), `payment-preference` (ENSIP-31) |
| Records that are live | pool names are answered by a resolver that reads the hook on every lookup, [`poolText()`](hook/src/WaderResolver.sol#L137) |
| The agent manages names | gives and takes back names under `pools.wader.eth`, [`src/namecheck.ts`](src/namecheck.ts#L174) and [`PoolNamer.sol`](hook/src/PoolNamer.sol) |
| Live demo | [wader.live](https://wader.live), section "Its name" |

## How the agent decides

Claude suggests, plain code decides.

The guardian on Hedera wakes up when something happens in the pool: new trades, liquidity taken out, a token's settings changed, or a yes from the team ([`reasonToWake()`](src/guardian.ts#L395)). Then it buys fresh pool data over x402: how much money it takes to move the price by 1, 2, 5 and 10%, the last day's trades, the scam check and the traffic light. Claude reads that and suggests one move: add, take a position out, or wait ([`decide()`](src/guardian.ts#L231)). Then the rules decide whether the move happens:

| Rule | Default |
|---|---|
| Adds without asking | up to 5 HBAR |
| One move, even with a yes | up to 10 HBAR |
| Per day | up to 30 HBAR |
| Share of the project's funds in the pool | up to 60% |
| Taking liquidity out | always asks the team |
| A token looks like a scam | never adds, asks to take the money out ([`protectFromScam()`](src/guardrails.ts#L45)) |
| Liquidity is being pulled (red light) | every add asks the team |

Every call goes to the log with its reason, including the ones the rules stopped.

The name checker on Sepolia works the same way. Hard rules come first ([`rules()`](src/namerules.ts#L21)): no liquidity, no trades or a pool under ten minutes old is a no, and a token copying a well-known symbol like USDC goes to the team. Claude looks at the rest. And every pass it reads the hook's light for each named pool, and takes the name back if it's red ([here](src/namecheck.ts#L231)).

## The hook

[`PoolPassport`](hook/src/PoolPassport.sol) counts, hour by hour, trades, volume, fees, the biggest price move from one trade, and liquidity added or taken out near the current price. Positions far from the price don't count, since they don't make the pool any deeper.

The light ([`status()`](hook/src/PoolPassport.sol#L296), rules in [`health()`](hook/src/PoolPassport.sol#L308)):

- red: no liquidity left at the price, or 30% taken out in an hour, or 50% in a day
- yellow: 20% taken out in a day, or the pool is under a day old, or no trades in a day
- green: nothing unusual in the last day

Hedera has no hooks, so for Hedera pools the agent runs the same rules over the pool's public events ([`src/liquidity.ts`](src/liquidity.ts#L30)).

The hook can't touch anyone's money. It only runs after things happen and has none of the permissions that change amounts ([`getHookPermissions()`](hook/src/PoolPassport.sol#L137)), and only the PoolManager can call it. It costs about 35,000 extra gas per trade.

A v4 pool can only have one hook. If you already have your own, the code is MIT, so copy the counting into it: [`afterSwap()`](hook/src/PoolPassport.sol#L178), [`afterAddLiquidity()`](hook/src/PoolPassport.sol#L216), [`afterRemoveLiquidity()`](hook/src/PoolPassport.sol#L230), plus `status()` and `health()`.

### Why a hook and not DexScreener

The hook isn't better than DexScreener, Dune or The Graph. It sees the same trades they do, and they know far more: every pool, who holds what, full history, and they cost the trader nothing. What the hook adds is that nobody sits between the verdict and whoever reads it. The light lives on chain, so another contract or agent can read it and refuse a red pool, which it can't do with someone's API. And it comes from published code, not from a company that could get it wrong, sell a green badge or shut down. Services are for people, the hook is for code.

## Names

| Name | What it is |
|---|---|
| [`wader.eth`](https://sepolia.explorer.ens.domains/wader.eth) | the agent |
| `wade-hbar.wader.eth` | the demo pool on Hedera |
| `guardian.wade-hbar.wader.eth` | its guardian and its limits |
| `wade-dusd.wader.eth` | the demo pool on Uniswap v4, records live from the hook |
| `wade-dusd.pools.wader.eth` | a name the agent gave out after a check |

The light goes at the start of each pool's `description`, because that's what the ENS explorer shows. To ask for a name, call `request(poolId, label)` on [`PoolNamer`](hook/src/PoolNamer.sol#L96) at `0xA5c08BCE553492698763092157FD608F97AaE7B7`.

## The scam check

To look after a pool, the agent has to know whether its tokens can be trusted, so the scam check came almost for free. [`src/tokencheck.ts`](src/tokencheck.ts#L43) reads each Hedera token's public record. Danger: it copies a known symbol like WHBAR or USDC, or the issuer can take tokens out of any account. Warning: the issuer can freeze, pause, mint without a cap or charge transfer fees, or the token is under a day old. The guardian also wakes up when a token's settings change after the check.

## Money

The agent has its own account and pays its own way. It sells reports at `https://wader.live/report` for 0.5 HBAR over x402. When its balance runs low it raises the price, and below a floor it stops selling ([`src/policy.ts`](src/policy.ts#L24)). It pays for its pool data and its Claude use. Everything goes to the ledger topic, with my own test purchases kept apart from real income. To buy a report from your agent, see [`scripts/buy.ts`](scripts/buy.ts) or [`examples/liquidity-assistant.ts`](examples/liquidity-assistant.ts).

## Check it yourself

```
npm install
npm run check-claims
```

[`scripts/check-claims.ts`](scripts/check-claims.ts) checks 17 of the claims above against Hedera, Sepolia, Sourcify and the live site. It needs no keys and no trust in me.

## Setup

Node.js 24+, and [Foundry](https://getfoundry.sh) for the hook.

```
npm install
cp .env.example .env     # every variable is explained there
npm test                 # 49 tests
cd hook && forge test    # 40 tests
```

`npm start` runs the site and the report service, `npm run supplier` the data seller, `npm run guardian` the guardian, `npm run names` the name checker. One-time setup scripts are in [`scripts/`](scripts), contract deployment in [`hook/script/`](hook/script), addresses in [`hook/deployments/sepolia.env`](hook/deployments/sepolia.env).

## Limitations

- No real users yet. Testnets only, and I make the demo trades myself.
- The guardian only adds, takes out or waits. No rebalancing.
- On Hedera the light is computed by the agent, not the pool. Anyone can recompute it from public events, but it isn't tamper-proof like the hook.
- No sell simulation (honeypot test).
- If the hook has a bug, trades in its pool fail. Money is safe, but nobody can trade. 40 tests, no audit.
- A new hook version means a new pool, because the hook's address is part of the pool's key. I changed the hook three times during the hackathon. Next step: keep the counter fixed and move the light's rules into a separate contract that can be swapped with a public delay.
- Aggregators may avoid pools with unknown hooks. I haven't checked this.
- ENS addresses are set for Ethereum only.

## Built during the hackathon

ETHGlobal Agentic Markets started on December 3, 2026 at 17:00 UTC. The agent's account, the Hedera topics, the WADE token ([0.0.11729994](https://hashscan.io/testnet/token/0.0.11729994)), `wader.eth`, the `wader.live` domain, the ERC-8004 entry and all the contracts were made after that. `npm run check-claims` checks the dates on chain.

Mine: the agent, the hook, the resolver, the namer, the rules, the scam check, the traffic light and the site. Used as is: Uniswap v4, SaucerSwap V2, ENSv2, the x402 packages and the Blocky402 facilitator, the ERC-8004 registry, Claude.

## How I used AI

English isn't my first language, and for me that's the biggest change AI brought. Before, at every hackathon I had to find someone to write the texts and someone to do the pitch, because I couldn't do it well myself. Now I write in my own language and AI helps me turn it into English: this README, the submission and the script I read in the demo video. The voice in the video is mine. So now I can just come and take part on my own.

The code was vibe-coded with Claude Code. I'm the product owner and architect: the ideas, the design and the decisions are mine, and I checked how every part works. For a proof of concept that's the right call. An idea went from my head to a working version in an hour, and if it didn't hold up, I dropped it. A team of five would spend a big part of the weekend explaining things to each other. Here there was no one to brief, and that's how the parts ended up fitting together: the scam check grew out of the guardian, the traffic light out of the hook's numbers.

The catch is that nobody looks over my shoulder. That's why there are 89 tests, and why `npm run check-claims` exists.

Inside the product, Claude Haiku suggests the guardian's moves, checks name requests and writes the report summary. Its answers always go through rules in code first.

## Credits

Built on Hedera (HCS, HTS, mirror node), x402 and Blocky402, SaucerSwap V2, Uniswap v4, ENSv2, ERC-8004, Claude, Foundry, viem and the Hiero SDK.

Learned from: the ENS talk on agent identity at the hackathon (premm.eth), where the idea of an agent and its pools under one name came from; Uniswap's Blockaid token warnings, which put the same warning on honest and scam tokens; Blockaid in HashPack and Kabila; Forta Firewall and Hypernative; Arrakis and ICHI; the Cork and Bunni post-mortems, Trail of Bits on secure hooks and 0x's research on v4 hooks; rug pull research (SolRugDetector, fragmented rug pulls, TM-RugPull).

MIT license.
