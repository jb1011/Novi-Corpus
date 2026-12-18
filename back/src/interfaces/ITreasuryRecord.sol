// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ILegalBodyFactoryReads} from "./ILegalBodyFactoryReads.sol";
import {ITextStore} from "./ITextStore.sol";

/// @title ITreasuryRecord
/// @notice What other contracts and outside readers read on the treasury record: the factory it
///         takes guardians from, the treasury of a legal body, its agent's key, and whether a
///         grant is in force, besides the two reads of its store of words.
interface ITreasuryRecord is ITextStore {
    /// @notice The legal body factory whose record names each legal body's guardian.
    function factory() external view returns (ILegalBodyFactoryReads);

    /// @notice The treasury both sides agree on: the one the guardian named, when that treasury
    ///         also accepted the legal body by its own call. Zero otherwise.
    function treasuryOf(address legalBody) external view returns (address);

    /// @notice The treasury the guardian named, whether or not it accepted. Zero when none is
    ///         named. Nothing that binds money reads this alone: read `treasuryOf`.
    function namedTreasuryOf(address legalBody) external view returns (address);

    /// @notice The key the legal body's agent signs with, as its guardian approved it. Zero when
    ///         none is named.
    function agentKeyOf(address legalBody) external view returns (address);

    /// @notice Whether the grant with this id is in force now. When it is not, `reason` says why,
    ///         checked in this order: "no grant" (no legal body is under the id), "removed",
    ///         "not started" (no text of it has started yet), "ended" (the text that has started
    ///         is past its last second). Zero when it is in force.
    function grantInForce(bytes12 id) external view returns (bool inForce, bytes32 reason);
}
