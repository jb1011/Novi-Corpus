// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ILegalBody
/// @notice What the factory calls on a legal body, for the life of the factory. Every version
///         of the legal body's code keeps it, with the same signatures and meanings. Through its
///         one-time step, a version keeps `guardian()` equal to the guardian the factory
///         records, and `agentId()` and `operatingAgreementHash()` unchanged. Otherwise the
///         factory refuses the move to it. A read that already failed before the move is not
///         compared. Every version must also keep `guardian()` and `operatingAgreementHash()`
///         readable afterwards: a change of guardian reads both, and a version whose read
///         reverts would block every change of guardian until an upgrade the current guardian
///         signs.
interface ILegalBody {
    /// @notice A body moves Active -> WindingDown -> Dissolved; a cancelled dissolution returns
    ///         it from WindingDown to Active. A later version may add a status after these three
    ///         and never renumbers them.
    enum Status { Active, WindingDown, Dissolved }

    /// @notice Set up a new body, once, through its proxy.
    /// @param registrar_              the contract that created the body and records its changes
    /// @param guardian_               the wallet that answers for the body
    /// @param amendmentDelay_         how long an amendment or a dissolution waits
    /// @param agentId_                the ERC-8004 identity the body is for
    /// @param operatingAgreementHash_ the fingerprint of the operating agreement it starts with
    function initialize(
        address registrar_,
        address guardian_,
        uint256 amendmentDelay_,
        uint256 agentId_,
        bytes32 operatingAgreementHash_
    ) external;

    function registrar() external view returns (address);
    function guardian() external view returns (address);
    function amendmentDelay() external view returns (uint256);
    function agentId() external view returns (uint256);
    function operatingAgreementHash() external view returns (bytes32);
    function status() external view returns (Status);

    /// @notice Replace the guardian wallet. Registrar only, in any status.
    function setGuardian(address newGuardian) external;

    /// @notice Schedule an amendment of the operating agreement. Registrar only, while Active.
    function scheduleOperatingAgreementUpdate(bytes32 newHash) external;

    /// @notice Execute a scheduled amendment once its delay has passed. Registrar only, while
    ///         Active.
    function executeOperatingAgreementUpdate(bytes32 newHash) external;

    /// @notice Move the body to `newImplementation` and run `data` on it. Registrar only, and
    ///         only through the body's proxy.
    function upgradeToAndCall(address newImplementation, bytes calldata data) external payable;

    /// @notice The number of the last initialisation step the body ran: 1 after creation, N
    ///         after the one-time step of version N.
    function initializedVersion() external view returns (uint64);
}
