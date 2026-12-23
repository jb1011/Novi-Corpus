// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice A contract whose every getter answers in one fixed way, chosen at deployment: a
///         well-formed 32-byte word, or one of the ways a getter can misbehave. Its fallback
///         answers every call, `avatar()` and `status()` alike, and returns its bytes raw, with no
///         ABI encoding around them, so an answer can be exactly 31, 64 or 1,048,576 bytes long.
///         The mode and the word are immutables, kept in the code: a copy of this code planted on
///         another account with `vm.etch` answers the same and never reads that account's storage.
contract MockMisbehaving {
    enum Mode {
        /// Answers `word` in exactly 32 bytes, as a well-formed getter does.
        Word,
        /// Reverts, with no data.
        Reverts,
        /// Answers the first 31 bytes of `word`.
        Returns31Bytes,
        /// Answers `word` twice: 64 bytes.
        Returns64Bytes,
        /// Answers `word` followed by zeros: 1,048,576 bytes in all.
        ReturnsAMegabyte,
        /// Loops until the gas it was given runs out.
        BurnsAllGas
    }

    /// One megabyte, in bytes.
    uint256 internal constant MEGABYTE = 1 << 20;

    Mode public immutable mode;
    uint256 public immutable word;

    constructor(Mode mode_, uint256 word_) {
        mode = mode_;
        word = word_;
    }

    fallback(bytes calldata) external returns (bytes memory) {
        if (mode == Mode.Reverts) revert();
        if (mode == Mode.BurnsAllGas) {
            // The loop never ends by itself: the call fails when its gas runs out.
            while (true) {}
        }
        if (mode == Mode.Returns31Bytes) return abi.encodePacked(bytes31(bytes32(word)));
        if (mode == Mode.Returns64Bytes) return abi.encode(word, word);
        if (mode == Mode.ReturnsAMegabyte) {
            bytes memory answer = new bytes(MEGABYTE);
            bytes32 first = bytes32(word);
            for (uint256 i; i < 32; ++i) {
                answer[i] = first[i];
            }
            return answer;
        }
        return abi.encode(word);
    }
}
