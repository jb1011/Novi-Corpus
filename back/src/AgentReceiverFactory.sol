// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";
import {AgentReceiver} from "./AgentReceiver.sol";
import {ILegalBodyFactoryReads} from "./interfaces/ILegalBodyFactoryReads.sol";
import {ITreasuryRecord} from "./interfaces/ITreasuryRecord.sol";

/// @title AgentReceiverFactory
/// @notice The creator of receiving contracts. It creates the receiving contract of a legal body,
///         once, at an address anyone can compute from this contract and the legal body alone
///         (`receiverOf`), before or after it is created. Only the guardian the legal body
///         factory records for the legal body can create it, by its own call. It holds the six
///         facts every receiving contract shares, which each one copies when it is created.
/// @dev    No owner, no admin, no setting, no pause, no fee and no upgrade. It has no payable
///         function and no function that moves a token. The guardian is read from the legal
///         body factory at the moment of each creation, never stored.
contract AgentReceiverFactory {
    // The immutables are named as the surface reads them, not in the immutables' case.

    /// The treasury record every receiving contract reads its legal body's treasury and agent
    /// key from. Set for life.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    ITreasuryRecord public immutable record;
    /// The legal body factory whose record names each legal body's guardian: the one the
    /// treasury record reads, `record.factory()`. Set for life.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    ILegalBodyFactoryReads public immutable legalBodyFactory;
    /// USDC. Set for life.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    address public immutable usdc;
    /// Circle Gateway's wallet contract. Set for life.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    address public immutable gatewayWallet;
    /// Circle Gateway's minter contract. Set for life.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    address public immutable gatewayMinter;
    /// This chain's number at the Gateway. Set for life.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    uint32 public immutable gatewayDomain;

    /// `guardian` created `receiver`, the receiving contract of `legalBody`.
    event ReceiverCreated(address indexed legalBody, address indexed receiver, address indexed guardian);

    /// The record's, USDC's or one of the Gateway contracts' address given to the constructor is
    /// zero.
    error ZeroAddress();
    /// The caller is not the guardian the legal body factory records for the legal body, or it
    /// records none.
    error NotGuardian();
    /// The legal body's receiving contract already exists.
    error AlreadyCreated();

    /// @param record_ The treasury record. Not zero. The legal body factory is read from it.
    /// @param usdc_ USDC. Not zero.
    /// @param gatewayWallet_ Circle Gateway's wallet contract. Not zero.
    /// @param gatewayMinter_ Circle Gateway's minter contract. Not zero.
    /// @param gatewayDomain_ This chain's number at the Gateway. Zero is a real domain, so it is
    ///        allowed.
    constructor(address record_, address usdc_, address gatewayWallet_, address gatewayMinter_, uint32 gatewayDomain_) {
        if (record_ == address(0) || usdc_ == address(0) || gatewayWallet_ == address(0) || gatewayMinter_ == address(0))
        {
            revert ZeroAddress();
        }
        record = ITreasuryRecord(record_);
        legalBodyFactory = ITreasuryRecord(record_).factory();
        usdc = usdc_;
        gatewayWallet = gatewayWallet_;
        gatewayMinter = gatewayMinter_;
        gatewayDomain = gatewayDomain_;
    }

    /// @notice Create the receiving contract of `legalBody`. Only the guardian the legal body
    ///         factory records for it now, by its own call; there is no signature path. Returns
    ///         its address, the one `receiverOf` gives.
    /// @dev    Reverts `NotGuardian` when the factory records no guardian for `legalBody`, which
    ///         is the case for every address it did not create, or when the caller is not that
    ///         guardian; `AlreadyCreated` when code is already at the address. Money sent to the
    ///         address before the creation is there for the first sweep.
    function create(address legalBody) external returns (address receiver) {
        (address guardian,,) = legalBodyFactory.bodyRecord(legalBody);
        if (guardian == address(0) || msg.sender != guardian) revert NotGuardian();
        (, bool created) = receiverOf(legalBody);
        if (created) revert AlreadyCreated();

        receiver = address(new AgentReceiver{salt: _salt(legalBody)}(legalBody));
        emit ReceiverCreated(legalBody, receiver, guardian);
    }

    /// @notice The address of `legalBody`'s receiving contract, and whether it is created: whether
    ///         code is at that address. The address is the same before and after the creation,
    ///         and depends only on this contract and `legalBody`.
    function receiverOf(address legalBody) public view returns (address receiver, bool created) {
        // forge-lint: disable-next-line(asm-keccak256)
        bytes32 initCodeHash = keccak256(abi.encodePacked(type(AgentReceiver).creationCode, abi.encode(legalBody)));
        receiver = Create2.computeAddress(_salt(legalBody), initCodeHash);
        created = receiver.code.length != 0;
    }

    /// @dev The CREATE2 salt of `legalBody`'s receiving contract: its address as a word.
    function _salt(address legalBody) private pure returns (bytes32) {
        return bytes32(uint256(uint160(legalBody)));
    }
}
