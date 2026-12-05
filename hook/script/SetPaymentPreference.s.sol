// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {WaderResolver} from "../src/WaderResolver.sol";

/// @notice ENSIP-31: tells payers what wader.eth takes. It's paid in HBAR on Hedera testnet (its
/// reports are sold over x402, see the agent-endpoint[x402] record). The record is an ENSIP-24
/// data record whose value is a list of ERC-7930 addresses; one entry here, a chain identifier
/// (no target address), which stands for that chain's native asset:
///   0x0001  version 1
///   0x0000  chain type eip155
///   0x02    chain reference is 2 bytes long
///   0x0128  chain 296, Hedera testnet
///   0x00    no target address: the native asset, HBAR
///
///   forge script script/SetPaymentPreference.s.sol --rpc-url <sepolia> --account <keystore> --sender <address> --broadcast
contract SetPaymentPreference is Script {
    WaderResolver constant RESOLVER = WaderResolver(0x81BD7d8E886bdd586e6e707fF9E4eC3a6525E954);
    bytes constant HBAR_ON_HEDERA_TESTNET = hex"0001000002012800";

    function run() external {
        bytes32 root = keccak256(abi.encodePacked(keccak256(abi.encodePacked(bytes32(0), keccak256("eth"))), keccak256("wader")));
        vm.startBroadcast();
        RESOLVER.setData(root, "payment-preference", HBAR_ON_HEDERA_TESTNET);
        vm.stopBroadcast();
        console.log("payment-preference set on wader.eth");
    }
}
