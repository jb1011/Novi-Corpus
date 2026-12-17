// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ILegalBody} from "./ILegalBody.sol";

/// @title ILegalBodyVersion
/// @notice What every version of the legal body's code after the first adds to ILegalBody.
/// @dev    A version keeps everything ILegalBody declares, with the same signatures and
///         meanings. It may add a status after the existing three and never renumbers them: the
///         factory treats any status it does not know as not Active.
///         A version that inherits LegalBody implements `migrate` with this signature but does
///         not list this interface as a base: LegalBody already implements ILegalBody with a
///         sealed `upgradeToAndCall`, and the compiler refuses a function inherited along two
///         paths that cannot be overridden.
interface ILegalBodyVersion is ILegalBody {
    /// @notice The one-time step that brings a body's storage to this version. The factory
    ///         calls it inside the upgrade itself, so the two are one atomic step.
    /// @dev    Implement it as `onlyRegistrar reinitializer(N)`, N being the number the factory
    ///         lists this version under, even when there is nothing to set. The factory checks
    ///         the body's initialisation counter after the upgrade and refuses any other
    ///         number. Versions can be skipped, so the step is cumulative: run every earlier
    ///         version's step that `fromVersion` has not had. The step never swallows a failed
    ///         inner call: if anything it calls fails, the step reverts, and the upgrade with it.
    /// @param fromVersion the version the body is leaving
    function migrate(uint256 fromVersion) external;
}
