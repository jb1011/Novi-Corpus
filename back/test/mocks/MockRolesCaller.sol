// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice The custom condition Zodiac Roles v2.1.1 calls before a transaction of a Safe, as its
///         `ICustomCondition` declares it. Its `Enum.Operation` is a `uint8` in the ABI.
interface ICustomCondition {
    function check(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 location,
        uint256 size,
        bytes12 extra
    ) external view returns (bool success, bytes32 reason);
}

/// @notice A stand-in for the rule layer of a Safe. Like a Zodiac Roles instance it has an
///         `avatar()`, the Safe it pays from, here settable by anyone, and it asks a custom
///         condition before a payment the way Zodiac Roles asks it, here with every argument but
///         `extra` zero.
contract MockRolesCaller {
    address public avatar;

    constructor(address avatar_) {
        avatar = avatar_;
    }

    function setAvatar(address avatar_) external {
        avatar = avatar_;
    }

    /// @notice The answer of the custom condition at `record` for the grant `extra`.
    function ask(address record, bytes12 extra) external view returns (bool, bytes32) {
        return ICustomCondition(record).check(address(0), 0, "", 0, 0, 0, extra);
    }
}
