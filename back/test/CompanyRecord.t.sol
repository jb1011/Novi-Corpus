// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {CompanyRecord} from "../src/CompanyRecord.sol";
import {MockForwarder} from "./mocks/MockForwarder.sol";
import {MockRolesCaller} from "./mocks/MockRolesCaller.sol";
import {TreasuryTestBase} from "./helpers/TreasuryTestBase.sol";

/// @dev The Company record. Each address writes its own line: the fingerprint of its company's
///      details, published in the treasury record's store, and the time of its own confirmation.
///      Our confirmer, or the owner, confirms the details on a line until a date, and the
///      confirmation ends by itself after that date. The owner replaces the confirmer, voids what
///      a confirmer wrote from a given time on, and hands its ownership on in two steps. A legal
///      body reads the line of the guardian the factory records for it now, and reads as
///      confirmed only while the factory says it created the body and has not taken it back. No
///      call on this record changes an answer of the treasury record.
contract CompanyRecordTest is TreasuryTestBase {
    CompanyRecord internal companies;

    /// @dev Our cold key: the record's owner.
    address internal cold = makeAddr("cold");
    /// @dev Our hot key: the record's confirmer.
    address internal hot = makeAddr("hot");
    /// @dev Two companies with no legal body: plain accounts, each with a line of its own.
    address internal companyA = makeAddr("companyA");
    address internal companyB = makeAddr("companyB");
    /// @dev The key of the guardian a change of guardian moves a body to.
    uint256 internal nextGuardianPk = 0xB0B3;

    /// @dev The words of a company's details, and of other details.
    string internal constant DETAILS_TEXT = "Example Robotics DAO LLC, Wyoming, filing number 2026-000000001.";
    string internal constant OTHER_DETAILS_TEXT = "Example Robotics DAO LLC, Wyoming, filing number 2026-000000002.";
    /// @dev The public reason of the take-back in this suite.
    string internal constant TAKE_BACK_REASON = "created with a stolen key";

    /// @dev The fingerprints of the two texts above, published in the treasury record's store.
    bytes32 internal details;
    bytes32 internal otherDetails;

    function setUp() public override {
        super.setUp();
        companies = new CompanyRecord(address(factory), address(record), cold, hot);
        details = _publish(DETAILS_TEXT);
        otherDetails = _publish(OTHER_DETAILS_TEXT);
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    /// @dev `t` as the record's time type.
    function _at(uint256 t) internal pure returns (uint64) {
        // Safe: every time these tests build is below 2^64.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(t);
    }

    /// @dev A year from now.
    function _aYear() internal view returns (uint256) {
        return _now() + 365 days;
    }

    /// @dev `company` writes `fingerprint` on its own line.
    function _setCompany(address company, bytes32 fingerprint) internal {
        vm.prank(company);
        companies.setCompany(fingerprint);
    }

    /// @dev `by` confirms `fingerprint` on `company`'s line until `until`.
    function _confirm(address by, address company, bytes32 fingerprint, uint256 until) internal {
        vm.prank(by);
        companies.setConfirmation(company, fingerprint, _at(until));
    }

    function _line(address company) internal view returns (CompanyRecord.Company memory) {
        return companies.companyOf(company);
    }

    /// @dev `company`'s line holds the confirmation of `fingerprint` until `until`, written by `by`
    ///      at `at`.
    function _assertConfirmation(address company, bytes32 fingerprint, uint256 until, address by, uint256 at)
        internal
        view
    {
        CompanyRecord.Company memory line = _line(company);
        assertEq(line.confirmedDetails, fingerprint, "confirmation: details");
        assertEq(line.confirmedUntil, _at(until), "confirmation: until");
        assertEq(line.confirmedBy, by, "confirmation: by");
        assertEq(line.confirmedAt, _at(at), "confirmation: at");
    }

    /// @dev `company`'s line holds no confirmation of ours.
    function _assertNoConfirmation(address company) internal view {
        _assertConfirmation(company, bytes32(0), 0, address(0), 0);
        assertFalse(companies.isConfirmed(company), "not confirmed");
    }

    /// @dev `logs` is exactly one event of the Company record, `selector` with one indexed
    ///      `topic` and `data`.
    function _assertOnlyEvent(Vm.Log[] memory logs, bytes32 selector, bytes32 topic, bytes memory data)
        internal
        view
    {
        assertEq(logs.length, 1, "one event");
        assertEq(logs[0].emitter, address(companies), "event: emitter");
        assertEq(logs[0].topics.length, 2, "event: topics");
        assertEq(logs[0].topics[0], selector, "event: selector");
        assertEq(logs[0].topics[1], topic, "event: first topic");
        assertEq(logs[0].data, data, "event: data");
    }

    /// @dev `logs` is exactly one event of the Company record, `selector` with two indexed topics
    ///      and `data`.
    function _assertOnlyEvent(
        Vm.Log[] memory logs,
        bytes32 selector,
        bytes32 topic1,
        bytes32 topic2,
        bytes memory data
    ) internal view {
        assertEq(logs.length, 1, "one event");
        assertEq(logs[0].emitter, address(companies), "event: emitter");
        assertEq(logs[0].topics.length, 3, "event: topics");
        assertEq(logs[0].topics[0], selector, "event: selector");
        assertEq(logs[0].topics[1], topic1, "event: first topic");
        assertEq(logs[0].topics[2], topic2, "event: second topic");
        assertEq(logs[0].data, data, "event: data");
    }

    function _unauthorized(address account) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, account);
    }

    /// @dev The four answers of the treasury record about `body` and its grant `id`: its treasury,
    ///      its agent's key, whether the grant is in force (with the reason), and the answer of
    ///      `check` to the rule layer `rules`.
    function _treasuryAnswers(address body, bytes12 id, MockRolesCaller rules) internal view returns (bytes memory) {
        (bool inForce, bytes32 inForceReason) = record.grantInForce(id);
        (bool ok, bytes32 reason) = rules.ask(address(record), id);
        return abi.encode(record.treasuryOf(body), record.agentKeyOf(body), inForce, inForceReason, ok, reason);
    }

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

    /// @dev Among `logs`, exactly one `ConfirmerSet`, emitted by `emitter`, naming `previous` and
    ///      `next`, and it is the last event.
    function _assertOnlyConfirmerSet(Vm.Log[] memory logs, address emitter, address previous, address next)
        internal
        pure
    {
        uint256 found;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length == 0 || logs[i].topics[0] != CompanyRecord.ConfirmerSet.selector) continue;
            ++found;
            assertEq(logs[i].emitter, emitter, "ConfirmerSet: emitter");
            assertEq(logs[i].topics.length, 3, "ConfirmerSet: topics");
            assertEq(logs[i].topics[1], _topic(previous), "ConfirmerSet: previous");
            assertEq(logs[i].topics[2], _topic(next), "ConfirmerSet: confirmer");
            assertEq(logs[i].data.length, 0, "ConfirmerSet: no data");
            assertEq(i, logs.length - 1, "ConfirmerSet: the last event of the creation");
        }
        assertEq(found, 1, "one ConfirmerSet");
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
