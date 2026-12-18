// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {TextStore} from "../src/TextStore.sol";

/// @dev The store with nothing added, so the abstract contract can be deployed on its own.
contract TextStoreHarness is TextStore {}

/// @dev The store of words. A text goes in by one call when it fits in one part, or part by part
///      in a draft of the caller's own that the caller then seals. Either way it is found only
///      under the `keccak256` of its bytes, it reads back byte for byte, and it is published once.
///      The gas test stages a 50,000-byte text and marks the store cold before each call, so each
///      call pays as it would in a transaction of its own.
contract TextStoreTest is Test {
    TextStoreHarness internal store;
    address internal alice = address(0xA11CE);
    address internal bob = address(0xB0B);

    function setUp() public {
        store = new TextStoreHarness();
    }

    // ---------------------------------------------------------------------------------------
    // One call
    // ---------------------------------------------------------------------------------------

    function test_publish_oneByte() public {
        vm.recordLogs();
        vm.prank(alice);
        bytes32 fingerprint = store.publish(hex"41");
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(fingerprint, keccak256(hex"41"));
        assertTrue(store.isPublished(fingerprint));
        assertEq(store.textOf(fingerprint), hex"41");
        assertEq(store.partsOf(fingerprint), 1);
        _assertOnePublished(logs, fingerprint, 1, alice);
    }

    function test_publish_exactlyMaxPart() public {
        assertEq(store.MAX_PART_BYTES(), 8192);
        bytes memory text = _text(8192, 0);

        bytes32 fingerprint = store.publish(text);

        assertEq(fingerprint, keccak256(text));
        assertTrue(store.isPublished(fingerprint));
        assertEq(store.textOf(fingerprint), text);
        assertEq(store.partsOf(fingerprint), 1);
    }

    function test_publish_oneByteOverRefused() public {
        bytes memory text = _text(8193, 0);

        vm.expectRevert(TextStore.BadPart.selector);
        store.publish(text);

        assertFalse(store.isPublished(keccak256(text)));
    }

    function test_publish_emptyRefused() public {
        vm.expectRevert(TextStore.BadPart.selector);
        store.publish("");

        assertFalse(store.isPublished(keccak256("")));
    }

    /// @dev The second call of the same text finds it published: it returns the same fingerprint,
    ///      writes no storage slot, emits no event, and costs little even for a full part.
    function test_publish_twiceWritesNothing() public {
        bytes memory text = _text(8192, 7);
        bytes32 first = store.publish(text);

        vm.cool(address(store));
        vm.recordLogs();
        vm.record();
        uint256 start = gasleft();
        bytes32 second = store.publish(text);
        uint256 used = start - gasleft();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (, bytes32[] memory writes) = vm.accesses(address(store));
        emit log_named_uint("second publish of 8,192 bytes, gas (cold)", used);

        assertEq(second, first);
        assertEq(logs.length, 0);
        assertEq(writes.length, 0);
        assertLt(used, 40_000);
        assertEq(store.textOf(first), text);
        assertEq(store.partsOf(first), 1);
    }

    /// @dev A text sealed from a draft, then published by one call: the call finds it published,
    ///      returns the same fingerprint and changes nothing. The fingerprint still points to the
    ///      sealed draft.
    function test_publish_textAlreadySealed() public {
        bytes memory text = _text(8192, 11);
        bytes32 draft = keccak256("sealed first");

        vm.startPrank(alice);
        store.stagePart(draft, text);
        bytes32 fingerprint = store.publishStaged(draft);
        vm.stopPrank();

        vm.recordLogs();
        vm.record();
        vm.prank(bob);
        bytes32 again = store.publish(text);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (, bytes32[] memory writes) = vm.accesses(address(store));

        assertEq(again, fingerprint);
        assertEq(logs.length, 0);
        assertEq(writes.length, 0);
        assertEq(store.textOf(fingerprint), text);
        assertEq(store.partsOf(fingerprint), 1);
    }

    // ---------------------------------------------------------------------------------------
    // Part by part
    // ---------------------------------------------------------------------------------------

    function test_staged_threePartsReadBackInOrder() public {
        bytes memory a = _text(8192, 1);
        bytes memory b = _text(8192, 2);
        bytes memory c = _text(5, 3);
        bytes memory whole = bytes.concat(a, b, c);
        bytes32 draft = keccak256("three parts");

        vm.startPrank(alice);
        assertEq(store.stagePart(draft, a), 1);
        assertEq(store.stagePart(draft, b), 2);
        assertEq(store.stagePart(draft, c), 3);
        vm.stopPrank();
        // Staged is not published.
        assertFalse(store.isPublished(keccak256(whole)));
        assertEq(store.textOf(keccak256(whole)).length, 0);

        vm.recordLogs();
        vm.prank(alice);
        bytes32 fingerprint = store.publishStaged(draft);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(fingerprint, keccak256(whole));
        assertTrue(store.isPublished(fingerprint));
        assertEq(store.textOf(fingerprint), whole);
        assertEq(store.partsOf(fingerprint), 3);
        _assertOnePublished(logs, fingerprint, 16_389, alice);
    }

    function test_staged_sixteenPartsPass_seventeenthRefused() public {
        assertEq(store.MAX_PARTS(), 16);
        bytes32 draft = keccak256("sixteen parts");
        bytes memory whole;

        vm.startPrank(alice);
        for (uint256 i; i < 16; ++i) {
            bytes memory part = _text(1, i);
            whole = bytes.concat(whole, part);
            assertEq(store.stagePart(draft, part), i + 1);
        }
        vm.expectRevert(TextStore.TooManyParts.selector);
        store.stagePart(draft, _text(1, 16));
        bytes32 fingerprint = store.publishStaged(draft);
        vm.stopPrank();

        assertEq(fingerprint, keccak256(whole));
        assertEq(store.partsOf(fingerprint), 16);
        assertEq(store.textOf(fingerprint), whole);
    }

    /// @dev A part another account staged under the same draft name is not the caller's.
    function test_staged_emptyDraftRefused() public {
        bytes32 draft = keccak256("nothing staged");
        vm.prank(bob);
        store.stagePart(draft, hex"42");

        vm.prank(alice);
        vm.expectRevert(TextStore.EmptyText.selector);
        store.publishStaged(draft);
    }

    function test_staged_emptyPartRefused() public {
        bytes32 draft = keccak256("empty part");

        vm.startPrank(alice);
        vm.expectRevert(TextStore.BadPart.selector);
        store.stagePart(draft, "");
        // Nothing was staged.
        vm.expectRevert(TextStore.EmptyText.selector);
        store.publishStaged(draft);
        vm.stopPrank();
    }

    function test_staged_partOneByteOverRefused() public {
        bytes32 draft = keccak256("part too long");

        vm.startPrank(alice);
        vm.expectRevert(TextStore.BadPart.selector);
        store.stagePart(draft, _text(8193, 0));
        // Nothing was staged.
        vm.expectRevert(TextStore.EmptyText.selector);
        store.publishStaged(draft);
        vm.stopPrank();
    }

    function test_staged_sealedDraftTakesNoMorePart() public {
        bytes memory text = _text(100, 4);
        bytes32 draft = keccak256("sealed");

        vm.startPrank(alice);
        store.stagePart(draft, text);
        bytes32 fingerprint = store.publishStaged(draft);

        vm.expectRevert(TextStore.DraftSealed.selector);
        store.stagePart(draft, _text(1, 5));
        // Sealing it again finds the text published and returns the same fingerprint.
        assertEq(store.publishStaged(draft), fingerprint);
        vm.stopPrank();

        assertEq(store.textOf(fingerprint), text);
        assertEq(store.partsOf(fingerprint), 1);
    }

    function test_staged_twoAccountsSameDraftNameDoNotMix() public {
        bytes32 draft = bytes32(0);
        bytes memory a1 = _text(10, 1);
        bytes memory a2 = _text(10, 2);
        bytes memory b1 = _text(10, 3);
        bytes memory b2 = _text(10, 4);

        vm.prank(alice);
        assertEq(store.stagePart(draft, a1), 1);
        vm.prank(bob);
        assertEq(store.stagePart(draft, b1), 1);
        vm.prank(alice);
        assertEq(store.stagePart(draft, a2), 2);
        vm.prank(alice);
        bytes32 aliceText = store.publishStaged(draft);
        // Alice's seal leaves Bob's draft of the same name open.
        vm.prank(bob);
        assertEq(store.stagePart(draft, b2), 2);
        vm.prank(bob);
        bytes32 bobText = store.publishStaged(draft);

        assertEq(aliceText, keccak256(bytes.concat(a1, a2)));
        assertEq(bobText, keccak256(bytes.concat(b1, b2)));
        assertTrue(aliceText != bobText);
        assertEq(store.textOf(aliceText), bytes.concat(a1, a2));
        assertEq(store.textOf(bobText), bytes.concat(b1, b2));
        assertEq(store.partsOf(aliceText), 2);
        assertEq(store.partsOf(bobText), 2);
    }

    /// @dev A text published in one call, then staged in two parts and sealed by another account:
    ///      the seal returns the same fingerprint and changes nothing. The fingerprint still points
    ///      to the first copy, of one part.
    function test_staged_textAlreadyPublished() public {
        bytes memory text = _text(300, 9);
        bytes memory firstHalf = _text(150, 9);
        bytes memory secondHalf = _text(150, 159);
        assertEq(bytes.concat(firstHalf, secondHalf), text);
        bytes32 draft = keccak256("same words");

        vm.prank(alice);
        bytes32 fingerprint = store.publish(text);

        vm.startPrank(bob);
        store.stagePart(draft, firstHalf);
        store.stagePart(draft, secondHalf);
        vm.recordLogs();
        vm.record();
        bytes32 again = store.publishStaged(draft);
        vm.stopPrank();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (, bytes32[] memory writes) = vm.accesses(address(store));

        assertEq(again, fingerprint);
        assertEq(logs.length, 0);
        assertEq(writes.length, 0);
        assertEq(store.textOf(fingerprint), text);
        assertEq(store.partsOf(fingerprint), 1);
    }

    // ---------------------------------------------------------------------------------------
    // Reads
    // ---------------------------------------------------------------------------------------

    function test_textOf_unknownIsEmpty() public view {
        bytes32 unknown = keccak256("never published");

        assertEq(store.textOf(unknown).length, 0);
        assertFalse(store.isPublished(unknown));
        assertEq(store.partsOf(unknown), 0);
    }

    // ---------------------------------------------------------------------------------------
    // Gas
    // ---------------------------------------------------------------------------------------

    /// @dev A Charter of 50,000 bytes: six parts of 8,192 bytes and one of 848, then the seal.
    ///      `vm.cool` before each call makes the store's account and slots cold again, as they are
    ///      at the start of a transaction of its own. Without it, a seal in the same test would
    ///      read back warm the slots the staging calls wrote.
    function test_gas_charterOf50000Bytes() public {
        bytes32 draft = keccak256("charter");
        bytes[] memory parts = new bytes[](7);
        for (uint256 i; i < 6; ++i) {
            parts[i] = _text(8192, i * 8192);
        }
        parts[6] = _text(848, 6 * 8192);
        bytes memory whole = bytes.concat(parts[0], parts[1], parts[2], parts[3], parts[4], parts[5], parts[6]);
        assertEq(whole.length, 50_000);

        uint256 total;
        vm.startPrank(alice);
        for (uint256 i; i < 7; ++i) {
            vm.cool(address(store));
            uint256 start = gasleft();
            store.stagePart(draft, parts[i]);
            uint256 used = start - gasleft();
            emit log_named_uint(
                string.concat("stagePart ", vm.toString(i + 1), " (", vm.toString(parts[i].length), " bytes), gas"),
                used
            );
            assertLt(used, 8_000_000);
            total += used;
        }
        vm.cool(address(store));
        uint256 sealStart = gasleft();
        bytes32 fingerprint = store.publishStaged(draft);
        uint256 sealUsed = sealStart - gasleft();
        vm.stopPrank();
        emit log_named_uint("publishStaged of 50,000 bytes, gas", sealUsed);
        assertLt(sealUsed, 8_000_000);
        total += sealUsed;
        emit log_named_uint("total of the eight calls, gas", total);
        assertLt(total, 45_000_000);

        assertEq(fingerprint, keccak256(whole));
        assertEq(store.partsOf(fingerprint), 7);
        assertEq(store.textOf(fingerprint), whole);
    }

    /// @dev The longest text the store takes: 16 full parts, 131,072 bytes. Its seal and a read of
    ///      it must each fit in one transaction (EIP-7825 caps a transaction at 16,777,216 gas), or
    ///      such a text could be staged and never sealed. Both calls are measured cold. The text to
    ///      compare with is built after the two measures, so the test's own memory stays small
    ///      while they run.
    function test_gas_sealOfSixteenFullParts() public {
        bytes32 draft = keccak256("sixteen full parts");
        bytes[] memory parts = new bytes[](16);
        for (uint256 i; i < 16; ++i) {
            parts[i] = _text(8192, i);
        }

        vm.startPrank(alice);
        for (uint256 i; i < 16; ++i) {
            store.stagePart(draft, parts[i]);
        }
        vm.cool(address(store));
        uint256 sealStart = gasleft();
        bytes32 fingerprint = store.publishStaged(draft);
        uint256 sealUsed = sealStart - gasleft();
        vm.stopPrank();

        vm.cool(address(store));
        uint256 readStart = gasleft();
        bytes memory read = store.textOf(fingerprint);
        uint256 readUsed = readStart - gasleft();

        emit log_named_uint("publishStaged of 16 x 8,192 bytes, gas", sealUsed);
        emit log_named_uint("textOf of 131,072 bytes, gas", readUsed);
        assertLt(sealUsed, 16_777_216);
        assertLt(readUsed, 16_777_216);

        bytes memory whole;
        for (uint256 i; i < 16; ++i) {
            whole = bytes.concat(whole, parts[i]);
        }
        assertEq(whole.length, 131_072);
        assertEq(fingerprint, keccak256(whole));
        assertEq(store.partsOf(fingerprint), 16);
        assertEq(read.length, 131_072);
        assertEq(read, whole);
    }

    // ---------------------------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------------------------

    /// @dev `length` letters from A to Z, starting at letter `seed` (mod 26), with no zero byte as
    ///      in real words. `_text(n, s)` is `_text(k, s)` followed by `_text(n - k, s + k)`.
    function _text(uint256 length, uint256 seed) internal pure returns (bytes memory text) {
        text = new bytes(length);
        for (uint256 i; i < length; ++i) {
            text[i] = bytes1(uint8(0x41 + ((i + seed) % 26)));
        }
    }

    /// @dev Exactly one log, and it is the store's `TextPublished` for this text.
    function _assertOnePublished(Vm.Log[] memory logs, bytes32 fingerprint, uint256 length, address publisher)
        internal
        view
    {
        assertEq(logs.length, 1);
        assertEq(logs[0].emitter, address(store));
        assertEq(logs[0].topics.length, 3);
        assertEq(logs[0].topics[0], TextStore.TextPublished.selector);
        assertEq(logs[0].topics[1], fingerprint);
        assertEq(logs[0].topics[2], bytes32(uint256(uint160(publisher))));
        assertEq(abi.decode(logs[0].data, (uint256)), length);
    }
}
