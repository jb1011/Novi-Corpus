// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ILegalBodyVersion
/// @notice What every version of the legal body's code after the first implements besides
///         ILegalBody: the one-time step that brings a body's storage to that version.
/// @dev    A version implements ILegalBody and this interface, and names both, so the compiler
///         checks its `migrate` against the signature below. A version that inherits LegalBody
///         names ILegalBody through LegalBody and lists this interface beside it.
///         A version keeps everything ILegalBody declares, with the same signatures and
///         meanings. It may add a status after the existing three and never renumbers them: the
///         factory treats any status it does not know as not Active.
interface ILegalBodyVersion {
    /// @notice The one-time step that brings a body's storage to this version. The factory
    ///         calls it inside the upgrade itself, so the two are one atomic step.
    /// @dev    Implement it as `onlyRegistrar reinitializer(N)`, N being the number the factory
    ///         lists this version under, even when there is nothing to set. The factory checks
    ///         the body's initialisation counter after the upgrade and refuses any other
    ///         number. After the step the body must still name the guardian the factory
    ///         records, the same agent, the same fingerprint and the same status, or the factory
    ///         refuses the move with `VersionBrokeBody`: the step never changes a body's status.
    ///         Versions can be skipped, so the step is cumulative: run every earlier version's
    ///         step that `fromVersion` has not had. The step never swallows a failed inner call:
    ///         if anything it calls fails, the step reverts, and the upgrade with it.
    /// @param fromVersion the version the body is leaving
    function migrate(uint256 fromVersion) external;
}
