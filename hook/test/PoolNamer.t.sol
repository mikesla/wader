// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Deployers} from "@uniswap/v4-core/test/utils/Deployers.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {PoolPassport, INameRegistry} from "../src/PoolPassport.sol";
import {WaderResolver} from "../src/WaderResolver.sol";
import {PoolNamer, IPoolTexts} from "../src/PoolNamer.sol";

/// Stands in for an ENSv2 subregistry: one owner per label, unregister frees it.
contract MiniRegistry is INameRegistry {
    mapping(bytes32 => address) public holder;

    function register(string calldata label, address owner, address, address, uint256, uint64) external returns (uint256) {
        bytes32 k = keccak256(bytes(label));
        require(holder[k] == address(0), "taken");
        holder[k] = owner;
        return uint256(k);
    }

    function unregister(uint256 anyId) external {
        holder[bytes32(anyId)] = address(0);
    }
}

contract PoolNamerTest is Test, Deployers {
    PoolPassport passport;
    WaderResolver resolver;
    MiniRegistry registry;
    PoolNamer namer;
    PoolKey poolKey;
    PoolId id;
    string automatic;

    address constant AGENT = address(0xA6E7);
    address constant ALICE = address(0xA11CE);
    // namehash("pools.wader.eth")
    bytes32 constant PARENT = keccak256(
        abi.encodePacked(
            keccak256(abi.encodePacked(keccak256(abi.encodePacked(bytes32(0), keccak256("eth"))), keccak256("wader"))),
            keccak256("pools")
        )
    );

    function setUp() public {
        deployFreshManagerAndRouters();
        address flags = address(
            uint160(
                Hooks.AFTER_INITIALIZE_FLAG | Hooks.AFTER_ADD_LIQUIDITY_FLAG | Hooks.AFTER_REMOVE_LIQUIDITY_FLAG
                    | Hooks.AFTER_SWAP_FLAG
            ) ^ (0x4444 << 144)
        );
        deployCodeTo("PoolPassport.sol:PoolPassport", abi.encode(manager, address(this)), flags);
        passport = PoolPassport(flags);
        resolver = new WaderResolver(passport);
        registry = new MiniRegistry();
        namer = new PoolNamer(passport, registry, IPoolTexts(address(resolver)), PARENT, AGENT, address(this));

        MockERC20 a = new MockERC20("Wader Demo Token", "WADE", 18);
        MockERC20 b = new MockERC20("Demo Dollar", "dUSD", 18);
        (Currency c0, Currency c1) = address(a) < address(b)
            ? (Currency.wrap(address(a)), Currency.wrap(address(b)))
            : (Currency.wrap(address(b)), Currency.wrap(address(a)));
        (poolKey, id) = initPool(c0, c1, IHooks(address(passport)), 3000, SQRT_PRICE_1_1);
        automatic = passport.labelFor(poolKey);
    }

    function nodeOf(string memory label) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(PARENT, keccak256(bytes(label))));
    }

    function test_onlyWholePiecesOfTheAutomaticNameAreAllowed() public view {
        string memory auto_ = "wade-dusd-a3e7b995";
        assertTrue(namer.isPartOf("wade-dusd", auto_));
        assertTrue(namer.isPartOf("wade", auto_));
        assertTrue(namer.isPartOf("dusd", auto_));
        assertTrue(namer.isPartOf("dusd-a3e7b995", auto_));
        assertTrue(namer.isPartOf("wade-dusd-a3e7b995", auto_), "the full name too");
        assertFalse(namer.isPartOf("usdc-eth", auto_));
        assertFalse(namer.isPartOf("wade-usdc", auto_));
        assertFalse(namer.isPartOf("ade-du", auto_), "pieces must be whole");
        assertFalse(namer.isPartOf("wad", auto_));
        assertFalse(namer.isPartOf("dusd-wade", auto_), "in order");
        assertFalse(namer.isPartOf("wade-", auto_));
        assertFalse(namer.isPartOf("", auto_));
    }

    function test_aRequestOutsideTheRuleIsRefusedAtOnce() public {
        vm.expectRevert(abi.encodeWithSelector(PoolNamer.NotPartOfTheAutomaticName.selector, "usdc-eth", automatic));
        namer.request(id, "usdc-eth");
    }

    function test_anApprovedNameAnswersLiveFromTheHook() public {
        string memory short = bytes(automatic)[0] == "w" ? "wade-dusd" : "dusd-wade";
        vm.prank(ALICE);
        uint256 rid = namer.request(id, short);
        (,,, PoolNamer.Status pending) = namer.requests(rid);
        assertEq(uint256(pending), uint256(PoolNamer.Status.Pending));

        vm.prank(AGENT);
        namer.approve(rid);
        bytes32 node = nodeOf(short);
        assertEq(PoolId.unwrap(namer.poolOfNode(node)), PoolId.unwrap(id));
        assertEq(registry.holder(keccak256(bytes(short))), ALICE, "the requester holds the name");

        swap(poolKey, true, -1e15, ZERO_BYTES);
        assertEq(namer.text(node, "pool.trades-24h"), "1");
        assertEq(namer.text(node, "pool.full-name"), string.concat(automatic, ".pools.wader.eth"));
        // Through ENSIP-10, as a client would ask.
        bytes memory dns = abi.encodePacked(uint8(bytes(short).length), short, uint8(5), "pools", uint8(5), "wader", uint8(3), "eth", uint8(0));
        assertEq(abi.decode(namer.resolve(dns, abi.encodeWithSelector(0x3b3b57de, node)), (address)), address(passport));
    }

    function test_onlyTheAgentDecides() public {
        uint256 rid = namer.request(id, automatic);
        vm.expectRevert(PoolNamer.NotApprover.selector);
        namer.approve(rid);
        vm.expectRevert(PoolNamer.NotApprover.selector);
        namer.reject(rid, "no");
    }

    function test_aRejectedRequestStaysRejected() public {
        uint256 rid = namer.request(id, automatic);
        vm.startPrank(AGENT);
        namer.reject(rid, "the second token copies a known symbol");
        vm.expectRevert(PoolNamer.NotPending.selector);
        namer.approve(rid);
        vm.stopPrank();
    }

    function test_aTakenNameCannotBeGivenTwice() public {
        uint256 first = namer.request(id, automatic);
        uint256 second = namer.request(id, automatic);
        vm.startPrank(AGENT);
        namer.approve(first);
        vm.expectRevert(bytes("taken"));
        namer.approve(second);
        vm.stopPrank();
    }

    function test_theAgentCanTakeANameBack() public {
        uint256 rid = namer.request(id, automatic);
        vm.prank(AGENT);
        namer.approve(rid);
        bytes32 node = nodeOf(automatic);

        vm.prank(ALICE);
        vm.expectRevert(PoolNamer.NotApprover.selector);
        namer.revoke(node, "x");

        vm.prank(AGENT);
        namer.revoke(node, "liquidity was pulled out");
        assertEq(PoolId.unwrap(namer.poolOfNode(node)), bytes32(0));
        assertEq(namer.text(node, "pool.trades-24h"), "", "a revoked name says nothing");
        assertEq(registry.holder(keccak256(bytes(automatic))), address(0), "and the label is free again");
    }
}
