// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console} from "forge-std/Script.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolPassport, INameRegistry} from "../src/PoolPassport.sol";
import {WaderResolver} from "../src/WaderResolver.sol";
import {PoolNamer, IPoolTexts} from "../src/PoolNamer.sol";
import {UpgradeNaming, ISubregistry} from "./UpgradeNaming.s.sol";

interface IRolesAndUnregister {
    function revokeRootRoles(uint256 roleBitmap, address account) external;
    function unregister(uint256 anyId) external;
}

/// @notice Same hook and pool, new resolver whose live description leads with the traffic light
/// ("Status: danger, 53% of the liquidity was taken out..."), so any ENS app shows it:
/// 1. deploys the new WaderResolver for PoolPassport v3 and writes all records again
/// 2. points every name under wader.eth at it
/// 3. deploys a PoolNamer that reads it, moves the pools registry roles to it, and frees
///    wade-dusd.pools.wader.eth so it can be asked for and checked again
///
///   forge script script/UpgradeDescription.s.sol --sig "upgradeDescription()" \
///     --rpc-url <sepolia> --account <keystore> --sender <address> --broadcast
contract UpgradeDescription is UpgradeNaming {
    PoolPassport constant PASSPORT_V3 = PoolPassport(0x7a9598b2b570FE6b5F578669a508dBc2914c5540);
    bytes32 constant POOL_ID = 0x71f6db79c40ddb0846152d7bb93e73cc9b9e6d34d69d326537c39ba8a6068994;
    address constant OLD_NAMER = 0x0dF0105a8ea9b1c67aaF5b3F25F4564e45c78000;
    address constant AGENT = 0x274A26f6916DCa77FA92085bEE12655b7e3CF169;
    uint256 constant UNREGISTER = 1 << 12;

    function upgradeDescription() external {
        address me = msg.sender;
        bytes32 root = node(node(bytes32(0), "eth"), "wader");
        bytes32 poolsNode = node(root, "pools");

        ISubregistry a = ISubregistry(ETH_REGISTRY.getSubregistry("wader"));
        ISubregistry b = ISubregistry(a.getSubregistry("wade-hbar"));
        ISubregistry c = ISubregistry(b.getSubregistry("guardian"));
        ISubregistry pools = ISubregistry(a.getSubregistry("pools"));
        require(address(pools) != address(0), "run UpgradeNaming first");

        vm.startBroadcast();

        // 1. The new resolver, with every record written again.
        WaderResolver r = new WaderResolver(PASSPORT_V3);
        PoolId id = PoolId.wrap(POOL_ID);
        _fill(r, id);

        // 2. Every name pointed at it.
        ETH_REGISTRY.setResolver(lh("wader"), address(r));
        a.setResolver(lh("wade-dusd"), address(r));
        a.setResolver(lh("wade-hbar"), address(r));
        a.setResolver(lh("pools"), address(r));
        b.setResolver(lh("guardian"), address(r));
        c.setResolver(lh("v1"), address(r));

        // 3. Checked names move to a namer that reads the new resolver.
        PoolNamer namer = new PoolNamer(PASSPORT_V3, INameRegistry(address(pools)), IPoolTexts(address(r)), poolsNode, AGENT, me);
        IRolesAndUnregister p = IRolesAndUnregister(address(pools));
        pools.grantRootRoles(REGISTRAR | UNREGISTER, address(namer));
        p.revokeRootRoles(REGISTRAR | UNREGISTER, OLD_NAMER);
        p.unregister(lh("wade-dusd"));

        vm.stopBroadcast();

        console.log("WaderResolver v4 ", address(r));
        console.log("PoolNamer v4     ", address(namer));
        console.log("description      ", r.text(node(root, "wade-dusd"), "description"));
    }
}
