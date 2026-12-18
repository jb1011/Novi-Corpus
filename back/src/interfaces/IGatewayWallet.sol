// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IGatewayWallet
/// @notice The three calls the receiving contract makes on Circle Gateway's wallet contract: the
///         balance it holds there, and the two steps of the exit that needs no Circle service.
interface IGatewayWallet {
    /// @notice The balance of `token` that `depositor` holds at the Gateway and has not started
    ///         to withdraw.
    function availableBalance(address token, address depositor) external view returns (uint256);

    /// @notice Moves `value` of the caller's available balance of `token` into its withdrawing
    ///         balance, adding to what is already there, and starts again the Gateway's wait
    ///         before that balance can be withdrawn. There is no cancel.
    function initiateWithdrawal(address token, uint256 value) external;

    /// @notice Pays the caller its withdrawing balance of `token`, once the Gateway's wait is over.
    function withdraw(address token) external;
}
