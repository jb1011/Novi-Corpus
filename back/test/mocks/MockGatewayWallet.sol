// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IGatewayWallet} from "../../src/interfaces/IGatewayWallet.sol";

/// @notice A stand-in for Circle Gateway's wallet contract, for one token. Per depositor it keeps
///         an available balance, and a withdrawing balance with the block from which it can be
///         withdrawn. As in Circle's verified source, starting a withdrawal adds to what is already
///         withdrawing and restarts the wait at `block.number + delay`, there is no cancel, and
///         `withdraw` pays the caller its whole withdrawing balance once that block is reached.
contract MockGatewayWallet is IGatewayWallet {
    IERC20 public immutable token;
    /// @dev The wait, in blocks.
    uint256 public immutable delay;

    mapping(address depositor => uint256) private _available;
    mapping(address depositor => uint256) private _withdrawing;
    mapping(address depositor => uint256) private _withdrawalBlock;

    error UnsupportedToken();
    error InsufficientBalance();
    error NoWithdrawingBalance();
    error WithdrawalNotYetAvailable();

    constructor(address token_, uint256 delay_) {
        token = IERC20(token_);
        delay = delay_;
    }

    /// @dev Takes `value` of the token from the caller and adds it to `depositor`'s available
    ///      balance, as a deposit or a batch of settled payments would.
    function credit(address depositor, uint256 value) external {
        require(token.transferFrom(msg.sender, address(this), value), "transferFrom");
        _available[depositor] += value;
    }

    function availableBalance(address token_, address depositor) external view returns (uint256) {
        return token_ == address(token) ? _available[depositor] : 0;
    }

    function withdrawingBalance(address token_, address depositor) external view returns (uint256) {
        return token_ == address(token) ? _withdrawing[depositor] : 0;
    }

    function withdrawalBlock(address token_, address depositor) external view returns (uint256) {
        return token_ == address(token) ? _withdrawalBlock[depositor] : 0;
    }

    function initiateWithdrawal(address token_, uint256 value) external {
        if (token_ != address(token)) revert UnsupportedToken();
        if (value == 0 || value > _available[msg.sender]) revert InsufficientBalance();
        _available[msg.sender] -= value;
        _withdrawing[msg.sender] += value;
        _withdrawalBlock[msg.sender] = block.number + delay;
    }

    function withdraw(address token_) external {
        if (token_ != address(token)) revert UnsupportedToken();
        uint256 value = _withdrawing[msg.sender];
        if (value == 0) revert NoWithdrawingBalance();
        if (block.number < _withdrawalBlock[msg.sender]) revert WithdrawalNotYetAvailable();
        _withdrawing[msg.sender] = 0;
        _withdrawalBlock[msg.sender] = 0;
        require(token.transfer(msg.sender, value), "transfer");
    }
}
