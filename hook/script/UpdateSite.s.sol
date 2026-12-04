// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script} from "forge-std/Script.sol";
import {WaderResolver} from "../src/WaderResolver.sol";

/// @notice Moves the site links in the records under wader.eth to a new address.
///
///   SITE=https://wader.live/ forge script script/UpdateSite.s.sol \
///     --rpc-url <sepolia> --account <keystore> --sender <address> --broadcast
contract UpdateSite is Script {
    WaderResolver constant RESOLVER = WaderResolver(0x2EfE24464fd4ca31C080DC6284578928B061512A);

    function node(bytes32 parent, string memory label) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(parent, keccak256(bytes(label))));
    }

    function run() external {
        string memory site = vm.envString("SITE");
        bytes32 root = node(node(bytes32(0), "eth"), "wader");
        bytes32 v4Pool = node(root, "wade-dusd");
        bytes32 hederaPool = node(root, "wade-hbar");
        bytes32 guardian = node(hederaPool, "guardian");

        string[] memory k = new string[](4);
        string[] memory v = new string[](4);
        k[0] = "url";
        v[0] = site;
        k[1] = "avatar";
        v[1] = string.concat(site, "avatar.svg");
        k[2] = "agent-endpoint[web]";
        v[2] = site;
        k[3] = "agent-endpoint[x402]";
        v[3] = string.concat(site, "report");

        vm.startBroadcast();
        RESOLVER.setTexts(root, k, v);
        RESOLVER.setText(v4Pool, "url", site);
        RESOLVER.setText(hederaPool, "url", site);
        RESOLVER.setText(guardian, "agent-endpoint[web]", string.concat(site, "#calls"));
        vm.stopBroadcast();
    }
}
