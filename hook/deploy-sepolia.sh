#!/usr/bin/env bash
# Puts the whole Sepolia side live, signed by your own keystore account:
#   1. the PoolPassport hook and a demo Uniswap v4 pool (WADE / dUSD) with a few trades
#   2. WaderResolver with the records for wader.eth and the names under it
#   3. registers wader.eth (commit, wait a minute, register) with that resolver
# Foundry asks for the keystore password once per step. Addresses end up in deployments/sepolia.env.
#
#   ./deploy-sepolia.sh <keystore account name> <its address>
set -euo pipefail

ACCOUNT=${1:?keystore account name, e.g. wader-agent}
SENDER=${2:?address of that account}
RPC=${SEPOLIA_RPC:-https://ethereum-sepolia-rpc.publicnode.com}
FORGE=${FORGE:-$HOME/.foundry/bin/forge}
POOL_MANAGER=0xE03A1074c86CFeDd5C142C4F04F1a1536e203543 # Uniswap v4 on Sepolia, from docs.uniswap.org
cd "$(dirname "$0")"
OUT=deployments/sepolia.env
mkdir -p deployments

run() { "$FORGE" script "$@" --rpc-url "$RPC" --account "$ACCOUNT" --sender "$SENDER" --broadcast 2>&1 | tee /dev/stderr; }

echo "== 1/4 hook and demo pool"
log=$(POOL_MANAGER=$POOL_MANAGER run script/DeployPassport.s.sol)
PASSPORT=$(echo "$log" | grep -m1 "PoolPassport " | awk '{print $2}')
POOL_ID=$(echo "$log" | grep -A1 "pool id" | tail -1 | tr -d ' ')
[[ $PASSPORT == 0x* && $POOL_ID == 0x* ]] || { echo "could not read the hook address or pool id"; exit 1; }
printf 'PASSPORT=%s\nPOOL_ID=%s\n' "$PASSPORT" "$POOL_ID" > "$OUT"

echo "== 2/4 resolver and records"
log=$(PASSPORT=$PASSPORT POOL_ID=$POOL_ID run script/SetupNames.s.sol)
RESOLVER=$(echo "$log" | grep -m1 "WaderResolver 0x" | awk '{print $2}')
[[ $RESOLVER == 0x* ]] || { echo "could not read the resolver address"; exit 1; }
echo "RESOLVER=$RESOLVER" >> "$OUT"

echo "== 3/4 commit wader.eth"
SECRET=0x$(openssl rand -hex 32)
RESOLVER=$RESOLVER NAME_SECRET=$SECRET run script/RegisterName.s.sol --sig "commit()" > /dev/null
echo "waiting 75 seconds, ENS wants at least 60 between the two steps"
sleep 75

echo "== 4/4 register wader.eth"
RESOLVER=$RESOLVER NAME_SECRET=$SECRET run script/RegisterName.s.sol --sig "register()" > /dev/null

echo
echo "done, addresses in hook/$OUT:"
cat "$OUT"
