// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {PoolPassport, INameRegistry} from "../src/PoolPassport.sol";
import {PoolNamer, IPoolTexts} from "../src/PoolNamer.sol";

interface IRegistryAdmin {
    function getSubregistry(string calldata label) external view returns (address);
    function grantRootRoles(uint256 roleBitmap, address account) external;
    function revokeRootRoles(uint256 roleBitmap, address account) external;
}

/// @notice Puts names under pools.wader.eth behind the agent's check:
/// - deploys PoolNamer, with the wader agent as the only approver
/// - lets it register and unregister in the pools registry
/// - turns off the hook's automatic naming and takes its registrar role away
///
///   forge script script/DeployNamer.s.sol --rpc-url <sepolia> --account <keystore> --sender <address> --broadcast
contract DeployNamer is Script {
    IRegistryAdmin constant ETH_REGISTRY = IRegistryAdmin(0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4);
    PoolPassport constant PASSPORT = PoolPassport(0xDCB62a3c6d9C5EAecFDABB0b04B24A84b8a41540);
    IPoolTexts constant RESOLVER = IPoolTexts(0x6c6182C98ae2D29aE1aC0cca1340975f80d9Ec95);
    address constant AGENT = 0x274A26f6916DCa77FA92085bEE12655b7e3CF169;

    uint256 constant REGISTRAR = 1 << 0;
    uint256 constant UNREGISTER = 1 << 12;

    function run() external {
        IRegistryAdmin wader = IRegistryAdmin(ETH_REGISTRY.getSubregistry("wader"));
        IRegistryAdmin pools = IRegistryAdmin(wader.getSubregistry("pools"));
        require(address(pools) != address(0), "run UpgradeNaming first");
        bytes32 poolsNode = keccak256(
            abi.encodePacked(
                keccak256(abi.encodePacked(keccak256(abi.encodePacked(bytes32(0), keccak256("eth"))), keccak256("wader"))),
                keccak256("pools")
            )
        );

        vm.startBroadcast();
        PoolNamer namer = new PoolNamer(PASSPORT, INameRegistry(address(pools)), RESOLVER, poolsNode, AGENT, msg.sender);
        pools.grantRootRoles(REGISTRAR | UNREGISTER, address(namer));
        PASSPORT.setNaming(INameRegistry(address(0)), address(0), bytes32(0));
        pools.revokeRootRoles(REGISTRAR, address(PASSPORT));
        vm.stopBroadcast();

        console.log("PoolNamer", address(namer));
    }
}
