// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ILegalBodyFactoryReads} from "./ILegalBodyFactoryReads.sol";
import {ITextStore} from "./ITextStore.sol";

/// @title ITreasuryRecord
/// @notice What other contracts and outside readers read on the treasury record: the factory it
///         takes guardians from, the treasury of a legal body, its agent's key, whether a grant
///         is in force, and whether an agent signed an act under a grant in force, besides the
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

    /// @notice Whether the grant with this id is in force now. When it is not, `reason` says why,
    ///         checked in this order: "no grant" (no legal body is under the id), "removed",
    ///         "not started" (no text of it has started yet), "ended" (the text that has started
    ///         is past its last second). Zero when it is in force.
    function grantInForce(bytes12 id) external view returns (bool inForce, bytes32 reason);

    /// @notice Whether `signature` is the agent's signature of `act` under the grant `grantId`, in
    ///         force now, for a legal body the factory links to that agent: yes with the legal
    ///         body and the number of its agent, or no with the reason. The agent's key signs the
    ///         record's `actDigest(grantId, act)`, a typed message naming the grant's legal body
    ///         and number. When it is no, `reason` says why, checked in this order: the four
    ///         reasons of `grantInForce`, then "not linked", "no agent key", "agent is guardian",
    ///         "bad signature". Anything but a yes means "not proven", never "proven false". It
    ///         gives no answer, and reverts, when it is given too little gas or when an agent key
    ///         that is a contract fails to answer; a contract that asks passes a gas limit of its
    ///         own.
    function checkAct(bytes12 grantId, bytes32 act, bytes calldata signature)
        external
        view
        returns (bool ok, bytes32 reason, address legalBody, uint256 agentId);
}
