// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ITextStore
/// @notice The two reads of the store of words: whether a text is published, and its words. A
///         text is found only under its fingerprint, the `keccak256` of its bytes.
interface ITextStore {
    /// @notice Whether the text with this fingerprint is published. Once true, true for good.
    function isPublished(bytes32 fingerprint) external view returns (bool);

    /// @notice The words of the text with this fingerprint, byte for byte, so that their
    ///         `keccak256` is the fingerprint. Empty, with no revert, when it is not published.
    function textOf(bytes32 fingerprint) external view returns (bytes memory);
}
