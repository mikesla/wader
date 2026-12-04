// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console} from "forge-std/Script.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {HookMiner} from "v4-periphery/test/shared/HookMiner.sol";
import {PoolPassport, INameRegistry} from "../src/PoolPassport.sol";
import {WaderResolver} from "../src/WaderResolver.sol";
import {DemoPool} from "./DemoPool.sol";
import {SetupNames} from "./SetupNames.s.sol";

interface INamingFactory {
    function deployProxy(address implementation, uint256 salt, bytes calldata data) external returns (address);
}

struct RoleGrant {
    address account;
    uint256 roleBitmap;
}

interface ISubregistry {
    function initialize(RoleGrant[] calldata grants) external;
    function setParent(address parent, string calldata label) external;
    function register(string calldata label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry)
        external
        returns (uint256);
    function grantRootRoles(uint256 roleBitmap, address account) external;
    function setResolver(uint256 anyId, address resolver) external;
    function getSubregistry(string calldata label) external view returns (address);
}

/// @notice Moves wader.eth to the naming hook:
/// 1. deploys PoolPassport v2 (names every new pool) and a WaderResolver for it
/// 2. adds pools.wader.eth with its own subregistry, where only the hook may register
/// 3. creates a fresh demo pool, which names itself as <tokens>-<id>.pools.wader.eth
/// 4. writes all records again, links wade-dusd.wader.eth to the new pool, and points
///    wader.eth and every name under it to the new resolver
///
///   forge script script/UpgradeNaming.s.sol --sig "upgrade()" \
///     --rpc-url <sepolia> --account <keystore> --sender <address> --broadcast
contract UpgradeNaming is SetupNames, DemoPool {
    IPoolManager constant MANAGER = IPoolManager(0xE03A1074c86CFeDd5C142C4F04F1a1536e203543); // Uniswap v4, Sepolia
    ISubregistry constant ETH_REGISTRY = ISubregistry(0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4);
    INamingFactory constant FACTORY = INamingFactory(0xDa70306C98E97eCe36F997a21368e53298572991);
    address constant USER_REGISTRY_IMPL = 0x0822d199699f0a9D378617817a1439663234a126;

    uint256 constant REGISTRAR = 1 << 0;
    uint256 constant ALL_REGISTRY_ROLES = ((1 << 0) | (1 << 8) | (1 << 12) | (1 << 16) | (1 << 20) | (1 << 24) | (1 << 28) | (1 << 36))
        | (((1 << 0) | (1 << 8) | (1 << 12) | (1 << 16) | (1 << 20) | (1 << 24) | (1 << 28) | (1 << 36)) << 128);
    uint256 constant OWNED = ((1 << 20) | (1 << 24) | (1 << 28) | (1 << 16)) | (((1 << 20) | (1 << 24) | (1 << 28) | (1 << 16)) << 128);

    function lh(string memory label) internal pure returns (uint256) {
        return uint256(keccak256(bytes(label)));
    }

    function upgrade() external {
        address me = msg.sender;
        bytes32 root = node(node(bytes32(0), "eth"), "wader");
        bytes32 poolsNode = node(root, "pools");

        // The registries made earlier by SetupSubnames.
        ISubregistry a = ISubregistry(ETH_REGISTRY.getSubregistry("wader"));
        ISubregistry b = ISubregistry(a.getSubregistry("wade-hbar"));
        ISubregistry c = ISubregistry(b.getSubregistry("guardian"));
        require(address(a) != address(0) && address(b) != address(0) && address(c) != address(0), "run SetupSubnames first");

        vm.startBroadcast();

        // 1. The naming hook and its resolver.
        uint160 flags = uint160(
            Hooks.AFTER_INITIALIZE_FLAG | Hooks.AFTER_ADD_LIQUIDITY_FLAG | Hooks.AFTER_REMOVE_LIQUIDITY_FLAG
                | Hooks.AFTER_SWAP_FLAG
        );
        (address expected, bytes32 salt) =
            HookMiner.find(CREATE2_FACTORY, flags, type(PoolPassport).creationCode, abi.encode(address(MANAGER), me));
        PoolPassport passport = new PoolPassport{salt: salt}(MANAGER, me);
        require(address(passport) == expected, "hook landed at an unexpected address");
        WaderResolver r = new WaderResolver(passport);

        // 2. pools.wader.eth with its own registry; only the hook may register there.
        RoleGrant[] memory grants = new RoleGrant[](1);
        grants[0] = RoleGrant(me, ALL_REGISTRY_ROLES);
        ISubregistry pools = ISubregistry(
            FACTORY.deployProxy(
                USER_REGISTRY_IMPL,
                uint256(keccak256(abi.encodePacked("wader.eth", "pools", block.chainid))),
                abi.encodeCall(ISubregistry.initialize, (grants))
            )
        );
        pools.setParent(address(a), "pools");
        a.register("pools", me, address(pools), address(r), OWNED, uint64(block.timestamp + 360 days));
        pools.grantRootRoles(REGISTRAR, address(passport));
        passport.setNaming(INameRegistry(address(pools)), address(r), poolsNode);

        // 3. A fresh demo pool; it names itself on creation.
        PoolKey memory key = _demoPool(MANAGER, IHooks(address(passport)), me);
        PoolId id = key.toId();

        // 4. Records on the new resolver, and every name pointed at it.
        _fill(r, id);
        ETH_REGISTRY.setResolver(lh("wader"), address(r));
        a.setResolver(lh("wade-dusd"), address(r));
        a.setResolver(lh("wade-hbar"), address(r));
        b.setResolver(lh("guardian"), address(r));
        c.setResolver(lh("v1"), address(r));

        vm.stopBroadcast();

        console.log("PoolPassport v2  ", address(passport));
        console.log("WaderResolver v2 ", address(r));
        console.log("pools registry   ", address(pools));
        console.log("pool id");
        console.logBytes32(PoolId.unwrap(id));
        console.log("automatic name   ", string.concat(passport.labelFor(key), ".pools.wader.eth"));
        console.log("named?           ", passport.nodeOfPool(id) != bytes32(0));
    }
}
