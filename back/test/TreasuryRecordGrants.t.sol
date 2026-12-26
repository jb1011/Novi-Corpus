// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {TreasuryRecord} from "../src/TreasuryRecord.sol";
import {ILegalBodyFactoryReads} from "../src/interfaces/ILegalBodyFactoryReads.sol";
import {MockForwarder} from "./mocks/MockForwarder.sol";
import {TreasuryTestBase} from "./helpers/TreasuryTestBase.sol";

/// @dev Grants on the record. A grant is the guardian's written permission for its agent, found
///      under an id the record derives from the legal body and the grant's number. Each text it
///      ever had stays, with its start, its end and the guardian that approved it. A text starting
///      later waits and takes effect by itself at its exact start second, a pause ends on arrival,
///      and a removal is at once and for good. Every time edge is read with no transaction in
///      between, from the clock alone.
contract TreasuryRecordGrantsTest is TreasuryTestBase {
    /// @dev The reasons the record gives, as the surface names them.
    bytes32 internal constant NO_GRANT = "no grant";
    bytes32 internal constant REMOVED = "removed";
    bytes32 internal constant NOT_STARTED = "not started";
    bytes32 internal constant ENDED = "ended";

    /// @dev The slot of the record's `_grants` mapping, read from the storage layout in the
    ///      record's built artifact (the same as `forge inspect src/TreasuryRecord.sol:TreasuryRecord
    ///      storageLayout`). `test_grantIdTaken` proves it: what it plants there reads back through
    ///      `grantOf`.
    uint256 internal constant GRANTS_SLOT = 9;

    string internal constant NARROWER =
        "The agent may pay its suppliers up to 200 USDC a month from the treasury, for the work of this company.";
    string internal constant WIDER =
        "The agent may pay its suppliers up to 1,000 USDC a month from the treasury, for the work of this company.";
    string internal constant HOSTING = "The agent may pay for cloud hosting up to 100 USDC a month from the treasury.";

    address internal safe = makeAddr("safe");
    address internal otherSafe = makeAddr("otherSafe");
    uint256 internal newGuardianPk = 0xC0FFEE;
    address internal newGuardian = vm.addr(newGuardianPk);

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    /// @dev `t` as the record's signed time type.
    function _at(uint256 t) internal pure returns (uint64) {
        // Safe: every time these tests build is below 2^64; the 48-bit edges are passed as is.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(t);
    }

    /// @dev `n` bytes of ASCII, one character each.
    function _ascii(uint256 n) internal pure returns (string memory) {
        bytes memory b = new bytes(n);
        for (uint256 i; i < n; ++i) {
            b[i] = "a";
        }
        return string(b);
    }

    /// @dev `log` is `GrantRecorded` from the record with exactly these fields.
    function _assertGrantRecorded(
        Vm.Log memory log,
        address body,
        bytes12 id,
        uint256 number,
        bytes32 text,
        uint64 from,
        uint64 until,
        address approvedBy,
        string memory statement,
        bytes memory signature
    ) internal view {
        assertEq(log.emitter, address(record), "GrantRecorded: emitter");
        assertEq(log.topics.length, 3, "GrantRecorded: topics");
        assertEq(log.topics[0], TreasuryRecord.GrantRecorded.selector, "GrantRecorded: selector");
        assertEq(log.topics[1], _topic(body), "GrantRecorded: legal body");
        assertEq(log.topics[2], bytes32(id), "GrantRecorded: id");
        assertEq(
            log.data, abi.encode(number, text, from, until, approvedBy, statement, signature), "GrantRecorded: data"
        );
    }

    /// @dev `log` is `GrantRemoved(body, id, number)` from the record.
    function _assertGrantRemoved(Vm.Log memory log, address body, bytes12 id, uint256 number) internal view {
        assertEq(log.emitter, address(record), "GrantRemoved: emitter");
        assertEq(log.topics.length, 3, "GrantRemoved: topics");
        assertEq(log.topics[0], TreasuryRecord.GrantRemoved.selector, "GrantRemoved: selector");
        assertEq(log.topics[1], _topic(body), "GrantRemoved: legal body");
        assertEq(log.topics[2], bytes32(id), "GrantRemoved: id");
        assertEq(log.data, abi.encode(number), "GrantRemoved: number");
    }

    /// @dev `grantOf(id)` names `body`'s grant `number`, removed at `removedAt` (zero: not removed).
    function _assertGrantOf(bytes12 id, address body, uint256 number, uint256 removedAt) internal view {
        (address legalBody, uint32 n, uint48 r,,,,,,,) = record.grantOf(id);
        assertEq(legalBody, body, "grantOf: legal body");
        assertEq(n, number, "grantOf: number");
        assertEq(r, removedAt, "grantOf: removed at");
    }

    /// @dev `grantOf(id)` shows `text` as the text that has started, with its `from` and `until`.
    function _assertCurrent(bytes12 id, bytes32 text, uint256 from, uint256 until) internal view {
        (,,, bytes32 t, uint48 f, uint48 u,,,,) = record.grantOf(id);
        assertEq(t, text, "grantOf: text now");
        assertEq(f, from, "grantOf: from");
        assertEq(u, until, "grantOf: until");
    }

    /// @dev `grantOf(id)` shows `text` waiting, from `from` to `until`.
    function _assertWaiting(bytes12 id, bytes32 text, uint256 from, uint256 until) internal view {
        (,,,,,, bool w, bytes32 t, uint48 f, uint48 u) = record.grantOf(id);
        assertTrue(w, "grantOf: a text waits");
        assertEq(t, text, "grantOf: waiting text");
        assertEq(f, from, "grantOf: waiting from");
        assertEq(u, until, "grantOf: waiting until");
    }

    /// @dev `grantOf(id)` shows no waiting text.
    function _assertNothingWaiting(bytes12 id) internal view {
        (,,,,,, bool w, bytes32 t, uint48 f, uint48 u) = record.grantOf(id);
        assertFalse(w, "grantOf: nothing waits");
        assertEq(t, bytes32(0), "grantOf: no waiting text");
        assertEq(f, 0, "grantOf: no waiting from");
        assertEq(u, 0, "grantOf: no waiting until");
    }

    function _assertInForce(bytes12 id) internal view {
        (bool inForce, bytes32 reason) = record.grantInForce(id);
        assertTrue(inForce, "in force");
        assertEq(reason, bytes32(0), "no reason when in force");
    }

    function _assertNotInForce(bytes12 id, bytes32 reason) internal view {
        (bool inForce, bytes32 r) = record.grantInForce(id);
        assertFalse(inForce, "not in force");
        assertEq(r, reason, "the reason");
    }

    /// @dev Text `index` of grant `id` is `text`, from `from` to `until`, approved by `approvedBy`.
    function _assertVersion(bytes12 id, uint256 index, bytes32 text, uint256 from, uint256 until, address approvedBy)
        internal
        view
    {
        TreasuryRecord.Version memory v = record.grantVersion(id, index);
        assertEq(v.text, text, "version: text");
        assertEq(v.from, from, "version: from");
        assertEq(v.until, until, "version: until");
        assertEq(v.approvedBy, approvedBy, "version: approved by");
    }

    /// @dev At `time`, grant `id` had `text`, in force then or not.
    function _assertTextAt(bytes12 id, uint256 time, bytes32 text, bool inForceThen) internal view {
        (bytes32 t, bool f) = record.grantTextAt(id, _at(time));
        assertEq(t, text, "grantTextAt: text");
        assertEq(f, inForceThen, "grantTextAt: in force then");
    }

    /// @dev The guardian signs grant `number` of `body` with `statement`; a stranger sends it. The
    ///      event carries the statement whole.
    function _setGrantWithStatement(address body, uint256 number, bytes32 text, uint64 until, string memory statement)
        internal
    {
        uint256 d = _deadline();
        bytes memory sig = _signGrant(guardianPk, statement, body, number, text, 0, until, d);
        vm.recordLogs();
        vm.prank(stranger);
        bytes12 id = record.setGrant(body, number, text, 0, until, statement, d, sig);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 2, "one record and one event");
        _assertGrantRecorded(logs[1], body, id, number, text, 0, until, guardian, statement, sig);
    }

    /// @dev `statement` is refused, signed and sent by a stranger, and by the guardian's own call.
    function _expectStatementRefused(address body, bytes32 text, uint64 until, string memory statement) internal {
        uint256 d = _deadline();
        bytes memory sig = _signGrant(guardianPk, statement, body, 0, text, 0, until, d);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadStatement.selector);
        record.setGrant(body, 0, text, 0, until, statement, d, sig);
        vm.prank(guardian);
        vm.expectRevert(TreasuryRecord.BadStatement.selector);
        record.setGrant(body, 0, text, 0, until, statement, d, "");
    }

    /// @dev The guardian signs grant `number` of `body` with these dates; a stranger sends it, and
    ///      it is refused `BadDates`. The guardian's own call is refused the same way.
    function _expectBadDates(address body, uint256 number, bytes32 text, uint64 from, uint64 until) internal {
        uint256 d = _deadline();
        bytes memory sig = _signGrant(guardianPk, GRANT_STATEMENT, body, number, text, from, until, d);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadDates.selector);
        record.setGrant(body, number, text, from, until, GRANT_STATEMENT, d, sig);
        vm.prank(guardian);
        vm.expectRevert(TreasuryRecord.BadDates.selector);
        record.setGrant(body, number, text, from, until, GRANT_STATEMENT, d, "");
    }

    // ------------------------------------------------------------------
    // The id, the budget keys and the digests
    // ------------------------------------------------------------------

    function test_constants() public view {
        assertEq(record.MAX_STATEMENT_BYTES(), 2048);
        assertEq(record.NO_GRANT(), NO_GRANT);
        assertEq(record.REMOVED(), REMOVED);
        assertEq(record.NOT_STARTED(), NOT_STARTED);
        assertEq(record.ENDED(), ENDED);
    }

    function test_grantKeyAndId() public {
        address bodyA = _bodyOf(guardianPk);
        address bodyB = _bodyOf(guardianPk);
        bytes32 keyA = keccak256(abi.encode(bodyA, uint256(0)));

        assertEq(record.grantKey(bodyA, 0), keyA, "the key");
        // Safe: the id is, by rule, the key's first 12 bytes.
        // forge-lint: disable-next-line(unsafe-typecast)
        assertEq(record.grantId(bodyA, 0), bytes12(keyA), "the id is the key's first 12 bytes");
        assertEq(record.grantKey(bodyA, 1), keccak256(abi.encode(bodyA, uint256(1))));
        assertTrue(record.grantId(bodyA, 0) != record.grantId(bodyB, 0), "two bodies, two ids");
        assertTrue(record.grantId(bodyA, 0) != record.grantId(bodyA, 1), "two numbers, two ids");

        // The id `setGrant` returns, and records under, is the one the rule gives.
        bytes12 idA = _grantOn(guardianPk, bodyA);
        bytes12 idB = _grantOn(guardianPk, bodyB);
        bytes12 idA1 = _grantOn(guardianPk, bodyA);
        // Safe: as above.
        // forge-lint: disable-next-line(unsafe-typecast)
        assertEq(idA, bytes12(keyA));
        assertEq(idB, bytes12(keccak256(abi.encode(bodyB, uint256(0)))));
        assertEq(idA1, bytes12(keccak256(abi.encode(bodyA, uint256(1)))));
        _assertGrantOf(idA, bodyA, 0, 0);
        _assertGrantOf(idB, bodyB, 0, 0);
        _assertGrantOf(idA1, bodyA, 1, 0);
        assertEq(record.grantCount(bodyA), 2, "each body counts its own grants");
        assertEq(record.grantCount(bodyB), 1);
    }

    function test_budgetKey() public view {
        address body = address(0xB0D1);
        bytes32 key = record.grantKey(body, 0);

        assertEq(record.budgetKey(body, 0, 0), key, "the first budget is keyed with the grant's key");
        assertEq(record.budgetKey(body, 0, 1), keccak256(abi.encode(key, uint256(1))), "rank 1");
        assertEq(record.budgetKey(body, 0, 2), keccak256(abi.encode(key, uint256(2))), "rank 2");
        assertTrue(record.budgetKey(body, 0, 1) != record.budgetKey(body, 0, 2), "ranks 1 and 2 differ");
        assertTrue(record.budgetKey(body, 0, 1) != record.grantKey(body, 1), "rank 1 is not the next grant");
        assertTrue(record.budgetKey(body, 0, 2) != record.grantKey(body, 1), "rank 2 is not the next grant");
        assertEq(record.budgetKey(body, 1, 0), record.grantKey(body, 1), "the next grant's first budget");
    }

    function test_grantDigests_matchIndependentEncoding() public view {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Novi Corpus Treasury Record"),
                keccak256("1"),
                block.chainid,
                address(record)
            )
        );
        address body = address(0xB0D1);
        uint256 number = 3;
        bytes32 text = keccak256("some words");
        uint64 from = 1_700_000_100;
        uint64 until = 1_700_090_000;
        uint256 nonce = 7;
        uint256 deadline = 1_700_003_600;

        bytes32 grant = keccak256(
            abi.encode(
                keccak256(
                    "Grant(string statement,address legalBody,uint256 number,bytes32 text,uint64 from,uint64 until,uint256 nonce,uint256 deadline)"
                ),
                keccak256(bytes(GRANT_STATEMENT)),
                body,
                number,
                text,
                from,
                until,
                nonce,
                deadline
            )
        );
        assertEq(
            record.grantDigest(GRANT_STATEMENT, body, number, text, from, until, nonce, deadline),
            keccak256(abi.encodePacked("\x19\x01", domain, grant)),
            "grant digest"
        );
        assertTrue(
            record.grantDigest("Other words.", body, number, text, from, until, nonce, deadline)
                != record.grantDigest(GRANT_STATEMENT, body, number, text, from, until, nonce, deadline),
            "the statement is signed"
        );

        bytes32 removal = keccak256(
            abi.encode(
                keccak256("GrantRemoval(address legalBody,uint256 number,uint256 nonce,uint256 deadline)"),
                body,
                number,
                nonce,
                deadline
            )
        );
        assertEq(
            record.grantRemovalDigest(body, number, nonce, deadline),
            keccak256(abi.encodePacked("\x19\x01", domain, removal)),
            "removal digest"
        );

        // A removal has the shape of a naming: the same four words, a number where the treasury is.
        // The type tells them apart.
        uint256 asNumber = uint256(uint160(safe));
        assertTrue(
            record.grantRemovalDigest(body, asNumber, nonce, deadline)
                != record.treasuryNamingDigest(body, safe, nonce, deadline),
            "a removal is not a naming"
        );
        assertTrue(
            record.grantRemovalDigest(body, asNumber, nonce, deadline)
                != record.agentKeyDigest(body, safe, nonce, deadline),
            "a removal is not a key"
        );
    }

    // ------------------------------------------------------------------
    // setGrant: a new grant and its approvals
    // ------------------------------------------------------------------

    function test_setGrant_new_bySignature() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        vm.roll(100);
        uint256 t = _now();
        uint64 until = _at(t + 30 days);
        uint256 d = _deadline();
        bytes memory sig = _signGrant(guardianPk, GRANT_STATEMENT, body, 0, text, 0, until, d);

        vm.recordLogs();
        vm.prank(stranger);
        bytes12 id = record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, sig);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(id, record.grantId(body, 0), "the grant's own id");
        assertEq(record.grantCount(body), 1);
        assertEq(record.recordNonce(body), 1);
        assertEq(logs.length, 2, "one record and one event");
        _assertRecorded(logs[0], body, 1, 0);
        _assertGrantRecorded(logs[1], body, id, 0, text, 0, until, guardian, GRANT_STATEMENT, sig);
        (uint64 count, uint64 lastBlock) = _thread(body);
        assertEq(count, 1, "thread plus one");
        assertEq(lastBlock, 100);

        _assertGrantOf(id, body, 0, 0);
        _assertCurrent(id, text, t, t + 30 days);
        _assertNothingWaiting(id);
        _assertInForce(id);
        assertEq(record.grantVersionCount(id), 1);
        _assertVersion(id, 0, text, t, t + 30 days, guardian);
        _assertTextAt(id, t, text, true);
        assertEq(record.textOf(text), bytes(GRANT_TEXT), "the words read back from the store");
    }

    /// A block number past 32 bits is kept whole as the last block of the legal body's thread.
    function test_setGrant_blockPastThirtyTwoBits() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        vm.roll(2 ** 32 + 5);
        uint64 until = _at(_now() + 30 days);

        vm.recordLogs();
        _setGrantBy(guardianPk, body, 0, text, 0, until);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        _assertRecorded(logs[0], body, 1, 0);
        (uint64 count, uint64 lastBlock) = _thread(body);
        assertEq(count, 1, "thread plus one");
        assertEq(lastBlock, 2 ** 32 + 5, "the block, past 32 bits");
    }

    function test_setGrant_byDirectCallOfGuardian() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        bytes32 narrower = _publish(NARROWER);
        uint256 t = _now();
        uint64 until = _at(t + 30 days);
        uint256 d = _deadline();

        vm.recordLogs();
        vm.prank(guardian);
        bytes12 id = record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, "");
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(logs.length, 2);
        _assertRecorded(logs[0], body, 1, 0);
        _assertGrantRecorded(logs[1], body, id, 0, text, 0, until, guardian, GRANT_STATEMENT, "");
        assertEq(record.recordNonce(body), 1, "the direct call uses up the nonce too");
        _assertVersion(id, 0, text, t, t + 30 days, guardian);
        _assertInForce(id);

        // A signature over the nonce the next call uses up is void once the guardian calls.
        bytes memory unsent = _signGrant(guardianPk, GRANT_STATEMENT, body, 0, narrower, 0, until, d);
        vm.prank(guardian);
        record.setGrant(body, 0, narrower, 0, until, GRANT_STATEMENT, d, "");
        assertEq(record.recordNonce(body), 2);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setGrant(body, 0, narrower, 0, until, GRANT_STATEMENT, d, unsent);
        _assertCurrent(id, narrower, t, t + 30 days);
    }

    function test_setGrant_byDirectCallOfContractGuardian() public {
        (address body, MockForwarder wallet) = _bodyOfContractGuardian();
        bytes32 text = _publish(GRANT_TEXT);
        bytes32 narrower = _publish(NARROWER);
        uint256 t = _now();
        uint64 until = _at(t + 30 days);
        uint256 d = _deadline();

        // A guardian with no signing feature approves nothing by a signature.
        bytes memory sig = _sign(guardianPk, record.grantDigest(GRANT_STATEMENT, body, 0, text, 0, until, 0, d));
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, sig);

        vm.roll(7);
        vm.recordLogs();
        bytes memory ret = wallet.forward(
            address(record), abi.encodeCall(TreasuryRecord.setGrant, (body, 0, text, 0, until, GRANT_STATEMENT, d, ""))
        );
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes12 id = abi.decode(ret, (bytes12));

        assertEq(id, record.grantId(body, 0));
        assertEq(logs.length, 2);
        _assertRecorded(logs[0], body, 1, 0);
        _assertGrantRecorded(logs[1], body, id, 0, text, 0, until, address(wallet), GRANT_STATEMENT, "");
        assertEq(record.recordNonce(body), 1);
        assertEq(record.grantCount(body), 1);
        _assertVersion(id, 0, text, t, t + 30 days, address(wallet));
        _assertInForce(id);

        // A change by its call too.
        wallet.forward(
            address(record),
            abi.encodeCall(TreasuryRecord.setGrant, (body, 0, narrower, 0, until, GRANT_STATEMENT, d, ""))
        );
        _assertCurrent(id, narrower, t, t + 30 days);
        _assertVersion(id, 1, narrower, t, t + 30 days, address(wallet));
        assertEq(record.recordNonce(body), 2);
    }

    function test_setGrant_signatureBindsEveryField() public {
        address body = _bodyOf(guardianPk);
        address other = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        bytes32 wider = _publish(WIDER);
        _grantOn(guardianPk, body);
        _grantOn(guardianPk, other);
        // Both bodies are at nonce 1 with one grant: only the legal body in the message tells
        // their grant 0 apart.
        assertEq(record.recordNonce(body), 1);
        assertEq(record.recordNonce(other), 1);
        uint256 t = _now();
        uint64 from = _at(t + 1 days);
        uint64 until = _at(t + 30 days);
        uint256 d = _deadline();
        bytes memory sig = _signGrant(guardianPk, GRANT_STATEMENT, body, 0, text, from, until, d);

        vm.startPrank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setGrant(body, 0, text, from, until, "I approve another grant.", d, sig);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setGrant(body, 1, text, from, until, GRANT_STATEMENT, d, sig);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setGrant(body, 0, wider, from, until, GRANT_STATEMENT, d, sig);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setGrant(body, 0, text, from + 1, until, GRANT_STATEMENT, d, sig);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, sig);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setGrant(body, 0, text, from, until + 1, GRANT_STATEMENT, d, sig);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setGrant(body, 0, text, from, until, GRANT_STATEMENT, d + 1, sig);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setGrant(other, 0, text, from, until, GRANT_STATEMENT, d, sig);

        // As signed, it passes once.
        record.setGrant(body, 0, text, from, until, GRANT_STATEMENT, d, sig);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setGrant(body, 0, text, from, until, GRANT_STATEMENT, d, sig);
        vm.stopPrank();

        assertEq(record.recordNonce(body), 2);
        assertEq(record.recordNonce(other), 1);
        assertEq(record.grantCount(body), 1);
        _assertWaiting(record.grantId(body, 0), text, t + 1 days, t + 30 days);
    }

    function test_setGrant_checksInOrder() public {
        address body = _bodyOf(guardianPk);
        address nobody = makeAddr("nobody");
        bytes32 text = _publish(GRANT_TEXT);
        bytes32 unpublished = keccak256("words nobody published");
        uint256 t = _now();
        uint64 until = _at(t + 30 days);
        uint64 pastFrom = 1;
        uint256 d = _deadline();
        bytes memory wrong = hex"1234";

        // Each call fails the check named and every check after it; the first one answers.
        vm.startPrank(stranger);
        vm.expectRevert(TreasuryRecord.BadDeadline.selector);
        record.setGrant(nobody, 7, unpublished, pastFrom, 1, "", t - 1, wrong);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.NoGuardian.selector, nobody));
        record.setGrant(nobody, 7, unpublished, pastFrom, 1, "", d, wrong);
        vm.expectRevert(TreasuryRecord.BadGrantNumber.selector);
        record.setGrant(body, 7, unpublished, pastFrom, 1, "", d, wrong);
        vm.expectRevert(TreasuryRecord.BadStatement.selector);
        record.setGrant(body, 0, unpublished, pastFrom, 1, "", d, wrong);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.TextNotPublished.selector, unpublished));
        record.setGrant(body, 0, unpublished, pastFrom, 1, GRANT_STATEMENT, d, wrong);
        vm.expectRevert(TreasuryRecord.BadDates.selector);
        record.setGrant(body, 0, text, pastFrom, 1, GRANT_STATEMENT, d, wrong);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, wrong);
        vm.stopPrank();
        assertEq(record.recordNonce(body), 0, "nothing moved");
        assertEq(record.grantCount(body), 0);

        // On a removed grant the approval is checked first: a stranger with no approval is told
        // so, and only an approved change learns that the grant is removed.
        _grantOn(guardianPk, body);
        _removeGrantBy(guardianPk, body, 0);
        bytes12 id = record.grantId(body, 0);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, "");
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.GrantIsRemoved.selector, id));
        record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, "");
    }

    function test_setGrant_numberTooHighRefused() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        uint64 until = _at(_now() + 30 days);
        uint256 d = _deadline();

        // With no grant yet, only number 0 is a grant. A number past 32 bits is refused too, even
        // where its low 32 bits would name a valid number.
        uint256[5] memory numbers = [uint256(1), 2, type(uint256).max, uint256(1) << 32, (uint256(1) << 32) + 1];
        for (uint256 i; i < numbers.length; ++i) {
            bytes memory sig = _signGrant(guardianPk, GRANT_STATEMENT, body, numbers[i], text, 0, until, d);
            vm.prank(stranger);
            vm.expectRevert(TreasuryRecord.BadGrantNumber.selector);
            record.setGrant(body, numbers[i], text, 0, until, GRANT_STATEMENT, d, sig);
        }
        vm.prank(guardian);
        vm.expectRevert(TreasuryRecord.BadGrantNumber.selector);
        record.setGrant(body, 1, text, 0, until, GRANT_STATEMENT, d, "");
        assertEq(record.grantCount(body), 0);
        assertEq(record.recordNonce(body), 0);

        // Number 0 is a new grant; then 1 is the next one and 2 is still refused.
        _setGrantBy(guardianPk, body, 0, text, 0, until);
        bytes memory two = _signGrant(guardianPk, GRANT_STATEMENT, body, 2, text, 0, until, d);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadGrantNumber.selector);
        record.setGrant(body, 2, text, 0, until, GRANT_STATEMENT, d, two);
        bytes12 id1 = _setGrantBy(guardianPk, body, 1, text, 0, until);
        _assertGrantOf(id1, body, 1, 0);
        assertEq(record.grantCount(body), 2);
        // One past 32 bits with the low bits of the next number (2) is still refused.
        bytes memory wraps = _signGrant(guardianPk, GRANT_STATEMENT, body, (uint256(1) << 32) + 2, text, 0, until, d);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadGrantNumber.selector);
        record.setGrant(body, (uint256(1) << 32) + 2, text, 0, until, GRANT_STATEMENT, d, wraps);
    }

    function test_setGrant_textNotPublishedRefused() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = keccak256(bytes(GRANT_TEXT));
        uint64 until = _at(_now() + 30 days);
        uint256 d = _deadline();
        assertFalse(record.isPublished(text));

        bytes memory sig = _signGrant(guardianPk, GRANT_STATEMENT, body, 0, text, 0, until, d);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.TextNotPublished.selector, text));
        record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, sig);
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.TextNotPublished.selector, bytes32(0)));
        record.setGrant(body, 0, bytes32(0), 0, until, GRANT_STATEMENT, d, "");

        // A draft staged and not sealed is not published.
        bytes32 draft = "draft";
        record.stagePart(draft, bytes(WIDER));
        bytes32 staged = keccak256(bytes(WIDER));
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.TextNotPublished.selector, staged));
        record.setGrant(body, 0, staged, 0, until, GRANT_STATEMENT, d, "");
        assertEq(record.recordNonce(body), 0);

        // Once the words are published, the same signature passes.
        assertEq(_publish(GRANT_TEXT), text);
        vm.prank(stranger);
        bytes12 id = record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, sig);
        _assertCurrent(id, text, _now(), until);
        _assertInForce(id);
    }

    function test_setGrant_statementEdges() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        uint64 until = _at(_now() + 30 days);

        _expectStatementRefused(body, text, until, "");
        _setGrantWithStatement(body, 0, text, until, "a");
        _setGrantWithStatement(body, 0, text, until, _ascii(2048));
        _expectStatementRefused(body, text, until, _ascii(2049));

        // Measured in bytes, not characters: "€" is three bytes.
        string memory atTheEdge = string.concat(_ascii(2045), unicode"€");
        assertEq(bytes(atTheEdge).length, 2048);
        _setGrantWithStatement(body, 0, text, until, atTheEdge);
        string memory overTheEdge = string.concat(_ascii(2046), unicode"€");
        assertEq(bytes(overTheEdge).length, 2049, "2,047 characters, 2,049 bytes");
        _expectStatementRefused(body, text, until, overTheEdge);

        assertEq(record.grantVersionCount(record.grantId(body, 0)), 3);
        assertEq(record.recordNonce(body), 3);
    }

    // ------------------------------------------------------------------
    // setGrant: dates
    // ------------------------------------------------------------------

    function test_setGrant_fromInThePastRefused() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        uint256 t = _now();
        uint64 until = _at(t + 30 days);

        _expectBadDates(body, 0, text, _at(t - 1), until);
        _expectBadDates(body, 0, text, _at(t - 1 days), until);
        _expectBadDates(body, 0, text, 1, until);

        // A start equal to the block's time is not in the past: in force at once.
        bytes12 id = _setGrantBy(guardianPk, body, 0, text, _at(t), until);
        _assertCurrent(id, text, t, t + 30 days);
        _assertNothingWaiting(id);
        _assertInForce(id);

        // A change cannot start in the past either.
        vm.warp(t + 1 days);
        _expectBadDates(body, 0, text, _at(t + 1 days - 1), until);
        assertEq(record.grantVersionCount(id), 1);
    }

    function test_setGrant_untilNotAfterStartRefused() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        uint256 t = _now();

        // Starting now: the end must be after now.
        _expectBadDates(body, 0, text, 0, _at(t));
        _expectBadDates(body, 0, text, 0, _at(t - 1));
        _expectBadDates(body, 0, text, 0, 1);
        // Starting later: the end must be after the start.
        _expectBadDates(body, 0, text, _at(t + 100), _at(t + 100));
        _expectBadDates(body, 0, text, _at(t + 100), _at(t + 99));
        assertEq(record.grantCount(body), 0);

        // One second after the start passes.
        bytes12 id0 = _setGrantBy(guardianPk, body, 0, text, 0, _at(t + 1));
        _assertCurrent(id0, text, t, t + 1);
        _assertInForce(id0);
        bytes12 id1 = _setGrantBy(guardianPk, body, 1, text, _at(t + 100), _at(t + 101));
        _assertWaiting(id1, text, t + 100, t + 101);
        _assertNotInForce(id1, NOT_STARTED);
    }

    function test_setGrant_untilAbove48BitsRefused() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        uint256 t = _now();
        uint256 max48 = type(uint48).max;

        _expectBadDates(body, 0, text, 0, _at(max48 + 1));
        _expectBadDates(body, 0, text, 0, type(uint64).max);
        // A start past 48 bits comes with an end past 48 bits.
        _expectBadDates(body, 0, text, _at(max48 + 1), _at(max48 + 2));
        assertEq(record.grantCount(body), 0);

        // The largest end that fits passes and reads back whole.
        bytes12 id0 = _setGrantBy(guardianPk, body, 0, text, 0, _at(max48));
        _assertCurrent(id0, text, t, max48);
        _assertVersion(id0, 0, text, t, max48, guardian);
        _assertInForce(id0);
        // So does the largest start below it.
        bytes12 id1 = _setGrantBy(guardianPk, body, 1, text, _at(max48 - 1), _at(max48));
        _assertWaiting(id1, text, max48 - 1, max48);
        _assertVersion(id1, 0, text, max48 - 1, max48, guardian);
    }

    // ------------------------------------------------------------------
    // Changes
    // ------------------------------------------------------------------

    function test_change_startingNow_replacesAtOnce() public {
        address body = _bodyOf(guardianPk);
        bytes32 first = _publish(GRANT_TEXT);
        bytes32 narrower = _publish(NARROWER);
        vm.roll(10);
        uint256 t0 = _now();
        bytes12 id = _setGrantBy(guardianPk, body, 0, first, 0, _at(t0 + 90 days));

        vm.roll(20);
        uint256 t1 = t0 + 10 days;
        vm.warp(t1);
        uint64 until = _at(t0 + 60 days);
        uint256 d = _deadline();
        bytes memory sig = _signGrant(guardianPk, GRANT_STATEMENT, body, 0, narrower, 0, until, d);
        vm.recordLogs();
        vm.prank(stranger);
        bytes12 same = record.setGrant(body, 0, narrower, 0, until, GRANT_STATEMENT, d, sig);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(same, id, "a change keeps the grant's id");
        assertEq(record.grantCount(body), 1, "a change is not a new grant");
        assertEq(logs.length, 2);
        _assertRecorded(logs[0], body, 2, 10);
        _assertGrantRecorded(logs[1], body, id, 0, narrower, 0, until, guardian, GRANT_STATEMENT, sig);

        // The new text is in force in the block that records it.
        _assertCurrent(id, narrower, t1, t0 + 60 days);
        _assertNothingWaiting(id);
        _assertInForce(id);

        // The first text is still readable with its dates and its approver.
        assertEq(record.grantVersionCount(id), 2);
        _assertVersion(id, 0, first, t0, t0 + 90 days, guardian);
        _assertVersion(id, 1, narrower, t1, t0 + 60 days, guardian);
        _assertTextAt(id, t1 - 1, first, true);
        _assertTextAt(id, t1, narrower, true);
    }

    function test_change_startingLater_waits() public {
        address body = _bodyOf(guardianPk);
        bytes32 first = _publish(GRANT_TEXT);
        bytes32 next = _publish(NARROWER);
        uint256 t0 = _now();
        bytes12 id = _setGrantBy(guardianPk, body, 0, first, 0, _at(t0 + 90 days));

        vm.warp(t0 + 1 days);
        uint256 start = t0 + 10 days;
        uint256 d = _deadline();
        bytes memory sig = _signGrant(guardianPk, GRANT_STATEMENT, body, 0, next, _at(start), _at(start + 5), d);
        vm.recordLogs();
        vm.prank(stranger);
        record.setGrant(body, 0, next, _at(start), _at(start + 5), GRANT_STATEMENT, d, sig);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assertGrantRecorded(logs[1], body, id, 0, next, _at(start), _at(start + 5), guardian, GRANT_STATEMENT, sig);

        assertEq(record.grantVersionCount(id), 2);
        _assertCurrent(id, first, t0, t0 + 90 days);
        _assertWaiting(id, next, start, start + 5);
        _assertInForce(id);

        // One second before its start, the old text is in force and the new one waits.
        vm.warp(start - 1);
        _assertCurrent(id, first, t0, t0 + 90 days);
        _assertWaiting(id, next, start, start + 5);
        _assertInForce(id);
        _assertTextAt(id, start - 1, first, true);

        // At its exact start second, with no transaction in between, the new text is in force.
        vm.warp(start);
        _assertCurrent(id, next, start, start + 5);
        _assertNothingWaiting(id);
        _assertInForce(id);
        _assertTextAt(id, start, next, true);

        // Its own end holds from then on, not the old text's.
        vm.warp(start + 5);
        _assertInForce(id);
        vm.warp(start + 6);
        _assertNotInForce(id, ENDED);
        _assertTextAt(id, start + 6, next, false);
        assertEq(record.grantVersionCount(id), 2, "the clock alone moved it");
    }

    /// A text that started before now is the text in force, never a waiting one: read a day
    /// after the first text started, and a day after a second text started, the grant shows
    /// nothing waiting. The test above reads each start in its own second.
    function test_grantOf_nothingWaitsOnceTheLastTextHasStarted() public {
        address body = _bodyOf(guardianPk);
        bytes32 first = _publish(GRANT_TEXT);
        bytes32 next = _publish(NARROWER);
        uint256 t0 = _now();
        bytes12 id = _setGrantBy(guardianPk, body, 0, first, 0, _at(t0 + 90 days));

        vm.warp(t0 + 1 days);
        _assertCurrent(id, first, t0, t0 + 90 days);
        _assertNothingWaiting(id);

        uint256 start = t0 + 10 days;
        _setGrantBy(guardianPk, body, 0, next, _at(start), _at(start + 30 days));
        _assertWaiting(id, next, start, start + 30 days);

        vm.warp(start + 1 days);
        _assertCurrent(id, next, start, start + 30 days);
        _assertNothingWaiting(id);
        _assertInForce(id);
    }

    function test_change_waitingReplacedByAnotherWaiting() public {
        address body = _bodyOf(guardianPk);
        bytes32 first = _publish(GRANT_TEXT);
        bytes32 wider = _publish(WIDER);
        bytes32 hosting = _publish(HOSTING);
        uint256 t0 = _now();
        bytes12 id = _setGrantBy(guardianPk, body, 0, first, 0, _at(t0 + 90 days));
        uint256 s1 = t0 + 10 days;
        _setGrantBy(guardianPk, body, 0, wider, _at(s1), _at(t0 + 60 days));
        assertEq(record.grantVersionCount(id), 2);
        _assertWaiting(id, wider, s1, t0 + 60 days);

        // Before it starts, another waiting text takes its place, here one that starts later.
        vm.warp(t0 + 1 days);
        uint256 s2 = t0 + 20 days;
        _setGrantBy(guardianPk, body, 0, hosting, _at(s2), _at(t0 + 70 days));
        assertEq(record.grantVersionCount(id), 2, "the waiting text is replaced, not added to");
        _assertWaiting(id, hosting, s2, t0 + 70 days);
        _assertVersion(id, 0, first, t0, t0 + 90 days, guardian);
        _assertVersion(id, 1, hosting, s2, t0 + 70 days, guardian);

        // The replaced text never comes into force: at its start the first text still is.
        vm.warp(s1);
        _assertCurrent(id, first, t0, t0 + 90 days);
        _assertTextAt(id, s1, first, true);
        _assertInForce(id);
        vm.warp(s2);
        _assertCurrent(id, hosting, s2, t0 + 70 days);
        _assertNothingWaiting(id);
        _assertInForce(id);
    }

    function test_change_waitingCancelledByATextStartingNow() public {
        address body = _bodyOf(guardianPk);
        bytes32 first = _publish(GRANT_TEXT);
        bytes32 wider = _publish(WIDER);
        uint256 t0 = _now();
        bytes12 id = _setGrantBy(guardianPk, body, 0, first, 0, _at(t0 + 90 days));
        uint256 s = t0 + 10 days;
        _setGrantBy(guardianPk, body, 0, wider, _at(s), _at(t0 + 60 days));
        _assertWaiting(id, wider, s, t0 + 60 days);

        // The guardian cancels the waiting text by signing the text in force again, starting now.
        vm.warp(t0 + 1 days);
        uint256 t1 = _now();
        _setGrantBy(guardianPk, body, 0, first, 0, _at(t0 + 90 days));
        assertEq(record.grantVersionCount(id), 2, "the waiting text is gone");
        _assertNothingWaiting(id);
        _assertVersion(id, 0, first, t0, t0 + 90 days, guardian);
        _assertVersion(id, 1, first, t1, t0 + 90 days, guardian);

        // At the cancelled text's start nothing changes.
        vm.warp(s);
        _assertCurrent(id, first, t1, t0 + 90 days);
        _assertTextAt(id, s, first, true);
        _assertInForce(id);
    }

    function test_change_twoTextsInOneSecond() public {
        address body = _bodyOf(guardianPk);
        bytes32 first = _publish(GRANT_TEXT);
        bytes32 narrower = _publish(NARROWER);
        bytes32 hosting = _publish(HOSTING);
        uint256 t0 = _now();
        bytes12 id = _setGrantBy(guardianPk, body, 0, first, 0, _at(t0 + 90 days));

        // Two changes starting now land in the same second: the later one is the text of that
        // second, and both stay in the list.
        vm.warp(t0 + 1 days);
        uint256 t1 = _now();
        _setGrantBy(guardianPk, body, 0, narrower, 0, _at(t0 + 60 days));
        _setGrantBy(guardianPk, body, 0, hosting, 0, _at(t0 + 50 days));
        assertEq(record.grantVersionCount(id), 3);
        _assertVersion(id, 1, narrower, t1, t0 + 60 days, guardian);
        _assertVersion(id, 2, hosting, t1, t0 + 50 days, guardian);
        _assertCurrent(id, hosting, t1, t0 + 50 days);
        _assertTextAt(id, t1, hosting, true);
        _assertTextAt(id, t1 - 1, first, true);
    }

    // ------------------------------------------------------------------
    // In force: the end, a pause, a start
    // ------------------------------------------------------------------

    function test_endSecond() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        uint256 t0 = _now();
        uint256 end = t0 + 1000;
        bytes12 id = _setGrantBy(guardianPk, body, 0, text, 0, _at(end));

        // In force during its last second, and not one second later.
        vm.warp(end);
        _assertInForce(id);
        _assertTextAt(id, end, text, true);
        vm.warp(end + 1);
        _assertNotInForce(id, ENDED);
        _assertTextAt(id, end + 1, text, false);
        // The text that ended is still the one shown.
        _assertCurrent(id, text, t0, end);
    }

    function test_pause_endsOnArrival_thenResumes() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        uint256 t0 = _now();
        bytes12 id = _setGrantBy(guardianPk, body, 0, text, 0, _at(t0 + 90 days));

        // The pause: no start and an end of zero. It holds in the very block it lands in.
        vm.warp(t0 + 5 days);
        vm.roll(30);
        uint256 t1 = _now();
        uint256 d = _deadline();
        bytes memory sig = _signGrant(guardianPk, GRANT_STATEMENT, body, 0, text, 0, 0, d);
        vm.recordLogs();
        vm.prank(stranger);
        record.setGrant(body, 0, text, 0, 0, GRANT_STATEMENT, d, sig);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        _assertGrantRecorded(logs[1], body, id, 0, text, 0, 0, guardian, GRANT_STATEMENT, sig);
        _assertNotInForce(id, ENDED);
        _assertVersion(id, 1, text, t1, t1 - 1, guardian);
        _assertCurrent(id, text, t1, t1 - 1);
        _assertNothingWaiting(id);
        _assertTextAt(id, t1, text, false);
        _assertTextAt(id, t1 - 1, text, true);

        // A pause is from now only: an end of zero with a start is refused, even a start of now.
        _expectBadDates(body, 0, text, _at(t1 + 1 days), 0);
        _expectBadDates(body, 0, text, _at(t1), 0);

        // Resumed later with a new end date.
        vm.warp(t1 + 2 days);
        uint256 t2 = _now();
        _assertNotInForce(id, ENDED);
        _setGrantBy(guardianPk, body, 0, text, 0, _at(t2 + 30 days));
        _assertInForce(id);
        _assertCurrent(id, text, t2, t2 + 30 days);
        assertEq(record.grantVersionCount(id), 3);
        _assertTextAt(id, t1 + 1 days, text, false);
        _assertTextAt(id, t2, text, true);
    }

    function test_endedThenWaitingTextStartsAgain() public {
        address body = _bodyOf(guardianPk);
        bytes32 first = _publish(GRANT_TEXT);
        bytes32 next = _publish(WIDER);
        uint256 t0 = _now();
        uint256 end = t0 + 10 days;
        bytes12 id = _setGrantBy(guardianPk, body, 0, first, 0, _at(end));
        vm.warp(t0 + 1 days);
        uint256 s = t0 + 20 days;
        _setGrantBy(guardianPk, body, 0, next, _at(s), _at(t0 + 60 days));

        // Between the end and the start the grant reads ended.
        vm.warp(end + 1);
        _assertNotInForce(id, ENDED);
        _assertCurrent(id, first, t0, end);
        _assertWaiting(id, next, s, t0 + 60 days);
        vm.warp(s - 1);
        _assertNotInForce(id, ENDED);
        _assertTextAt(id, s - 1, first, false);

        // At its start it is in force again, by itself.
        vm.warp(s);
        _assertInForce(id);
        _assertCurrent(id, next, s, t0 + 60 days);
        _assertNothingWaiting(id);
        _assertTextAt(id, s, next, true);
    }

    function test_firstTextWaiting() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        bytes32 other = _publish(HOSTING);
        uint256 t0 = _now();
        uint256 s = t0 + 7 days;
        bytes12 id = _setGrantBy(guardianPk, body, 0, text, _at(s), _at(s + 30 days));

        assertEq(record.grantCount(body), 1, "the grant exists from now");
        _assertGrantOf(id, body, 0, 0);
        _assertNotInForce(id, NOT_STARTED);
        _assertCurrent(id, bytes32(0), 0, 0);
        _assertWaiting(id, text, s, s + 30 days);
        _assertTextAt(id, t0, bytes32(0), false);

        // Replaced before it starts, the grant still has one text.
        vm.warp(t0 + 1 days);
        uint256 s2 = t0 + 8 days;
        _setGrantBy(guardianPk, body, 0, other, _at(s2), _at(s2 + 30 days));
        assertEq(record.grantVersionCount(id), 1);
        _assertWaiting(id, other, s2, s2 + 30 days);

        vm.warp(s);
        _assertNotInForce(id, NOT_STARTED);
        vm.warp(s2 - 1);
        _assertNotInForce(id, NOT_STARTED);
        vm.warp(s2);
        _assertInForce(id);
        _assertCurrent(id, other, s2, s2 + 30 days);
        _assertNothingWaiting(id);
    }

    function test_noGrant() public {
        address body = _bodyOf(guardianPk);
        bytes12 id = record.grantId(body, 0);

        _assertNotInForce(id, NO_GRANT);
        _assertNotInForce(bytes12(0), NO_GRANT);
        _assertGrantOf(id, address(0), 0, 0);
        _assertCurrent(id, bytes32(0), 0, 0);
        _assertNothingWaiting(id);
        assertEq(record.grantVersionCount(id), 0);
        _assertTextAt(id, _now(), bytes32(0), false);

        _grantOn(guardianPk, body);
        _assertInForce(id);
    }

    function test_inForce_removedIsSaidBeforeTheDates() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        uint256 t0 = _now();
        bytes12 ended = _setGrantBy(guardianPk, body, 0, text, 0, _at(t0 + 10));
        bytes12 waiting = _setGrantBy(guardianPk, body, 1, text, _at(t0 + 30 days), _at(t0 + 60 days));
        vm.warp(t0 + 11);
        _assertNotInForce(ended, ENDED);
        _assertNotInForce(waiting, NOT_STARTED);

        _removeGrantBy(guardianPk, body, 0);
        _removeGrantBy(guardianPk, body, 1);
        _assertNotInForce(ended, REMOVED);
        _assertNotInForce(waiting, REMOVED);

        // The removed grant's waiting text reaches its start: still removed.
        vm.warp(t0 + 45 days);
        _assertNotInForce(waiting, REMOVED);
        _assertTextAt(waiting, t0 + 45 days, text, false);
    }

    // ------------------------------------------------------------------
    // removeGrant
    // ------------------------------------------------------------------

    function test_remove_instantAndFinal() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        vm.roll(10);
        uint256 t0 = _now();
        uint64 until = _at(t0 + 90 days);
        bytes12 id = _setGrantBy(guardianPk, body, 0, text, 0, until);

        vm.roll(50);
        vm.warp(t0 + 1 days);
        uint256 t1 = _now();
        uint256 d = _deadline();
        bytes memory sig = _signRemoval(guardianPk, body, 0, d);
        vm.recordLogs();
        vm.prank(stranger);
        record.removeGrant(body, 0, d, sig);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(logs.length, 2, "one record and one event");
        _assertRecorded(logs[0], body, 2, 10);
        _assertGrantRemoved(logs[1], body, id, 0);
        assertEq(record.recordNonce(body), 2);

        // Removed in the same block.
        _assertNotInForce(id, REMOVED);
        _assertGrantOf(id, body, 0, t1);
        _assertTextAt(id, t1, text, false);
        _assertTextAt(id, t1 - 1, text, true);

        // A removed grant is never changed again, by a signature or by the guardian's call.
        bytes memory change = _signGrant(guardianPk, GRANT_STATEMENT, body, 0, text, 0, until, d);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.GrantIsRemoved.selector, id));
        record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, change);
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.GrantIsRemoved.selector, id));
        record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, "");

        // Nor removed twice.
        bytes memory again = _signRemoval(guardianPk, body, 0, d);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.GrantIsRemoved.selector, id));
        record.removeGrant(body, 0, d, again);
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.GrantIsRemoved.selector, id));
        record.removeGrant(body, 0, d, "");
        assertEq(record.recordNonce(body), 2);
        _assertGrantOf(id, body, 0, t1);

        // A new grant takes the next number, under a new id.
        bytes12 next = _grantOn(guardianPk, body);
        assertEq(next, record.grantId(body, 1));
        assertTrue(next != id);
        _assertGrantOf(next, body, 1, 0);
        _assertInForce(next);
        assertEq(record.grantCount(body), 2);
        _assertNotInForce(id, REMOVED);
    }

    function test_remove_byDirectCallOfContractGuardian() public {
        (address body, MockForwarder wallet) = _bodyOfContractGuardian();
        bytes32 text = _publish(GRANT_TEXT);
        uint64 until = _at(_now() + 30 days);
        uint256 d = _deadline();
        vm.roll(5);
        bytes memory ret = wallet.forward(
            address(record), abi.encodeCall(TreasuryRecord.setGrant, (body, 0, text, 0, until, GRANT_STATEMENT, d, ""))
        );
        bytes12 id = abi.decode(ret, (bytes12));
        _assertInForce(id);

        // A guardian with no signing feature removes nothing by a signature.
        bytes memory sig = _sign(guardianPk, record.grantRemovalDigest(body, 0, record.recordNonce(body), d));
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.removeGrant(body, 0, d, sig);

        vm.roll(6);
        vm.recordLogs();
        wallet.forward(address(record), abi.encodeCall(TreasuryRecord.removeGrant, (body, 0, d, "")));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 2);
        _assertRecorded(logs[0], body, 2, 5);
        _assertGrantRemoved(logs[1], body, id, 0);
        _assertNotInForce(id, REMOVED);
        _assertGrantOf(id, body, 0, _now());
        assertEq(record.recordNonce(body), 2);
    }

    function test_remove_strangerRefused() public {
        bytes12 id = _grant();
        address body = _bodyOfGrant(id);
        bytes32 text = _publish(GRANT_TEXT);
        uint64 until = _at(_now() + 30 days);
        uint256 d = _deadline();

        // With no signature, only the guardian's own call approves.
        address[3] memory callers = [stranger, agentKey, idOwner];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(TreasuryRecord.BadSignature.selector);
            record.removeGrant(body, 0, d, "");
        }
        // Another key's signature approves nothing.
        uint256[3] memory wrongKeys = [uint256(0xBAD), agentKeyPk, ownerPk];
        for (uint256 i; i < wrongKeys.length; ++i) {
            bytes memory sig = _signRemoval(wrongKeys[i], body, 0, d);
            vm.prank(stranger);
            vm.expectRevert(TreasuryRecord.BadSignature.selector);
            record.removeGrant(body, 0, d, sig);
        }
        // Nor does the guardian's approval of a change, or of another grant's removal.
        bytes memory change = _signGrant(guardianPk, GRANT_STATEMENT, body, 0, text, 0, until, d);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.removeGrant(body, 0, d, change);
        bytes memory otherNumber = _signRemoval(guardianPk, body, 1, d);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.removeGrant(body, 0, d, otherNumber);

        _assertInForce(id);
        _assertGrantOf(id, body, 0, 0);
        assertEq(record.recordNonce(body), 1);
        (uint64 count,) = _thread(body);
        assertEq(count, 1);
    }

    function test_remove_unknownNumberRefused() public {
        address body = _bodyOf(guardianPk);
        uint256 d = _deadline();

        // A body with no grant has nothing to remove.
        vm.prank(guardian);
        vm.expectRevert(TreasuryRecord.BadGrantNumber.selector);
        record.removeGrant(body, 0, d, "");

        _grantOn(guardianPk, body);
        uint256[3] memory numbers = [uint256(1), 2, type(uint256).max];
        for (uint256 i; i < numbers.length; ++i) {
            bytes memory sig = _signRemoval(guardianPk, body, numbers[i], d);
            vm.prank(stranger);
            vm.expectRevert(TreasuryRecord.BadGrantNumber.selector);
            record.removeGrant(body, numbers[i], d, sig);
            vm.prank(guardian);
            vm.expectRevert(TreasuryRecord.BadGrantNumber.selector);
            record.removeGrant(body, numbers[i], d, "");
        }

        // An address the factory did not create has no guardian.
        address nobody = makeAddr("nobody");
        vm.prank(nobody);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.NoGuardian.selector, nobody));
        record.removeGrant(nobody, 0, d, "");

        assertEq(record.recordNonce(body), 1);
        _assertInForce(record.grantId(body, 0));
    }

    function test_removeGrant_checksInOrder() public {
        address body = _bodyOf(guardianPk);
        address nobody = makeAddr("nobody");
        uint256 t = _now();
        uint256 d = _deadline();
        bytes memory wrong = hex"1234";
        bytes12 id = _grantOn(guardianPk, body);

        vm.startPrank(stranger);
        vm.expectRevert(TreasuryRecord.BadDeadline.selector);
        record.removeGrant(nobody, 7, t - 1, wrong);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.NoGuardian.selector, nobody));
        record.removeGrant(nobody, 7, d, wrong);
        vm.expectRevert(TreasuryRecord.BadGrantNumber.selector);
        record.removeGrant(body, 7, d, wrong);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.removeGrant(body, 0, d, wrong);
        vm.stopPrank();

        // On a removed grant, "removed" is said before the approval is checked.
        _removeGrantBy(guardianPk, body, 0);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.GrantIsRemoved.selector, id));
        record.removeGrant(body, 0, d, wrong);
    }

    // ------------------------------------------------------------------
    // Every text it ever had
    // ------------------------------------------------------------------

    function test_history_afterThreeChanges() public {
        address body = _bodyOf(guardianPk);
        bytes32 first = _publish(GRANT_TEXT);
        bytes32 narrower = _publish(NARROWER);
        bytes32 hosting = _publish(HOSTING);
        uint256 t0 = _now();
        bytes12 id = _setGrantBy(guardianPk, body, 0, first, 0, _at(t0 + 100 days));

        // Change 1: a narrower text, starting now.
        uint256 t1 = t0 + 10 days;
        vm.warp(t1);
        _setGrantBy(guardianPk, body, 0, narrower, 0, _at(t0 + 50 days));
        // Change 2: a pause.
        uint256 t2 = t0 + 20 days;
        vm.warp(t2);
        _setGrantBy(guardianPk, body, 0, narrower, 0, 0);
        // Change 3: resumed under other words.
        uint256 t3 = t0 + 30 days;
        vm.warp(t3);
        _setGrantBy(guardianPk, body, 0, hosting, 0, _at(t0 + 80 days));
        // Then removed.
        uint256 t4 = t0 + 40 days;
        vm.warp(t4);
        _removeGrantBy(guardianPk, body, 0);
        vm.warp(t0 + 200 days);

        // Every text, with its dates and its approver.
        assertEq(record.grantVersionCount(id), 4);
        _assertVersion(id, 0, first, t0, t0 + 100 days, guardian);
        _assertVersion(id, 1, narrower, t1, t0 + 50 days, guardian);
        _assertVersion(id, 2, narrower, t2, t2 - 1, guardian);
        _assertVersion(id, 3, hosting, t3, t0 + 80 days, guardian);
        _assertGrantOf(id, body, 0, t4);

        // The text of each moment, and whether it was in force then.
        _assertTextAt(id, t0 - 1, bytes32(0), false);
        _assertTextAt(id, t0, first, true);
        _assertTextAt(id, t0 + 5 days, first, true);
        _assertTextAt(id, t1 - 1, first, true);
        _assertTextAt(id, t1, narrower, true);
        _assertTextAt(id, t1 + 5 days, narrower, true);
        _assertTextAt(id, t2 - 1, narrower, true);
        _assertTextAt(id, t2, narrower, false);
        _assertTextAt(id, t2 + 5 days, narrower, false);
        _assertTextAt(id, t3, hosting, true);
        _assertTextAt(id, t3 + 5 days, hosting, true);
        _assertTextAt(id, t4 - 1, hosting, true);
        _assertTextAt(id, t4, hosting, false);
        _assertTextAt(id, t4 + 5 days, hosting, false);
        _assertNotInForce(id, REMOVED);
    }

    function test_history_approvedByFollowsAChangeOfGuardian() public {
        address body = _bodyOf(guardianPk);
        bytes32 narrower = _publish(NARROWER);
        uint256 t0 = _now();
        bytes12 id = _grantOn(guardianPk, body);

        _scheduleGuardianChange(body, guardianPk, newGuardianPk);
        _completeGuardianChange(body);
        assertEq(_guardianInFactory(body), newGuardian);
        _assertInForce(id);

        // The old guardian approves nothing now.
        uint256 t1 = _now();
        uint64 until = _at(t1 + 30 days);
        uint256 d = _deadline();
        bytes memory byOld = _signGrant(guardianPk, GRANT_STATEMENT, body, 0, narrower, 0, until, d);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setGrant(body, 0, narrower, 0, until, GRANT_STATEMENT, d, byOld);

        // The new guardian's text carries the new address; the first keeps the old.
        bytes memory byNew = _signGrant(newGuardianPk, GRANT_STATEMENT, body, 0, narrower, 0, until, d);
        vm.recordLogs();
        vm.prank(stranger);
        record.setGrant(body, 0, narrower, 0, until, GRANT_STATEMENT, d, byNew);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assertGrantRecorded(logs[1], body, id, 0, narrower, 0, until, newGuardian, GRANT_STATEMENT, byNew);
        _assertVersion(id, 0, keccak256(bytes(GRANT_TEXT)), t0, t0 + GRANT_TERM, guardian);
        _assertVersion(id, 1, narrower, t1, t1 + 30 days, newGuardian);
        _assertInForce(id);
    }

    /// @dev History is kept by the second, on purpose. Several transactions can share a time, so
    ///      for a second in which a write landed the record answers the state after the last write
    ///      of that second; a payment earlier in that second is placed by its block and its
    ///      position in the block. The second before is untouched, and the second itself is marked
    ///      in the state: by `removedAt`, or by the `from` of the text the write recorded.
    function test_history_writeSecondAnswersTheLaterState() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        bytes32 narrower = _publish(NARROWER);
        uint256 t0 = _now();
        bytes12 removed = _setGrantBy(guardianPk, body, 0, text, 0, _at(t0 + 90 days));
        bytes12 paused = _setGrantBy(guardianPk, body, 1, text, 0, _at(t0 + 90 days));

        // At a later second T, both grants read in force.
        vm.warp(t0 + 1 days);
        uint256 t = _now();
        _assertInForce(removed);
        _assertTextAt(removed, t, text, true);
        _assertInForce(paused);
        _assertTextAt(paused, t, text, true);

        // Still in second T, in a neighbouring block: the first grant is removed, and the second
        // paused under other words.
        vm.roll(vm.getBlockNumber() + 1);
        _removeGrantBy(guardianPk, body, 0);
        _setGrantBy(guardianPk, body, 1, narrower, 0, 0);
        assertEq(_now(), t, "the same second");

        // Second T now answers the state after its last write; second T - 1 is unchanged.
        _assertNotInForce(removed, REMOVED);
        _assertTextAt(removed, t, text, false);
        _assertTextAt(removed, t - 1, text, true);
        _assertGrantOf(removed, body, 0, t);

        _assertNotInForce(paused, ENDED);
        _assertTextAt(paused, t, narrower, false);
        _assertTextAt(paused, t - 1, text, true);
        _assertVersion(paused, 1, narrower, t, t - 1, guardian);
    }

    // ------------------------------------------------------------------
    // The id held, a body taken back, the one nonce
    // ------------------------------------------------------------------

    function test_grantIdTaken() public {
        address body = _bodyOf(guardianPk);
        address other = _bodyOf(guardianPk);
        bytes12 id = record.grantId(body, 0);

        // A real clash needs about 2^96 tries. Plant one: another legal body under the id the
        // body's next grant would take.
        // forge-lint: disable-next-line(asm-keccak256)
        bytes32 slot = keccak256(abi.encode(id, GRANTS_SLOT));
        vm.store(address(record), slot, bytes32(uint256(uint160(other))));
        _assertGrantOf(id, other, 0, 0);
        assertEq(record.grantVersionCount(id), 0);

        bytes32 text = _publish(GRANT_TEXT);
        uint64 until = _at(_now() + 30 days);
        uint256 d = _deadline();
        bytes memory sig = _signGrant(guardianPk, GRANT_STATEMENT, body, 0, text, 0, until, d);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.GrantIdTaken.selector, id));
        record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, sig);
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.GrantIdTaken.selector, id));
        record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, "");

        // Nothing moved, and the planted grant is untouched.
        assertEq(record.grantCount(body), 0);
        assertEq(record.recordNonce(body), 0);
        (uint64 count,) = _thread(body);
        assertEq(count, 0);
        _assertGrantOf(id, other, 0, 0);
        assertEq(record.grantVersionCount(id), 0);
    }

    function test_disavowedBody_stillNarrowsExtendsAndRemoves() public {
        address body = _bodyOf(guardianPk);
        bytes12 id = _grantOn(guardianPk, body);
        bytes32 narrower = _publish(NARROWER);
        vm.prank(novi);
        factory.disavowLegalBody(body, "created with a stolen key");
        assertFalse(factory.isLegalBody(body));
        assertEq(_guardianInFactory(body), guardian);

        // No grant write asks the factory whether it created the body.
        vm.expectCall(address(factory), abi.encodeCall(ILegalBodyFactoryReads.isLegalBody, (body)), 0);

        // Narrows, by a signature.
        uint256 t = _now();
        _setGrantBy(guardianPk, body, 0, narrower, 0, _at(t + 30 days));
        _assertCurrent(id, narrower, t, t + 30 days);
        _assertInForce(id);
        // Extends, by the guardian's own call.
        vm.prank(guardian);
        record.setGrant(body, 0, narrower, 0, _at(t + 120 days), GRANT_STATEMENT, _deadline(), "");
        _assertCurrent(id, narrower, t, t + 120 days);
        // Records a new grant.
        bytes12 second = _grantOn(guardianPk, body);
        _assertInForce(second);
        // Removes.
        _removeGrantBy(guardianPk, body, 0);
        _assertNotInForce(id, REMOVED);

        assertEq(record.recordNonce(body), 5);
        (uint64 count,) = _thread(body);
        assertEq(count, 5);
    }

    function test_nonceSharedAcrossMessages() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        uint64 until = _at(_now() + 30 days);
        uint256 d = _deadline();
        _nameBy(guardianPk, body, safe);
        assertEq(record.recordNonce(body), 1);

        // A naming signed for nonce 1 and not sent is void once a grant uses nonce 1.
        bytes memory naming = _signNaming(guardianPk, body, otherSafe, d);
        _grantOn(guardianPk, body);
        assertEq(record.recordNonce(body), 2);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setTreasury(body, otherSafe, d, naming);

        // A change and a removal signed for nonce 2 are void once the agent's key uses nonce 2.
        bytes memory change = _signGrant(guardianPk, GRANT_STATEMENT, body, 0, text, 0, until, d);
        bytes memory removal = _signRemoval(guardianPk, body, 0, d);
        vm.prank(guardian);
        record.setAgentKey(body, agentKey, d, "");
        assertEq(record.recordNonce(body), 3);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, change);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.removeGrant(body, 0, d, removal);

        // A removal and a change signed over the same nonce: once one is sent, the other is void.
        change = _signGrant(guardianPk, GRANT_STATEMENT, body, 0, text, 0, until, d);
        removal = _signRemoval(guardianPk, body, 0, d);
        vm.prank(stranger);
        record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, change);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.removeGrant(body, 0, d, removal);
        assertEq(record.recordNonce(body), 4);
        assertEq(record.namedTreasuryOf(body), safe);
        _assertInForce(record.grantId(body, 0));
    }

    // ------------------------------------------------------------------
    // Gas
    // ------------------------------------------------------------------

    /// @dev Logs the gas of the three grant writes, each signed by the guardian and sent by a
    ///      stranger, measured from the test's own call. `vm.cool` before each call makes the
    ///      record's and the factory's slots cold again and leaves their accounts warm. It does
    ///      not reset what this one test transaction counts as a slot's original value: a slot
    ///      already written earlier in the test (the nonce, the thread, the versions' length, the
    ///      grant's first slot) is priced as a dirty write, 100 gas instead of 2,900. So the new
    ///      grant's storage is priced as a transaction of its own would price it, and the
    ///      narrowing and the removal are each about 8,400 gas low. Running this test with
    ///      `--isolate` gives whole transactions, base cost and calldata included. Logged only;
    ///      no bound.
    function test_gas_grantWrites() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        bytes32 narrower = _publish(NARROWER);
        uint256 t = _now();

        // A new grant.
        uint64 until = _at(t + 90 days);
        uint256 d = _deadline();
        bytes memory sig = _signGrant(guardianPk, GRANT_STATEMENT, body, 0, text, 0, until, d);
        vm.cool(address(record));
        vm.cool(address(factory));
        vm.prank(stranger);
        uint256 start = gasleft();
        bytes12 id = record.setGrant(body, 0, text, 0, until, GRANT_STATEMENT, d, sig);
        uint256 newGrant = start - gasleft();

        // A narrowing: a change starting now, a day later.
        vm.warp(t + 1 days);
        until = _at(t + 60 days);
        d = _deadline();
        sig = _signGrant(guardianPk, GRANT_STATEMENT, body, 0, narrower, 0, until, d);
        vm.cool(address(record));
        vm.cool(address(factory));
        vm.prank(stranger);
        start = gasleft();
        record.setGrant(body, 0, narrower, 0, until, GRANT_STATEMENT, d, sig);
        uint256 narrowing = start - gasleft();

        // A removal.
        d = _deadline();
        sig = _signRemoval(guardianPk, body, 0, d);
        vm.cool(address(record));
        vm.cool(address(factory));
        vm.prank(stranger);
        start = gasleft();
        record.removeGrant(body, 0, d, sig);
        uint256 removal = start - gasleft();

        emit log_named_uint("gas of a new grant (slots cold, accounts warm)", newGrant);
        emit log_named_uint(
            "gas of a narrowing starting now (cold, 3 earlier-written slots priced dirty: about 8,400 low)", narrowing
        );
        emit log_named_uint("gas of a removal (cold, 3 earlier-written slots priced dirty: about 8,400 low)", removal);
        assertEq(record.grantVersionCount(id), 2);
        _assertNotInForce(id, REMOVED);
    }
}
