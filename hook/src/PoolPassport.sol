// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

/// @title PoolPassport
/// @notice A Uniswap v4 hook that keeps a public health record of the pools that use it:
/// trades, volume, fees and price moves, hour by hour, plus liquidity changes.
/// It only counts. It never changes a fee, a price or a balance, and never rejects anything,
/// so a small project can show the state of its pool with numbers nobody, the project included,
/// can edit.
contract PoolPassport is IHooks {
    using StateLibrary for IPoolManager;

    error NotPoolManager();
    error HookNotImplemented();
    error PoolNotTracked();

    /// @notice How many hours of history are kept per pool.
    uint32 public constant WINDOW_HOURS = 48;

    IPoolManager public immutable poolManager;

    /// One hour of a pool's activity. Amounts are in each token's smallest unit.
    struct Hour {
        uint32 hour; // hours since the Unix epoch
        uint32 swaps;
        uint32 maxMoveBps; // largest price move caused by a single swap
        uint32 liquidityChanges;
        uint128 paidIn0; // what traders paid into the pool, fee included
        uint128 paidIn1;
        uint128 paidOut0; // what traders took out
        uint128 paidOut1;
        uint128 fees0; // LP fee on what was paid in
        uint128 fees1;
    }

    struct PoolRecord {
        uint64 trackedSince;
        uint64 lastSwapAt;
        uint64 totalSwaps;
        uint160 lastSqrtPriceX96;
    }

    /// The pool now and its totals over the last `hoursBack` hours.
    struct Snapshot {
        uint160 sqrtPriceX96;
        int24 tick;
        uint128 liquidity;
        uint24 lpFee;
        uint64 trackedSince;
        uint64 lastSwapAt;
        uint64 totalSwaps;
        uint32 hoursBack;
        uint32 swaps;
        uint32 maxMoveBps;
        uint32 liquidityChanges;
        uint256 paidIn0;
        uint256 paidIn1;
        uint256 paidOut0;
        uint256 paidOut1;
        uint256 fees0;
        uint256 fees1;
        uint256 blockNumber;
        uint256 timestamp;
    }

    event PoolTracked(PoolId indexed id, address currency0, address currency1, uint24 fee, int24 tickSpacing);

    mapping(PoolId => PoolRecord) public pools;
    /// @notice The key of each tracked pool, so a reader with only the pool id can find its tokens.
    mapping(PoolId => PoolKey) public keyOf;
    mapping(PoolId => Hour[WINDOW_HOURS]) internal history;

    constructor(IPoolManager _poolManager) {
        poolManager = _poolManager;
        Hooks.validateHookPermissions(this, getHookPermissions());
    }

    modifier onlyPoolManager() {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        _;
    }

    function getHookPermissions() public pure returns (Hooks.Permissions memory) {
        return Hooks.Permissions({
            beforeInitialize: false,
            afterInitialize: true,
            beforeAddLiquidity: false,
            afterAddLiquidity: true,
            beforeRemoveLiquidity: false,
            afterRemoveLiquidity: true,
            beforeSwap: false,
            afterSwap: true,
            beforeDonate: false,
            afterDonate: false,
            beforeSwapReturnDelta: false,
            afterSwapReturnDelta: false,
            afterAddLiquidityReturnDelta: false,
            afterRemoveLiquidityReturnDelta: false
        });
    }

    // ---------------------------------------------------------------- hooks

    function afterInitialize(address, PoolKey calldata key, uint160 sqrtPriceX96, int24)
        external
        onlyPoolManager
        returns (bytes4)
    {
        PoolId id = key.toId();
        keyOf[id] = key;
        pools[id] = PoolRecord({
            trackedSince: uint64(block.timestamp),
            lastSwapAt: 0,
            totalSwaps: 0,
            lastSqrtPriceX96: sqrtPriceX96
        });
        emit PoolTracked(
            id, Currency.unwrap(key.currency0), Currency.unwrap(key.currency1), key.fee, key.tickSpacing
        );
        return IHooks.afterInitialize.selector;
    }

    function afterSwap(address, PoolKey calldata key, SwapParams calldata, BalanceDelta delta, bytes calldata)
        external
        onlyPoolManager
        returns (bytes4, int128)
    {
        PoolId id = key.toId();
        (uint160 sqrtPriceX96,,, uint24 lpFee) = poolManager.getSlot0(id);
        PoolRecord storage pool = pools[id];
        Hour storage h = _currentHour(id);

        // The delta is the swapper's: negative means paid into the pool.
        int128 amount0 = delta.amount0();
        int128 amount1 = delta.amount1();
        if (amount0 < 0) {
            uint128 paid = uint128(-amount0);
            h.paidIn0 += paid;
            h.fees0 += uint128(FullMath.mulDiv(paid, lpFee, 1_000_000));
        } else {
            h.paidOut0 += uint128(amount0);
        }
        if (amount1 < 0) {
            uint128 paid = uint128(-amount1);
            h.paidIn1 += paid;
            h.fees1 += uint128(FullMath.mulDiv(paid, lpFee, 1_000_000));
        } else {
            h.paidOut1 += uint128(amount1);
        }

        uint32 move = moveBps(pool.lastSqrtPriceX96, sqrtPriceX96);
        if (move > h.maxMoveBps) h.maxMoveBps = move;
        h.swaps += 1;

        pool.lastSqrtPriceX96 = sqrtPriceX96;
        pool.lastSwapAt = uint64(block.timestamp);
        pool.totalSwaps += 1;
        return (IHooks.afterSwap.selector, 0);
    }

    function afterAddLiquidity(
        address,
        PoolKey calldata key,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external onlyPoolManager returns (bytes4, BalanceDelta) {
        _currentHour(key.toId()).liquidityChanges += 1;
        return (IHooks.afterAddLiquidity.selector, BalanceDeltaLibrary.ZERO_DELTA);
    }

    function afterRemoveLiquidity(
        address,
        PoolKey calldata key,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external onlyPoolManager returns (bytes4, BalanceDelta) {
        _currentHour(key.toId()).liquidityChanges += 1;
        return (IHooks.afterRemoveLiquidity.selector, BalanceDeltaLibrary.ZERO_DELTA);
    }

    // ---------------------------------------------------------------- reads

    /// @notice The pool now and its totals over the last `hoursBack` hours, current hour included.
    function snapshot(PoolId id, uint32 hoursBack) external view returns (Snapshot memory s) {
        PoolRecord memory pool = pools[id];
        if (pool.trackedSince == 0) revert PoolNotTracked();
        if (hoursBack == 0 || hoursBack > WINDOW_HOURS) hoursBack = WINDOW_HOURS;

        (s.sqrtPriceX96, s.tick,, s.lpFee) = poolManager.getSlot0(id);
        s.liquidity = poolManager.getLiquidity(id);
        s.trackedSince = pool.trackedSince;
        s.lastSwapAt = pool.lastSwapAt;
        s.totalSwaps = pool.totalSwaps;
        s.hoursBack = hoursBack;
        s.blockNumber = block.number;
        s.timestamp = block.timestamp;

        uint32 nowHour = uint32(block.timestamp / 1 hours);
        Hour[WINDOW_HOURS] storage all = history[id];
        for (uint32 i = 0; i < WINDOW_HOURS; i++) {
            Hour storage h = all[i];
            if (h.swaps == 0 && h.liquidityChanges == 0) continue;
            if (h.hour + hoursBack <= nowHour || h.hour > nowHour) continue;
            s.swaps += h.swaps;
            s.liquidityChanges += h.liquidityChanges;
            s.paidIn0 += h.paidIn0;
            s.paidIn1 += h.paidIn1;
            s.paidOut0 += h.paidOut0;
            s.paidOut1 += h.paidOut1;
            s.fees0 += h.fees0;
            s.fees1 += h.fees1;
            if (h.maxMoveBps > s.maxMoveBps) s.maxMoveBps = h.maxMoveBps;
        }
    }

    /// @notice The last `hoursBack` hours one by one, oldest first. Quiet hours come back as zeros.
    function hourly(PoolId id, uint32 hoursBack) external view returns (Hour[] memory series) {
        if (pools[id].trackedSince == 0) revert PoolNotTracked();
        if (hoursBack == 0 || hoursBack > WINDOW_HOURS) hoursBack = WINDOW_HOURS;
        series = new Hour[](hoursBack);
        uint32 nowHour = uint32(block.timestamp / 1 hours);
        for (uint32 i = 0; i < hoursBack; i++) {
            uint32 hour = nowHour - (hoursBack - 1 - i);
            Hour storage h = history[id][hour % WINDOW_HOURS];
            if (h.hour == hour) series[i] = h;
            else series[i].hour = hour;
        }
    }

    /// @notice Price move between two square-root prices, in basis points, capped at uint32.
    function moveBps(uint160 fromSqrtPriceX96, uint160 toSqrtPriceX96) public pure returns (uint32) {
        if (fromSqrtPriceX96 == 0) return 0;
        // Ratio of square roots scaled by 1e9; squared it is the price ratio scaled by 1e9.
        uint256 root = FullMath.mulDiv(toSqrtPriceX96, 1e9, fromSqrtPriceX96);
        if (root > type(uint128).max) return type(uint32).max;
        uint256 ratio = root * root / 1e9;
        uint256 diff = ratio > 1e9 ? ratio - 1e9 : 1e9 - ratio;
        uint256 bps = diff * 10_000 / 1e9;
        return bps > type(uint32).max ? type(uint32).max : uint32(bps);
    }

    // ---------------------------------------------------------------- internals

    function _currentHour(PoolId id) internal returns (Hour storage h) {
        uint32 hour = uint32(block.timestamp / 1 hours);
        h = history[id][hour % WINDOW_HOURS];
        if (h.hour != hour) {
            // The slot holds an hour that has left the window: start it over.
            delete history[id][hour % WINDOW_HOURS];
            h.hour = hour;
        }
    }

    // ---------------------------------------------------------------- unused hooks

    function beforeInitialize(address, PoolKey calldata, uint160) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function beforeAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function beforeRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function beforeSwap(address, PoolKey calldata, SwapParams calldata, bytes calldata)
        external
        pure
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        revert HookNotImplemented();
    }

    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }
}
