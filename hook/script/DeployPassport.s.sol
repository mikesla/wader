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
import {DemoPool} from "./DemoPool.sol";

/// @notice Deploys PoolPassport and a demo pool that behaves like a small project's thin pool:
/// a project token against a dollar token, little liquidity, and a few trades of different sizes.
///
/// Real network (the owner signs):
///   POOL_MANAGER=0x... forge script script/DeployPassport.s.sol \
///     --rpc-url <rpc> --account <keystore name> --sender <address> --broadcast
/// Local check: leave POOL_MANAGER unset and the script deploys its own PoolManager.
contract DeployPassport is DemoPool {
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
            HookMiner.find(CREATE2_FACTORY, flags, type(PoolPassport).creationCode, abi.encode(address(manager), me));
        PoolPassport passport = new PoolPassport{salt: salt}(manager, me);
        require(address(passport) == expected, "hook landed at an unexpected address");

        PoolKey memory key = _demoPool(manager, IHooks(address(passport)), me);

        vm.stopBroadcast();

        PoolId id = key.toId();
        PoolPassport.Snapshot memory s = passport.snapshot(id, 1);
        console.log("chain id        ", block.chainid);
        console.log("PoolManager     ", address(manager));
        console.log("PoolPassport    ", address(passport));
        console.log("pool id");
        console.logBytes32(PoolId.unwrap(id));
        console.log("swaps recorded  ", s.swaps);
        console.log("max move (bps)  ", s.maxMoveBps);
    }
}
