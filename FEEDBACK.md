# Feedback for Uniswap

This is only what I ran into myself while building wader during the hackathon. Where something is a guess, I say so.

## What I built with Uniswap

A Uniswap v4 hook, `PoolPassport`, on Sepolia. It keeps an open record for each pool: trades, volume, fees and the biggest price move per hour. It also counts how much liquidity was added and taken out. From that the hook works out a traffic light by itself: "all calm", "worth a look", "liquidity is being pulled". The hook only counts. It doesn't change any amounts and doesn't block anything. The pool's ENS name reads the light straight from the hook.

What I used: the PoolManager on Sepolia, `v4-core` (Hooks, StateLibrary, types), `v4-periphery` (HookMiner) and Foundry.

## What I liked

- **"After" hooks are a good fit for honest counting.** `afterSwap`, `afterAddLiquidity` and `afterRemoveLiquidity` give everything you need to measure a pool's health. I didn't need a single permission that changes amounts (`ReturnDelta`). So it's easy to explain that the hook can't touch anyone's money.
- **The hook's permissions are part of its address.** Anyone can see what a hook is allowed to do just from the address. For a hook that strangers need to trust, that's really handy.
- **`StateLibrary`.** You can read the pool's price, tick and liquidity right from the hook, without keeping your own copies.
- **Low gas.** My test shows about 35k extra gas per trade.
- **The PoolManager is already on Sepolia.** I didn't have to deploy anything of Uniswap's myself.

## What got in the way

1. **A new hook version means a new pool.** The hook's address is part of the pool's key. I changed the hook three times, and each time I had to create the demo pool again, while the old history stayed in the old pool. For a record whose value is its long history, that hurts. A ready example in the docs would help: "keep the hook fixed, move the logic that may change into a separate contract". That's what I plan to do next: a fixed counter in the pool, and the light's rules in a separate contract that can be swapped. I don't want a proxy for the whole hook. If the owner can rewrite the hook, it could start blocking trades, and then nobody can trust its numbers.
2. **One pool, one hook.** My hook only watches, so it could sit next to any other hook. Right now the author of another hook has to copy my counting into their own code. An official way to combine several hooks into one (or a recommended example of such a combiner) would help.
3. **HookMiner lives in a test folder.** Every deploy script needs it, but it's imported from `v4-periphery/test/shared/HookMiner.sol`. It feels like you're not supposed to do that. I'd like to see it with the normal libraries.
4. **`afterSwap` doesn't give the price before the trade.** To know how much one trade moved the price, I keep the last price myself and compare. It works, but it's an extra storage write on every trade.
5. **`afterAddLiquidity` and `afterRemoveLiquidity` don't say whether the position covers the current price.** Taking out a far-away position doesn't change the pool's depth, and the light cares about depth near the price. So on every call I read the tick with `getSlot0` and compare it with the position's range.
6. **Token order in the pool.** Tokens are sorted by address, so "my token" in the demo pool ends up first or second by chance. In the script I had to deploy the test dollar again and again until its address came after my token's. A small thing, but it confuses beginners.

## Why I didn't use the Trading API

I looked at it and decided not to:

- **It probably won't see my pool.** This is a guess, I didn't test it: routing probably skips pools with unknown hooks. Then the API would say "no route" for my pool, even though the pool works.
- **It's not stable on testnets.** In the hackathon's Uniswap channel on Discord, two people wrote that requests on Base Sepolia hang. No answer there yet.
- **The hook is enough for this idea.** I show the health of one specific pool. The Trading API finds the best route between pools. That's a different job.

What would help: say clearly in the docs which pools with hooks get into routing, and what a hook author has to do to get there.

## What I missed in the docs

- A ready example of a hook that only watches: hourly counting, a status, reading it from outside.
- A short page on "how to check someone else's hook before you trade": which permission bits are dangerous, what to look for in the code. For me that's the main trust question, especially after reading 0x's research on hook security.
- A list of who keeps hook directories and how to get listed.

## What you can check

- The hook and its addresses: [`hook/deployments/sepolia.env`](hook/deployments/sepolia.env).
- The hook's source is verified on Etherscan, Blockscout and Sourcify.
- Tests: `cd hook && forge test` (40 tests).
- Checking my claims without any keys: `npm run check-claims`.
