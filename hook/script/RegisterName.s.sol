// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";

interface IETHRegistrar {
    function makeCommitment(string calldata label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer)
        external
        view
        returns (bytes32);
    function commit(bytes32 commitment) external;
    function register(string calldata label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer)
        external
        returns (uint256 tokenId);
    function getRegisterPrice(string calldata label, uint64 duration, address paymentToken) external view returns (uint256 base, uint256 premium);
    function isAvailable(string calldata label) external view returns (bool);
}

interface IMockToken {
    function mint(address to, uint256 amount) external;
    function approve(address spender, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

/// @notice Registers wader.eth on ENSv2 (Sepolia) with WaderResolver as its resolver. Two steps,
/// at least 60 seconds apart:
///   RESOLVER=0x... NAME_SECRET=0x... forge script script/RegisterName.s.sol --sig "commit()" ...
///   RESOLVER=0x... NAME_SECRET=0x... forge script script/RegisterName.s.sol --sig "register()" ...
/// Both need the same RESOLVER and NAME_SECRET (any random 32 bytes).
contract RegisterName is Script {
    // ENSv2 on Sepolia, the set the Universal Resolver 0xeEeE...EeEe reads (checked on chain).
    IETHRegistrar constant REGISTRAR = IETHRegistrar(0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3);
    IMockToken constant USDC = IMockToken(0x240b0316Df57887DBBE58b586508b19e633a14aa);
    string constant LABEL = "wader";
    uint64 constant ONE_YEAR = 365 days;

    function commitment() internal view returns (bytes32) {
        return REGISTRAR.makeCommitment(LABEL, msg.sender, vm.envBytes32("NAME_SECRET"), address(0), vm.envAddress("RESOLVER"), ONE_YEAR, bytes32(0));
    }

    function commit() external {
        require(REGISTRAR.isAvailable(LABEL), "wader.eth is taken");
        bytes32 c = commitment();
        vm.startBroadcast();
        REGISTRAR.commit(c);
        vm.stopBroadcast();
        console.log("committed; run register() after 60 seconds");
    }

    function register() external {
        (uint256 base, uint256 premium) = REGISTRAR.getRegisterPrice(LABEL, ONE_YEAR, address(USDC));
        uint256 price = base + premium;
        vm.startBroadcast();
        if (USDC.balanceOf(msg.sender) < price) USDC.mint(msg.sender, price);
        USDC.approve(address(REGISTRAR), price);
        uint256 tokenId = REGISTRAR.register(LABEL, msg.sender, vm.envBytes32("NAME_SECRET"), address(0), vm.envAddress("RESOLVER"), ONE_YEAR, address(USDC), bytes32(0));
        vm.stopBroadcast();
        console.log("registered wader.eth, token", tokenId);
    }
}
