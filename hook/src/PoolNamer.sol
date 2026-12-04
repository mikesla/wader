// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolPassport, INameRegistry} from "./PoolPassport.sol";

interface IUnregister {
    function unregister(uint256 anyId) external;
}

interface IPoolTexts {
    function poolText(PoolId pool, string memory key) external view returns (bool, string memory);
}

/// @title PoolNamer
/// @notice Short names for pools, checked before they are given out.
///
/// Every pool with the PoolPassport hook already has an automatic name such as
/// wade-dusd-a3e7b995.pools.wader.eth. Anyone may ask for a shorter one, but it has to be made of
/// whole pieces of the automatic name, in order: "wade-dusd", "wade" or "dusd" here, never
/// "usdc-eth". That rule is checked in this contract.
///
/// The rule can't tell a real token from one that only calls itself USDC, so a request waits for
/// the approver (the wader agent), which looks at the tokens and the pool, logs its reasons on
/// Hedera, and then approves or rejects. Approved names answer with the pool's live numbers.
///
/// The point is reputation: every name under pools.wader.eth was checked, and the agent can take
/// a name back later (for example after a rug pull), again with its reasons on Hedera. The full
/// automatic name goes through the same check as a short one.
contract PoolNamer {
    error NotApprover();
    error NotOwner();
    error UnknownPool();
    error NotPartOfTheAutomaticName(string label, string automatic);
    error NotPending();
    error UnsupportedRecord(bytes4 selector);
    error NotNamed();

    enum Status {
        None,
        Pending,
        Approved,
        Rejected
    }

    struct Request {
        PoolId pool;
        string label;
        address requester;
        Status status;
    }

    bytes4 private constant TEXT = 0x59d1d43c;
    bytes4 private constant ADDR = 0x3b3b57de;
    bytes4 private constant ADDR_COIN = 0xf1cb7e06;
    // Roles the requester gets on an approved name: transfer and renew, not the resolver.
    uint256 private constant NAME_ROLES = (1 << 28) | (1 << 16);

    PoolPassport public immutable passport;
    INameRegistry public immutable registry;
    IPoolTexts public immutable texts;
    bytes32 public immutable parent; // namehash of pools.wader.eth
    address public owner;
    address public approver;

    Request[] public requests;
    mapping(bytes32 node => PoolId) public poolOfNode;
    mapping(bytes32 node => uint256) public requestOfNode;
    mapping(bytes32 node => string) public labelOfNode;

    event NameRequested(uint256 indexed requestId, PoolId indexed pool, string label, address requester);
    event NameApproved(uint256 indexed requestId, bytes32 indexed node, string label);
    event NameRejected(uint256 indexed requestId, string reason);
    event NameRevoked(bytes32 indexed node, string label, string reason);

    constructor(PoolPassport _passport, INameRegistry _registry, IPoolTexts _texts, bytes32 _parent, address _approver, address _owner) {
        passport = _passport;
        registry = _registry;
        texts = _texts;
        parent = _parent;
        approver = _approver;
        owner = _owner;
    }

    function setApprover(address next) external {
        if (msg.sender != owner) revert NotOwner();
        approver = next;
    }

    // ---------------------------------------------------------------- requests

    /// @notice Asks for a short name for a pool. Checked against the automatic name right away.
    function request(PoolId pool, string calldata label) external returns (uint256 requestId) {
        string memory automatic = automaticLabel(pool);
        if (!isPartOf(label, automatic)) revert NotPartOfTheAutomaticName(label, automatic);
        requestId = requests.length;
        requests.push(Request(pool, label, msg.sender, Status.Pending));
        emit NameRequested(requestId, pool, label, msg.sender);
    }

    function approve(uint256 requestId) external {
        if (msg.sender != approver) revert NotApprover();
        Request storage r = requests[requestId];
        if (r.status != Status.Pending) revert NotPending();
        r.status = Status.Approved;
        // The registry refuses a name that is already taken; the whole call reverts then.
        registry.register(r.label, r.requester, address(0), address(this), NAME_ROLES, uint64(block.timestamp + 365 days));
        bytes32 node = keccak256(abi.encodePacked(parent, keccak256(bytes(r.label))));
        poolOfNode[node] = r.pool;
        requestOfNode[node] = requestId;
        labelOfNode[node] = r.label;
        emit NameApproved(requestId, node, r.label);
    }

    /// @notice Takes a name back, e.g. when its pool turned out to be a scam. The name stops
    /// resolving and its label becomes free again.
    function revoke(bytes32 node, string calldata reason) external {
        if (msg.sender != approver) revert NotApprover();
        string memory label = labelOfNode[node];
        if (bytes(label).length == 0) revert NotNamed();
        poolOfNode[node] = PoolId.wrap(bytes32(0));
        delete labelOfNode[node];
        IUnregister(address(registry)).unregister(uint256(keccak256(bytes(label))));
        emit NameRevoked(node, label, reason);
    }

    function reject(uint256 requestId, string calldata reason) external {
        if (msg.sender != approver) revert NotApprover();
        Request storage r = requests[requestId];
        if (r.status != Status.Pending) revert NotPending();
        r.status = Status.Rejected;
        emit NameRejected(requestId, reason);
    }

    function requestCount() external view returns (uint256) {
        return requests.length;
    }

    // ---------------------------------------------------------------- the rule

    function automaticLabel(PoolId pool) public view returns (string memory) {
        (Currency c0, Currency c1, uint24 fee, int24 spacing, IHooks hooks) = passport.keyOf(pool);
        if (address(hooks) == address(0)) revert UnknownPool();
        return passport.labelFor(PoolKey(c0, c1, fee, spacing, hooks));
    }

    /// True when `label` is one or more whole "-"-separated pieces of `automatic`, in order.
    function isPartOf(string memory label, string memory automatic) public pure returns (bool) {
        bytes memory l = bytes(label);
        bytes memory a = bytes(automatic);
        if (l.length == 0 || l.length > a.length) return false;
        for (uint256 start = 0; start + l.length <= a.length; start++) {
            // Must begin at the start of a piece and end at the end of one.
            if (start > 0 && a[start - 1] != "-") continue;
            uint256 end = start + l.length;
            if (end < a.length && a[end] != "-") continue;
            bool same = true;
            for (uint256 i = 0; i < l.length; i++) {
                if (l[i] != a[start + i]) {
                    same = false;
                    break;
                }
            }
            if (same && l[0] != "-" && l[l.length - 1] != "-") return true;
        }
        return false;
    }

    // ---------------------------------------------------------------- resolver for its names (ENSIP-10)

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x9061b923 || id == 0x01ffc9a7;
    }

    function resolve(bytes calldata name, bytes calldata data) external view returns (bytes memory) {
        bytes32 node = _namehash(name, 0);
        PoolId pool = poolOfNode[node];
        bytes4 selector = bytes4(data[:4]);
        if (selector == TEXT) {
            (, string memory key) = abi.decode(data[4:], (bytes32, string));
            return abi.encode(text(node, key));
        }
        address a = PoolId.unwrap(pool) == bytes32(0) ? address(0) : address(passport);
        if (selector == ADDR) return abi.encode(a);
        if (selector == ADDR_COIN) {
            (, uint256 coin) = abi.decode(data[4:], (bytes32, uint256));
            return abi.encode(coin == 60 && a != address(0) ? abi.encodePacked(a) : bytes(""));
        }
        revert UnsupportedRecord(selector);
    }

    function text(bytes32 node, string memory key) public view returns (string memory) {
        PoolId pool = poolOfNode[node];
        if (PoolId.unwrap(pool) == bytes32(0)) return "";
        bytes32 k = keccak256(bytes(key));
        if (k == keccak256("pool.full-name")) return string.concat(automaticLabel(pool), ".pools.wader.eth");
        if (k == keccak256("pool.id")) return _hex(PoolId.unwrap(pool));
        if (k == keccak256("pool.checked-by")) return "the wader agent, before the name was given out";
        (bool live, string memory value) = texts.poolText(pool, key);
        return live ? value : "";
    }

    function _namehash(bytes calldata name, uint256 offset) internal pure returns (bytes32) {
        uint256 len = uint8(name[offset]);
        if (len == 0) return bytes32(0);
        return keccak256(abi.encodePacked(_namehash(name, offset + 1 + len), keccak256(name[offset + 1:offset + 1 + len])));
    }

    function _hex(bytes32 v) internal pure returns (string memory) {
        bytes memory out = new bytes(66);
        bytes16 d = "0123456789abcdef";
        out[0] = "0";
        out[1] = "x";
        for (uint256 i = 0; i < 32; i++) {
            out[2 + 2 * i] = d[uint8(v[i]) >> 4];
            out[3 + 2 * i] = d[uint8(v[i]) & 0x0f];
        }
        return string(out);
    }
}
