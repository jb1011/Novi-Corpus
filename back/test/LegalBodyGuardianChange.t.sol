// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {StdStorage, stdStorage} from "forge-std/StdStorage.sol";
import {LegalBody} from "../src/LegalBody.sol";
import {LegalBodyFactory} from "../src/LegalBodyFactory.sol";
import {ILegalBody} from "../src/interfaces/ILegalBody.sol";
import {LegalBodyUpgradeTestBase} from "./helpers/LegalBodyUpgradeBase.sol";
import {LegalBodyDeafGuardianMock, LegalBodyMovesRegistrarMock} from "./mocks/LegalBodyVersions.sol";
import {MockERC1271Wallet} from "./mocks/MockERC1271Wallet.sol";
import {MockForwarder} from "./mocks/MockForwarder.sol";

/// @dev A change of guardian. The current guardian and the wallet taking over approve one
///      message, anyone sends it, the current guardian can cancel during a wait of at least 14
///      days, and anyone completes it in the 30 days after. Completing it voids whatever the old
///      wallet approved and that was not finished, and the body must then name the new guardian.
contract LegalBodyGuardianChangeTest is LegalBodyUpgradeTestBase {
    using stdStorage for StdStorage;

    bytes32 internal constant NEW = keccak256("oa-manifest-v2");
    bytes32 internal constant OTHER = keccak256("oa-manifest-v3");
    /// @dev The words of every change in this suite.
    string internal constant STATEMENT =
        "The guardian of this legal body changes to the new wallet, which takes it under the Charter now in force.";

    uint256 internal newGuardianPk = 0xC0FFEE;
    address internal newGuardian;

    StdStorage internal store;

    function setUp() public override {
        super.setUp();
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

    /// @dev The digest of a change of `b` from `current` to `next` with `statement`, over the
    ///      body's fingerprint and guardian nonce now.
    function _changeDigestOf(string memory statement, address b, address current, address next, uint256 d)
        internal
        view
        returns (bytes32)
    {
        return factory.guardianChangeDigest(
            statement, b, current, next, LegalBody(b).operatingAgreementHash(), factory.guardianNonce(b), d
        );
    }

    function _changeDigest(address b, address current, address next, uint256 d) internal view returns (bytes32) {
        return _changeDigestOf(STATEMENT, b, current, next, d);
    }

    function _pendingChange(address b) internal view returns (LegalBodyFactory.PendingGuardian memory p) {
        (p.newGuardian, p.executableAt, p.byRecovery, p.operatingAgreementHash) = factory.pendingGuardianChange(b);
    }

    function _changeAt(address b) internal view returns (uint256) {
        return _pendingChange(b).executableAt;
    }

    function _recordedGuardian(address b) internal view returns (address g) {
        (g,,) = factory.bodyRecord(b);
    }

    /// @dev The four nonces a completed change moves on: amendment, upgrade, guardian, re-link.
    function _nonces(address b) internal view returns (uint256[4] memory) {
        return [factory.amendmentNonce(b), factory.upgradeNonce(b), factory.guardianNonce(b), factory.relinkNonce(b)];
    }

    function _assertNoChangePending(address b) internal view {
        LegalBodyFactory.PendingGuardian memory p = _pendingChange(b);
        assertEq(p.newGuardian, address(0), "no pending wallet");
        assertEq(p.executableAt, 0, "no pending time");
        assertFalse(p.byRecovery, "no pending recovery");
        assertEq(p.operatingAgreementHash, bytes32(0), "no pending fingerprint");
    }

    /// @dev `currentPk`'s key and `newPk`'s key each sign the change of `b` to `vm.addr(newPk)`;
    ///      a stranger sends both. Returns when the change can complete.
    function _scheduleChange(address b, uint256 currentPk, uint256 newPk) internal returns (uint256 executableAt) {
        return _scheduleChangeOf(b, vm.addr(currentPk), currentPk, vm.addr(newPk), newPk);
    }

    /// @dev As `_scheduleChange`, for wallets whose address is not their key's.
    function _scheduleChangeOf(address b, address current, uint256 currentPk, address next, uint256 nextPk)
        internal
        returns (uint256 executableAt)
    {
        uint256 d = _deadline();
        bytes32 digest = _changeDigest(b, current, next, d);
        bytes memory currentSig = _sign(currentPk, digest);
        bytes memory nextSig = _sign(nextPk, digest);
        vm.prank(stranger);
        factory.scheduleGuardianChange(b, next, STATEMENT, d, currentSig, nextSig);
        executableAt = _changeAt(b);
    }

    /// @dev `pk` signs the cancel of the change pending on `b`; a stranger sends it.
    function _cancelChangeBySig(address b, uint256 pk) internal {
        uint256 d = _deadline();
        bytes memory sig =
            _sign(pk, factory.guardianChangeCancelDigest(b, _pendingChange(b).newGuardian, factory.guardianNonce(b), d));
        vm.prank(stranger);
        factory.cancelGuardianChange(b, d, sig);
    }

    /// @dev Waits until the change pending on `b` can complete, and a stranger completes it.
    function _completeChange(address b) internal {
        vm.warp(_changeAt(b));
        vm.prank(stranger);
        factory.executeGuardianChange(b);
    }

    /// @dev `pk` signs an amendment of `b` to `h`; a stranger sends it. Returns when it becomes
    ///      executable.
    function _amend(address b, uint256 pk, bytes32 h) internal returns (uint256 executableAt) {
        uint256 d = _deadline();
        bytes memory sig = _signAmendment(pk, b, h, d);
        vm.prank(stranger);
        factory.scheduleOperatingAgreementUpdate(b, h, d, sig);
        (, executableAt) = _pendingAmendment(b);
    }

    /// @dev `pk` signs an upgrade of `b` to `version`; a stranger sends it. Returns when it
    ///      becomes executable.
    function _scheduleUpgradeBy(address b, uint256 pk, uint256 version) internal returns (uint256 executableAt) {
        uint256 d = _deadline();
        bytes memory sig = _signUpgrade(pk, b, version, d);
        vm.prank(stranger);
        factory.scheduleLegalBodyUpgrade(b, version, d, sig);
        executableAt = _executableAt(b);
    }

    /// @dev Moves `b` to the published `version`, approved by the fixture guardian.
    function _upgradeBody(address b, uint256 version) internal {
        vm.warp(_scheduleUpgradeBy(b, guardianPk, version));
        vm.prank(stranger);
        factory.executeLegalBodyUpgrade(b);
        assertEq(factory.versionOf(b), version);
    }

    /// @dev A body of this factory for the fixture's identity with guardian `g` and `delay`,
    ///      adopted with `adopterPk`'s signature.
    function _bodyFor(address g, uint256 adopterPk, uint256 delay, uint256 linkDeadline) internal returns (address) {
        LegalBodyFactory.Link memory link = _linkOf(agentId, g, delay, OA, linkDeadline);
        return _createFrom(link, _signLinkOf(ownerPk, link), adopterPk);
    }

    /// @dev `count` bytes: the two-byte character "é" repeated, then one "a" if `count` is odd.
    function _statementOfBytes(uint256 count) internal pure returns (string memory) {
        bytes memory b = new bytes(count);
        uint256 i;
        for (; i + 1 < count; i += 2) {
            b[i] = 0xC3;
            b[i + 1] = 0xA9;
        }
        if (i < count) b[i] = "a";
        return string(b);
    }

    function _countLogs(Vm.Log[] memory logs, address emitter, bytes32 topic) internal pure returns (uint256 n) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == emitter && logs[i].topics.length > 0 && logs[i].topics[0] == topic) n++;
        }
    }

    function _status(address b) internal view returns (uint8) {
        return uint8(LegalBody(b).status());
    }

    // ------------------------------------------------------------------
    // The typed messages
    // ------------------------------------------------------------------

    function test_guardianChangeDigests_matchIndependentEncoding() public view {
        address body = address(0xB0D1);
        uint256 d = 1_700_003_600;
        bytes32 domainSeparator = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes("Novi LegalBodyFactory")),
                keccak256(bytes("1")),
                block.chainid,
                address(factory)
            )
        );

        bytes32 changeType = keccak256(
            "GuardianChange(string statement,address legalBody,address currentGuardian,address newGuardian,bytes32 operatingAgreementHash,uint256 nonce,uint256 deadline)"
        );
        bytes32 changeStruct = keccak256(
            abi.encode(changeType, keccak256(bytes(STATEMENT)), body, guardian, newGuardian, OA, uint256(5), d)
        );
        bytes32 change = keccak256(abi.encodePacked("\x19\x01", domainSeparator, changeStruct));
        assertEq(factory.GUARDIAN_CHANGE_TYPEHASH(), changeType);
        assertEq(factory.guardianChangeDigest(STATEMENT, body, guardian, newGuardian, OA, 5, d), change);

        bytes32 cancelType =
            keccak256("GuardianChangeCancel(address legalBody,address newGuardian,uint256 nonce,uint256 deadline)");
        bytes32 cancel = keccak256(
            abi.encodePacked("\x19\x01", domainSeparator, keccak256(abi.encode(cancelType, body, newGuardian, uint256(5), d)))
        );
        assertEq(factory.GUARDIAN_CHANGE_CANCEL_TYPEHASH(), cancelType);
        assertEq(factory.guardianChangeCancelDigest(body, newGuardian, 5, d), cancel);

        // The words, the fingerprint and the order of the two wallets are each part of what is
        // signed.
        assertTrue(change != factory.guardianChangeDigest("Other words.", body, guardian, newGuardian, OA, 5, d));
        assertTrue(change != factory.guardianChangeDigest(STATEMENT, body, guardian, newGuardian, NEW, 5, d));
        assertTrue(change != factory.guardianChangeDigest(STATEMENT, body, newGuardian, guardian, OA, 5, d));
        assertEq(factory.GUARDIAN_CHANGE_MIN_DELAY(), 14 days);
    }

    // ------------------------------------------------------------------
    // Schedule and complete
    // ------------------------------------------------------------------

    function test_change_happyPath_strangerSendsBothSignatures() public {
        address body = _create();
        uint256 d = _deadline();
        bytes32 digest = _changeDigest(body, guardian, newGuardian, d);
        bytes memory currentSig = _sign(guardianPk, digest);
        bytes memory newSig = _sign(newGuardianPk, digest);
        uint256 executableAt = _now() + 14 days;

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChangeScheduled(
            body, guardian, newGuardian, executableAt, OA, STATEMENT, currentSig, newSig
        );
        vm.prank(stranger);
        factory.scheduleGuardianChange(body, newGuardian, STATEMENT, d, currentSig, newSig);

        LegalBodyFactory.PendingGuardian memory p = _pendingChange(body);
        assertEq(p.newGuardian, newGuardian);
        assertEq(p.executableAt, executableAt);
        assertFalse(p.byRecovery);
        assertEq(p.operatingAgreementHash, OA);
        assertEq(factory.guardianNonce(body), 1);
        // Nothing changes during the wait.
        assertEq(_recordedGuardian(body), guardian);
        assertEq(LegalBody(body).guardian(), guardian);

        vm.warp(executableAt);
        uint64 records = LegalBody(body).recordCount();
        vm.recordLogs();
        vm.prank(stranger);
        factory.executeGuardianChange(body);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        // The factory's record, the body's answer and the body's own event agree.
        assertEq(_recordedGuardian(body), newGuardian);
        assertEq(LegalBody(body).guardian(), newGuardian);
        assertEq(LegalBody(body).recordCount(), records + 1);
        // With nothing else pending and no recovery wallet, three events: the body's change and
        // its record, then the factory's.
        assertEq(logs.length, 3);
        assertEq(logs[0].emitter, body);
        assertEq(logs[0].topics[0], LegalBody.GuardianChanged.selector);
        assertEq(logs[0].topics[1], bytes32(uint256(uint160(guardian))));
        assertEq(logs[0].topics[2], bytes32(uint256(uint160(newGuardian))));
        assertEq(logs[1].emitter, body);
        assertEq(logs[1].topics[0], LegalBody.Recorded.selector);
        assertEq(logs[2].emitter, address(factory));
        assertEq(logs[2].topics[0], LegalBodyFactory.GuardianChanged.selector);
        assertEq(logs[2].topics[1], bytes32(uint256(uint160(body))));
        assertEq(logs[2].topics[2], bytes32(uint256(uint160(guardian))));
        assertEq(logs[2].topics[3], bytes32(uint256(uint160(newGuardian))));
        assertFalse(abi.decode(logs[2].data, (bool)), "byRecovery");

        // Every nonce the old guardian could have signed over moved on, and nothing is pending.
        assertEq(factory.amendmentNonce(body), 1);
        assertEq(factory.upgradeNonce(body), 1);
        assertEq(factory.guardianNonce(body), 2);
        assertEq(factory.relinkNonce(body), 1);
        _assertNoChangePending(body);
    }

    function test_change_needsBothApprovals() public {
        address body = _create();
        uint256 d = _deadline();
        bytes32 digest = _changeDigest(body, guardian, newGuardian, d);
        bytes memory currentSig = _sign(guardianPk, digest);
        bytes memory newSig = _sign(newGuardianPk, digest);
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector);

        // Only the current guardian's.
        vm.prank(stranger);
        vm.expectRevert(err);
        factory.scheduleGuardianChange(body, newGuardian, STATEMENT, d, currentSig, "");
        // Only the new guardian's.
        vm.prank(stranger);
        vm.expectRevert(err);
        factory.scheduleGuardianChange(body, newGuardian, STATEMENT, d, "", newSig);
        // The two swapped.
        vm.prank(stranger);
        vm.expectRevert(err);
        factory.scheduleGuardianChange(body, newGuardian, STATEMENT, d, newSig, currentSig);
        // One wallet's signature in both places.
        vm.prank(stranger);
        vm.expectRevert(err);
        factory.scheduleGuardianChange(body, newGuardian, STATEMENT, d, currentSig, currentSig);
        vm.prank(stranger);
        vm.expectRevert(err);
        factory.scheduleGuardianChange(body, newGuardian, STATEMENT, d, newSig, newSig);
        // One wallet's own call does not stand in for the other's approval.
        vm.prank(guardian);
        vm.expectRevert(err);
        factory.scheduleGuardianChange(body, newGuardian, STATEMENT, d, "", "");
        vm.prank(newGuardian);
        vm.expectRevert(err);
        factory.scheduleGuardianChange(body, newGuardian, STATEMENT, d, "", "");
        // Both signatures, sent with other words than the ones signed.
        vm.prank(stranger);
        vm.expectRevert(err);
        factory.scheduleGuardianChange(body, newGuardian, "Other words.", d, currentSig, newSig);

        _assertNoChangePending(body);
        assertEq(factory.guardianNonce(body), 0);

        vm.prank(stranger);
        factory.scheduleGuardianChange(body, newGuardian, STATEMENT, d, currentSig, newSig);
        assertEq(_pendingChange(body).newGuardian, newGuardian);
    }

    /// Each refused wallet approves by being the caller, and the current guardian's signature is
    /// real, so only the refusal stands in the way.
    function test_change_refusals() public {
        address body = _create();
        address[5] memory candidates = [address(0), guardian, address(factory), novi, body];
        for (uint256 i = 0; i < candidates.length; i++) {
            address candidate = candidates[i];
            uint256 d = _deadline();
            bytes memory currentSig = _sign(guardianPk, _changeDigest(body, guardian, candidate, d));
            vm.prank(candidate);
            vm.expectRevert(LegalBodyFactory.BadGuardian.selector);
            factory.scheduleGuardianChange(body, candidate, STATEMENT, d, currentSig, "");
        }
        _assertNoChangePending(body);
        assertEq(factory.guardianNonce(body), 0);

        // An address this factory did not create.
        address notABody = makeAddr("notABody");
        uint256 deadline = _deadline();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotLegalBody.selector, notABody));
        factory.scheduleGuardianChange(notABody, newGuardian, STATEMENT, deadline, "", "");
    }

    /// The factory's owner can change during the wait, so the refusals are checked again at
    /// completion.
    function test_change_refusalsAreCheckedAgainAtCompletion() public {
        address body = _create();
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        vm.prank(novi);
        factory.transferOwnership(newGuardian);
        vm.prank(newGuardian);
        factory.acceptOwnership();
        assertEq(factory.owner(), newGuardian);

        vm.warp(at);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadGuardian.selector);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), guardian);
        assertEq(LegalBody(body).guardian(), guardian);
        assertEq(_pendingChange(body).newGuardian, newGuardian, "still pending");

        // Once the ownership has passed on again, the same change completes inside its window.
        vm.prank(newGuardian);
        factory.transferOwnership(novi);
        vm.prank(novi);
        factory.acceptOwnership();
        vm.prank(stranger);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), newGuardian);
        assertEq(LegalBody(body).guardian(), newGuardian);
    }

    /// The limit is in bytes: 1,024 two-byte characters are exactly the limit.
    function test_change_statementLimits() public {
        address body = _create();
        uint256 d = _deadline();
        string[2] memory refused = ["", _statementOfBytes(2049)];
        assertEq(bytes(refused[1]).length, 2049);
        for (uint256 i = 0; i < refused.length; i++) {
            bytes32 digest = _changeDigestOf(refused[i], body, guardian, newGuardian, d);
            bytes memory currentSig = _sign(guardianPk, digest);
            bytes memory newSig = _sign(newGuardianPk, digest);
            vm.prank(stranger);
            vm.expectRevert(LegalBodyFactory.BadStatement.selector);
            factory.scheduleGuardianChange(body, newGuardian, refused[i], d, currentSig, newSig);
        }
        _assertNoChangePending(body);

        string memory atLimit = _statementOfBytes(2048);
        assertEq(bytes(atLimit).length, 2048);
        assertEq(bytes(atLimit)[2046], bytes1(0xC3));
        assertEq(bytes(atLimit)[2047], bytes1(0xA9));
        bytes32 atLimitDigest = _changeDigestOf(atLimit, body, guardian, newGuardian, d);
        bytes memory cs = _sign(guardianPk, atLimitDigest);
        bytes memory ns = _sign(newGuardianPk, atLimitDigest);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChangeScheduled(body, guardian, newGuardian, _now() + 14 days, OA, atLimit, cs, ns);
        vm.prank(stranger);
        factory.scheduleGuardianChange(body, newGuardian, atLimit, d, cs, ns);
        assertEq(_pendingChange(body).newGuardian, newGuardian);
        assertEq(factory.MAX_STATEMENT_BYTES(), 2048);
    }

    function test_change_deadlineWindow() public {
        address body = _create();
        uint256[2] memory refused = [_now() - 1, _now() + 24 hours + 1];
        for (uint256 i = 0; i < refused.length; i++) {
            bytes32 digest = _changeDigest(body, guardian, newGuardian, refused[i]);
            bytes memory currentSig = _sign(guardianPk, digest);
            bytes memory newSig = _sign(newGuardianPk, digest);
            vm.prank(stranger);
            vm.expectRevert(LegalBodyFactory.BadDeadline.selector);
            factory.scheduleGuardianChange(body, newGuardian, STATEMENT, refused[i], currentSig, newSig);
        }
        // The last allowed deadline schedules.
        uint256 last = _now() + 24 hours;
        bytes32 lastDigest = _changeDigest(body, guardian, newGuardian, last);
        bytes memory cs = _sign(guardianPk, lastDigest);
        bytes memory ns = _sign(newGuardianPk, lastDigest);
        vm.prank(stranger);
        factory.scheduleGuardianChange(body, newGuardian, STATEMENT, last, cs, ns);

        // The cancel has the same window.
        for (uint256 i = 0; i < refused.length; i++) {
            bytes memory sig = _sign(guardianPk, factory.guardianChangeCancelDigest(body, newGuardian, 1, refused[i]));
            vm.prank(stranger);
            vm.expectRevert(LegalBodyFactory.BadDeadline.selector);
            factory.cancelGuardianChange(body, refused[i], sig);
        }
        bytes memory cancel = _sign(guardianPk, factory.guardianChangeCancelDigest(body, newGuardian, 1, last));
        vm.prank(stranger);
        factory.cancelGuardianChange(body, last, cancel);
        _assertNoChangePending(body);
    }

    function test_change_waitIsFourteenDaysForAShortDelay() public {
        address body = _create();
        (, uint64 delay,) = factory.bodyRecord(body);
        assertEq(delay, 48 hours);
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        assertEq(at, _now() + 14 days);

        vm.warp(at - 1);
        vm.expectRevert(LegalBodyFactory.GuardianChangeTooEarly.selector);
        factory.executeGuardianChange(body);
        vm.warp(at);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), newGuardian);
    }

    function test_change_waitIsTheDelayWhenLonger() public {
        address body = _bodyFor(guardian, guardianPk, 30 days, _now() + 1 hours);
        (, uint64 delay,) = factory.bodyRecord(body);
        assertEq(delay, 30 days);
        uint256 start = _now();
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        assertEq(at, start + 30 days);

        vm.warp(start + 14 days);
        vm.expectRevert(LegalBodyFactory.GuardianChangeTooEarly.selector);
        factory.executeGuardianChange(body);
        vm.warp(at - 1);
        vm.expectRevert(LegalBodyFactory.GuardianChangeTooEarly.selector);
        factory.executeGuardianChange(body);
        vm.warp(at);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), newGuardian);
    }

    function test_change_windowEdges() public {
        assertEq(factory.EXECUTION_WINDOW(), 30 days);
        address body = _create();
        address second = _createWith(_now() + 2 hours);
        address third = _createWith(_now() + 3 hours);
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        assertEq(_scheduleChange(second, guardianPk, newGuardianPk), at);
        assertEq(_scheduleChange(third, guardianPk, newGuardianPk), at);

        vm.warp(at - 1);
        vm.expectRevert(LegalBodyFactory.GuardianChangeTooEarly.selector);
        factory.executeGuardianChange(body);

        vm.warp(at);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), newGuardian, "completes at its first second");

        vm.warp(at + 30 days);
        factory.executeGuardianChange(second);
        assertEq(_recordedGuardian(second), newGuardian, "completes at the window's last second");

        vm.warp(at + 30 days + 1);
        vm.expectRevert(LegalBodyFactory.GuardianChangeExpired.selector);
        factory.executeGuardianChange(third);
        assertEq(_recordedGuardian(third), guardian, "lapsed one second after the window");
        assertEq(LegalBody(third).guardian(), guardian);
        assertEq(_pendingChange(third).newGuardian, newGuardian, "a lapsed change stays recorded until replaced");
    }

    /// The window's far edge on a body whose delay is 30 days: the 30 days of the window start
    /// at the end of that longer wait.
    function test_change_windowFarEdgeWhenTheDelayIsLonger() public {
        address body = _bodyFor(guardian, guardianPk, 30 days, _now() + 1 hours);
        address second = _bodyFor(guardian, guardianPk, 30 days, _now() + 2 hours);
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        assertEq(at, _now() + 30 days);
        assertEq(_scheduleChange(second, guardianPk, newGuardianPk), at);

        vm.warp(at + 30 days);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), newGuardian, "completes at the window's last second");

        vm.warp(at + 30 days + 1);
        vm.expectRevert(LegalBodyFactory.GuardianChangeExpired.selector);
        factory.executeGuardianChange(second);
        assertEq(_recordedGuardian(second), guardian, "lapsed one second after the window");
        assertEq(LegalBody(second).guardian(), guardian);
    }

    function test_change_newScheduleReplacesAndRestartsTheWait() public {
        address body = _create();
        uint256 first = _scheduleChange(body, guardianPk, newGuardianPk);
        vm.warp(_now() + 5 days);
        uint256 otherPk = 0x0DD;
        address other = vm.addr(otherPk);
        uint256 second = _scheduleChange(body, guardianPk, otherPk);
        assertEq(second, first + 5 days, "the wait starts again");
        assertEq(_pendingChange(body).newGuardian, other);
        assertEq(factory.guardianNonce(body), 2);

        vm.warp(first);
        vm.expectRevert(LegalBodyFactory.GuardianChangeTooEarly.selector);
        factory.executeGuardianChange(body);

        vm.warp(second);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), other);
        assertEq(LegalBody(body).guardian(), other);
    }

    // ------------------------------------------------------------------
    // Cancel
    // ------------------------------------------------------------------

    function test_cancel_bySignature() public {
        address body = _create();
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        uint256 d = _deadline();
        bytes memory sig = _sign(guardianPk, factory.guardianChangeCancelDigest(body, newGuardian, 1, d));

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChangeCancelled(body, newGuardian);
        vm.prank(stranger);
        factory.cancelGuardianChange(body, d, sig);

        _assertNoChangePending(body);
        assertEq(factory.guardianNonce(body), 2, "the cancel uses a nonce");
        vm.warp(at);
        vm.expectRevert(LegalBodyFactory.NoPendingGuardianChange.selector);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), guardian);
    }

    /// The guardian cancels by its own call, here once the change is ripe: until someone
    /// completes it, it can still be cancelled.
    function test_cancel_byDirectCall() public {
        address body = _create();
        vm.warp(_scheduleChange(body, guardianPk, newGuardianPk));
        uint256 d = _deadline();

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChangeCancelled(body, newGuardian);
        vm.prank(guardian);
        factory.cancelGuardianChange(body, d, "");

        _assertNoChangePending(body);
        assertEq(factory.guardianNonce(body), 2, "the cancel uses a nonce");
        vm.expectRevert(LegalBodyFactory.NoPendingGuardianChange.selector);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), guardian);
        assertEq(LegalBody(body).guardian(), guardian);
    }

    /// Only the current guardian cancels. The wallet that was to take over cannot, nor can the
    /// factory's owner.
    function test_cancel_strangerRefused() public {
        address body = _create();
        _scheduleChange(body, guardianPk, newGuardianPk);
        uint256 d = _deadline();
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector);

        address[4] memory callers = [stranger, novi, idOwner, newGuardian];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(err);
            factory.cancelGuardianChange(body, d, "");
        }
        bytes32 cancelDigest = factory.guardianChangeCancelDigest(body, newGuardian, 1, d);
        bytes[3] memory sigs = [
            _sign(0xBAD, cancelDigest),
            _sign(newGuardianPk, cancelDigest),
            // The guardian's approval of a change is not a cancel.
            _sign(guardianPk, _changeDigest(body, guardian, newGuardian, d))
        ];
        for (uint256 i = 0; i < sigs.length; i++) {
            vm.prank(stranger);
            vm.expectRevert(err);
            factory.cancelGuardianChange(body, d, sigs[i]);
        }
        assertEq(_pendingChange(body).newGuardian, newGuardian, "still pending");
        assertEq(factory.guardianNonce(body), 1);
    }

    function test_cancel_nothingPending() public {
        address body = _create();
        uint256 d = _deadline();
        vm.prank(guardian);
        vm.expectRevert(LegalBodyFactory.NoPendingGuardianChange.selector);
        factory.cancelGuardianChange(body, d, "");

        // An address this factory did not create has nothing pending either.
        address notABody = makeAddr("notABody");
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.NoPendingGuardianChange.selector);
        factory.cancelGuardianChange(notABody, d, "");
        vm.expectRevert(LegalBodyFactory.NoPendingGuardianChange.selector);
        factory.executeGuardianChange(notABody);

        // Nor does a body whose change completed.
        _scheduleChange(body, guardianPk, newGuardianPk);
        _completeChange(body);
        uint256 later = _deadline();
        vm.prank(newGuardian);
        vm.expectRevert(LegalBodyFactory.NoPendingGuardianChange.selector);
        factory.cancelGuardianChange(body, later, "");
        vm.expectRevert(LegalBodyFactory.NoPendingGuardianChange.selector);
        factory.executeGuardianChange(body);
    }

    /// A guardian that is an ERC-1271 wallet cancels by a signature its wallet accepts, sent by
    /// a stranger. The wallet decides: while it refuses, the same signature is refused.
    function test_cancel_bySignatureOfERC1271Guardian() public {
        uint256 walletPk = 0xD00D;
        MockERC1271Wallet wallet = new MockERC1271Wallet(vm.addr(walletPk));
        address body = _bodyFor(address(wallet), walletPk, DELAY, _now() + 2 hours);
        uint256 at = _scheduleChangeOf(body, address(wallet), walletPk, newGuardian, newGuardianPk);
        assertEq(factory.guardianNonce(body), 1);

        uint256 d = _deadline();
        bytes memory sig = _sign(walletPk, factory.guardianChangeCancelDigest(body, newGuardian, 1, d));
        vm.prank(vm.addr(walletPk));
        wallet.setRefuseAll(true);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.cancelGuardianChange(body, d, sig);
        assertEq(_pendingChange(body).newGuardian, newGuardian, "still pending");

        vm.prank(vm.addr(walletPk));
        wallet.setRefuseAll(false);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChangeCancelled(body, newGuardian);
        vm.prank(stranger);
        factory.cancelGuardianChange(body, d, sig);
        _assertNoChangePending(body);
        assertEq(factory.guardianNonce(body), 2);
        vm.warp(at);
        vm.expectRevert(LegalBodyFactory.NoPendingGuardianChange.selector);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), address(wallet));
    }

    /// A change that lapsed can still be cancelled, which clears it and uses the nonce.
    function test_cancel_lapsedChange() public {
        address body = _create();
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        vm.warp(at + 30 days + 1);
        vm.expectRevert(LegalBodyFactory.GuardianChangeExpired.selector);
        factory.executeGuardianChange(body);

        uint256 d = _deadline();
        bytes memory sig = _sign(guardianPk, factory.guardianChangeCancelDigest(body, newGuardian, 1, d));
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChangeCancelled(body, newGuardian);
        vm.prank(stranger);
        factory.cancelGuardianChange(body, d, sig);
        _assertNoChangePending(body);
        assertEq(factory.guardianNonce(body), 2);
    }

    /// A change that lapsed is replaced by a new schedule, whose wait starts again; the new one
    /// completes.
    function test_change_lapsedChangeIsReplacedByANewSchedule() public {
        address body = _create();
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        vm.warp(at + 30 days + 1);
        vm.expectRevert(LegalBodyFactory.GuardianChangeExpired.selector);
        factory.executeGuardianChange(body);

        uint256 otherPk = 0x0DD;
        address other = vm.addr(otherPk);
        uint256 again = _scheduleChange(body, guardianPk, otherPk);
        assertEq(again, _now() + 14 days, "the wait starts again");
        assertEq(_pendingChange(body).newGuardian, other);
        assertEq(factory.guardianNonce(body), 2);

        vm.warp(again);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), other);
        assertEq(LegalBody(body).guardian(), other);
    }

    /// A cancel uses up the nonce, so a change both wallets signed before it and never sent is
    /// dead. A fresh one works.
    function test_cancel_voidsAnUnsentScheduleSignature() public {
        address body = _create();
        _scheduleChange(body, guardianPk, newGuardianPk);
        uint256 otherPk = 0x0DD;
        address other = vm.addr(otherPk);
        uint256 d = _deadline();
        bytes32 digest = _changeDigest(body, guardian, other, d);
        bytes memory unsentCurrent = _sign(guardianPk, digest);
        bytes memory unsentNew = _sign(otherPk, digest);

        vm.prank(guardian);
        factory.cancelGuardianChange(body, d, "");

        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleGuardianChange(body, other, STATEMENT, d, unsentCurrent, unsentNew);
        _assertNoChangePending(body);

        _scheduleChange(body, guardianPk, otherPk);
        assertEq(_pendingChange(body).newGuardian, other);
    }

    // ------------------------------------------------------------------
    // Nothing the old wallet approved survives the change
    // ------------------------------------------------------------------

    function test_change_oldWalletIsRefusedEverywhereAfterwards() public {
        address body = _create();
        _publishV2();
        _scheduleChange(body, guardianPk, newGuardianPk);
        _completeChange(body);

        uint256 d = _deadline();
        uint256 thirdPk = 0x7417D;
        address third = vm.addr(thirdPk);
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector);
        bytes memory oldAmendment = _signAmendment(guardianPk, body, NEW, d);
        bytes memory oldUpgrade = _signUpgrade(guardianPk, body, 2, d);
        bytes32 changeDigest = _changeDigest(body, newGuardian, third, d);
        bytes memory oldChange = _sign(guardianPk, changeDigest);
        bytes memory thirdSig = _sign(thirdPk, changeDigest);

        // The old key's signatures...
        vm.prank(stranger);
        vm.expectRevert(err);
        factory.scheduleOperatingAgreementUpdate(body, NEW, d, oldAmendment);
        vm.prank(stranger);
        vm.expectRevert(err);
        factory.scheduleLegalBodyUpgrade(body, 2, d, oldUpgrade);
        vm.prank(stranger);
        vm.expectRevert(err);
        factory.scheduleGuardianChange(body, third, STATEMENT, d, oldChange, thirdSig);
        // ...its own calls on the factory...
        vm.prank(guardian);
        vm.expectRevert(err);
        factory.scheduleOperatingAgreementUpdate(body, NEW, d, "");
        vm.prank(guardian);
        vm.expectRevert(err);
        factory.scheduleLegalBodyUpgrade(body, 2, d, "");
        vm.prank(guardian);
        vm.expectRevert(err);
        factory.scheduleGuardianChange(body, third, STATEMENT, d, "", thirdSig);
        // ...and on the body.
        vm.prank(guardian);
        vm.expectRevert(LegalBody.NotGuardian.selector);
        LegalBody(body).initiateDissolution();
        vm.prank(guardian);
        vm.expectRevert(LegalBody.NotGuardian.selector);
        LegalBody(body).sweepNative(guardian);
        vm.prank(guardian);
        vm.expectRevert(LegalBody.NotGuardian.selector);
        LegalBody(body).cancelOperatingAgreementUpdate(OTHER);

        // The new key's signatures all schedule.
        bytes memory approval = _signAmendment(newGuardianPk, body, NEW, d);
        vm.prank(stranger);
        factory.scheduleOperatingAgreementUpdate(body, NEW, d, approval);
        bytes memory upgradeApproval = _signUpgrade(newGuardianPk, body, 2, d);
        vm.prank(stranger);
        factory.scheduleLegalBodyUpgrade(body, 2, d, upgradeApproval);
        bytes memory newChange = _sign(newGuardianPk, changeDigest);
        vm.prank(stranger);
        factory.scheduleGuardianChange(body, third, STATEMENT, d, newChange, thirdSig);
        (bytes32 h,) = _pendingAmendment(body);
        assertEq(h, NEW);
        assertEq(_pendingVersion(body), 2);
        assertEq(_pendingChange(body).newGuardian, third);

        // The old wallet cannot cancel any of them.
        vm.prank(guardian);
        vm.expectRevert(err);
        factory.cancelOperatingAgreementUpdate(body, d, "");
        vm.prank(guardian);
        vm.expectRevert(LegalBodyFactory.NotGuardian.selector);
        factory.cancelLegalBodyUpgrade(body);
        vm.prank(guardian);
        vm.expectRevert(err);
        factory.cancelGuardianChange(body, d, "");

        // The new wallet's own calls on the body pass: veto, sweep, dissolve.
        vm.prank(newGuardian);
        LegalBody(body).cancelOperatingAgreementUpdate(OTHER);
        assertTrue(LegalBody(body).vetoed(OTHER));
        vm.deal(body, 1 ether);
        vm.prank(newGuardian);
        LegalBody(body).sweepNative(newGuardian);
        assertEq(body.balance, 0);
        assertEq(newGuardian.balance, 1 ether);
        vm.prank(newGuardian);
        LegalBody(body).initiateDissolution();
        assertEq(_status(body), uint8(ILegalBody.Status.WindingDown));
    }

    function test_change_voidsWhatTheOldWalletSigned() public {
        address body = _create();
        _publishV2();
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        // Before the change completes, the old wallet schedules an amendment and an upgrade, and
        // signs a second amendment it does not send, dated so that it could still be sent once
        // the change has completed.
        _amend(body, guardianPk, NEW);
        _scheduleUpgradeBy(body, guardianPk, 2);
        uint256 late = at + 1 hours;
        bytes memory unsent = _signAmendment(guardianPk, body, OTHER, late);

        vm.warp(at);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.OperatingAgreementUpdateCancelled(body, NEW);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyUpgradeCancelled(body, 2);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChanged(body, guardian, newGuardian, false);
        vm.prank(stranger);
        factory.executeGuardianChange(body);

        (bytes32 h, uint256 hAt) = _pendingAmendment(body);
        assertEq(h, bytes32(0), "no pending amendment");
        assertEq(hAt, 0);
        assertEq(_pendingVersion(body), 0, "no pending upgrade");
        assertEq(_executableAt(body), 0);

        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleOperatingAgreementUpdate(body, OTHER, late, unsent);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotPendingAmendment.selector, NEW));
        factory.executeOperatingAgreementUpdate(body, NEW);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.NoPendingUpgrade.selector);
        factory.executeLegalBodyUpgrade(body);
        assertEq(LegalBody(body).operatingAgreementHash(), OA);
        assertEq(factory.versionOf(body), 1);
    }

    /// The nonces move on at every completed change, so a wallet that hands the body over and
    /// later gets it back cannot use an approval it signed before the first change, even one
    /// still inside its deadline.
    function test_change_aReturningWalletCannotUseWhatItSignedBefore() public {
        address body = _create();
        _publishV2();
        uint256 away = _scheduleChange(body, guardianPk, newGuardianPk);
        uint256 back = away + 14 days;
        uint256 late = back + 1 hours;
        bytes memory unsentAmendment = _signAmendment(guardianPk, body, NEW, late);
        bytes memory unsentUpgrade = _signUpgrade(guardianPk, body, 2, late);

        vm.warp(away);
        factory.executeGuardianChange(body);
        assertEq(_scheduleChange(body, newGuardianPk, guardianPk), back);
        vm.warp(back);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), guardian, "the first wallet is the guardian again");
        assertEq(factory.amendmentNonce(body), 2);
        assertEq(factory.upgradeNonce(body), 2);

        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleOperatingAgreementUpdate(body, NEW, late, unsentAmendment);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleLegalBodyUpgrade(body, 2, late, unsentUpgrade);

        // Fresh approvals work.
        _amend(body, guardianPk, NEW);
        (bytes32 h,) = _pendingAmendment(body);
        assertEq(h, NEW);
    }

    // ------------------------------------------------------------------
    // Things ripe at the same time
    // ------------------------------------------------------------------

    /// @dev Publishes version 2, then has the old guardian's change, an amendment of `body` to
    ///      NEW and an upgrade of it to version 2 all pending and all ripe at the same second,
    ///      and moves to that second.
    function _threeRipeTogether(address body) internal {
        _publishV2();
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        vm.warp(at - DELAY);
        assertEq(_amend(body, guardianPk, NEW), at);
        assertEq(_scheduleUpgradeBy(body, guardianPk, 2), at);
        vm.warp(at);
    }

    function test_ripeTogether_changeFirstVoidsTheOthers() public {
        address body = _create();
        _threeRipeTogether(body);

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.OperatingAgreementUpdateCancelled(body, NEW);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyUpgradeCancelled(body, 2);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChanged(body, guardian, newGuardian, false);
        vm.prank(stranger);
        factory.executeGuardianChange(body);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotPendingAmendment.selector, NEW));
        factory.executeOperatingAgreementUpdate(body, NEW);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.NoPendingUpgrade.selector);
        factory.executeLegalBodyUpgrade(body);

        assertEq(_recordedGuardian(body), newGuardian);
        assertEq(LegalBody(body).operatingAgreementHash(), OA);
        assertEq(factory.versionOf(body), 1);
        assertEq(_implementationOf(body), address(impl));
    }

    /// The amendment and the upgrade are sent first. The amendment changes the fingerprint the
    /// new wallet accepted, so the change is refused; both wallets approve again over the
    /// fingerprint now in force, and that change completes after its own wait.
    function test_ripeTogether_amendmentAndUpgradeFirstThenChange() public {
        address body = _create();
        _threeRipeTogether(body);

        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(body, NEW);
        vm.prank(stranger);
        factory.executeLegalBodyUpgrade(body);
        assertEq(LegalBody(body).operatingAgreementHash(), NEW);
        assertEq(factory.versionOf(body), 2);

        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.AgreementChanged.selector);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), guardian);

        uint256 again = _scheduleChange(body, guardianPk, newGuardianPk);
        assertEq(again, _now() + 14 days);
        assertEq(_pendingChange(body).operatingAgreementHash, NEW);
        vm.warp(again);
        vm.recordLogs();
        vm.prank(stranger);
        factory.executeGuardianChange(body);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        // Nothing else was pending then, so nothing is cancelled.
        assertEq(_countLogs(logs, address(factory), LegalBodyFactory.OperatingAgreementUpdateCancelled.selector), 0);
        assertEq(_countLogs(logs, address(factory), LegalBodyFactory.LegalBodyUpgradeCancelled.selector), 0);
        assertEq(_countLogs(logs, address(factory), LegalBodyFactory.GuardianChanged.selector), 1);
        assertEq(_recordedGuardian(body), newGuardian);
        assertEq(LegalBody(body).guardian(), newGuardian);
        assertEq(LegalBody(body).operatingAgreementHash(), NEW);
        assertEq(factory.versionOf(body), 2);
    }

    /// The upgrade is sent first and leaves the fingerprint as it was, so the change completes
    /// and voids the amendment, the only thing still pending.
    function test_ripeTogether_upgradeFirstThenChangeVoidsTheAmendment() public {
        address body = _create();
        _threeRipeTogether(body);

        vm.prank(stranger);
        factory.executeLegalBodyUpgrade(body);
        vm.recordLogs();
        vm.prank(stranger);
        factory.executeGuardianChange(body);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(_countLogs(logs, address(factory), LegalBodyFactory.OperatingAgreementUpdateCancelled.selector), 1);
        assertEq(_countLogs(logs, address(factory), LegalBodyFactory.LegalBodyUpgradeCancelled.selector), 0);
        assertEq(_countLogs(logs, address(factory), LegalBodyFactory.GuardianChanged.selector), 1);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotPendingAmendment.selector, NEW));
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(_recordedGuardian(body), newGuardian);
        assertEq(LegalBody(body).guardian(), newGuardian);
        assertEq(factory.versionOf(body), 2);
        assertEq(LegalBody(body).operatingAgreementHash(), OA);
    }

    function test_change_refusedWhenTheAgreementChangedSinceScheduling() public {
        address body = _create();
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        // The guardian amends during the wait.
        vm.warp(_amend(body, guardianPk, NEW));
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(LegalBody(body).operatingAgreementHash(), NEW);

        vm.warp(at);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.AgreementChanged.selector);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), guardian);
        assertEq(LegalBody(body).guardian(), guardian);
        assertEq(_pendingChange(body).operatingAgreementHash, OA, "still pending, over the old fingerprint");

        // A pair signed over the old fingerprint no longer schedules.
        uint256 d = _deadline();
        bytes32 stale = factory.guardianChangeDigest(
            STATEMENT, body, guardian, newGuardian, OA, factory.guardianNonce(body), d
        );
        bytes memory staleCurrent = _sign(guardianPk, stale);
        bytes memory staleNew = _sign(newGuardianPk, stale);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleGuardianChange(body, newGuardian, STATEMENT, d, staleCurrent, staleNew);

        // A pair over the fingerprint now in force does, and completes.
        uint256 again = _scheduleChange(body, guardianPk, newGuardianPk);
        assertEq(_pendingChange(body).operatingAgreementHash, NEW);
        vm.warp(again);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), newGuardian);
        assertEq(LegalBody(body).guardian(), newGuardian);
    }

    /// The fingerprint is compared both ways: the change is refused when the body was amended to
    /// a fingerprint one below the one the new guardian accepted, and again when it was amended
    /// to one above it.
    function test_change_refusedWhenTheAgreementChangedToALowerOrAHigherFingerprint() public {
        address body = _create();
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        assertEq(_pendingChange(body).operatingAgreementHash, OA);
        bytes32[2] memory moved = [bytes32(uint256(OA) - 1), bytes32(uint256(OA) + 1)];
        for (uint256 i = 0; i < moved.length; i++) {
            vm.warp(_amend(body, guardianPk, moved[i]));
            factory.executeOperatingAgreementUpdate(body, moved[i]);
            assertEq(LegalBody(body).operatingAgreementHash(), moved[i]);
            if (_now() < at) vm.warp(at);

            vm.prank(stranger);
            vm.expectRevert(LegalBodyFactory.AgreementChanged.selector);
            factory.executeGuardianChange(body);
            assertEq(_recordedGuardian(body), guardian);
            assertEq(LegalBody(body).guardian(), guardian);
        }
    }

    /// Each completed change adds exactly one to each of the four nonces, from any value they
    /// start at: the second change of a body starts at a guardian nonce of 3 and a re-link nonce
    /// of 1, where doubling or setting to 1 would give the same as adding one no longer.
    function test_change_twiceCountsEveryNonceByOne() public {
        address body = _create();
        uint256 thirdPk = 0xC0FFEE3;

        _scheduleChange(body, guardianPk, newGuardianPk);
        uint256[4] memory before = _nonces(body);
        _completeChange(body);
        _assertEachNonceOneMore(before, _nonces(body));
        assertEq(_recordedGuardian(body), newGuardian);

        _scheduleChange(body, newGuardianPk, thirdPk);
        before = _nonces(body);
        assertGe(before[2], 2, "a guardian nonce from which doubling is not adding one");
        assertGe(before[3], 1, "a re-link nonce from which setting to 1 is not adding one");
        _completeChange(body);
        _assertEachNonceOneMore(before, _nonces(body));
        assertEq(_recordedGuardian(body), vm.addr(thirdPk));
    }

    function _assertEachNonceOneMore(uint256[4] memory before, uint256[4] memory afterwards) internal pure {
        assertEq(afterwards[0], before[0] + 1, "amendment nonce");
        assertEq(afterwards[1], before[1] + 1, "upgrade nonce");
        assertEq(afterwards[2], before[2] + 1, "guardian nonce");
        assertEq(afterwards[3], before[3] + 1, "re-link nonce");
    }

    // ------------------------------------------------------------------
    // Contract wallets
    // ------------------------------------------------------------------

    /// An ERC-1271 wallet as the current guardian and another as the new one, each approving by
    /// a signature its wallet accepts. Each wallet decides: while either refuses, the change is
    /// refused.
    function test_change_contractWallets() public {
        uint256 currentSignerPk = 0xD00D;
        MockERC1271Wallet current = new MockERC1271Wallet(vm.addr(currentSignerPk));
        address body = _bodyFor(address(current), currentSignerPk, DELAY, _now() + 2 hours);
        uint256 nextSignerPk = 0xD00D2;
        MockERC1271Wallet next = new MockERC1271Wallet(vm.addr(nextSignerPk));

        uint256 d = _deadline();
        bytes32 digest = _changeDigest(body, address(current), address(next), d);
        bytes memory currentSig = _sign(currentSignerPk, digest);
        bytes memory nextSig = _sign(nextSignerPk, digest);

        vm.prank(vm.addr(nextSignerPk));
        next.setRefuseAll(true);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleGuardianChange(body, address(next), STATEMENT, d, currentSig, nextSig);
        vm.prank(vm.addr(nextSignerPk));
        next.setRefuseAll(false);

        vm.prank(vm.addr(currentSignerPk));
        current.setRefuseAll(true);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleGuardianChange(body, address(next), STATEMENT, d, currentSig, nextSig);
        vm.prank(vm.addr(currentSignerPk));
        current.setRefuseAll(false);

        vm.prank(stranger);
        factory.scheduleGuardianChange(body, address(next), STATEMENT, d, currentSig, nextSig);
        _completeChange(body);
        assertEq(_recordedGuardian(body), address(next));
        assertEq(LegalBody(body).guardian(), address(next));

        // From then on the new wallet approves, and the old one no longer does.
        uint256 d2 = _deadline();
        bytes memory oldApproval = _signAmendment(currentSignerPk, body, NEW, d2);
        bytes memory approval = _signAmendment(nextSignerPk, body, NEW, d2);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleOperatingAgreementUpdate(body, NEW, d2, oldApproval);
        vm.prank(stranger);
        factory.scheduleOperatingAgreementUpdate(body, NEW, d2, approval);
        (bytes32 h,) = _pendingAmendment(body);
        assertEq(h, NEW);
    }

    /// Contracts with no signing feature, as the current guardian and as the new one, each
    /// approve by being the caller; the other wallet signs.
    function test_change_byDirectCallOfContractGuardian() public {
        MockForwarder current = new MockForwarder();
        address body = _createForCallOnlyGuardian(address(current), _now() + 2 hours);
        uint256 d = _deadline();
        bytes32 digest = _changeDigest(body, address(current), newGuardian, d);
        bytes memory newSig = _sign(newGuardianPk, digest);
        bytes memory forged = _sign(0xBAD, digest);

        // Nobody else approves for the current guardian, with or without bytes that look like a
        // signature.
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleGuardianChange(body, newGuardian, STATEMENT, d, forged, newSig);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleGuardianChange(body, newGuardian, STATEMENT, d, "", newSig);

        // The current guardian schedules by a plain call with the new guardian's signature,
        // cancels the same way, and schedules again.
        current.forward(
            address(factory),
            abi.encodeCall(LegalBodyFactory.scheduleGuardianChange, (body, newGuardian, STATEMENT, d, bytes(""), newSig))
        );
        assertEq(_pendingChange(body).newGuardian, newGuardian);
        assertEq(factory.guardianNonce(body), 1);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChangeCancelled(body, newGuardian);
        current.forward(address(factory), abi.encodeCall(LegalBodyFactory.cancelGuardianChange, (body, d, bytes(""))));
        _assertNoChangePending(body);
        assertEq(factory.guardianNonce(body), 2);

        newSig = _sign(newGuardianPk, _changeDigest(body, address(current), newGuardian, d));
        current.forward(
            address(factory),
            abi.encodeCall(LegalBodyFactory.scheduleGuardianChange, (body, newGuardian, STATEMENT, d, bytes(""), newSig))
        );
        _completeChange(body);
        assertEq(_recordedGuardian(body), newGuardian);
        assertEq(LegalBody(body).guardian(), newGuardian);

        // Another contract with no signing feature takes over: it accepts by being the caller,
        // with the current guardian's signature.
        MockForwarder next = new MockForwarder();
        d = _deadline();
        digest = _changeDigest(body, newGuardian, address(next), d);
        bytes memory currentSig = _sign(newGuardianPk, digest);
        forged = _sign(0xBAD, digest);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleGuardianChange(body, address(next), STATEMENT, d, currentSig, forged);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleGuardianChange(body, address(next), STATEMENT, d, currentSig, "");
        next.forward(
            address(factory),
            abi.encodeCall(
                LegalBodyFactory.scheduleGuardianChange, (body, address(next), STATEMENT, d, currentSig, bytes(""))
            )
        );
        _completeChange(body);
        assertEq(_recordedGuardian(body), address(next));
        assertEq(LegalBody(body).guardian(), address(next));

        // It acts as the guardian by plain calls, on the factory and on the body.
        d = _deadline();
        next.forward(
            address(factory), abi.encodeCall(LegalBodyFactory.scheduleOperatingAgreementUpdate, (body, NEW, d, bytes("")))
        );
        (bytes32 h,) = _pendingAmendment(body);
        assertEq(h, NEW);
        next.forward(body, abi.encodeCall(LegalBody.initiateDissolution, ()));
        assertEq(_status(body), uint8(ILegalBody.Status.WindingDown));
    }

    // ------------------------------------------------------------------
    // Status, and versions that misbehave
    // ------------------------------------------------------------------

    /// A body winding down or dissolved still changes guardian, and the new guardian then
    /// sweeps what it holds.
    function test_change_inEveryStatus() public {
        address winding = _create();
        address dissolved = _createWith(_now() + 2 hours);
        vm.prank(guardian);
        LegalBody(winding).initiateDissolution();
        vm.prank(guardian);
        LegalBody(dissolved).initiateDissolution();
        vm.warp(_now() + DELAY);
        vm.prank(guardian);
        LegalBody(dissolved).finalizeDissolution();
        assertEq(_status(winding), uint8(ILegalBody.Status.WindingDown));
        assertEq(_status(dissolved), uint8(ILegalBody.Status.Dissolved));

        uint256 at = _scheduleChange(winding, guardianPk, newGuardianPk);
        assertEq(_scheduleChange(dissolved, guardianPk, newGuardianPk), at);
        vm.warp(at);
        factory.executeGuardianChange(winding);
        factory.executeGuardianChange(dissolved);
        assertEq(LegalBody(winding).guardian(), newGuardian);
        assertEq(LegalBody(dissolved).guardian(), newGuardian);
        assertEq(_recordedGuardian(dissolved), newGuardian);

        vm.deal(winding, 1 ether);
        vm.deal(dissolved, 2 ether);
        address payee = makeAddr("payee");
        vm.prank(guardian);
        vm.expectRevert(LegalBody.NotGuardian.selector);
        LegalBody(dissolved).sweepNative(payee);
        vm.prank(newGuardian);
        LegalBody(winding).sweepNative(payee);
        vm.prank(newGuardian);
        LegalBody(dissolved).sweepNative(payee);
        assertEq(payee.balance, 3 ether);

        // The dissolution under way is now the new guardian's to finish or cancel.
        vm.prank(newGuardian);
        LegalBody(winding).cancelDissolution();
        assertEq(_status(winding), uint8(ILegalBody.Status.Active));
    }

    /// A version whose `setGuardian` does nothing: the change reverts as a whole and stays
    /// pending. The repair is an upgrade the current guardian approves, after which the same
    /// change completes inside its window.
    function test_change_deafVersionKeepsTheOldGuardian() public {
        address body = _create();
        _upgradeBody(body, _publish(address(new LegalBodyDeafGuardianMock())));

        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        LegalBodyFactory.PendingGuardian memory before = _pendingChange(body);
        uint256[4] memory noncesBefore = _nonces(body);
        vm.warp(at);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.GuardianNotSet.selector);
        factory.executeGuardianChange(body);

        assertEq(_recordedGuardian(body), guardian);
        assertEq(LegalBody(body).guardian(), guardian);
        LegalBodyFactory.PendingGuardian memory afterwards = _pendingChange(body);
        assertEq(afterwards.newGuardian, before.newGuardian);
        assertEq(afterwards.executableAt, before.executableAt);
        assertEq(afterwards.byRecovery, before.byRecovery);
        assertEq(afterwards.operatingAgreementHash, before.operatingAgreementHash);
        uint256[4] memory noncesAfter = _nonces(body);
        for (uint256 i = 0; i < 4; i++) {
            assertEq(noncesAfter[i], noncesBefore[i]);
        }

        _publishV3();
        _upgradeBody(body, 3);
        vm.prank(stranger);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), newGuardian);
        assertEq(LegalBody(body).guardian(), newGuardian);
    }

    /// The same deaf version, with the two wallets the other way round: here the guardian's
    /// address is above the new guardian's. The check after the call asks whether the body now
    /// names the new guardian, not which address is higher, so the change reverts the same way
    /// and the factory never records a guardian the body does not have.
    function test_change_deafVersionKeepsTheOldGuardianEitherWayRound() public {
        address body = _bodyFor(newGuardian, newGuardianPk, DELAY, _now() + 1 hours);
        assertGt(uint160(newGuardian), uint160(guardian), "the guardian's address is above the new one's");
        vm.warp(_scheduleUpgradeBy(body, newGuardianPk, _publish(address(new LegalBodyDeafGuardianMock()))));
        vm.prank(stranger);
        factory.executeLegalBodyUpgrade(body);

        uint256 at = _scheduleChange(body, newGuardianPk, guardianPk);
        vm.warp(at);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.GuardianNotSet.selector);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), newGuardian);
        assertEq(LegalBody(body).guardian(), newGuardian);
        assertEq(_pendingChange(body).newGuardian, guardian, "the change stays pending");
    }

    /// A version that handed the body to another registrar: the body refuses this factory's
    /// call, the change reverts as a whole and stays pending.
    function test_change_versionWithAnotherRegistrarReverts() public {
        address body = _create();
        address laterFactory = makeAddr("laterFactory");
        _upgradeBody(body, _publish(address(new LegalBodyMovesRegistrarMock(laterFactory))));
        assertEq(LegalBody(body).registrar(), laterFactory);

        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        uint256[4] memory noncesBefore = _nonces(body);
        vm.warp(at);
        vm.prank(stranger);
        vm.expectRevert(LegalBody.NotRegistrar.selector);
        factory.executeGuardianChange(body);

        assertEq(_pendingChange(body).newGuardian, newGuardian, "the change stays pending");
        assertEq(_recordedGuardian(body), guardian);
        assertEq(LegalBody(body).guardian(), guardian);
        uint256[4] memory noncesAfter = _nonces(body);
        for (uint256 i = 0; i < 4; i++) {
            assertEq(noncesAfter[i], noncesBefore[i]);
        }
    }

    /// A recovery wallet does not outlive a completed change. It is written straight into the
    /// factory's storage, so this suite does not depend on how a wallet is named; the recovery
    /// suite names one with `setRecoveryWallet`.
    function test_change_clearsTheRecoveryWallet() public {
        address body = _create();
        address wallet = makeAddr("recoveryWallet");
        store.target(address(factory)).sig(factory.recoveryWallet.selector).with_key(body).checked_write(wallet);
        assertEq(factory.recoveryWallet(body), wallet);

        vm.warp(_scheduleChange(body, guardianPk, newGuardianPk));
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.RecoveryWalletSet(body, wallet, address(0));
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChanged(body, guardian, newGuardian, false);
        vm.prank(stranger);
        factory.executeGuardianChange(body);
        assertEq(factory.recoveryWallet(body), address(0));
    }

    // ------------------------------------------------------------------
    // A stolen key
    // ------------------------------------------------------------------

    /// One key, two holders. The thief's change completes only if the real guardian does nothing
    /// for the whole wait; any cancel inside it, even at the last second, stops it.
    function test_capture_takesAFullMissedWindow() public {
        address body = _create();
        uint256 thiefPk = 0x7E1F;
        uint256 at = _scheduleChange(body, guardianPk, thiefPk); // the thief holds guardianPk too
        assertEq(at, block.timestamp + 14 days);
        vm.warp(at - 1);
        vm.expectRevert(LegalBodyFactory.GuardianChangeTooEarly.selector);
        factory.executeGuardianChange(body);
        _cancelChangeBySig(body, guardianPk); // the real guardian, last second
        vm.warp(at);
        vm.expectRevert(LegalBodyFactory.NoPendingGuardianChange.selector);
        factory.executeGuardianChange(body);
        (address g,,) = factory.bodyRecord(body);
        assertEq(g, guardian);
    }
}
