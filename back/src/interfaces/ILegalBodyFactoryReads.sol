// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ILegalBodyFactoryReads
/// @notice The three reads the treasury contracts make on the legal body factory.
/// @dev    The factory does not declare that it implements this interface: the treasury suites
///         run against the real factory behind it, which proves the shapes match.
interface ILegalBodyFactoryReads {
    /// @notice The factory's record of a legal body: its guardian, the delay of its amendments
    ///         and the version of the code it runs. All zero for an address the factory did not
    ///         create. The guardian here is the one that approves every write on the body's
    ///         lines in the treasury record.
    function bodyRecord(address legalBody) external view returns (address guardian, uint64 delay, uint32 version);

    /// @notice Whether the factory created `legalBody` and has not taken it back.
    function isLegalBody(address legalBody) external view returns (bool);

    /// @notice The legal body the agent with identity number `agentId` is linked to right now,
    ///         or address(0).
    function linkedLegalBody(uint256 agentId) external view returns (address);
}
