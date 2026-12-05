// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import {PoolPassport} from "../src/PoolPassport.sol";

/// @notice For the demo: plays a project that pulls most of the liquidity out of its pool, the
/// way a rug pull starts. The hook counts it, the pool's ENS light turns red, and the wader agent
/// takes the pool's checked name back on its next pass.
/// Takes AMOUNT (liquidity units, default 4000e18) out of the demo pool's main position, which
/// was put in through the test router by DemoPool, so the router holds it.
///
///   forge script script/PullLiquidity.s.sol --rpc-url <sepolia> --account <keystore> --sender <address> --broadcast
contract PullLiquidity is Script {
    PoolPassport constant PASSPORT = PoolPassport(0x7a9598b2b570FE6b5F578669a508dBc2914c5540);
    PoolModifyLiquidityTest constant ROUTER = PoolModifyLiquidityTest(0xFE2d6B16A7C65382006aaDAdD9B3762E8aCfbFe3);
    bytes32 constant POOL_ID = 0x71f6db79c40ddb0846152d7bb93e73cc9b9e6d34d69d326537c39ba8a6068994;
    // DemoPool's main position: 1200 ticks either side of the start tick, salt 0.
    int24 constant START_TICK = -29940;

    function run() external {
        uint256 amount = vm.envOr("AMOUNT", uint256(4000e18));
        PoolId id = PoolId.wrap(POOL_ID);
        (Currency c0, Currency c1, uint24 fee, int24 spacing, IHooks hooks) = PASSPORT.keyOf(id);
        PoolKey memory key = PoolKey(c0, c1, fee, spacing, hooks);
        require(PoolId.unwrap(key.toId()) == POOL_ID, "not the demo pool");

        (uint8 before,) = PASSPORT.status(id);
        vm.startBroadcast();
        ROUTER.modifyLiquidity(
            key,
            ModifyLiquidityParams({
                tickLower: START_TICK - 1200, tickUpper: START_TICK + 1200, liquidityDelta: -int256(amount), salt: 0
            }),
            ""
        );
        vm.stopBroadcast();

        (uint8 level, string memory why) = PASSPORT.status(id);
        console.log("light before", before);
        console.log("light now   ", level, why);
    }
}
