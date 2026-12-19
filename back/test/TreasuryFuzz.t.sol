// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AgentReceiver} from "../src/AgentReceiver.sol";
import {TextStore} from "../src/TextStore.sol";
import {TreasuryRecord} from "../src/TreasuryRecord.sol";
import {GatewayBurnIntent} from "../src/libraries/GatewayBurnIntent.sol";
import {AgentReceiverTestBase} from "./AgentReceiverFactory.t.sol";

/// @dev Fuzz tests of five rules: a grant's window, a statement's length, the fee rules of a
///      Gateway collection, the store's round trip, and the act digest's separation of grants
///      and of their texts.
///      Where a rule has an edge, the runs also check the points next to it, derived from their
///      inputs, so both sides of every edge are reached, not only when the fuzzer happens on them.
contract TreasuryFuzzTest is AgentReceiverTestBase {
    /// @dev The storage slot of the record's private `_grants` mapping, read in `setUp` from the
    ///      storage layout the compiler wrote.
    uint256 internal grantsSlot;

    function setUp() public override {
        super.setUp();
        grantsSlot = _layoutSlot("_grants");
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    /// @dev `t` as the record's signed time type.
    function _u64(uint256 t) internal pure returns (uint64) {
        // Safe: every time these tests pass is below 2^48.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(t);
    }

    // ------------------------------------------------------------------
    // A grant is in force from its first second to its last
    // ------------------------------------------------------------------

    /// @dev The time `grantInForce` is read at. For half the runs, chosen by the low three bits
    ///      of `at`, it is one of the four edges of the window instead: one second before its
    ///      start, its first second, its last second, or one second after its end. The other half
    ///      keep `at` itself.
    function _readTime(uint48 at, uint256 start, uint256 end) internal pure returns (uint256) {
        uint256 mode = uint256(at) % 8;
        if (mode == 0) return start - 1;
        if (mode == 1) return start;
        if (mode == 2) return end;
        if (mode == 3) return end + 1;
        return at;
    }

    /// `grantInForce` at time `at` is true exactly when `from <= at <= until`, and on a no it says
    /// whether the grant has not started or has ended. `from` is taken at or after the time of
    /// the write, and `until` after `from`, both within 48 bits, as `setGrant` requires.
    function testFuzz_grantWindow(uint48 from, uint48 until, uint48 at) public {
        uint256 start = _bound(from, _now(), type(uint48).max - 1);
        uint256 end = _bound(until, start + 1, type(uint48).max);
        address body = _bodyOf(guardianPk);
        bytes12 id = _setGrantBy(guardianPk, body, 0, _publish(GRANT_TEXT), _u64(start), _u64(end));

        uint256 time = _readTime(at, start, end);
        vm.warp(time);
        (bool inForce, bytes32 reason) = record.grantInForce(id);
        bool inWindow = start <= time && time <= end;
        assertEq(inForce, inWindow, "in force exactly inside the window");
        if (inWindow) assertEq(reason, bytes32(0));
        else assertEq(reason, time < start ? record.NOT_STARTED() : record.ENDED());
    }

    // ------------------------------------------------------------------
    // A statement of 1 to 2,048 bytes
    // ------------------------------------------------------------------

    /// @dev Grant number `grantCount` of `body` with a statement of `length` bytes, by the
    ///      guardian's own call: recorded exactly when `1 <= length <= 2048`, refused with
    ///      `BadStatement` otherwise. The bytes are all zero: the rule counts bytes, whatever they
    ///      are.
    function _assertStatementRule(address body, bytes32 text, uint256 length) internal {
        uint256 count = record.grantCount(body);
        bool fits = length >= 1 && length <= 2048;
        uint64 until = _u64(_now() + 30 days);
        uint256 d = _deadline();
        if (!fits) vm.expectRevert(TreasuryRecord.BadStatement.selector);
        vm.prank(guardian);
        record.setGrant(body, count, text, 0, until, string(new bytes(length)), d, "");
        assertEq(record.grantCount(body), fits ? count + 1 : count, "recorded exactly when the length fits");
    }

    /// `setGrant` passes exactly when its statement is 1 to 2,048 bytes long. Each run checks
    /// `length`, `length` modulo 4,097 (so about half the runs fall inside), and one of the four
    /// lengths next to the two edges: 0, 1, 2,048 and 2,049.
    function testFuzz_statementLength(uint16 length) public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        uint256[4] memory edges = [uint256(0), 1, 2048, 2049];
        _assertStatementRule(body, text, length);
        _assertStatementRule(body, text, uint256(length) % 4097);
        _assertStatementRule(body, text, edges[uint256(length) % 4]);
    }

    // ------------------------------------------------------------------
    // A Gateway collection's fee rules
    // ------------------------------------------------------------------

    /// @dev A same-chain Gateway exit request from `receiver`'s balance to the fixture's treasury,
    ///      in the shape the receiving contract approves, with `value` and `maxFee`.
    function _intent(AgentReceiver receiver, uint256 value, uint256 maxFee)
        internal
        view
        returns (GatewayBurnIntent.BurnIntent memory)
    {
        return GatewayBurnIntent.BurnIntent({
            maxBlockHeight: _blockNow() + 1_000,
            maxFee: maxFee,
            spec: GatewayBurnIntent.TransferSpec({
                version: 1,
                sourceDomain: DOMAIN,
                destinationDomain: DOMAIN,
                sourceContract: _b32(address(gatewayWallet)),
                destinationContract: _b32(gatewayMinter),
                sourceToken: _b32(address(usdc)),
                destinationToken: _b32(address(usdc)),
                sourceDepositor: _b32(address(receiver)),
                destinationRecipient: _b32(treasury),
                sourceSigner: _b32(address(receiver)),
                destinationCaller: bytes32(0),
                value: value,
                salt: keccak256("a collection"),
                hookData: ""
            })
        });
    }

    /// @dev The receiving contract approves a collection of `value` with fee ceiling `maxFee`,
    ///      signed by the agent's key, exactly when `value >= 500_000 && maxFee <= value / 10`.
    ///      On a no its reason is the fee rule checked first: the fee ceiling, then the minimum.
    function _assertFeeRule(AgentReceiver receiver, uint256 value, uint256 maxFee) internal view {
        GatewayBurnIntent.BurnIntent memory intent = _intent(receiver, value, maxFee);
        bytes32 hash = GatewayBurnIntent.digest(intent);
        uint8 reason = receiver.check(hash, intent, _sign(agentKeyPk, hash));
        if (value >= 500_000 && maxFee <= value / 10) assertEq(reason, receiver.OK(), "approved");
        else if (maxFee > value / 10) assertEq(reason, receiver.FEE_ABOVE_CAP(), "fee above the ceiling");
        else assertEq(reason, receiver.VALUE_UNDER_MINIMUM(), "under the minimum");
    }

    /// `check` passes the fee rules exactly when `value >= 500_000 && maxFee <= value / 10`. Each
    /// run checks `value` and `maxFee`; `value` with the highest fee ceiling it allows and with one
    /// more; and one of the amounts 499,999, 500,000 and 500,001 with `maxFee` modulo 60,000,
    /// which falls on either side of their ceilings of 49,999 and 50,000.
    function testFuzz_feeCeiling(uint256 value, uint256 maxFee) public {
        (, AgentReceiver receiver) = _collecting();
        _assertFeeRule(receiver, value, maxFee);
        _assertFeeRule(receiver, value, value / 10);
        _assertFeeRule(receiver, value, value / 10 + 1);
        _assertFeeRule(receiver, 499_999 + value % 3, maxFee % 60_000);
    }

    // ------------------------------------------------------------------
    // The store gives back the words it was given
    // ------------------------------------------------------------------

    /// @dev `text` published in one call, then read back: the fingerprint is its `keccak256`, the
    ///      text is kept in one part, and `textOf` gives back the same bytes.
    function _assertRoundTrip(bytes memory text) internal {
        bytes32 fingerprint = record.publish(text);
        assertEq(fingerprint, keccak256(text), "the fingerprint is the text's hash");
        assertTrue(record.isPublished(fingerprint), "published");
        assertEq(record.partsOf(fingerprint), 1, "one part");
        assertEq(record.textOf(fingerprint), text, "the same bytes back");
    }

    /// @dev `text`'s bytes repeated, cut at `length` bytes; `length` zero bytes when `text` is
    ///      empty.
    function _stretch(bytes calldata text, uint256 length) internal pure returns (bytes memory out) {
        out = new bytes(length);
        if (text.length == 0) return out;
        for (uint256 i; i < length; ++i) {
            out[i] = text[i % text.length];
        }
    }

    /// For 1 to 8,192 bytes, `textOf(publish(text))` equals `text`; an empty text, or a longer one,
    /// is refused with `BadPart`. The fuzzer gives mostly short texts, so each run also
    /// round-trips a text of `text`'s bytes stretched to a length from 1 to 8,192 taken from its
    /// hash, and checks the four lengths at the two edges: 0 and 8,193 bytes refused, 1 and 8,192
    /// bytes given back.
    function testFuzz_storeRoundTrip(bytes calldata text) public {
        uint256 max = record.MAX_PART_BYTES();
        assertEq(max, 8192, "a part is at most 8,192 bytes");
        if (text.length == 0 || text.length > max) {
            vm.expectRevert(TextStore.BadPart.selector);
            record.publish(text);
        } else {
            _assertRoundTrip(text);
        }
        _assertRoundTrip(_stretch(text, 1 + uint256(keccak256(text)) % max));

        vm.expectRevert(TextStore.BadPart.selector);
        record.publish("");
        _assertRoundTrip(_stretch(text, 1));
        _assertRoundTrip(_stretch(text, max));
        bytes memory over = _stretch(text, max + 1);
        vm.expectRevert(TextStore.BadPart.selector);
        record.publish(over);
    }

    // ------------------------------------------------------------------
    // One act digest per grant and text
    // ------------------------------------------------------------------

    /// @dev The slot of the record's state variable `label`, from the storage layout in its
    ///      artifact.
    function _layoutSlot(string memory label) internal view returns (uint256 slot) {
        string memory json = vm.readFile("out/TreasuryRecord.sol/TreasuryRecord.json");
        for (uint256 i;; ++i) {
            string memory at = string.concat(".storageLayout.storage[", vm.toString(i), "]");
            require(vm.keyExistsJson(json, at), string.concat("no ", label, " in the record's layout"));
            if (_eq(vm.parseJsonString(json, string.concat(at, ".label")), label)) {
                return vm.parseUint(vm.parseJsonString(json, string.concat(at, ".slot")));
            }
        }
    }

    /// @dev Writes, under `id` in the record's storage, a grant of `legalBody` with `number` and
    ///      one text, `text`, that has started, as `setGrant` would for any legal body. A grant's
    ///      first slot packs its legal body in the low 20 bytes, its number in the next 4 and the
    ///      time of its removal in the next 6. Its second slot holds the length of its list of
    ///      texts, here 1; the first text's fingerprint is at the hash of that slot, and the word
    ///      after it, its dates and approver, is left zero: a start of zero has started. The
    ///      record's own `grantOf` then reads the three back.
    function _plantGrant(bytes12 id, address legalBody, uint32 number, bytes32 text) internal {
        bytes32 slot = keccak256(abi.encode(id, grantsSlot));
        vm.store(address(record), slot, bytes32(uint256(uint160(legalBody)) | (uint256(number) << 160)));
        bytes32 versionsSlot = bytes32(uint256(slot) + 1);
        vm.store(address(record), versionsSlot, bytes32(uint256(1)));
        vm.store(address(record), keccak256(abi.encode(versionsSlot)), text);
        (address readBody, uint32 readNumber,, bytes32 readText,,,,,,) = record.grantOf(id);
        assertEq(readBody, legalBody, "planted: legal body");
        assertEq(readNumber, number, "planted: number");
        assertEq(readText, text, "planted: text");
    }

    /// @dev Plants the grants of the two pairs, each with the text `text`, and checks that the
    ///      record's digests of `act` under them differ.
    function _assertSeparate(address a, uint32 n, address b, uint32 m, bytes32 text, bytes32 act) internal {
        bytes12 idA = record.grantId(a, n);
        bytes12 idB = record.grantId(b, m);
        _plantGrant(idA, a, n, text);
        _plantGrant(idB, b, m, text);
        assertTrue(record.actDigest(idA, act) != record.actDigest(idB, act), "two grants, two digests");
    }

    /// Two different (legal body, number) pairs never give the same act digest, two texts of one
    /// grant never do, and a text and an act never trade places. A legal body at an address the
    /// factory did not create cannot get a grant, so each grant is written into the record's
    /// storage, with one text that has started, and the record's own `actDigest` is asked. Each
    /// run compares, under the text `t`, the two pairs as given, then the same legal body with
    /// the two numbers, then the same number with the two legal bodies; then grant `(a, n)`
    /// under the text `t` and under the text `u`; then the text `t` with the act `act`, and
    /// the text `act` with the act `t`.
    function testFuzz_actDigestSeparatesGrantsAndTexts(
        address a,
        address b,
        uint32 n,
        uint32 m,
        bytes32 t,
        bytes32 u,
        bytes32 act
    ) public {
        vm.assume(a != address(0) && b != address(0));
        if (a != b || n != m) _assertSeparate(a, n, b, m, t, act);
        if (n != m) _assertSeparate(a, n, a, m, t, act);
        if (a != b) _assertSeparate(a, n, b, n, t, act);

        bytes12 id = record.grantId(a, n);
        if (t != u) {
            _plantGrant(id, a, n, t);
            bytes32 underT = record.actDigest(id, act);
            _plantGrant(id, a, n, u);
            assertTrue(record.actDigest(id, act) != underT, "two texts of one grant, two digests");
        }
        if (t != act) {
            _plantGrant(id, a, n, t);
            bytes32 textThenAct = record.actDigest(id, act);
            _plantGrant(id, a, n, act);
            assertTrue(record.actDigest(id, t) != textThenAct, "a text and an act never trade places");
        }
    }
}
