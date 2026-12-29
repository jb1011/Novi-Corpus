// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CompanyRecord} from "../src/CompanyRecord.sol";
import {MockRolesCaller} from "./mocks/MockRolesCaller.sol";
import {CompanyRecordTestBase} from "./helpers/CompanyRecordTestBase.sol";

/// @dev The Company record: voiding and replacing a confirmer, what a legal body reads, and the
///      check that no call on the Company record changes an answer of the treasury record. The
///      construction, the ownership, the company's own line and our confirmation are in
///      `CompanyRecord.t.sol`; the fixture and the helpers are in
///      `helpers/CompanyRecordTestBase.sol`.
contract CompanyRecordConfirmerTest is CompanyRecordTestBase {
    // ------------------------------------------------------------------
    // Voiding and replacing a confirmer
    // ------------------------------------------------------------------

    function test_voidConfirmer_beforeAndAfter() public {
        address x = makeAddr("companyX");
        address y = makeAddr("companyY");
        address z = makeAddr("companyZ");
        _setCompany(x, details);
        _setCompany(y, details);
        _setCompany(z, details);

        // The times of the test are 100, 150 and 200 seconds after the fixture's clock.
        uint256 base = _now();
        uint256 until = base + 365 days;
        vm.warp(base + 100);
        _confirm(hot, x, details, until);
        vm.warp(base + 150);
        _confirm(hot, z, details, until);
        vm.warp(base + 200);
        _confirm(hot, y, details, until);
        assertTrue(companies.isConfirmed(x));
        assertTrue(companies.isConfirmed(y));
        assertTrue(companies.isConfirmed(z));
        bytes memory lineX = abi.encode(_line(x));

        vm.recordLogs();
        vm.prank(cold);
        companies.voidConfirmer(hot, _at(base + 150));
        _assertOnlyEvent(
            vm.getRecordedLogs(), CompanyRecord.ConfirmerVoided.selector, _topic(hot), abi.encode(_at(base + 150))
        );
        assertEq(companies.voidedFrom(hot), _at(base + 150));

        assertTrue(companies.isConfirmed(x), "written before the time: still counts");
        assertFalse(companies.isConfirmed(z), "written at the time: voided");
        assertFalse(companies.isConfirmed(y), "written after the time: voided");
        assertEq(abi.encode(_line(x)), lineX, "a void writes no line");

        // The voided key is still the confirmer, and from its time on it writes no confirmation.
        assertEq(companies.confirmer(), hot);
        vm.warp(base + 300);
        vm.prank(hot);
        vm.expectRevert(CompanyRecord.VoidedConfirmer.selector);
        companies.setConfirmation(y, details, _at(until));
        assertFalse(companies.isConfirmed(y));

        // A new confirmation of Y by the owner is valid.
        _confirm(cold, y, details, until);
        assertTrue(companies.isConfirmed(y));

        // The voided key cannot write over it, to confirm again or to pull it back: Y stays
        // confirmed, as the owner wrote it.
        vm.prank(hot);
        vm.expectRevert(CompanyRecord.VoidedConfirmer.selector);
        companies.setConfirmation(y, details, _at(until));
        vm.prank(hot);
        vm.expectRevert(CompanyRecord.VoidedConfirmer.selector);
        companies.setConfirmation(y, details, _at(base));
        assertTrue(companies.isConfirmed(y), "the owner's confirmation stands");
        _assertConfirmation(y, details, until, cold, base + 300);

        // A new call replaces the time: earlier, and X no longer counts; later again, and it does.
        vm.prank(cold);
        companies.voidConfirmer(hot, _at(base + 100));
        assertEq(companies.voidedFrom(hot), _at(base + 100));
        assertFalse(companies.isConfirmed(x));
        vm.prank(cold);
        companies.voidConfirmer(hot, _at(base + 101));
        assertEq(companies.voidedFrom(hot), _at(base + 101));
        assertTrue(companies.isConfirmed(x));
        assertFalse(companies.isConfirmed(z));
        assertTrue(companies.isConfirmed(y), "the owner's confirmation is not the voided key's");
    }

    /// A void whose time is still ahead: the key confirms until that time, and what it wrote
    /// before it still counts; from that second on, it writes no confirmation.
    function test_voidConfirmer_timeAheadLetsTheKeyWriteUntilThen() public {
        _setCompany(companyA, details);
        _setCompany(companyB, details);
        uint256 until = _aYear();
        uint256 from = _now() + 10 days;
        vm.prank(cold);
        companies.voidConfirmer(hot, _at(from));

        _confirm(hot, companyA, details, until);
        assertTrue(companies.isConfirmed(companyA), "written long before the time: counts");
        vm.warp(from - 1);
        _confirm(hot, companyB, details, until);
        assertTrue(companies.isConfirmed(companyB), "written in the last second before the time: counts");

        vm.warp(from);
        vm.prank(hot);
        vm.expectRevert(CompanyRecord.VoidedConfirmer.selector);
        companies.setConfirmation(companyA, details, _at(until));
        assertTrue(companies.isConfirmed(companyA), "what it wrote before still counts");
        assertTrue(companies.isConfirmed(companyB));
        _assertConfirmation(companyB, details, until, hot, from - 1);
    }

    /// The owner that voided its own address writes no confirmation from that time on, and
    /// lifts the void with a new call and a time far ahead. The void never stops the owner's
    /// own functions.
    function test_voidConfirmer_ownerLiftsItsOwnVoid() public {
        _setCompany(companyA, details);
        uint256 until = _aYear();
        vm.prank(cold);
        companies.voidConfirmer(cold, _at(_now()));

        vm.prank(cold);
        vm.expectRevert(CompanyRecord.VoidedConfirmer.selector);
        companies.setConfirmation(companyA, details, _at(until));
        assertFalse(companies.isConfirmed(companyA));

        vm.prank(cold);
        companies.voidConfirmer(cold, type(uint64).max);
        assertEq(companies.voidedFrom(cold), type(uint64).max);
        _confirm(cold, companyA, details, until);
        assertTrue(companies.isConfirmed(companyA), "lifted: the owner confirms again");
    }

    function test_voidConfirmer_strangerRefused() public {
        vm.prank(stranger);
        vm.expectRevert(_unauthorized(stranger));
        companies.voidConfirmer(hot, _at(_now()));
        assertEq(companies.voidedFrom(hot), 0);

        // The confirmer cannot move the time it is voided from.
        uint64 from = _at(_now());
        vm.prank(cold);
        companies.voidConfirmer(hot, from);
        vm.prank(hot);
        vm.expectRevert(_unauthorized(hot));
        companies.voidConfirmer(hot, _at(_now() + 365 days));
        assertEq(companies.voidedFrom(hot), from);
    }

    function test_voidConfirmer_zeroTimeRefused() public {
        vm.prank(cold);
        vm.expectRevert(CompanyRecord.BadDate.selector);
        companies.voidConfirmer(hot, 0);
        assertEq(companies.voidedFrom(hot), 0);

        // A void once written is never cleared with zero.
        uint64 from = _at(_now());
        vm.prank(cold);
        companies.voidConfirmer(hot, from);
        vm.prank(cold);
        vm.expectRevert(CompanyRecord.BadDate.selector);
        companies.voidConfirmer(hot, 0);
        assertEq(companies.voidedFrom(hot), from);
    }

    function test_setConfirmer_replaces() public {
        address nextHot = makeAddr("nextHot");
        _setCompany(companyA, details);
        _setCompany(companyB, details);
        uint256 until = _aYear();
        uint256 at = _now();
        _confirm(hot, companyA, details, until);

        vm.prank(stranger);
        vm.expectRevert(_unauthorized(stranger));
        companies.setConfirmer(stranger);
        vm.prank(hot);
        vm.expectRevert(_unauthorized(hot));
        companies.setConfirmer(nextHot);

        vm.recordLogs();
        vm.prank(cold);
        companies.setConfirmer(nextHot);
        _assertOnlyEvent(vm.getRecordedLogs(), CompanyRecord.ConfirmerSet.selector, _topic(hot), _topic(nextHot), "");
        assertEq(companies.confirmer(), nextHot);

        // The old confirmer is refused, the new one accepted.
        vm.prank(hot);
        vm.expectRevert(CompanyRecord.NotConfirmer.selector);
        companies.setConfirmation(companyB, details, _at(until));
        _confirm(nextHot, companyB, details, until);
        assertTrue(companies.isConfirmed(companyB));

        // What the old one wrote before stays valid.
        assertTrue(companies.isConfirmed(companyA));
        _assertConfirmation(companyA, details, until, hot, at);

        // Zero leaves no confirmer; the owner still confirms.
        vm.recordLogs();
        vm.prank(cold);
        companies.setConfirmer(address(0));
        _assertOnlyEvent(
            vm.getRecordedLogs(), CompanyRecord.ConfirmerSet.selector, _topic(nextHot), _topic(address(0)), ""
        );
        assertEq(companies.confirmer(), address(0));
        vm.prank(nextHot);
        vm.expectRevert(CompanyRecord.NotConfirmer.selector);
        companies.setConfirmation(companyB, details, _at(until));
        _confirm(cold, companyB, details, until);
        assertTrue(companies.isConfirmed(companyA));
        assertTrue(companies.isConfirmed(companyB));
    }

    // ------------------------------------------------------------------
    // A legal body's confirmation
    // ------------------------------------------------------------------

    function test_confirmationOf_followsTheGuardian() public {
        address next = vm.addr(nextGuardianPk);
        address body = _bodyOf(guardianPk);
        _setCompany(guardian, details);
        uint256 until = _aYear();
        _confirm(hot, guardian, details, until);

        (address company, uint64 confirmedUntil, bool valid) = companies.confirmationOf(body);
        assertEq(company, guardian);
        assertEq(confirmedUntil, _at(until));
        assertTrue(valid);

        // The next guardian has a line of its own, not confirmed.
        _setCompany(next, otherDetails);
        _scheduleGuardianChange(body, guardianPk, nextGuardianPk);
        // While the change waits, the body still reads its guardian's line.
        (company,, valid) = companies.confirmationOf(body);
        assertEq(company, guardian);
        assertTrue(valid);

        _completeGuardianChange(body);
        assertEq(_guardianInFactory(body), next);
        (company, confirmedUntil, valid) = companies.confirmationOf(body);
        assertEq(company, next, "the body reads the new guardian's line");
        assertEq(confirmedUntil, 0);
        assertFalse(valid);

        // The old guardian's line keeps our confirmation, which no longer speaks for this body.
        assertTrue(companies.isConfirmed(guardian));

        // Once the new line is confirmed, the body reads that confirmation.
        uint256 untilNext = _now() + 200 days;
        _confirm(hot, next, otherDetails, untilNext);
        (company, confirmedUntil, valid) = companies.confirmationOf(body);
        assertEq(company, next);
        assertEq(confirmedUntil, _at(untilNext));
        assertTrue(valid);
    }

    function test_confirmationOf_disavowedBodyNotValid() public {
        address body = _bodyOf(guardianPk);
        address otherBody = _bodyOf(guardianPk);
        _setCompany(guardian, details);
        uint256 until = _aYear();
        _confirm(hot, guardian, details, until);
        (,, bool valid) = companies.confirmationOf(body);
        assertTrue(valid);

        vm.prank(novi);
        factory.disavowLegalBody(body, TAKE_BACK_REASON);
        assertFalse(factory.isLegalBody(body));

        address company;
        uint64 confirmedUntil;
        (company, confirmedUntil, valid) = companies.confirmationOf(body);
        assertEq(company, guardian, "the factory still records the guardian");
        assertEq(confirmedUntil, _at(until));
        assertFalse(valid, "a body taken back never shows our confirmation");

        // The company's line, and its other body, keep our confirmation.
        assertTrue(companies.isConfirmed(guardian));
        (,, valid) = companies.confirmationOf(otherBody);
        assertTrue(valid);
    }

    function test_confirmationOf_unknownAddress() public {
        // A company with a confirmed line, whose own address is no legal body.
        _setCompany(companyA, details);
        _confirm(hot, companyA, details, _aYear());

        address[4] memory unknown = [address(0), stranger, companyA, address(record)];
        for (uint256 i = 0; i < unknown.length; i++) {
            (address company, uint64 confirmedUntil, bool valid) = companies.confirmationOf(unknown[i]);
            assertEq(company, address(0), "no company");
            assertEq(confirmedUntil, 0, "no date");
            assertFalse(valid, "not valid");
        }
    }

    // ------------------------------------------------------------------
    // The treasury record is never touched
    // ------------------------------------------------------------------

    function test_noCallChangesTheTreasuryRecord() public {
        // A body that pays: grant 0 in force, an agent key, a treasury named and accepted, and a
        // rule layer whose Safe is that treasury.
        address safe = makeAddr("safe");
        address body = _bodyOf(guardianPk);
        bytes12 id = _grantOn(guardianPk, body);
        _setKeyBy(guardianPk, body, agentKey);
        _nameBy(guardianPk, body, safe);
        _accept(safe, body);
        MockRolesCaller rules = new MockRolesCaller(safe);

        assertEq(record.treasuryOf(body), safe);
        assertEq(record.agentKeyOf(body), agentKey);
        (bool inForce,) = record.grantInForce(id);
        assertTrue(inForce);
        (bool ok, bytes32 reason) = rules.ask(address(record), id);
        assertTrue(ok, "check passes");
        assertEq(reason, bytes32(0));
        bytes memory before = _treasuryAnswers(body, id, rules);

        // Every write of the Company record that passes; the line written is this body's
        // guardian's.
        vm.record();
        _setCompany(guardian, details);
        vm.prank(guardian);
        companies.confirmCompany();
        _confirm(hot, guardian, details, _aYear());
        _confirm(cold, guardian, details, _aYear());
        vm.prank(cold);
        companies.voidConfirmer(hot, _at(_now()));
        vm.prank(cold);
        companies.setConfirmer(makeAddr("nextHot"));
        address nextCold = makeAddr("nextCold");
        vm.prank(cold);
        companies.transferOwnership(nextCold);
        vm.prank(nextCold);
        companies.acceptOwnership();
        (bytes32[] memory reads, bytes32[] memory writes) = vm.accesses(address(record));
        assertGt(reads.length, 0, "the recording saw the record's storage: setCompany reads the store");
        assertEq(writes.length, 0, "no storage of the treasury record is written");
        (,, bool valid) = companies.confirmationOf(body);
        assertTrue(valid, "the writes took effect");

        assertEq(_treasuryAnswers(body, id, rules), before, "the four answers are unchanged");
    }
}
