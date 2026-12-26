// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {CompanyRecord} from "../src/CompanyRecord.sol";
import {MockForwarder} from "./mocks/MockForwarder.sol";
import {CompanyRecordTestBase} from "./helpers/CompanyRecordTestBase.sol";

/// @dev The Company record. Each address writes its own line: the fingerprint of its company's
///      details, published in the treasury record's store, and the time of its own confirmation.
///      Our confirmer, or the owner, confirms the details on a line until a date, and the
///      confirmation ends by itself after that date. The owner replaces the confirmer, voids what
///      a confirmer wrote from a given time on, and hands its ownership on in two steps. A legal
///      body reads the line of the guardian the factory records for it now, and reads as
///      confirmed only while the factory says it created the body and has not taken it back. No
///      call on this record changes an answer of the treasury record.
///      This file holds the construction and the ownership, the company's own line, and our
///      confirmation. Voiding and replacing a confirmer, what a legal body reads, and the check
///      that no call touches the treasury record are in `CompanyRecordConfirmer.t.sol`; the
///      fixture and the helpers are in `helpers/CompanyRecordTestBase.sol`.
contract CompanyRecordTest is CompanyRecordTestBase {
    // ------------------------------------------------------------------
    // Construction and ownership
    // ------------------------------------------------------------------

    function test_constructor_refusals() public {
        vm.expectRevert(CompanyRecord.ZeroAddress.selector);
        new CompanyRecord(address(0), address(record), cold, hot);

        vm.expectRevert(CompanyRecord.ZeroAddress.selector);
        new CompanyRecord(address(factory), address(0), cold, hot);

        // Ownable's constructor runs before the record's own, so a zero owner is refused with
        // OpenZeppelin's own error.
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableInvalidOwner.selector, address(0)));
        new CompanyRecord(address(factory), address(record), address(0), hot);

        // A zero confirmer is allowed: there is no confirmer, and the owner alone confirms.
        CompanyRecord noConfirmer = new CompanyRecord(address(factory), address(record), cold, address(0));
        assertEq(noConfirmer.confirmer(), address(0));
        assertEq(noConfirmer.owner(), cold);
        vm.prank(companyA);
        noConfirmer.setCompany(details);
        vm.prank(stranger);
        vm.expectRevert(CompanyRecord.NotConfirmer.selector);
        noConfirmer.setConfirmation(companyA, details, _at(_aYear()));
        vm.prank(cold);
        noConfirmer.setConfirmation(companyA, details, _at(_aYear()));
        assertTrue(noConfirmer.isConfirmed(companyA));

        // With every address given, the record keeps each one.
        assertEq(address(companies.factory()), address(factory));
        assertEq(address(companies.treasuryRecord()), address(record));
        assertEq(companies.owner(), cold);
        assertEq(companies.pendingOwner(), address(0));
        assertEq(companies.confirmer(), hot);
        assertEq(companies.MAX_CONFIRMATION(), 400 days);
    }


    /// The constructor announces the first confirmer with `ConfirmerSet`, `previous` zero, so the
    /// events alone give every confirmer from the first; a zero confirmer is announced too.
    function test_constructor_emitsTheFirstConfirmer() public {
        vm.recordLogs();
        CompanyRecord withConfirmer = new CompanyRecord(address(factory), address(record), cold, hot);
        _assertOnlyConfirmerSet(vm.getRecordedLogs(), address(withConfirmer), address(0), hot);

        vm.recordLogs();
        CompanyRecord noConfirmer = new CompanyRecord(address(factory), address(record), cold, address(0));
        _assertOnlyConfirmerSet(vm.getRecordedLogs(), address(noConfirmer), address(0), address(0));
    }

    function test_renounceOwnership_refused() public {
        vm.prank(cold);
        vm.expectRevert(CompanyRecord.CannotRenounce.selector);
        companies.renounceOwnership();
        assertEq(companies.owner(), cold);

        vm.prank(stranger);
        vm.expectRevert(CompanyRecord.CannotRenounce.selector);
        companies.renounceOwnership();
        assertEq(companies.owner(), cold);

        // The owner keeps every right.
        vm.prank(cold);
        companies.setConfirmer(stranger);
        assertEq(companies.confirmer(), stranger);
    }

    function test_ownershipMovesInTwoSteps() public {
        address nextCold = makeAddr("nextCold");
        address nextHot = makeAddr("nextHot");
        _setCompany(companyA, details);

        vm.prank(stranger);
        vm.expectRevert(_unauthorized(stranger));
        companies.transferOwnership(stranger);

        // Step one: the owner names the next owner, who holds no right yet.
        vm.prank(cold);
        companies.transferOwnership(nextCold);
        assertEq(companies.owner(), cold);
        assertEq(companies.pendingOwner(), nextCold);
        vm.prank(nextCold);
        vm.expectRevert(_unauthorized(nextCold));
        companies.setConfirmer(nextHot);
        vm.prank(nextCold);
        vm.expectRevert(CompanyRecord.NotConfirmer.selector);
        companies.setConfirmation(companyA, details, _at(_aYear()));

        // Only the named account can take the second step.
        vm.prank(stranger);
        vm.expectRevert(_unauthorized(stranger));
        companies.acceptOwnership();

        vm.prank(nextCold);
        companies.acceptOwnership();
        assertEq(companies.owner(), nextCold);
        assertEq(companies.pendingOwner(), address(0));

        // The old owner holds no right; the new one holds them all.
        vm.prank(cold);
        vm.expectRevert(_unauthorized(cold));
        companies.setConfirmer(nextHot);
        vm.prank(cold);
        vm.expectRevert(_unauthorized(cold));
        companies.voidConfirmer(hot, _at(_now()));
        vm.prank(cold);
        vm.expectRevert(CompanyRecord.NotConfirmer.selector);
        companies.setConfirmation(companyA, details, _at(_aYear()));

        vm.prank(nextCold);
        companies.setConfirmer(nextHot);
        assertEq(companies.confirmer(), nextHot);
        _confirm(nextCold, companyA, details, _aYear());
        assertTrue(companies.isConfirmed(companyA));
    }

    // ------------------------------------------------------------------
    // The company's own line
    // ------------------------------------------------------------------

    function test_setCompany_ownLineOnly() public {
        CompanyRecord.Company memory empty;

        vm.recordLogs();
        _setCompany(companyA, details);
        _assertOnlyEvent(
            vm.getRecordedLogs(), CompanyRecord.CompanySet.selector, _topic(companyA), abi.encode(details)
        );

        CompanyRecord.Company memory expected;
        expected.details = details;
        assertEq(abi.encode(_line(companyA)), abi.encode(expected), "A's line holds A's details alone");
        assertEq(abi.encode(_line(companyB)), abi.encode(empty), "B's line stays empty");

        // B writes its own line; A's keeps its own.
        _setCompany(companyB, otherDetails);
        assertEq(_line(companyA).details, details);
        assertEq(_line(companyB).details, otherDetails);

        // A's next call replaces its own details.
        _setCompany(companyA, otherDetails);
        assertEq(_line(companyA).details, otherDetails);
        assertEq(_line(companyB).details, otherDetails);
    }

    function test_setCompany_zeroRefused() public {
        vm.prank(companyA);
        vm.expectRevert(CompanyRecord.ZeroDetails.selector);
        companies.setCompany(bytes32(0));
        assertEq(_line(companyA).details, bytes32(0));

        // A line with details cannot be emptied either.
        _setCompany(companyA, details);
        vm.prank(companyA);
        vm.expectRevert(CompanyRecord.ZeroDetails.selector);
        companies.setCompany(bytes32(0));
        assertEq(_line(companyA).details, details);
    }

    function test_setCompany_textNotPublishedRefused() public {
        string memory words = "Example Robotics DAO LLC, Wyoming, filing number 2026-000000003.";
        bytes32 unpublished = keccak256(bytes(words));
        assertFalse(record.isPublished(unpublished));

        vm.prank(companyA);
        vm.expectRevert(abi.encodeWithSelector(CompanyRecord.TextNotPublished.selector, unpublished));
        companies.setCompany(unpublished);
        assertEq(_line(companyA).details, bytes32(0));

        // Once its words are in the store, the same fingerprint is accepted.
        assertEq(_publish(words), unpublished);
        _setCompany(companyA, unpublished);
        assertEq(_line(companyA).details, unpublished);
    }

    function test_setCompany_byDirectCallOfContractGuardian() public {
        (address body, MockForwarder wallet) = _bodyOfContractGuardian();
        assertEq(_guardianInFactory(body), address(wallet));

        // A guardian with no signing feature writes its line by a plain call.
        vm.recordLogs();
        wallet.forward(address(companies), abi.encodeCall(CompanyRecord.setCompany, (details)));
        _assertOnlyEvent(
            vm.getRecordedLogs(), CompanyRecord.CompanySet.selector, _topic(address(wallet)), abi.encode(details)
        );
        assertEq(_line(address(wallet)).details, details);

        // And confirms it by a plain call.
        vm.warp(_now() + 1 days);
        wallet.forward(address(companies), abi.encodeCall(CompanyRecord.confirmCompany, ()));
        assertEq(_line(address(wallet)).guardianConfirmedAt, _at(_now()));

        // Our confirmation of its line holds for its legal body.
        uint256 until = _aYear();
        _confirm(hot, address(wallet), details, until);
        (address company, uint64 confirmedUntil, bool valid) = companies.confirmationOf(body);
        assertEq(company, address(wallet));
        assertEq(confirmedUntil, _at(until));
        assertTrue(valid);
    }

    function test_confirmCompany_writesTheTime() public {
        _setCompany(companyA, details);
        _confirm(hot, companyA, details, _aYear());
        CompanyRecord.Company memory before = _line(companyA);

        vm.warp(_now() + 10 days);
        uint64 at = _at(_now());
        vm.recordLogs();
        vm.prank(companyA);
        companies.confirmCompany();
        _assertOnlyEvent(
            vm.getRecordedLogs(),
            CompanyRecord.CompanyConfirmedByGuardian.selector,
            _topic(companyA),
            abi.encode(at)
        );

        // The time is written, and every other field of the line stays as it was.
        before.guardianConfirmedAt = at;
        assertEq(abi.encode(_line(companyA)), abi.encode(before));

        // A year later, the new time replaces the old.
        vm.warp(_now() + 365 days);
        vm.prank(companyA);
        companies.confirmCompany();
        assertEq(_line(companyA).guardianConfirmedAt, _at(_now()));

        // The company's own confirmation is not ours.
        _setCompany(companyB, details);
        vm.prank(companyB);
        companies.confirmCompany();
        assertEq(_line(companyB).guardianConfirmedAt, _at(_now()));
        _assertNoConfirmation(companyB);
    }

    function test_confirmCompany_noCompanyRefused() public {
        vm.prank(companyA);
        vm.expectRevert(CompanyRecord.NoCompany.selector);
        companies.confirmCompany();
        assertEq(_line(companyA).guardianConfirmedAt, 0);
    }

    // ------------------------------------------------------------------
    // Our confirmation
    // ------------------------------------------------------------------

    function test_setConfirmation_byConfirmer() public {
        _setCompany(companyA, details);
        vm.warp(_now() + 1 hours);
        uint256 until = _aYear();

        vm.recordLogs();
        _confirm(hot, companyA, details, until);
        _assertOnlyEvent(
            vm.getRecordedLogs(),
            CompanyRecord.ConfirmationSet.selector,
            _topic(companyA),
            _topic(hot),
            abi.encode(details, _at(until))
        );

        _assertConfirmation(companyA, details, until, hot, _now());
        assertEq(_line(companyA).details, details, "the company's details stay");
        assertEq(_line(companyA).guardianConfirmedAt, 0, "the company's own time stays");
        assertTrue(companies.isConfirmed(companyA));
    }

    function test_setConfirmation_byOwner() public {
        _setCompany(companyA, details);
        uint256 until = _aYear();

        vm.recordLogs();
        _confirm(cold, companyA, details, until);
        _assertOnlyEvent(
            vm.getRecordedLogs(),
            CompanyRecord.ConfirmationSet.selector,
            _topic(companyA),
            _topic(cold),
            abi.encode(details, _at(until))
        );
        _assertConfirmation(companyA, details, until, cold, _now());
        assertTrue(companies.isConfirmed(companyA));

        // The owner's confirmation replaces the confirmer's, and names the owner as its writer.
        _setCompany(companyB, details);
        _confirm(hot, companyB, details, until);
        vm.warp(_now() + 1 days);
        _confirm(cold, companyB, details, until + 1 days);
        _assertConfirmation(companyB, details, until + 1 days, cold, _now());
    }

    function test_setConfirmation_strangerRefused() public {
        _setCompany(companyA, details);

        vm.prank(stranger);
        vm.expectRevert(CompanyRecord.NotConfirmer.selector);
        companies.setConfirmation(companyA, details, _at(_aYear()));

        // The caller is checked before the details: other details give the same refusal.
        vm.prank(stranger);
        vm.expectRevert(CompanyRecord.NotConfirmer.selector);
        companies.setConfirmation(companyA, otherDetails, _at(_aYear()));

        _assertNoConfirmation(companyA);
    }

    function test_setConfirmation_guardianItselfRefused() public {
        address body = _bodyOf(guardianPk);
        _setCompany(guardian, details);

        vm.prank(guardian);
        vm.expectRevert(CompanyRecord.NotConfirmer.selector);
        companies.setConfirmation(guardian, details, _at(_aYear()));

        _assertNoConfirmation(guardian);
        (address company,, bool valid) = companies.confirmationOf(body);
        assertEq(company, guardian);
        assertFalse(valid);
    }

    function test_setConfirmation_detailsMismatchRefused() public {
        _setCompany(companyA, details);
        // The confirmer checked `details`; the company swaps its line just before the call lands.
        _setCompany(companyA, otherDetails);
        bytes memory before = abi.encode(_line(companyA));

        vm.prank(hot);
        vm.expectRevert(CompanyRecord.DetailsMismatch.selector);
        companies.setConfirmation(companyA, details, _at(_aYear()));
        assertEq(abi.encode(_line(companyA)), before, "nothing is written");
        _assertNoConfirmation(companyA);

        // The owner is refused the same way.
        vm.prank(cold);
        vm.expectRevert(CompanyRecord.DetailsMismatch.selector);
        companies.setConfirmation(companyA, details, _at(_aYear()));

        // Zero details are refused, on a line with details and on an empty line.
        vm.prank(hot);
        vm.expectRevert(CompanyRecord.DetailsMismatch.selector);
        companies.setConfirmation(companyA, bytes32(0), _at(_aYear()));
        vm.prank(hot);
        vm.expectRevert(CompanyRecord.DetailsMismatch.selector);
        companies.setConfirmation(companyB, bytes32(0), _at(_aYear()));
        _assertNoConfirmation(companyB);
        assertEq(abi.encode(_line(companyA)), before, "nothing is written");

        // The details on the line now are accepted.
        _confirm(hot, companyA, otherDetails, _aYear());
        assertTrue(companies.isConfirmed(companyA));
    }

    function test_setConfirmation_dateEdges() public {
        _setCompany(companyA, details);
        uint256 last = _now() + 400 days;

        vm.prank(hot);
        vm.expectRevert(CompanyRecord.BadDate.selector);
        companies.setConfirmation(companyA, details, _at(last + 1));
        vm.prank(cold);
        vm.expectRevert(CompanyRecord.BadDate.selector);
        companies.setConfirmation(companyA, details, _at(last + 1));
        _assertNoConfirmation(companyA);

        // The details are checked before the date.
        vm.prank(hot);
        vm.expectRevert(CompanyRecord.DetailsMismatch.selector);
        companies.setConfirmation(companyA, otherDetails, _at(last + 1));

        // Exactly 400 days ahead passes.
        _confirm(hot, companyA, details, last);
        _assertConfirmation(companyA, details, last, hot, _now());

        vm.prank(hot);
        vm.expectRevert(CompanyRecord.BadDate.selector);
        companies.setConfirmation(companyA, details, type(uint64).max);
        assertEq(_line(companyA).confirmedUntil, _at(last), "a refused date writes nothing");

        // The bound moves with the clock.
        vm.warp(_now() + 1);
        _confirm(hot, companyA, details, last + 1);
        assertEq(_line(companyA).confirmedUntil, _at(last + 1));
    }

    function test_setConfirmation_pulledBack() public {
        _setCompany(companyA, details);
        _confirm(hot, companyA, details, _now() + 300 days);
        assertTrue(companies.isConfirmed(companyA));

        // An earlier date is accepted: the confirmation now ends sooner.
        uint256 earlier = _now() + 10 days;
        _confirm(hot, companyA, details, earlier);
        _assertConfirmation(companyA, details, earlier, hot, _now());
        assertTrue(companies.isConfirmed(companyA));

        // A date in the past is accepted too, and ends the confirmation at once.
        uint256 past = _now() - 1;
        vm.recordLogs();
        _confirm(hot, companyA, details, past);
        _assertOnlyEvent(
            vm.getRecordedLogs(),
            CompanyRecord.ConfirmationSet.selector,
            _topic(companyA),
            _topic(hot),
            abi.encode(details, _at(past))
        );
        _assertConfirmation(companyA, details, past, hot, _now());
        assertFalse(companies.isConfirmed(companyA));

        // So is zero, by the owner.
        _confirm(cold, companyA, details, 0);
        _assertConfirmation(companyA, details, 0, cold, _now());
        assertFalse(companies.isConfirmed(companyA));
    }

    function test_isConfirmed_expiresByItself() public {
        address body = _bodyOf(guardianPk);
        _setCompany(guardian, details);
        uint256 until = _now() + 30 days;
        _confirm(hot, guardian, details, until);

        // No transaction from here on: only the clock moves.
        vm.warp(until);
        assertTrue(companies.isConfirmed(guardian), "in force during its last second");
        (,, bool valid) = companies.confirmationOf(body);
        assertTrue(valid);

        vm.warp(until + 1);
        assertFalse(companies.isConfirmed(guardian), "over one second later");
        (,, valid) = companies.confirmationOf(body);
        assertFalse(valid);
        _assertConfirmation(guardian, details, until, hot, until - 30 days);
    }

    function test_isConfirmed_detailsChangedAfter() public {
        _setCompany(companyA, details);
        uint256 until = _aYear();
        uint256 at = _now();
        _confirm(hot, companyA, details, until);
        assertTrue(companies.isConfirmed(companyA));

        _setCompany(companyA, otherDetails);
        assertFalse(companies.isConfirmed(companyA), "other details are not the ones confirmed");
        _assertConfirmation(companyA, details, until, hot, at);

        // The first details set back before the date: the confirmation holds again.
        vm.warp(_now() + 30 days);
        _setCompany(companyA, details);
        assertTrue(companies.isConfirmed(companyA));

        // Past the date, setting them back does not bring it back.
        _setCompany(companyA, otherDetails);
        vm.warp(until + 1);
        _setCompany(companyA, details);
        assertFalse(companies.isConfirmed(companyA));
    }

    /// The same, whichever of the two fingerprints is the higher. A is confirmed for `details`
    /// and moves to `otherDetails`; B is confirmed for `otherDetails` and moves to `details`. So
    /// one of them moves to a higher fingerprint and the other to a lower one, and neither
    /// confirmation counts after the move.
    function test_isConfirmed_detailsChangedAfter_bothWays() public {
        assertTrue(details != otherDetails, "two different fingerprints");
        uint256 until = _aYear();
        _setCompany(companyA, details);
        _confirm(hot, companyA, details, until);
        _setCompany(companyB, otherDetails);
        _confirm(hot, companyB, otherDetails, until);
        assertTrue(companies.isConfirmed(companyA), "A: confirmed for its details");
        assertTrue(companies.isConfirmed(companyB), "B: confirmed for its details");

        _setCompany(companyA, otherDetails);
        _setCompany(companyB, details);
        assertFalse(companies.isConfirmed(companyA), "A: moved from details to otherDetails");
        assertFalse(companies.isConfirmed(companyB), "B: moved from otherDetails to details");
    }

}
