// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Address} from "@openzeppelin/contracts/utils/Address.sol";

/// @notice A contract account with no signing feature: it has no ERC-1271 `isValidSignature`,
///         so it can approve something only by calling. Its one function forwards a call from
///         its owner, the account that deployed it, and bubbles up the target's revert.
contract MockForwarder {
    address public immutable owner;

    constructor() {
        owner = msg.sender;
    }

    function forward(address target, bytes calldata data) external returns (bytes memory) {
        require(msg.sender == owner, "not owner");
        return Address.functionCall(target, data);
    }
}
