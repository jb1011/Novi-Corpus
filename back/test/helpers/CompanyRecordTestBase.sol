// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {CompanyRecord} from "../../src/CompanyRecord.sol";
import {MockRolesCaller} from "../mocks/MockRolesCaller.sol";
import {TreasuryTestBase} from "./TreasuryTestBase.sol";

/// @dev What the two test contracts of the Company record share: the record, created on the
///      treasury fixture with our cold key as its owner and our hot key as its confirmer; the
///      people; the two published details; and the helpers. The tests are in
///      `CompanyRecord.t.sol` (`CompanyRecordTest`) and `CompanyRecordConfirmer.t.sol`
///      (`CompanyRecordConfirmerTest`): one test contract with all of them is too large for the
///      compiler to assemble.
abstract contract CompanyRecordTestBase is TreasuryTestBase {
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
}
