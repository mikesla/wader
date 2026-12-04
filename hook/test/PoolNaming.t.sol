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

/// Stands in for an ENSv2 subregistry: records what was registered, or refuses.
contract FakeRegistry is INameRegistry {
    bool public refuse;
    string public lastLabel;
    address public lastOwner;
    address public lastResolver;
    uint256 public lastRoles;

    function setRefuse(bool r) external {
        refuse = r;
    }

    function register(string calldata label, address owner, address, address resolver, uint256 roles, uint64)
        external
        returns (uint256)
    {
        require(!refuse, "taken");
        lastLabel = label;
        lastOwner = owner;
        lastResolver = resolver;
        lastRoles = roles;
        return 1;
    }
}

contract PoolNamingTest is Test, Deployers {
    PoolPassport passport;
    FakeRegistry registry;
    WaderResolver resolver;
    bytes32 constant PARENT = keccak256("pools.wader.eth (test parent)");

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
        registry = new FakeRegistry();
        resolver = new WaderResolver(passport);
        passport.setNaming(registry, address(resolver), PARENT);
    }

    function pair(string memory s0, string memory s1) internal returns (Currency, Currency) {
        MockERC20 a = new MockERC20("A", s0, 18);
        MockERC20 b = new MockERC20("B", s1, 18);
        return address(a) < address(b) ? (Currency.wrap(address(a)), Currency.wrap(address(b))) : (Currency.wrap(address(b)), Currency.wrap(address(a)));
    }

    function hex8(bytes32 id) internal pure returns (string memory) {
        bytes memory full = bytes(vm.toString(id));
        bytes memory out = new bytes(8);
        for (uint256 i = 0; i < 8; i++) out[i] = full[2 + i];
        return string(out);
    }

    function test_aNewPoolGetsANameFromItsTokensAndId() public {
        (Currency c0, Currency c1) = pair("WADE", "dUSD");
        (PoolKey memory k, PoolId id) = initPool(c0, c1, IHooks(address(passport)), 3000, SQRT_PRICE_1_1);
        string memory s0 = MockERC20(Currency.unwrap(c0)).symbol();
        string memory expected = string.concat(
            keccak256(bytes(s0)) == keccak256("WADE") ? "wade-dusd-" : "dusd-wade-", hex8(PoolId.unwrap(id))
        );
        assertEq(registry.lastLabel(), expected);
        assertEq(passport.labelFor(k), expected);
        assertEq(registry.lastOwner(), address(this), "the pool's creator owns the name");
        assertEq(registry.lastResolver(), address(resolver));
        assertEq(registry.lastRoles(), (1 << 28) | (1 << 16), "transfer and renew, not the resolver");

        bytes32 node = keccak256(abi.encodePacked(PARENT, keccak256(bytes(expected))));
        assertEq(PoolId.unwrap(passport.poolOfNode(node)), PoolId.unwrap(id));
        assertEq(passport.nodeOfPool(id), node);
        // The resolver answers the automatic name live from the hook.
        assertEq(resolver.text(node, "pool.trades-24h"), "0");
        assertEq(resolver.addrOf(node), address(passport));
    }

    function test_symbolsAreCleanedAndShortened() public {
        (Currency c0, Currency c1) = pair("Big Token!!_v2", "SUPERLONGSYMBOLNAME");
        (PoolKey memory k,) = initPool(c0, c1, IHooks(address(passport)), 3000, SQRT_PRICE_1_1);
        string memory label = passport.labelFor(k);
        bytes memory b = bytes(label);
        for (uint256 i = 0; i < b.length; i++) {
            bytes1 c = b[i];
            assertTrue((c >= 0x61 && c <= 0x7A) || (c >= 0x30 && c <= 0x39) || c == "-", "only a-z, 0-9 and -");
        }
        assertTrue(b.length <= 12 + 1 + 12 + 1 + 8);
    }

    function test_aRefusedNameNeverBlocksThePool() public {
        registry.setRefuse(true);
        (Currency c0, Currency c1) = pair("AAA", "BBB");
        (, PoolId id) = initPool(c0, c1, IHooks(address(passport)), 3000, SQRT_PRICE_1_1);
        (uint64 trackedSince,,,) = passport.pools(id);
        assertGt(trackedSince, 0, "the pool exists and is tracked");
        assertEq(passport.nodeOfPool(id), bytes32(0), "but has no name");
    }

    function test_onlyTheOwnerSetsUpNaming() public {
        vm.prank(address(0xBAD));
        vm.expectRevert(PoolPassport.NotOwner.selector);
        passport.setNaming(registry, address(resolver), PARENT);
    }

    function test_namingCanBeOff() public {
        passport.setNaming(INameRegistry(address(0)), address(0), bytes32(0));
        (Currency c0, Currency c1) = pair("CCC", "DDD");
        (, PoolId id) = initPool(c0, c1, IHooks(address(passport)), 3000, SQRT_PRICE_1_1);
        assertEq(passport.nodeOfPool(id), bytes32(0));
    }
}
