// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolPassport} from "../src/PoolPassport.sol";
import {WaderResolver} from "../src/WaderResolver.sol";

/// @notice Deploys WaderResolver and fills in the names under wader.eth:
///   wader.eth                          the agent itself (profile, endpoints, accounts)
///   wade-dusd.wader.eth                a Uniswap v4 pool on Sepolia, live numbers from its hook
///   wade-hbar.wader.eth                the guardian's pool on SaucerSwap (Hedera testnet)
///   guardian.wade-hbar.wader.eth       the guardian of that pool, its rules and logs
///   v1.guardian.wade-hbar.wader.eth    the first version of those rules
///
///   PASSPORT=0x... POOL_ID=0x... forge script script/SetupNames.s.sol \
///     --rpc-url <sepolia> --account <keystore> --sender <address> --broadcast
contract SetupNames is Script {
    string constant SITE = "https://134.209.89.233.sslip.io/";
    address constant AGENT_EVM = 0x274A26f6916DCa77FA92085bEE12655b7e3CF169;

    function node(bytes32 parent, string memory label) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(parent, keccak256(bytes(label))));
    }

    function run() external {
        PoolPassport passport = PoolPassport(vm.envAddress("PASSPORT"));
        PoolId poolId = PoolId.wrap(vm.envBytes32("POOL_ID"));
        vm.startBroadcast();
        WaderResolver r = new WaderResolver(passport);
        _fill(r, poolId);
        vm.stopBroadcast();
        console.log("WaderResolver", address(r));
        bytes32 root = node(node(bytes32(0), "eth"), "wader");
        console.log("live check, trades in the last 24h on wade-dusd:", r.text(node(root, "wade-dusd"), "pool.trades-24h"));
    }

    /// Fills in every record. Call inside a broadcast, as the resolver's owner.
    function _fill(WaderResolver r, PoolId poolId) internal {

        bytes32 root = node(node(bytes32(0), "eth"), "wader");
        bytes32 v4Pool = node(root, "wade-dusd");
        bytes32 hederaPool = node(root, "wade-hbar");
        bytes32 guardian = node(hederaPool, "guardian");
        bytes32 guardianV1 = node(guardian, "v1");

        // wader.eth: who the agent is.
        string[] memory k = new string[](9);
        string[] memory v = new string[](9);
        k[0] = "description";
        v[0] = "Keeps an eye on thin pools of small token projects and adds liquidity from the project's own funds. Small moves on its own, bigger ones only with the team's ok.";
        k[1] = "url";
        v[1] = SITE;
        k[2] = "avatar";
        v[2] = string.concat(SITE, "avatar.svg");
        k[3] = "agent-context";
        v[3] = "wader looks after liquidity pools for small token projects. Each pool it watches is a name under wader.eth, and each pool's guardian is a name under that. It buys fresh pool data over x402, has Claude suggest a move, and its own hard limits decide if the move goes through. Every call it makes is logged on Hedera. It also sells pool reports over x402.";
        k[4] = "agent-endpoint[web]";
        v[4] = SITE;
        k[5] = "agent-endpoint[x402]";
        v[5] = string.concat(SITE, "report");
        k[6] = "hedera.account";
        v[6] = "0.0.11725703";
        k[7] = "hedera.ledger-topic";
        v[7] = "0.0.11726064";
        k[8] = "pools";
        v[8] = "wade-dusd, wade-hbar";
        r.setTexts(root, k, v);
        r.setAddr(root, AGENT_EVM);
        // ENSIP-25: this name vouches for agent 254 in the ERC-8004 Identity Registry on Hedera
        // testnet. The registry is written as an ERC-7930 address: EVM chain 296 (0x0128),
        // registry 0x8004A818BFB912233c491871b3d84c89A494BD9e.
        r.setText(root, "agent-registration[0x00010000020128148004a818bfb912233c491871b3d84c89a494bd9e][254]", "1");

        // wade-dusd.wader.eth: a Uniswap v4 pool on Sepolia. Live numbers come from the hook.
        r.linkPool(v4Pool, poolId);
        k = new string[](3);
        v = new string[](3);
        k[0] = "pool.where";
        v[0] = "Uniswap v4 on Sepolia";
        k[1] = "pool.id";
        v[1] = vm.toString(PoolId.unwrap(poolId));
        k[2] = "url";
        v[2] = SITE;
        r.setTexts(v4Pool, k, v);

        // wade-hbar.wader.eth: the pool the guardian looks after, on Hedera.
        k = new string[](5);
        v = new string[](5);
        k[0] = "description";
        v[0] = "WADE / HBAR on SaucerSwap, Hedera testnet. A thin pool of a demo project, looked after by its guardian.";
        k[1] = "pool.where";
        v[1] = "SaucerSwap V2 on Hedera testnet";
        k[2] = "pool.address";
        v[2] = "0x0d2E590f05b76edF40EDf6F7926E7336D910Ce72";
        k[3] = "pool.token";
        v[3] = "WADE 0.0.11729994";
        k[4] = "url";
        v[4] = SITE;
        r.setTexts(hederaPool, k, v);

        // guardian.wade-hbar.wader.eth and its first version.
        k = new string[](10);
        v = new string[](10);
        k[0] = "description";
        v[0] = "Guardian of the WADE / HBAR pool. Adds liquidity when the pool gets too thin for its trades, asks the team before anything big.";
        k[1] = "agent-latest";
        v[1] = "v1";
        k[2] = "agent-endpoint[web]";
        v[2] = string.concat(SITE, "#calls");
        k[3] = "hedera.account";
        v[3] = "0.0.11725703";
        k[4] = "hedera.decisions-topic";
        v[4] = "0.0.11730047";
        k[5] = "hedera.approvals-topic";
        v[5] = "0.0.11730048";
        k[6] = "rules.alone-up-to";
        v[6] = "5 HBAR";
        k[7] = "rules.per-move";
        v[7] = "10 HBAR";
        k[8] = "rules.per-day";
        v[8] = "30 HBAR";
        k[9] = "rules.max-in-pool";
        v[9] = "60% of the funds";
        r.setTexts(guardian, k, v);
        r.setText(guardian, "rules.taking-out", "always asks the team");
        r.setAddr(guardian, AGENT_EVM);

        k = new string[](3);
        v = new string[](3);
        k[0] = "description";
        v[0] = "Guardian v1, rules set on 4 Dec 2026: up to 5 HBAR alone, 10 per move, 30 a day, 60% of the funds in the pool at most, always asks before taking liquidity out.";
        k[1] = "version";
        v[1] = "1";
        k[2] = "hedera.decisions-topic";
        v[2] = "0.0.11730047";
        r.setTexts(guardianV1, k, v);
    }
}
