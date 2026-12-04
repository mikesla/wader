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

/// A subregistry of ENSv2 that the hook may register names in.
interface INameRegistry {
    function register(string calldata label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry)
        external
        returns (uint256);
}

/// @title PoolPassport
/// @notice A Uniswap v4 hook that keeps a public health record of the pools that use it:
/// trades, volume, fees and price moves, hour by hour, plus liquidity changes.
/// It only counts. It never changes a fee, a price or a balance, and never rejects anything,
/// so a small project can show the state of its pool with numbers nobody, the project included,
/// can edit.
/// @notice When naming is set up, every new pool also gets an ENS name at creation, such as
/// wade-dusd-3f34f159.pools.wader.eth, owned by the pool's creator and answered by a resolver
/// that reads this hook. If naming fails for any reason, the pool is created all the same.
contract PoolPassport is IHooks {
    using StateLibrary for IPoolManager;

    error NotPoolManager();
    error HookNotImplemented();
    error PoolNotTracked();
    error NotOwner();

    /// @notice How many hours of history are kept per pool.
    uint32 public constant WINDOW_HOURS = 48;

    IPoolManager public immutable poolManager;

    /// @notice Can set up naming; nothing else.
    address public owner;
    INameRegistry public nameRegistry;
    address public nameResolver;
    bytes32 public nameParent; // namehash of the parent, e.g. pools.wader.eth
    /// @notice Which pool an automatic name stands for.
    mapping(bytes32 node => PoolId) public poolOfNode;
    mapping(PoolId => bytes32) public nodeOfPool;

    // ENSv2 roles the pool's creator gets on its name: transfer and renew, but not changing the
    // resolver, so the name keeps answering from this hook.
    uint256 private constant NAME_ROLES = (1 << 28) | (1 << 16);

    /// One hour of a pool's activity. Amounts are in each token's smallest unit.
    struct Hour {
        uint32 hour; // hours since the Unix epoch
        uint32 swaps;
        uint32 maxMoveBps; // largest price move caused by a single swap
        uint32 liquidityChanges;
        // Liquidity added and taken out by positions around the price at that moment: the
        // liquidity that actually holds the price. Far-away positions don't change the depth.
        uint128 liquidityAdded;
        uint128 liquidityRemoved;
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
        uint256 liquidityAdded;
        uint256 liquidityRemoved;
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
    event PoolNamed(PoolId indexed id, bytes32 indexed node, string label);
    event PoolNotNamed(PoolId indexed id, string label);

    mapping(PoolId => PoolRecord) public pools;
    /// @notice The key of each tracked pool, so a reader with only the pool id can find its tokens.
    mapping(PoolId => PoolKey) public keyOf;
    mapping(PoolId => Hour[WINDOW_HOURS]) internal history;

    constructor(IPoolManager _poolManager, address _owner) {
        poolManager = _poolManager;
        owner = _owner;
        Hooks.validateHookPermissions(this, getHookPermissions());
    }

    /// @notice Points new pools' names at `registry` (which must let this hook register) under
    /// the name whose namehash is `parent`, answered by `resolver`. Zero registry turns naming off.
    function setNaming(INameRegistry registry, address resolver, bytes32 parent) external {
        if (msg.sender != owner) revert NotOwner();
        nameRegistry = registry;
        nameResolver = resolver;
        nameParent = parent;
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

    function afterInitialize(address sender, PoolKey calldata key, uint160 sqrtPriceX96, int24)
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
        if (address(nameRegistry) != address(0)) _name(id, key, sender);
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
        ModifyLiquidityParams calldata params,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external onlyPoolManager returns (bytes4, BalanceDelta) {
        Hour storage h = _currentHour(key.toId());
        h.liquidityChanges += 1;
        h.liquidityAdded += _activeAmount(key.toId(), params);
        return (IHooks.afterAddLiquidity.selector, BalanceDeltaLibrary.ZERO_DELTA);
    }

    function afterRemoveLiquidity(
        address,
        PoolKey calldata key,
        ModifyLiquidityParams calldata params,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external onlyPoolManager returns (bytes4, BalanceDelta) {
        Hour storage h = _currentHour(key.toId());
        h.liquidityChanges += 1;
        h.liquidityRemoved += _activeAmount(key.toId(), params);
        return (IHooks.afterRemoveLiquidity.selector, BalanceDeltaLibrary.ZERO_DELTA);
    }

    /// How much of a liquidity change touches the price right now (zero if the range is elsewhere).
    function _activeAmount(PoolId id, ModifyLiquidityParams calldata params) internal view returns (uint128) {
        (, int24 tick,,) = poolManager.getSlot0(id);
        if (tick < params.tickLower || tick >= params.tickUpper) return 0;
        int256 d = params.liquidityDelta;
        return uint128(uint256(d < 0 ? -d : d));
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

        _sumHours(s, history[id], hoursBack);
    }

    function _sumHours(Snapshot memory s, Hour[WINDOW_HOURS] storage all, uint32 hoursBack) internal view {
        uint32 nowHour = uint32(block.timestamp / 1 hours);
        for (uint32 i = 0; i < WINDOW_HOURS; i++) {
            Hour storage h = all[i];
            if (h.swaps == 0 && h.liquidityChanges == 0) continue;
            if (h.hour + hoursBack <= nowHour || h.hour > nowHour) continue;
            s.swaps += h.swaps;
            s.liquidityChanges += h.liquidityChanges;
            s.liquidityAdded += h.liquidityAdded;
            s.liquidityRemoved += h.liquidityRemoved;
            s.paidIn0 += h.paidIn0;
            s.paidIn1 += h.paidIn1;
            s.paidOut0 += h.paidOut0;
            s.paidOut1 += h.paidOut1;
            s.fees0 += h.fees0;
            s.fees1 += h.fees1;
            if (h.maxMoveBps > s.maxMoveBps) s.maxMoveBps = h.maxMoveBps;
        }
    }

    /// @notice A traffic light for the pool, from what this hook saw: 0 ok, 1 worth a look,
    /// 2 danger, with the reason in plain words. Meant for anyone about to trade or to trust a
    /// name: it catches a sudden pull of liquidity and a slow drain over the day alike, because
    /// it adds up every removal near the price, however small.
    function status(PoolId id) external view returns (uint8 level, string memory why) {
        PoolRecord memory pool = pools[id];
        if (pool.trackedSince == 0) revert PoolNotTracked();
        uint128 liquidity = poolManager.getLiquidity(id);
        Snapshot memory lastHour;
        Snapshot memory lastDay;
        _sumHours(lastHour, history[id], 1);
        _sumHours(lastDay, history[id], 24);
        return health(liquidity, lastHour.liquidityRemoved, lastDay.liquidityRemoved, block.timestamp - pool.trackedSince, lastDay.swaps);
    }

    /// @notice The rules behind status(), on their own so anyone can check them.
    function health(uint128 liquidity, uint256 removedLastHour, uint256 removedLastDay, uint256 ageSeconds, uint32 tradesLastDay)
        public
        pure
        returns (uint8 level, string memory why)
    {
        if (liquidity == 0) return (2, "no liquidity left at the price");
        // Share of the liquidity that was there before the removals.
        uint256 hourPct = removedLastHour * 100 / (liquidity + removedLastHour);
        uint256 dayPct = removedLastDay * 100 / (liquidity + removedLastDay);
        if (hourPct >= 30) return (2, string.concat(_dec(hourPct), "% of the liquidity was taken out in the last hour"));
        if (dayPct >= 50) return (2, string.concat(_dec(dayPct), "% of the liquidity was taken out in the last day"));
        if (dayPct >= 20) return (1, string.concat(_dec(dayPct), "% of the liquidity was taken out in the last day"));
        if (ageSeconds < 1 days) return (1, "the pool is less than a day old");
        if (tradesLastDay == 0) return (1, "no trades in the last day");
        return (0, "nothing unusual in the last day");
    }

    function _dec(uint256 v) internal pure returns (string memory) {
        if (v == 0) return "0";
        bytes memory b;
        while (v > 0) {
            b = abi.encodePacked(bytes1(uint8(48 + v % 10)), b);
            v /= 10;
        }
        return string(b);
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

    // ---------------------------------------------------------------- naming

    /// The label for a pool: the two token symbols and the first 8 hex digits of its id,
    /// e.g. "wade-dusd-3f34f159". Symbols are cleaned to [a-z0-9]; one that is missing or
    /// unusable is left out.
    function labelFor(PoolKey memory key) public view returns (string memory) {
        bytes32 id = PoolId.unwrap(key.toId());
        string memory a = _symbol(Currency.unwrap(key.currency0));
        string memory b = _symbol(Currency.unwrap(key.currency1));
        string memory tail = _hex8(id);
        string memory head = bytes(a).length > 0 && bytes(b).length > 0 ? string.concat(a, "-", b, "-") : "";
        return string.concat(head, tail);
    }

    function _name(PoolId id, PoolKey calldata key, address creator) internal {
        string memory label = labelFor(key);
        try nameRegistry.register(label, creator, address(0), nameResolver, NAME_ROLES, uint64(block.timestamp + 365 days))
        returns (uint256) {
            bytes32 node = keccak256(abi.encodePacked(nameParent, keccak256(bytes(label))));
            poolOfNode[node] = id;
            nodeOfPool[id] = node;
            emit PoolNamed(id, node, label);
        } catch {
            emit PoolNotNamed(id, label);
        }
    }

    function _symbol(address token) internal view returns (string memory) {
        if (token == address(0)) return "eth";
        (bool ok, bytes memory out) = token.staticcall{gas: 50_000}(abi.encodeWithSignature("symbol()"));
        if (!ok || out.length < 64) return "";
        string memory raw;
        try this.decodeString(out) returns (string memory s) {
            raw = s;
        } catch {
            return "";
        }
        bytes memory src = bytes(raw);
        bytes memory dst = new bytes(src.length > 12 ? 12 : src.length);
        uint256 n;
        for (uint256 i = 0; i < src.length && n < dst.length; i++) {
            bytes1 c = src[i];
            if (c >= 0x41 && c <= 0x5A) c = bytes1(uint8(c) + 32); // A-Z to a-z
            if ((c >= 0x61 && c <= 0x7A) || (c >= 0x30 && c <= 0x39)) dst[n++] = c;
        }
        assembly {
            mstore(dst, n)
        }
        return string(dst);
    }

    /// @dev External so a malformed return value can be caught.
    function decodeString(bytes calldata data) external pure returns (string memory) {
        return abi.decode(data, (string));
    }

    function _hex8(bytes32 id) internal pure returns (string memory) {
        bytes memory out = new bytes(8);
        bytes16 digits = "0123456789abcdef";
        for (uint256 i = 0; i < 4; i++) {
            out[2 * i] = digits[uint8(id[i]) >> 4];
            out[2 * i + 1] = digits[uint8(id[i]) & 0x0f];
        }
        return string(out);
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
