// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console} from "forge-std/Script.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {HookMiner} from "v4-periphery/test/shared/HookMiner.sol";
import {PoolPassport, INameRegistry} from "../src/PoolPassport.sol";
import {WaderResolver} from "../src/WaderResolver.sol";
import {PoolNamer, IPoolTexts} from "../src/PoolNamer.sol";
import {UpgradeNaming, ISubregistry} from "./UpgradeNaming.s.sol";

interface IRolesAndUnregister {
    function revokeRootRoles(uint256 roleBitmap, address account) external;
    function unregister(uint256 anyId) external;
}

/// @notice Moves wader.eth to PoolPassport v3, the hook with the traffic light (pool.status):
/// 1. deploys PoolPassport v3 (no automatic names) and a WaderResolver for it
/// 2. creates a fresh demo pool on it
/// 3. writes all records again, links wade-dusd.wader.eth to the new pool and points every
///    name, pools.wader.eth included, at the new resolver
/// 4. deploys PoolNamer v3 with the wader agent as the only approver, moves the pools registry
///    roles to it, and frees the old wade-dusd.pools.wader.eth (it points at the old pool), so
///    the name can be asked for again and checked by the agent on the new pool
///
///   forge script script/UpgradeStatus.s.sol --sig "upgradeStatus()" \
///     --rpc-url <sepolia> --account <keystore> --sender <address> --broadcast
contract UpgradeStatus is UpgradeNaming {
    address constant OLD_NAMER = 0x1D3190Aca2a806f2B883814d46EAf34200401e11;
    address constant AGENT = 0x274A26f6916DCa77FA92085bEE12655b7e3CF169;
    uint256 constant UNREGISTER = 1 << 12;

    function upgradeStatus() external {
        address me = msg.sender;
        bytes32 root = node(node(bytes32(0), "eth"), "wader");
        bytes32 poolsNode = node(root, "pools");

        ISubregistry a = ISubregistry(ETH_REGISTRY.getSubregistry("wader"));
        ISubregistry b = ISubregistry(a.getSubregistry("wade-hbar"));
        ISubregistry c = ISubregistry(b.getSubregistry("guardian"));
        ISubregistry pools = ISubregistry(a.getSubregistry("pools"));
        require(address(pools) != address(0), "run UpgradeNaming first");

        vm.startBroadcast();

        // 1. Hook v3 and its resolver.
        uint160 flags = uint160(
            Hooks.AFTER_INITIALIZE_FLAG | Hooks.AFTER_ADD_LIQUIDITY_FLAG | Hooks.AFTER_REMOVE_LIQUIDITY_FLAG
                | Hooks.AFTER_SWAP_FLAG
        );
        (address expected, bytes32 salt) =
            HookMiner.find(CREATE2_FACTORY, flags, type(PoolPassport).creationCode, abi.encode(address(MANAGER), me));
        PoolPassport passport = new PoolPassport{salt: salt}(MANAGER, me);
        require(address(passport) == expected, "hook landed at an unexpected address");
        WaderResolver r = new WaderResolver(passport);

        // 2. A fresh demo pool on it.
        PoolKey memory key = _demoPool(MANAGER, IHooks(address(passport)), me);
        PoolId id = key.toId();

        // 3. Records on the new resolver, and every name pointed at it.
        _fill(r, id);
        ETH_REGISTRY.setResolver(lh("wader"), address(r));
        a.setResolver(lh("wade-dusd"), address(r));
        a.setResolver(lh("wade-hbar"), address(r));
        a.setResolver(lh("pools"), address(r));
        b.setResolver(lh("guardian"), address(r));
        c.setResolver(lh("v1"), address(r));

        // 4. The checked names move to a namer that reads the new hook.
        PoolNamer namer = new PoolNamer(passport, INameRegistry(address(pools)), IPoolTexts(address(r)), poolsNode, AGENT, me);
        IRolesAndUnregister p = IRolesAndUnregister(address(pools));
        pools.grantRootRoles(REGISTRAR | UNREGISTER, address(namer));
        p.revokeRootRoles(REGISTRAR | UNREGISTER, OLD_NAMER);
        p.unregister(lh("wade-dusd"));

        vm.stopBroadcast();

        (uint8 level, string memory why) = passport.status(id);
        console.log("PoolPassport v3  ", address(passport));
        console.log("WaderResolver v3 ", address(r));
        console.log("PoolNamer v3     ", address(namer));
        console.log("pool id");
        console.logBytes32(PoolId.unwrap(id));
        console.log("automatic label  ", passport.labelFor(key));
        console.log("status           ", level, why);
    }
}
