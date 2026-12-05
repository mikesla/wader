// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Deployers} from "@uniswap/v4-core/test/utils/Deployers.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolPassport} from "../src/PoolPassport.sol";
import {WaderResolver} from "../src/WaderResolver.sol";

contract WaderResolverTest is Test, Deployers {
    PoolPassport passport;
    WaderResolver resolver;
    PoolId id;

    bytes constant ROOT = abi.encodePacked(uint8(5), "wader", uint8(3), "eth", uint8(0));
    bytes constant POOL = abi.encodePacked(uint8(9), "wade-dusd", uint8(5), "wader", uint8(3), "eth", uint8(0));
    bytes constant OTHER = abi.encodePacked(uint8(8), "guardian", uint8(5), "wader", uint8(3), "eth", uint8(0));

    function node(string memory label, bytes32 parent) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(parent, keccak256(bytes(label))));
    }

    bytes32 eth = node("eth", bytes32(0));
    bytes32 root = node("wader", eth);
    bytes32 poolNode = node("wade-dusd", root);

    function setUp() public {
        deployFreshManagerAndRouters();
        deployMintAndApprove2Currencies();
        address flags = address(
            uint160(
                Hooks.AFTER_INITIALIZE_FLAG | Hooks.AFTER_ADD_LIQUIDITY_FLAG | Hooks.AFTER_REMOVE_LIQUIDITY_FLAG
                    | Hooks.AFTER_SWAP_FLAG
            ) ^ (0x4444 << 144)
        );
        deployCodeTo("PoolPassport.sol:PoolPassport", abi.encode(manager, address(this)), flags);
        passport = PoolPassport(flags);
        vm.warp(1_800_000_000);
        vm.roll(100);
        (key, id) = initPoolAndAddLiquidity(currency0, currency1, IHooks(address(passport)), 3000, SQRT_PRICE_1_1);
        resolver = new WaderResolver(passport);
        resolver.linkPool(poolNode, id);
    }

    function textOf(bytes memory name, bytes32 n, string memory k) internal view returns (string memory) {
        return abi.decode(resolver.resolve(name, abi.encodeWithSelector(0x59d1d43c, n, k)), (string));
    }

    function test_namehashMatchesEns() public view {
        assertEq(resolver.namehash(ROOT, 0), root);
        assertEq(resolver.namehash(POOL, 0), poolNode);
        // Known value: namehash("eth").
        assertEq(eth, 0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae);
    }

    function test_isAWildcardResolver() public view {
        assertTrue(resolver.supportsInterface(0x9061b923));
        assertTrue(resolver.supportsInterface(0x01ffc9a7));
        assertFalse(resolver.supportsInterface(0x12345678));
    }

    function test_ownerRecordsOnTheRootName() public {
        resolver.setText(root, "description", "Looks after thin pools of small projects.");
        resolver.setAddr(root, address(0xBEEF));
        assertEq(textOf(ROOT, root, "description"), "Looks after thin pools of small projects.");
        assertEq(abi.decode(resolver.resolve(ROOT, abi.encodeWithSelector(0x3b3b57de, root)), (address)), address(0xBEEF));
        bytes memory coin = abi.decode(resolver.resolve(ROOT, abi.encodeWithSelector(0xf1cb7e06, root, 60)), (bytes));
        assertEq(coin, abi.encodePacked(address(0xBEEF)));
        assertEq(textOf(OTHER, node("guardian", root), "description"), "", "unset records are empty");
    }

    function test_poolNamesAnswerLiveFromTheHook() public {
        assertEq(textOf(POOL, poolNode, "pool.trades-24h"), "0");
        swap(key, true, -1e15, ZERO_BYTES);
        swap(key, false, -1e15, ZERO_BYTES);
        assertEq(textOf(POOL, poolNode, "pool.trades-24h"), "2");
        assertEq(textOf(POOL, poolNode, "pool.total-trades"), "2");
        assertEq(textOf(POOL, poolNode, "pool.tracked-since"), "1800000000");
        assertEq(textOf(POOL, poolNode, "pool.read-at-block"), "100");

        uint32 bps = passport.snapshot(id, 24).maxMoveBps;
        string memory pct = textOf(POOL, poolNode, "pool.biggest-move-24h");
        assertEq(pct, string.concat(vm.toString(bps / 100), ".", bps % 100 < 10 ? "0" : "", vm.toString(bps % 100), "%"));
        assertEq(
            textOf(POOL, poolNode, "description"),
            string.concat("Status: watch, the pool is less than a day old. Live from the pool's own hook: 2 trades in the last 24 hours, the biggest one moved the price ", pct, ". Read at block 100.")
        );
        // A pool name with no address of its own points at the hook.
        assertEq(abi.decode(resolver.resolve(POOL, abi.encodeWithSelector(0x3b3b57de, poolNode)), (address)), address(passport));
    }

    function test_trafficLightComesFromTheHook() public {
        assertEq(textOf(POOL, poolNode, "pool.status"), "watch");
        assertEq(textOf(POOL, poolNode, "pool.status-why"), "the pool is less than a day old");
        resolver.setText(poolNode, "pool.status", "ok");
        assertEq(textOf(POOL, poolNode, "pool.status"), "watch", "the owner can't paint it green");
    }

    function test_liveRecordsCannotBeOverwritten() public {
        resolver.setText(poolNode, "pool.trades-24h", "9999");
        resolver.setText(poolNode, "url", "https://example.test");
        assertEq(textOf(POOL, poolNode, "pool.trades-24h"), "0", "the hook wins");
        assertEq(textOf(POOL, poolNode, "url"), "https://example.test", "other keys come from the owner");
    }

    function test_dataRecords() public {
        resolver.setData(root, "accounts[11155111]", abi.encode(address(0xBEEF)));
        bytes memory got = abi.decode(resolver.resolve(ROOT, abi.encodeWithSignature("data(bytes32,string)", root, "accounts[11155111]")), (bytes));
        assertEq(got, abi.encode(address(0xBEEF)));
    }

    function test_onlyTheOwnerWrites() public {
        vm.prank(address(0xBAD));
        vm.expectRevert(WaderResolver.NotOwner.selector);
        resolver.setText(root, "description", "x");
    }

    function test_unknownRecordTypesRevert() public {
        vm.expectRevert(abi.encodeWithSelector(WaderResolver.UnsupportedRecord.selector, bytes4(0xbc1c58d1)));
        resolver.resolve(ROOT, abi.encodeWithSelector(0xbc1c58d1, root));
    }
}
