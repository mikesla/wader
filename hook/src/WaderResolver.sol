// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolPassport} from "./PoolPassport.sol";

/// @title WaderResolver
/// @notice One resolver for wader.eth and every name under it (ENSIP-10 wildcard).
/// The agent's identity and its guardians are plain records the owner sets. Names that
/// stand for a Uniswap v4 pool answer with live numbers read from the pool's PoolPassport
/// hook at the moment of the lookup, so nobody, the owner included, can make them up.
contract WaderResolver {
    error NotOwner();
    error UnsupportedRecord(bytes4 selector);

    bytes4 private constant EXTENDED_RESOLVER = 0x9061b923; // ENSIP-10
    bytes4 private constant TEXT = 0x59d1d43c; // text(bytes32,string)
    bytes4 private constant ADDR = 0x3b3b57de; // addr(bytes32)
    bytes4 private constant ADDR_COIN = 0xf1cb7e06; // addr(bytes32,uint256)
    bytes4 private constant DATA = 0xecbfada3; // data(bytes32,string), ENSIP-24
    uint256 private constant ETH_COIN = 60;

    address public owner;
    PoolPassport public immutable passport;

    mapping(bytes32 node => mapping(string key => string)) private texts;
    mapping(bytes32 node => address) private addrs;
    mapping(bytes32 node => mapping(string key => bytes)) private datas;
    /// @notice Names that stand for a pool tracked by the hook.
    mapping(bytes32 node => PoolId) public poolOf;

    event TextChanged(bytes32 indexed node, string key, string value);
    event AddrChanged(bytes32 indexed node, address addr);
    event DataChanged(bytes32 indexed node, string indexed indexedKey, string key, bytes value);
    event PoolLinked(bytes32 indexed node, PoolId pool);

    constructor(PoolPassport _passport) {
        owner = msg.sender;
        passport = _passport;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    // ---------------------------------------------------------------- owner

    function setText(bytes32 node, string calldata key, string calldata value) external onlyOwner {
        texts[node][key] = value;
        emit TextChanged(node, key, value);
    }

    function setTexts(bytes32 node, string[] calldata keys, string[] calldata values) external onlyOwner {
        for (uint256 i = 0; i < keys.length; i++) {
            texts[node][keys[i]] = values[i];
            emit TextChanged(node, keys[i], values[i]);
        }
    }

    function setAddr(bytes32 node, address a) external onlyOwner {
        addrs[node] = a;
        emit AddrChanged(node, a);
    }

    function setData(bytes32 node, string calldata key, bytes calldata value) external onlyOwner {
        datas[node][key] = value;
        emit DataChanged(node, key, key, value);
    }

    function linkPool(bytes32 node, PoolId pool) external onlyOwner {
        poolOf[node] = pool;
        emit PoolLinked(node, pool);
    }

    function transferOwnership(address next) external onlyOwner {
        owner = next;
    }

    // ---------------------------------------------------------------- ENSIP-10

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == EXTENDED_RESOLVER || id == 0x01ffc9a7; // ERC-165
    }

    /// @param name the full name, DNS-encoded
    /// @param data an encoded record call, e.g. text(node, key)
    function resolve(bytes calldata name, bytes calldata data) external view returns (bytes memory) {
        bytes32 node = namehash(name, 0);
        bytes4 selector = bytes4(data[:4]);
        if (selector == TEXT) {
            (, string memory key) = abi.decode(data[4:], (bytes32, string));
            return abi.encode(text(node, key));
        }
        if (selector == ADDR) {
            return abi.encode(addrOf(node));
        }
        if (selector == ADDR_COIN) {
            (, uint256 coinType) = abi.decode(data[4:], (bytes32, uint256));
            address a = coinType == ETH_COIN ? addrOf(node) : address(0);
            return abi.encode(a == address(0) ? bytes("") : abi.encodePacked(a));
        }
        if (selector == DATA) {
            (, string memory key) = abi.decode(data[4:], (bytes32, string));
            return abi.encode(datas[node][key]);
        }
        revert UnsupportedRecord(selector);
    }

    /// @notice The pool a name stands for: linked by the owner (a nice name), or named by the
    /// hook itself when the pool was created (an automatic name). Zero if neither.
    function poolFor(bytes32 node) public view returns (PoolId) {
        PoolId pool = poolOf[node];
        if (PoolId.unwrap(pool) != bytes32(0)) return pool;
        return passport.poolOfNode(node);
    }

    /// @notice A text record: live from the hook for pool names, otherwise what the owner set.
    function text(bytes32 node, string memory key) public view returns (string memory) {
        PoolId pool = poolFor(node);
        if (PoolId.unwrap(pool) != bytes32(0)) {
            (bool live, string memory value) = poolText(pool, key);
            if (live) return value;
        }
        return texts[node][key];
    }

    function addrOf(bytes32 node) public view returns (address) {
        address a = addrs[node];
        if (a == address(0) && PoolId.unwrap(poolFor(node)) != bytes32(0)) return address(passport);
        return a;
    }

    // ---------------------------------------------------------------- live pool records

    /// Keys read from the hook. Anything else falls back to the owner's records.
    function poolText(PoolId pool, string memory key) public view returns (bool, string memory) {
        bytes32 k = keccak256(bytes(key));
        // The traffic light: ok / watch / danger, and why.
        if (k == keccak256("pool.status") || k == keccak256("pool.status-why")) {
            (uint8 level, string memory why) = passport.status(pool);
            if (k == keccak256("pool.status-why")) return (true, why);
            return (true, level == 0 ? "ok" : level == 1 ? "watch" : "danger");
        }
        if (
            k != keccak256("description") && k != keccak256("pool.trades-24h") && k != keccak256("pool.biggest-move-24h")
                && k != keccak256("pool.total-trades") && k != keccak256("pool.last-trade")
                && k != keccak256("pool.tracked-since") && k != keccak256("pool.liquidity-changes-24h")
                && k != keccak256("pool.tick") && k != keccak256("pool.read-at-block")
        ) return (false, "");

        PoolPassport.Snapshot memory s = passport.snapshot(pool, 24);
        if (k == keccak256("pool.trades-24h")) return (true, _u(s.swaps));
        if (k == keccak256("pool.biggest-move-24h")) return (true, _pct(s.maxMoveBps));
        if (k == keccak256("pool.total-trades")) return (true, _u(s.totalSwaps));
        if (k == keccak256("pool.last-trade")) return (true, _u(s.lastSwapAt));
        if (k == keccak256("pool.tracked-since")) return (true, _u(s.trackedSince));
        if (k == keccak256("pool.liquidity-changes-24h")) return (true, _u(s.liquidityChanges));
        if (k == keccak256("pool.tick")) return (true, _i(s.tick));
        if (k == keccak256("pool.read-at-block")) return (true, _u(s.blockNumber));
        // The description leads with the traffic light, so any ENS app that shows a description
        // (they all do) shows whether the pool is ok, worth a look, or being drained.
        (uint8 level, string memory why) = passport.status(pool);
        return (
            true,
            string.concat(
                "Status: ",
                level == 0 ? "ok" : level == 1 ? "watch" : "danger",
                ", ",
                why,
                ". Live from the pool's own hook: ",
                _u(s.swaps),
                " trades in the last 24 hours, the biggest one moved the price ",
                _pct(s.maxMoveBps),
                ". Read at block ",
                _u(s.blockNumber),
                "."
            )
        );
    }

    // ---------------------------------------------------------------- helpers

    /// Namehash of a DNS-encoded name starting at `offset`.
    function namehash(bytes calldata name, uint256 offset) public pure returns (bytes32) {
        uint256 len = uint8(name[offset]);
        if (len == 0) return bytes32(0);
        bytes32 label = keccak256(name[offset + 1:offset + 1 + len]);
        return keccak256(abi.encodePacked(namehash(name, offset + 1 + len), label));
    }

    function _u(uint256 v) internal pure returns (string memory) {
        if (v == 0) return "0";
        uint256 digits;
        for (uint256 t = v; t != 0; t /= 10) digits++;
        bytes memory out = new bytes(digits);
        for (; v != 0; v /= 10) out[--digits] = bytes1(uint8(48 + v % 10));
        return string(out);
    }

    function _i(int256 v) internal pure returns (string memory) {
        return v < 0 ? string.concat("-", _u(uint256(-v))) : _u(uint256(v));
    }

    /// Basis points as a percentage with two decimals, e.g. 1114 -> "11.14%".
    function _pct(uint256 bps) internal pure returns (string memory) {
        uint256 cents = bps % 100;
        return string.concat(_u(bps / 100), ".", cents < 10 ? "0" : "", _u(cents), "%");
    }
}
