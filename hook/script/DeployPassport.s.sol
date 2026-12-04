// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {HookMiner} from "v4-periphery/test/shared/HookMiner.sol";
import {PoolPassport} from "../src/PoolPassport.sol";

/// @notice Deploys PoolPassport and a demo pool that behaves like a small project's thin pool:
/// a project token against a dollar token, little liquidity, and a few trades of different sizes.
///
/// Real network (the owner signs):
///   POOL_MANAGER=0x... forge script script/DeployPassport.s.sol \
///     --rpc-url <rpc> --account <keystore name> --sender <address> --broadcast
/// Local check: leave POOL_MANAGER unset and the script deploys its own PoolManager.
contract DeployPassport is Script {
    // 1 WADE = 0.05 dUSD, roughly: tick -29960 is a price of about 0.05.
    int24 constant START_TICK = -29960;
    int24 constant TICK_SPACING = 60;
    uint24 constant FEE = 3000;

    function run() external {
        address me = msg.sender;
        address managerAddress = vm.envOr("POOL_MANAGER", address(0));

        vm.startBroadcast();

        IPoolManager manager =
            managerAddress == address(0) ? IPoolManager(address(new PoolManager(me))) : IPoolManager(managerAddress);

        // The hook's permissions are read from the low bits of its address.
        uint160 flags = uint160(
            Hooks.AFTER_INITIALIZE_FLAG | Hooks.AFTER_ADD_LIQUIDITY_FLAG | Hooks.AFTER_REMOVE_LIQUIDITY_FLAG
                | Hooks.AFTER_SWAP_FLAG
        );
        (address expected, bytes32 salt) =
            HookMiner.find(CREATE2_FACTORY, flags, type(PoolPassport).creationCode, abi.encode(address(manager)));
        PoolPassport passport = new PoolPassport{salt: salt}(manager);
        require(address(passport) == expected, "hook landed at an unexpected address");

        MockERC20 project = new MockERC20("Wader Demo Token", "WADE", 18);
        MockERC20 dollar = new MockERC20("Demo Dollar", "dUSD", 18);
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

        PoolKey memory key = PoolKey(currency0, currency1, FEE, TICK_SPACING, IHooks(address(passport)));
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

        vm.stopBroadcast();

        PoolId id = key.toId();
        PoolPassport.Snapshot memory s = passport.snapshot(id, 1);
        console.log("chain id        ", block.chainid);
        console.log("PoolManager     ", address(manager));
        console.log("PoolPassport    ", address(passport));
        console.log("WADE            ", address(project));
        console.log("dUSD            ", address(dollar));
        console.log("liquidity router", address(liquidityRouter));
        console.log("swap router     ", address(swapRouter));
        console.log("pool id");
        console.logBytes32(PoolId.unwrap(id));
        console.log("swaps recorded  ", s.swaps);
        console.log("max move (bps)  ", s.maxMoveBps);
    }
}
