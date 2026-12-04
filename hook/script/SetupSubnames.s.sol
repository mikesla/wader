// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";

interface IVerifiableFactory {
    function deployProxy(address implementation, uint256 salt, bytes calldata data) external returns (address);
}

struct Grant {
    address account;
    uint256 roleBitmap;
}

interface IUserRegistry {
    function initialize(Grant[] calldata grants) external;
    function setParent(address parent, string calldata label) external;
    function register(string calldata label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry)
        external
        returns (uint256);
}

interface IETHRegistry {
    function setSubregistry(uint256 anyId, address registry) external;
}

/// @notice Turns the names under wader.eth into real ENSv2 names: each level gets its own
/// subregistry (a UserRegistry deployed through ENS's VerifiableFactory), and every subname is
/// a token with an owner, roles and an expiry. All of them keep WaderResolver, so pool names
/// still answer live from the hook.
///
///   wader.eth            -> registry A: wade-dusd, wade-hbar
///   wade-hbar.wader.eth  -> registry B: guardian
///   guardian.wade-hbar   -> registry C: v1
///
///   RESOLVER=0x... forge script script/SetupSubnames.s.sol --rpc-url <sepolia> --account <keystore> --sender <address> --broadcast
contract SetupSubnames is Script {
    // ENSv2 on Sepolia (the set the Universal Resolver 0xeEeE...EeEe reads; checked on chain).
    IETHRegistry constant ETH_REGISTRY = IETHRegistry(0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4);
    IVerifiableFactory constant FACTORY = IVerifiableFactory(0xDa70306C98E97eCe36F997a21368e53298572991);
    address constant USER_REGISTRY_IMPL = 0x0822d199699f0a9D378617817a1439663234a126;

    // Roles from ENS's RegistryRolesLib; each admin role is the base role shifted by 128.
    uint256 constant REGISTRAR = 1 << 0;
    uint256 constant SET_PARENT = 1 << 8;
    uint256 constant UNREGISTER = 1 << 12;
    uint256 constant RENEW = 1 << 16;
    uint256 constant SET_SUBREGISTRY = 1 << 20;
    uint256 constant SET_RESOLVER = 1 << 24;
    uint256 constant CAN_TRANSFER = 1 << 28;
    uint256 constant SET_URI = 1 << 36;

    function withAdmin(uint256 roles) internal pure returns (uint256) {
        return roles | (roles << 128);
    }

    function newRegistry(address owner, address parent, string memory label) internal returns (IUserRegistry r) {
        Grant[] memory grants = new Grant[](1);
        grants[0] = Grant(owner, withAdmin(REGISTRAR | SET_PARENT | UNREGISTER | RENEW | SET_SUBREGISTRY | SET_RESOLVER | CAN_TRANSFER | SET_URI));
        uint256 salt = uint256(keccak256(abi.encodePacked("wader.eth", label, block.chainid)));
        r = IUserRegistry(FACTORY.deployProxy(USER_REGISTRY_IMPL, salt, abi.encodeCall(IUserRegistry.initialize, (grants))));
        r.setParent(parent, label);
    }

    function run() external {
        address me = msg.sender;
        address resolver = vm.envAddress("RESOLVER");
        uint64 expiry = uint64(block.timestamp + 360 days);
        // What the owner of each subname may do with it.
        uint256 owned = withAdmin(SET_SUBREGISTRY | SET_RESOLVER | CAN_TRANSFER | RENEW);

        vm.startBroadcast();
        IUserRegistry a = newRegistry(me, address(ETH_REGISTRY), "wader");
        ETH_REGISTRY.setSubregistry(uint256(keccak256("wader")), address(a));

        a.register("wade-dusd", me, address(0), resolver, owned, expiry);

        IUserRegistry b = newRegistry(me, address(a), "wade-hbar");
        a.register("wade-hbar", me, address(b), resolver, owned, expiry);

        IUserRegistry c = newRegistry(me, address(b), "guardian");
        b.register("guardian", me, address(c), resolver, owned, expiry);
        c.register("v1", me, address(0), resolver, owned, expiry);
        vm.stopBroadcast();

        console.log("registry for wader.eth          ", address(a));
        console.log("registry for wade-hbar.wader.eth", address(b));
        console.log("registry for guardian.wade-hbar ", address(c));
    }
}
