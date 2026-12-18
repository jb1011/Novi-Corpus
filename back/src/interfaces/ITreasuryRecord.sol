// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ILegalBodyFactoryReads} from "./ILegalBodyFactoryReads.sol";
import {ITextStore} from "./ITextStore.sol";

/// @title ITreasuryRecord
/// @notice What other contracts and outside readers read on the treasury record: the factory it
///         takes guardians from, the treasury of a legal body, and its agent's key, besides the
///         two reads of its store of words.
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
}
