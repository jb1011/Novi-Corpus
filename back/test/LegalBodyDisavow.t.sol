// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {LegalBody} from "../src/LegalBody.sol";
import {LegalBodyFactory} from "../src/LegalBodyFactory.sol";
import {ILegalBody} from "../src/interfaces/ILegalBody.sol";
import {LegalBodyUpgradeTestBase} from "./helpers/LegalBodyUpgradeBase.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

/// @dev The take-back. In the first 14 days after a body's creation, the factory's owner can take
///      back, for good and with a public reason, what the factory says about it: `isLegalBody`
///      answers false and `linkedLegalBody` answers address(0). Nothing else changes: the body,
///      its records and every right of its guardian stay. A body taken back by mistake is
///      created again, with a new link and a new adoption.
contract LegalBodyDisavowTest is LegalBodyUpgradeTestBase {
    string internal constant REASON = "created with a stolen key";
    bytes32 internal constant NEW = keccak256("oa-manifest-v2");
    /// @dev The words of every change of guardian and recovery in this suite.
    string internal constant STATEMENT =
        "The guardian of this legal body changes to the new wallet, which takes it under the Charter now in force.";

    uint256 internal newOwnerPk = 0x5E77;
    address internal newOwner;
    uint256 internal newGuardianPk = 0xC0FFEE;
    address internal newGuardian;
    address internal recovery = makeAddr("recovery");
    address internal payout = makeAddr("payout");

    function setUp() public override {
        super.setUp();
        newOwner = vm.addr(newOwnerPk);
        newGuardian = vm.addr(newGuardianPk);
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    /// @dev The time now, read through the cheatcode: under the IR pipeline the optimizer may
    ///      reuse a `block.timestamp` read from before a `vm.warp`.
    function _now() internal view returns (uint256) {
        return vm.getBlockTimestamp();
    }

    function _deadline() internal view returns (uint256) {
        return _now() + 1 hours;
    }

    /// @dev The factory's owner takes `b` back with `reason`.
    function _disavow(address b, string memory reason) internal {
        vm.prank(novi);
        factory.disavowLegalBody(b, reason);
    }

    /// @dev The factory's owner tries to take `b` back with `reason` and gets `err`.
    function _expectDisavowRevert(address b, string memory reason, bytes memory err) internal {
        vm.prank(novi);
        vm.expectRevert(err);
        factory.disavowLegalBody(b, reason);
    }

    function _disavowed(address b) internal view returns (bool disavowed) {
        (,, disavowed) = factory.linkRecord(b);
    }

    /// @dev The wallet holding the fixture's identity writes the pointer to `b`.
    function _point(address b) internal {
        bytes memory pointer = factory.encodePointer(b);
        address holder = registry.ownerOf(agentId);
        vm.prank(holder);
        registry.setMetadata(agentId, "legalBody", pointer);
    }

    function _linked() internal view returns (address) {
        return factory.linkedLegalBody(agentId);
    }

    /// @dev `count` copies of `unit`, a character's UTF-8 bytes.
    function _repeat(bytes memory unit, uint256 count) internal pure returns (string memory) {
        bytes memory out;
        for (uint256 i = 0; i < count; i++) {
            out = bytes.concat(out, unit);
        }
        return string(out);
    }

    /// @dev The guardian signs an amendment of `b` to `NEW`, a stranger sends it, the delay
    ///      passes and a stranger executes it.
    function _guardianAmends(address b) internal {
        uint256 d = _deadline();
        bytes memory sig = _signAmendment(guardianPk, b, NEW, d);
        vm.prank(stranger);
        factory.scheduleOperatingAgreementUpdate(b, NEW, d, sig);
        (bytes32 pending,) = _pendingAmendment(b);
        assertEq(pending, NEW, "the amendment is scheduled");
        vm.warp(_now() + DELAY);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(b, NEW);
        assertEq(LegalBody(b).operatingAgreementHash(), NEW, "the amendment is executed");
    }

    /// @dev The guardian signs an upgrade of `b` to a version 2, a stranger sends it; the
    ///      guardian cancels it by signature and signs it again; the delay passes and a stranger
    ///      executes it.
    function _guardianUpgrades(address b) internal {
        _publishV2();
        uint256 d = _deadline();
        bytes memory sig = _signUpgrade(guardianPk, b, 2, d);
        vm.prank(stranger);
        factory.scheduleLegalBodyUpgrade(b, 2, d, sig);
        assertEq(_pendingVersion(b), 2, "the upgrade is scheduled");

        sig = _signCancel(guardianPk, b, d);
        vm.prank(stranger);
        factory.cancelLegalBodyUpgradeBySig(b, d, sig);
        assertEq(_pendingVersion(b), 0, "the upgrade is cancelled by signature");

        sig = _signUpgrade(guardianPk, b, 2, d);
        vm.prank(stranger);
        factory.scheduleLegalBodyUpgrade(b, 2, d, sig);
        vm.warp(_executableAt(b));
        vm.prank(stranger);
        factory.executeLegalBodyUpgrade(b);
        assertEq(factory.versionOf(b), 2, "the upgrade is executed");
        assertEq(LegalBody(b).initializedVersion(), 2);
    }

    /// @dev The guardian names a recovery wallet by its own call, and that wallet starts a
    ///      recovery by its own call. Then the guardian and `newGuardian` sign a change of
    ///      guardian, a stranger sends it, which replaces the recovery, and a stranger completes
    ///      it after the wait.
    function _guardianNamesRecoveryThenChanges(address b) internal {
        uint256 d = _deadline();
        vm.prank(guardian);
        factory.setRecoveryWallet(b, recovery, d, "");
        assertEq(factory.recoveryWallet(b), recovery, "the recovery wallet is named");
        vm.prank(recovery);
        factory.scheduleGuardianRecovery(b, STATEMENT, d, "");
        (address pendingWallet,, bool byRecovery,) = factory.pendingGuardianChange(b);
        assertEq(pendingWallet, recovery, "the recovery is scheduled");
        assertTrue(byRecovery);

        bytes32 digest = factory.guardianChangeDigest(
            STATEMENT, b, guardian, newGuardian, LegalBody(b).operatingAgreementHash(), factory.guardianNonce(b), d
        );
        bytes memory currentSig = _sign(guardianPk, digest);
        bytes memory newSig = _sign(newGuardianPk, digest);
        vm.prank(stranger);
        factory.scheduleGuardianChange(b, newGuardian, STATEMENT, d, currentSig, newSig);
        uint256 executableAt;
        (pendingWallet, executableAt, byRecovery,) = factory.pendingGuardianChange(b);
        assertEq(pendingWallet, newGuardian, "the change replaces the recovery");
        assertFalse(byRecovery);

        vm.warp(executableAt);
        vm.prank(stranger);
        factory.executeGuardianChange(b);
        (address recorded,,) = factory.bodyRecord(b);
        assertEq(recorded, newGuardian, "the factory records the new guardian");
        assertEq(LegalBody(b).guardian(), newGuardian, "the body names the new guardian");
    }

    /// @dev `g`, the guardian, dissolves `b` on the body and sweeps what it holds.
    function _guardianDissolvesAndSweeps(address b, address g) internal {
        MockUSDC usdc = new MockUSDC();
        usdc.mint(b, 5e6);
        vm.prank(g);
        LegalBody(b).initiateDissolution();
        vm.warp(_now() + DELAY);
        vm.prank(g);
        LegalBody(b).finalizeDissolution();
        assertEq(uint8(LegalBody(b).status()), uint8(ILegalBody.Status.Dissolved), "dissolved");

        address[] memory tokens = new address[](1);
        tokens[0] = address(usdc);
        vm.prank(g);
        LegalBody(b).sweep(tokens, payout);
        assertEq(usdc.balanceOf(payout), 5e6, "swept");
        assertEq(usdc.balanceOf(b), 0);
    }

    // ------------------------------------------------------------------
    // Who
    // ------------------------------------------------------------------

    /// Only the factory's owner takes a body back: not a stranger, and not the body's guardian.
    function test_disavow_ownerOnly() public {
        address body = _create();
        address[2] memory callers = [stranger, guardian];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, callers[i]));
            factory.disavowLegalBody(body, REASON);
        }
        assertTrue(factory.isLegalBody(body));
        assertFalse(_disavowed(body));
    }

    // ------------------------------------------------------------------
    // What changes, and what does not
    // ------------------------------------------------------------------

    /// The take-back changes the two answers of the factory and nothing else. The guardian then
    /// still amends, upgrades, names a recovery wallet, changes guardian through the factory, and
    /// the new guardian dissolves and sweeps on the body.
    function test_disavow_changesOnlyWhatTheFactorySays() public {
        uint256 createdAt = _now();
        address body = _create();
        _point(body);
        assertEq(_linked(), body);

        vm.expectEmit(true, false, false, true, address(factory));
        emit LegalBodyFactory.LegalBodyDisavowed(body, REASON);
        _disavow(body, REASON);

        assertFalse(factory.isLegalBody(body), "the factory no longer names the body");
        assertEq(registry.getMetadata(agentId, "legalBody"), factory.encodePointer(body), "the pointer is valid");
        assertEq(_linked(), address(0), "not linked, with a valid pointer");
        assertEq(factory.identityOwnerOf(body), idOwner, "the recorded owner stays");
        (address recordedOwner, uint64 recordedAt, bool disavowed) = factory.linkRecord(body);
        assertEq(recordedOwner, idOwner);
        assertEq(recordedAt, createdAt, "the time of creation stays");
        assertTrue(disavowed);

        // The body and the factory's other records are as they were.
        assertEq(LegalBody(body).registrar(), address(factory));
        assertEq(LegalBody(body).guardian(), guardian);
        assertEq(LegalBody(body).agentId(), agentId);
        assertEq(LegalBody(body).operatingAgreementHash(), OA);
        assertEq(uint8(LegalBody(body).status()), uint8(ILegalBody.Status.Active));
        (address recordedGuardian, uint64 recordedDelay, uint32 recordedVersion) = factory.bodyRecord(body);
        assertEq(recordedGuardian, guardian);
        assertEq(recordedDelay, DELAY);
        assertEq(recordedVersion, 1);

        _guardianAmends(body);
        _guardianUpgrades(body);
        _guardianNamesRecoveryThenChanges(body);
        _guardianDissolvesAndSweeps(body, newGuardian);

        assertFalse(factory.isLegalBody(body), "still taken back");
        assertTrue(_disavowed(body));
        assertEq(_linked(), address(0));
    }

    // ------------------------------------------------------------------
    // Limits: the window, the reason
    // ------------------------------------------------------------------

    /// From the second of creation to exactly 14 days after it, and never after.
    function test_disavow_windowEdges() public {
        assertEq(factory.DISAVOWAL_WINDOW(), 14 days);
        uint256 t = _now();
        address atCreation = _createWith(t + 1 hours);
        address atLastSecond = _createWith(t + 2 hours);
        address afterWindow = _createWith(t + 3 hours);
        (, uint64 createdAt,) = factory.linkRecord(atLastSecond);
        assertEq(createdAt, t);

        _disavow(atCreation, REASON);
        assertTrue(_disavowed(atCreation), "the second of creation");

        vm.warp(t + 14 days);
        _disavow(atLastSecond, REASON);
        assertTrue(_disavowed(atLastSecond), "exactly 14 days after creation");

        vm.warp(t + 14 days + 1);
        _expectDisavowRevert(
            afterWindow, REASON, abi.encodeWithSelector(LegalBodyFactory.DisavowalWindowClosed.selector)
        );
        vm.warp(t + 365 days);
        _expectDisavowRevert(
            afterWindow, REASON, abi.encodeWithSelector(LegalBodyFactory.DisavowalWindowClosed.selector)
        );
        assertTrue(factory.isLegalBody(afterWindow), "a body older than 14 days stays named");
        assertFalse(_disavowed(afterWindow));
    }

    /// The reason is measured in bytes: 256 two-byte characters are exactly the limit, and 171
    /// three-byte characters are over it.
    function test_disavow_reasonLimits() public {
        assertEq(factory.MAX_REASON_BYTES(), 512);
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.BadReason.selector);
        address body = _create();

        _expectDisavowRevert(body, "", err);

        string memory overLimit = _repeat(hex"e282ac", 171);
        assertEq(bytes(overLimit).length, 513);
        assertEq(bytes(overLimit)[510], bytes1(0xE2));
        assertEq(bytes(overLimit)[512], bytes1(0xAC));
        _expectDisavowRevert(body, overLimit, err);
        assertTrue(factory.isLegalBody(body), "a refused take-back changes nothing");
        assertFalse(_disavowed(body));

        string memory atLimit = _repeat(hex"c3a9", 256);
        assertEq(bytes(atLimit).length, 512);
        assertEq(bytes(atLimit)[510], bytes1(0xC3));
        assertEq(bytes(atLimit)[511], bytes1(0xA9));
        vm.expectEmit(true, false, false, true, address(factory));
        emit LegalBodyFactory.LegalBodyDisavowed(body, atLimit);
        _disavow(body, atLimit);
        assertFalse(factory.isLegalBody(body));

        // One byte is enough.
        address other = _createWith(_now() + 2 hours);
        _disavow(other, "x");
        assertFalse(factory.isLegalBody(other));
    }

    // ------------------------------------------------------------------
    // Once, for good
    // ------------------------------------------------------------------

    /// A body is taken back once. A second take-back is refused, before the window and the reason
    /// are looked at.
    function test_disavow_twiceRefused() public {
        address body = _create();
        _disavow(body, REASON);
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.AlreadyDisavowed.selector);
        _expectDisavowRevert(body, "a second reason", err);
        vm.warp(_now() + 14 days + 1);
        _expectDisavowRevert(body, "", err);
        assertTrue(_disavowed(body));
    }

    /// Only a body this factory created can be taken back, whatever the reason.
    function test_disavow_unknownAddressRefused() public {
        address[4] memory unknown = [address(0xB0D1), address(0), address(impl), address(factory)];
        for (uint256 i = 0; i < unknown.length; i++) {
            _expectDisavowRevert(
                unknown[i], REASON, abi.encodeWithSelector(LegalBodyFactory.NotLegalBody.selector, unknown[i])
            );
            _expectDisavowRevert(
                unknown[i], "", abi.encodeWithSelector(LegalBodyFactory.NotLegalBody.selector, unknown[i])
            );
            assertFalse(_disavowed(unknown[i]));
        }
    }

    /// A body taken back by mistake is created again: the old link cannot be sent again, and a
    /// new link and a new adoption for the same agent make a second body, which links.
    function test_disavow_bodyCanBeCreatedAgain() public {
        uint256 firstDeadline = _now() + 1 hours;
        address first = _createWith(firstDeadline);
        _point(first);
        _disavow(first, REASON);
        assertEq(_linked(), address(0));

        LegalBodyFactory.Link memory oldLink = _link(firstDeadline);
        bytes memory oldSig = _signLinkOf(ownerPk, oldLink);
        LegalBodyFactory.Adoption memory freshAdoption = _adoption(guardianPk, oldLink, 1, _nextIssuedAt());
        vm.prank(novi);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.LegalBodyExists.selector, first));
        factory.createLegalBody(oldLink, oldSig, freshAdoption);

        address second = _createWith(_now() + 2 hours);
        assertTrue(second != first);
        assertTrue(factory.isLegalBody(second));
        assertFalse(_disavowed(second));
        assertEq(factory.creationCount(), 2);
        _point(second);
        assertEq(_linked(), second, "the second body links");
        assertFalse(factory.isLegalBody(first), "the first stays taken back");
    }

    /// A re-link records the identity's new owner on a body taken back, and the body stays taken
    /// back: it still does not link.
    function test_disavow_relinkDoesNotBringItBack() public {
        address body = _create();
        _point(body);
        _disavow(body, REASON);

        address from = registry.ownerOf(agentId);
        vm.prank(from);
        registry.transferFrom(from, newOwner, agentId);

        uint256 d = _deadline();
        bytes32 digest = factory.relinkDigest(body, agentId, newOwner, factory.relinkNonce(body), d);
        bytes memory ownerSig = _sign(newOwnerPk, digest);
        bytes memory guardianSig = _sign(guardianPk, digest);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyRelinked(body, agentId, idOwner, newOwner);
        vm.prank(stranger);
        factory.relink(body, d, ownerSig, guardianSig);

        assertEq(factory.identityOwnerOf(body), newOwner, "the re-link is recorded");
        assertTrue(_disavowed(body), "the mark stays");
        assertFalse(factory.isLegalBody(body));
        assertEq(_linked(), address(0), "still not linked");
        _point(body);
        assertEq(_linked(), address(0), "a pointer written again changes nothing");
    }
}
