// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ITextStore} from "./interfaces/ITextStore.sol";

/// @title TextStore
/// @notice Keeps texts on chain, each found only under its fingerprint: the `keccak256` of its
///         bytes. A text that fits in one part is published by one call. A longer text is staged
///         part by part in a draft of the caller's own, then sealed. A published text never
///         changes and is never removed, so whoever holds a fingerprint can always read back the
///         exact words it stands for, and check them by hashing.
/// @dev    Plain storage, no low-level code. A text is kept as one to `MAX_PARTS` parts of one to
///         `MAX_PART_BYTES` bytes each, under a storage key:
///         - a draft's key is `keccak256(abi.encode(account, draft))`, so no account can touch
///           another account's draft, whatever name it gives;
///         - a text published by one call is kept under `keccak256(abi.encode(address(this),
///           fingerprint))`. A draft reaches that key only if this contract calls its own
///           `stagePart`, with the fingerprint as the draft's name. So a contract that inherits
///           this store must never call `stagePart` on itself; then no part can ever be added to
///           a text published by one call.
///         A fingerprint points to the key of the first copy published, and to no other for life.
///         Inherited by `TreasuryRecord`: the record names a text only by its fingerprint, and
///         only one this store holds.
abstract contract TextStore is ITextStore {
    /// The most bytes one part holds. It bounds the cost of each write: a `publish` or a
    /// `stagePart` stores at most this many bytes. It does not bound the seal or the read:
    /// `publishStaged` and `textOf` go through the whole text, so their cost grows with its length.
    uint256 public constant MAX_PART_BYTES = 8192;
    /// The most parts one text has, so a text holds at most 131,072 bytes. This bounds the seal
    /// and the read. Measured at today's gas prices, the longest text takes about 13.5 million
    /// gas to seal and 14.9 million to read back, under the 16,777,216 gas EIP-7825 allows one
    /// transaction. A chain with a lower limit, or a later rise in the price of reading storage,
    /// lowers the longest text that can be sealed. A text that cannot be sealed is never
    /// published, and nothing else is affected.
    uint256 public constant MAX_PARTS = 16;

    /// The parts of each text or draft, in order, by storage key.
    mapping(bytes32 key => bytes[] parts) private _parts;
    /// Whether a draft is sealed. A sealed draft takes no more part.
    mapping(bytes32 key => bool isSealed) private _sealed;
    /// The storage key a published text's fingerprint points to. Zero when it is not published.
    mapping(bytes32 fingerprint => bytes32 key) private _keyOf;

    /// A text was published. Emitted once per fingerprint. `length` is the size of the text in
    /// bytes, `publisher` the account whose call published it.
    event TextPublished(bytes32 indexed fingerprint, uint256 length, address indexed publisher);

    /// A part, or a text published by one call, is empty or longer than `MAX_PART_BYTES`.
    error BadPart();
    /// The draft already holds `MAX_PARTS` parts.
    error TooManyParts();
    /// The draft holds no part, so there is no text to seal.
    error EmptyText();
    /// The draft is sealed and takes no more part.
    error DraftSealed();

    /// @notice Publishes a text of one part, 1 to `MAX_PART_BYTES` bytes, and returns its
    ///         fingerprint.
    /// @dev    A text already published, by this call or by a seal, is returned as it is: nothing
    ///         is written and no event is emitted, so publishing the same words twice is harmless.
    function publish(bytes calldata text) external returns (bytes32 fingerprint) {
        _requirePartSize(text.length);
        fingerprint = keccak256(text);
        if (isPublished(fingerprint)) return fingerprint;

        // forge-lint: disable-next-line(asm-keccak256)
        bytes32 key = keccak256(abi.encode(address(this), fingerprint));
        _parts[key].push(text);
        _keyOf[fingerprint] = key;
        emit TextPublished(fingerprint, text.length, msg.sender);
    }

    /// @notice Adds one part, 1 to `MAX_PART_BYTES` bytes, at the end of the caller's draft named
    ///         `draft`, and returns how many parts the draft now holds.
    /// @dev    The name only tells apart the drafts of one account: two accounts that use the same
    ///         name each have their own draft. Refused when the draft is sealed (`DraftSealed`) or
    ///         already holds `MAX_PARTS` parts (`TooManyParts`).
    function stagePart(bytes32 draft, bytes calldata part) external returns (uint256 parts) {
        _requirePartSize(part.length);
        bytes32 key = _draftKey(msg.sender, draft);
        if (_sealed[key]) revert DraftSealed();
        bytes[] storage staged = _parts[key];
        if (staged.length >= MAX_PARTS) revert TooManyParts();

        staged.push(part);
        return staged.length;
    }

    /// @notice Seals the caller's draft named `draft` and returns the fingerprint of its parts
    ///         joined in order.
    /// @dev    When that text is already published, by anyone, the call returns its fingerprint
    ///         and changes nothing: the fingerprint keeps pointing to the first copy, and the
    ///         draft is left as it was. Otherwise the fingerprint now points to this draft, which is
    ///         sealed for good, so the words under the fingerprint can never change. A draft with
    ///         no part is refused (`EmptyText`).
    function publishStaged(bytes32 draft) external returns (bytes32 fingerprint) {
        bytes32 key = _draftKey(msg.sender, draft);
        if (_parts[key].length == 0) revert EmptyText();
        bytes memory text = _join(key);
        fingerprint = keccak256(text);
        if (isPublished(fingerprint)) return fingerprint;

        _keyOf[fingerprint] = key;
        _sealed[key] = true;
        emit TextPublished(fingerprint, text.length, msg.sender);
    }

    /// @notice Whether the text with this fingerprint is published. Once true, true for good.
    function isPublished(bytes32 fingerprint) public view returns (bool) {
        return _keyOf[fingerprint] != bytes32(0);
    }

    /// @notice The words of the text with this fingerprint, its parts joined in order, so that
    ///         their `keccak256` is the fingerprint. Empty, with no revert, when it is not
    ///         published. A staged draft that is not sealed is not published.
    function textOf(bytes32 fingerprint) external view returns (bytes memory) {
        if (!isPublished(fingerprint)) return "";
        return _join(_keyOf[fingerprint]);
    }

    /// @notice How many parts the text with this fingerprint is kept in. Zero when it is not
    ///         published.
    function partsOf(bytes32 fingerprint) external view returns (uint256) {
        if (!isPublished(fingerprint)) return 0;
        return _parts[_keyOf[fingerprint]].length;
    }

    /// @dev Refuses a part, or a one-call text, that is empty or longer than `MAX_PART_BYTES`.
    function _requirePartSize(uint256 length) private pure {
        if (length == 0 || length > MAX_PART_BYTES) revert BadPart();
    }

    /// @dev The storage key of `account`'s draft named `draft`. It includes the account, so no
    ///      call can reach a draft but its own caller's.
    function _draftKey(address account, bytes32 draft) private pure returns (bytes32) {
        // forge-lint: disable-next-line(asm-keccak256)
        return keccak256(abi.encode(account, draft));
    }

    /// @dev The parts kept under `key`, joined in order into one text.
    function _join(bytes32 key) private view returns (bytes memory text) {
        bytes[] storage parts = _parts[key];
        uint256 count = parts.length;
        for (uint256 i; i < count; ++i) {
            text = bytes.concat(text, parts[i]);
        }
    }
}
