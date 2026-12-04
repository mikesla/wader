// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Deployers} from "@uniswap/v4-core/test/utils/Deployers.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolPassport} from "../src/PoolPassport.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

contract PoolPassportTest is Test, Deployers {
    using StateLibrary for *;

    PoolPassport passport;
    PoolId id;

    function setUp() public {
        deployFreshManagerAndRouters();
        deployMintAndApprove2Currencies();

        // A hook's permissions are read from its address, so deploy it at one with the right bits.
        address flags = address(
            uint160(
                Hooks.AFTER_INITIALIZE_FLAG | Hooks.AFTER_ADD_LIQUIDITY_FLAG | Hooks.AFTER_REMOVE_LIQUIDITY_FLAG
                    | Hooks.AFTER_SWAP_FLAG
            ) ^ (0x4444 << 144)
        );
        deployCodeTo("PoolPassport.sol:PoolPassport", abi.encode(manager, address(this)), flags);
        passport = PoolPassport(flags);

        vm.warp(1_800_000_000);
        (key, id) = initPoolAndAddLiquidity(currency0, currency1, IHooks(address(passport)), 3000, SQRT_PRICE_1_1);
    }

    function test_tracksPoolFromInitialization() public view {
        (uint64 trackedSince,, uint64 totalSwaps, uint160 lastSqrtPriceX96) = passport.pools(id);
        assertEq(trackedSince, 1_800_000_000);
        assertEq(totalSwaps, 0);
        assertEq(lastSqrtPriceX96, SQRT_PRICE_1_1);
        (Currency c0, Currency c1, uint24 fee, int24 spacing,) = passport.keyOf(id);
        assertEq(Currency.unwrap(c0), Currency.unwrap(currency0));
        assertEq(Currency.unwrap(c1), Currency.unwrap(currency1));
        assertEq(fee, 3000);
        assertEq(spacing, key.tickSpacing);

        PoolPassport.Snapshot memory s = passport.snapshot(id, 24);
        assertEq(s.swaps, 0);
        assertEq(s.liquidityChanges, 1, "the liquidity added at setup");
        assertEq(s.lpFee, 3000);
    }

    function test_countsWhatTradersPayAndTake() public {
        // Exact input: pay 0.001 token0.
        BalanceDelta delta = swap(key, true, -1e15, ZERO_BYTES);
        uint256 received1 = uint256(int256(delta.amount1()));

        PoolPassport.Snapshot memory s = passport.snapshot(id, 24);
        assertEq(s.swaps, 1);
        assertEq(s.paidIn0, 1e15);
        assertEq(s.paidOut1, received1);
        assertEq(s.paidIn1, 0);
        assertEq(s.paidOut0, 0);
        assertEq(s.fees0, 1e15 * 3000 / 1_000_000);
        assertEq(s.fees1, 0);
        assertGt(s.maxMoveBps, 0);

        // The other way.
        swap(key, false, -2e15, ZERO_BYTES);
        s = passport.snapshot(id, 24);
        assertEq(s.swaps, 2);
        assertEq(s.paidIn1, 2e15);
        assertEq(s.fees1, 2e15 * 3000 / 1_000_000);
    }

    function test_recordsTheLargestSingleMove() public {
        swap(key, true, -1e13, ZERO_BYTES);
        uint32 small = passport.snapshot(id, 1).maxMoveBps;
        swap(key, true, -1e15, ZERO_BYTES);
        uint32 big = passport.snapshot(id, 1).maxMoveBps;
        assertGt(big, small);

        // The move matches what the pool's own price says.
        (uint160 before,,,) = manager.getSlot0(id);
        swap(key, false, -5e14, ZERO_BYTES);
        (uint160 afterSwap,,,) = manager.getSlot0(id);
        assertApproxEqAbs(passport.moveBps(before, afterSwap), _moveOfLastSwap(before, afterSwap), 1);
    }

    function test_neverChangesTheSwap() public {
        // The same swap in an identical pool without the hook gives the same result.
        (PoolKey memory plainKey,) = initPoolAndAddLiquidity(currency0, currency1, IHooks(address(0)), 3000, SQRT_PRICE_1_1);
        BalanceDelta withHook = swap(key, true, -1e16, ZERO_BYTES);
        BalanceDelta withoutHook = swap(plainKey, true, -1e16, ZERO_BYTES);
        assertEq(BalanceDelta.unwrap(withHook), BalanceDelta.unwrap(withoutHook));
    }

    function test_extraGasPerSwapIsSmall() public {
        (PoolKey memory plainKey,) = initPoolAndAddLiquidity(currency0, currency1, IHooks(address(0)), 3000, SQRT_PRICE_1_1);
        // Warm both pools up once so the measured swaps compare like with like.
        swap(key, true, -1e13, ZERO_BYTES);
        swap(plainKey, true, -1e13, ZERO_BYTES);

        uint256 start = gasleft();
        swap(key, true, -1e13, ZERO_BYTES);
        uint256 withHook = start - gasleft();
        start = gasleft();
        swap(plainKey, true, -1e13, ZERO_BYTES);
        uint256 withoutHook = start - gasleft();

        emit log_named_uint("extra gas per swap", withHook - withoutHook);
        assertLt(withHook - withoutHook, 40_000);
    }

    function test_windowsAndHourlySeries() public {
        swap(key, true, -1e15, ZERO_BYTES);
        vm.warp(block.timestamp + 3 hours);
        swap(key, true, -2e15, ZERO_BYTES);

        assertEq(passport.snapshot(id, 1).paidIn0, 2e15, "last hour only");
        assertEq(passport.snapshot(id, 4).paidIn0, 3e15, "both swaps");

        PoolPassport.Hour[] memory series = passport.hourly(id, 4);
        assertEq(series.length, 4);
        assertEq(series[0].paidIn0, 1e15, "oldest first");
        assertEq(series[1].swaps, 0);
        assertEq(series[2].swaps, 0);
        assertEq(series[3].paidIn0, 2e15);
        assertEq(series[3].hour, uint32(block.timestamp / 1 hours));
    }

    function test_oldHoursFallOutOfTheWindow() public {
        swap(key, true, -1e15, ZERO_BYTES);
        vm.warp(block.timestamp + 48 hours);
        PoolPassport.Snapshot memory s = passport.snapshot(id, 48);
        assertEq(s.swaps, 0, "48 hours later the first hour is gone");
        assertEq(s.totalSwaps, 1, "but the all-time count stays");

        // A new swap reuses the slot of the hour that left the window.
        swap(key, true, -3e15, ZERO_BYTES);
        assertEq(passport.snapshot(id, 1).paidIn0, 3e15);
    }

    function test_liquidityChangesAreCounted() public {
        modifyLiquidityRouter.modifyLiquidity(key, REMOVE_LIQUIDITY_PARAMS, ZERO_BYTES);
        assertEq(passport.snapshot(id, 1).liquidityChanges, 2);
    }

    function test_onlyThePoolManagerCanReport() public {
        vm.expectRevert(PoolPassport.NotPoolManager.selector);
        passport.afterInitialize(address(this), key, SQRT_PRICE_1_1, 0);
    }

    function test_unknownPoolIsRejected() public {
        vm.expectRevert(PoolPassport.PoolNotTracked.selector);
        passport.snapshot(PoolId.wrap(bytes32(uint256(1))), 24);
    }

    function test_moveBps() public view {
        // Price is the square of the root: a root 1% higher is a price about 2.01% higher.
        assertEq(passport.moveBps(1e9, 1e9), 0);
        assertEq(passport.moveBps(100e9, 101e9), 201);
        assertEq(passport.moveBps(101e9, 100e9), 197);
        assertEq(passport.moveBps(0, 1e9), 0);
    }

    // ---------------------------------------------------------------- the traffic light

    function _remove(int256 amount) internal {
        modifyLiquidityRouter.modifyLiquidity(
            key, ModifyLiquidityParams({tickLower: -120, tickUpper: 120, liquidityDelta: -amount, salt: 0}), ZERO_BYTES
        );
    }

    function _status() internal view returns (uint8 level, string memory why) {
        return passport.status(id);
    }

    function test_statusNewPoolIsWorthALook() public view {
        (uint8 level, string memory why) = _status();
        assertEq(level, 1);
        assertEq(why, "the pool is less than a day old");
    }

    function test_statusOkAfterADayOfTrading() public {
        vm.warp(vm.getBlockTimestamp() + 25 hours);
        swap(key, true, -1e15, ZERO_BYTES);
        (uint8 level, string memory why) = _status();
        assertEq(level, 0);
        assertEq(why, "nothing unusual in the last day");
    }

    function test_statusQuietDayIsWorthALook() public {
        vm.warp(vm.getBlockTimestamp() + 25 hours);
        (uint8 level, string memory why) = _status();
        assertEq(level, 1);
        assertEq(why, "no trades in the last day");
    }

    function test_statusSuddenPullIsDanger() public {
        vm.warp(vm.getBlockTimestamp() + 25 hours);
        swap(key, true, -1e15, ZERO_BYTES);
        _remove(0.4e18);
        (uint8 level, string memory why) = _status();
        assertEq(level, 2);
        assertEq(why, "40% of the liquidity was taken out in the last hour");
    }

    function test_statusSlowDrainIsCaughtToo() public {
        vm.warp(vm.getBlockTimestamp() + 25 hours);
        swap(key, true, -1e15, ZERO_BYTES);
        // Small bites, two hours apart: none of them alone looks like much.
        for (uint256 i = 0; i < 3; i++) {
            _remove(0.1e18);
            vm.warp(vm.getBlockTimestamp() + 2 hours);
        }
        (uint8 level, string memory why) = _status();
        assertEq(level, 1, "30% over the day");
        assertEq(why, "30% of the liquidity was taken out in the last day");
        for (uint256 i = 0; i < 3; i++) {
            _remove(0.1e18);
            vm.warp(vm.getBlockTimestamp() + 2 hours);
        }
        (level, why) = _status();
        assertEq(level, 2, "60% over the day");
        assertEq(why, "60% of the liquidity was taken out in the last day");
    }

    function test_statusEmptyPoolIsDanger() public {
        modifyLiquidityRouter.modifyLiquidity(key, REMOVE_LIQUIDITY_PARAMS, ZERO_BYTES);
        (uint8 level, string memory why) = _status();
        assertEq(level, 2);
        assertEq(why, "no liquidity left at the price");
    }

    function test_statusIgnoresPositionsAwayFromThePrice() public {
        vm.warp(vm.getBlockTimestamp() + 25 hours);
        swap(key, true, -1e15, ZERO_BYTES);
        ModifyLiquidityParams memory far = ModifyLiquidityParams({tickLower: 6000, tickUpper: 6060, liquidityDelta: 5e18, salt: 0});
        modifyLiquidityRouter.modifyLiquidity(key, far, ZERO_BYTES);
        far.liquidityDelta = -5e18;
        modifyLiquidityRouter.modifyLiquidity(key, far, ZERO_BYTES);
        (uint8 level,) = _status();
        assertEq(level, 0, "taking out a far-away position doesn't thin the pool");
        assertEq(passport.snapshot(id, 1).liquidityRemoved, 0);
    }

    function test_statusOldDrainLeavesTheWindow() public {
        vm.warp(vm.getBlockTimestamp() + 25 hours);
        _remove(0.6e18);
        vm.warp(vm.getBlockTimestamp() + 25 hours);
        swap(key, true, -1e15, ZERO_BYTES);
        (uint8 level,) = _status();
        assertEq(level, 0, "a day later it is history");
    }

    function _moveOfLastSwap(uint160 a, uint160 b) internal pure returns (uint32) {
        // Independent check in plain floating-point-free math on a smaller scale.
        uint256 ra = uint256(a) >> 32;
        uint256 rb = uint256(b) >> 32;
        uint256 pa = ra * ra;
        uint256 pb = rb * rb;
        uint256 diff = pb > pa ? pb - pa : pa - pb;
        return uint32(diff * 10_000 / pa);
    }
}
