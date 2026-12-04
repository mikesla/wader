// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script} from "forge-std/Script.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

/// @notice A demo pool that behaves like a small project's thin pool: a project token against a
/// dollar token, little liquidity, and a few trades of different sizes. Call inside a broadcast.
abstract contract DemoPool is Script {
    // 1 WADE = 0.05 dUSD, roughly: tick -29960 is a price of about 0.05.
    int24 constant START_TICK = -29960;
    int24 constant TICK_SPACING = 60;
    uint24 constant FEE = 3000;

    function _demoPool(IPoolManager manager, IHooks hook, address me) internal returns (PoolKey memory key) {
        MockERC20 project = new MockERC20("Wader Demo Token", "WADE", 18);
        MockERC20 dollar = new MockERC20("Demo Dollar", "dUSD", 18);
        // Keep WADE first, so the automatic name reads wade-dusd-...: a token's place in the
        // pool follows its address, so make the dollar again until it lands after WADE.
        while (address(dollar) < address(project)) dollar = new MockERC20("Demo Dollar", "dUSD", 18);
        project.mint(me, 10_000_000 ether);
        dollar.mint(me, 1_000_000 ether);

        PoolModifyLiquidityTest liquidityRouter = new PoolModifyLiquidityTest(manager);
        PoolSwapTest swapRouter = new PoolSwapTest(manager);
        project.approve(address(liquidityRouter), type(uint256).max);
        dollar.approve(address(liquidityRouter), type(uint256).max);
        project.approve(address(swapRouter), type(uint256).max);
        dollar.approve(address(swapRouter), type(uint256).max);

        (Currency currency0, Currency currency1) = address(project) < address(dollar)
            ? (Currency.wrap(address(project)), Currency.wrap(address(dollar)))
            : (Currency.wrap(address(dollar)), Currency.wrap(address(project)));
        bool projectIsToken0 = Currency.unwrap(currency0) == address(project);
        // Price is token1 per token0; flip the tick when dUSD is token0.
        int24 startTick = projectIsToken0 ? START_TICK : -START_TICK;
        startTick = startTick / TICK_SPACING * TICK_SPACING;

        key = PoolKey(currency0, currency1, FEE, TICK_SPACING, hook);
        manager.initialize(key, TickMath.getSqrtPriceAtTick(startTick));

        // Thin on purpose: one modest position around the price, one wider and smaller.
        liquidityRouter.modifyLiquidity(
            key,
            ModifyLiquidityParams({
                tickLower: startTick - 1200, tickUpper: startTick + 1200, liquidityDelta: 6_000e18, salt: 0
            }),
            ""
        );
        liquidityRouter.modifyLiquidity(
            key,
            ModifyLiquidityParams({
                tickLower: startTick - 6000, tickUpper: startTick + 6000, liquidityDelta: 1_500e18, salt: bytes32(uint256(1))
            }),
            ""
        );

        // A few trades: small buys and sells, then one large buy of the project token.
        PoolSwapTest.TestSettings memory settings = PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false});
        int256[5] memory dollarsIn = [int256(5 ether), 12 ether, 0, 3 ether, 60 ether];
        int256[5] memory tokensIn = [int256(0), 0, 150 ether, 0, 0];
        for (uint256 i = 0; i < 5; i++) {
            bool payDollars = dollarsIn[i] != 0;
            bool zeroForOne = payDollars ? !projectIsToken0 : projectIsToken0;
            int256 amount = payDollars ? dollarsIn[i] : tokensIn[i];
            swapRouter.swap(
                key,
                SwapParams({
                    zeroForOne: zeroForOne,
                    amountSpecified: -amount,
                    sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
                }),
                settings,
                ""
            );
        }

    }
}
