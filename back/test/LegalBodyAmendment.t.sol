// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LegalBody} from "../src/LegalBody.sol";
import {LegalBodyFactory} from "../src/LegalBodyFactory.sol";
import {ILegalBodyVersion} from "../src/interfaces/ILegalBodyVersion.sol";
import {LegalBodyUpgradeTestBase} from "./helpers/LegalBodyUpgradeBase.sol";
import {LegalBodyFaultyMock} from "./mocks/LegalBodyVersions.sol";
import {MockERC1271Wallet} from "./mocks/MockERC1271Wallet.sol";
import {MockForwarder} from "./mocks/MockForwarder.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";

/// @dev A version 2 whose one-time step makes the body name, as its guardian, an address whose
///      key the test holds, so the test can show that key's real signatures are refused.
contract LegalBodyKeyedWrongGuardianMock is LegalBody, ILegalBodyVersion {
    address public immutable NEW_GUARDIAN;

    constructor(address newGuardian_) {
        NEW_GUARDIAN = newGuardian_;
    }

    function migrate(uint256) external override onlyRegistrar reinitializer(2) {
        guardian = NEW_GUARDIAN;
    }
}

/// @dev Amendments approved by the guardian alone: by a signature anyone may send, or by the
///      guardian's own call with an empty signature. The guardian can cancel the pending one the
///      same two ways, and a pending amendment lapses when it is not executed in time.
contract LegalBodyAmendmentTest is LegalBodyUpgradeTestBase {
    bytes32 internal constant NEW = keccak256("oa-manifest-v2");
    bytes32 internal constant OTHER = keccak256("oa-manifest-v3");

    address internal body;
    uint256 internal deadline;

    function setUp() public override {
        super.setUp();
        body = _create();
        deadline = block.timestamp + 1 hours;
    }

    /// @dev A body of this factory for the same identity, with guardian `g`, who adopts with
    ///      `adopterPk`'s signature.
    function _bodyFor(address g, uint256 adopterPk, uint256 linkDeadline) internal returns (address created) {
        bytes memory link = _signLink(ownerPk, agentId, g, DELAY, OA, linkDeadline);
        created = _createFrom(_linkOf(agentId, g, DELAY, OA, linkDeadline), link, adopterPk);
    }

    /// @dev The fixture guardian signs an amendment of `b` to `h`; `sender` sends it. Returns
    ///      when the amendment becomes executable.
    function _scheduleBy(address sender, address b, bytes32 h) internal returns (uint256 executableAt) {
        bytes memory sig = _signAmendment(guardianPk, b, h, deadline);
        vm.prank(sender);
        factory.scheduleOperatingAgreementUpdate(b, h, deadline, sig);
        (, executableAt) = _pendingAmendment(b);
    }

    function _oa(address b) internal view returns (bytes32) {
        return LegalBody(b).operatingAgreementHash();
    }

    function _assertNothingPending(address b) internal view {
        (bytes32 h, uint256 at) = _pendingAmendment(b);
        assertEq(h, bytes32(0), "no pending hash");
        assertEq(at, 0, "no pending time");
    }

    // ------------------------------------------------------------------
    // The cancel's typed message
    // ------------------------------------------------------------------

    function test_amendmentCancelDigest_matchesIndependentEncoding() public view {
        bytes32 typeHash = keccak256(
            "OperatingAgreementUpdateCancel(address legalBody,bytes32 newHash,uint256 nonce,uint256 deadline)"
        );
        bytes32 domainSeparator = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes("Novi LegalBodyFactory")),
                keccak256(bytes("1")),
                block.chainid,
                address(factory)
            )
        );
        bytes32 structHash = keccak256(abi.encode(typeHash, body, NEW, uint256(5), deadline));
        bytes32 expected = keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
        assertEq(factory.amendmentCancelDigest(body, NEW, 5, deadline), expected);
        assertEq(factory.AMENDMENT_CANCEL_TYPEHASH(), typeHash);
        // Over the same fields, an approval and a cancel are two different messages.
        assertTrue(expected != factory.amendmentDigest(body, NEW, 5, deadline));
    }

    // ------------------------------------------------------------------
    // Schedule
    // ------------------------------------------------------------------

    /// The guardian's signature is the authority, whoever sends it: here a stranger.
    function test_schedule_strangerSendsGuardianSignature() public {
        bytes memory sig = _signAmendment(guardianPk, body, NEW, deadline);
        uint256 executableAt = block.timestamp + DELAY;
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.OperatingAgreementUpdateRecorded(body, NEW, stranger, 0, executableAt);
        vm.prank(stranger);
        factory.scheduleOperatingAgreementUpdate(body, NEW, deadline, sig);

        (bytes32 h, uint256 at) = _pendingAmendment(body);
        assertEq(h, NEW);
        assertEq(at, executableAt);
        assertEq(factory.amendmentNonce(body), 1);
        assertEq(LegalBody(body).scheduledAt(NEW), executableAt, "the body waits its own delay");
        assertEq(_oa(body), OA, "nothing changes before the wait");

        vm.warp(executableAt);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(_oa(body), NEW);
        _assertNothingPending(body);
    }

    /// An empty signature approves only when the guardian itself is the caller. The factory's
    /// owner is no exception.
    function test_schedule_strangerWithoutSignatureRefused() public {
        address[3] memory callers = [stranger, novi, idOwner];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(LegalBodyFactory.BadSignature.selector);
            factory.scheduleOperatingAgreementUpdate(body, NEW, deadline, "");
        }
        assertEq(factory.amendmentNonce(body), 0);
        _assertNothingPending(body);
        assertEq(LegalBody(body).scheduledAt(NEW), 0);
    }

    /// The guardian approves by calling, with an empty signature. The nonce is used all the same.
    function test_schedule_byDirectCallOfGuardian() public {
        assertEq(factory.amendmentNonce(body), 0);
        uint256 executableAt = block.timestamp + DELAY;
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.OperatingAgreementUpdateRecorded(body, NEW, guardian, 0, executableAt);
        vm.prank(guardian);
        factory.scheduleOperatingAgreementUpdate(body, NEW, deadline, "");

        assertEq(factory.amendmentNonce(body), 1);
        (bytes32 h, uint256 at) = _pendingAmendment(body);
        assertEq(h, NEW);
        assertEq(at, executableAt);
        assertEq(LegalBody(body).scheduledAt(NEW), executableAt);
    }

    /// A guardian that is a contract with no signing feature does everything by plain calls:
    /// schedule, cancel, and schedule again.
    function test_schedule_byDirectCallOfContractGuardian() public {
        MockForwarder wallet = new MockForwarder();
        (bool answers,) = address(wallet)
            .staticcall(abi.encodeWithSelector(IERC1271.isValidSignature.selector, bytes32(0), bytes("")));
        assertFalse(answers, "the wallet has no ERC-1271");
        address wBody = _createForCallOnlyGuardian(address(wallet), block.timestamp + 2 hours);

        // Nobody else can approve for it, with or without bytes that look like a signature.
        bytes memory forged = _sign(0xBAD, factory.amendmentDigest(wBody, NEW, 0, deadline));
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleOperatingAgreementUpdate(wBody, NEW, deadline, forged);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleOperatingAgreementUpdate(wBody, NEW, deadline, "");

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.OperatingAgreementUpdateRecorded(wBody, NEW, address(wallet), 0, block.timestamp + DELAY);
        wallet.forward(
            address(factory),
            abi.encodeCall(LegalBodyFactory.scheduleOperatingAgreementUpdate, (wBody, NEW, deadline, bytes("")))
        );
        (bytes32 h,) = _pendingAmendment(wBody);
        assertEq(h, NEW);
        assertEq(factory.amendmentNonce(wBody), 1);

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.OperatingAgreementUpdateCancelled(wBody, NEW);
        wallet.forward(
            address(factory),
            abi.encodeCall(LegalBodyFactory.cancelOperatingAgreementUpdate, (wBody, deadline, bytes("")))
        );
        _assertNothingPending(wBody);
        assertEq(factory.amendmentNonce(wBody), 2);

        wallet.forward(
            address(factory),
            abi.encodeCall(LegalBodyFactory.scheduleOperatingAgreementUpdate, (wBody, OTHER, deadline, bytes("")))
        );
        uint256 executableAt;
        (h, executableAt) = _pendingAmendment(wBody);
        assertEq(h, OTHER);
        assertEq(factory.amendmentNonce(wBody), 3);

        vm.warp(executableAt);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(wBody, OTHER);
        assertEq(_oa(wBody), OTHER);
    }

    /// A later version whose one-time step overwrites the body's guardian and delay does not
    /// change who approves an amendment: the factory's record decides who approves, and when the
    /// execution window starts. The factory refuses an execution before that recorded time, and
    /// the body's own wait is a second lock.
    function test_schedule_usesTheFactorysRecordOfTheGuardian() public {
        LegalBodyFaultyMock faulty = new LegalBodyFaultyMock();
        _upgrade(body, _publish(address(faulty)));
        address wrongGuardian = LegalBody(body).guardian();
        assertEq(wrongGuardian, faulty.WRONG_GUARDIAN());
        assertEq(LegalBody(body).amendmentDelay(), faulty.WRONG_DELAY());
        (address recorded,,) = factory.bodyRecord(body);
        assertEq(recorded, guardian);

        uint256 d = block.timestamp + 1 hours;
        // The guardian the body names does not approve: its own call is refused.
        vm.prank(wrongGuardian);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleOperatingAgreementUpdate(body, NEW, d, "");

        // The recorded guardian's signature schedules. The window starts at the end of the
        // recorded delay.
        bytes memory sig = _signAmendment(guardianPk, body, NEW, d);
        vm.prank(stranger);
        factory.scheduleOperatingAgreementUpdate(body, NEW, d, sig);
        (bytes32 h, uint256 at) = _pendingAmendment(body);
        assertEq(h, NEW);
        assertEq(at, block.timestamp + DELAY, "the window starts at the end of the recorded delay");

        // Nor can the guardian the body names cancel it.
        vm.prank(wrongGuardian);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.cancelOperatingAgreementUpdate(body, d, "");
        (h,) = _pendingAmendment(body);
        assertEq(h, NEW);
    }

    function test_schedule_zeroHashRefused() public {
        bytes memory sig = _signAmendment(guardianPk, body, bytes32(0), deadline);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.ZeroHash.selector);
        factory.scheduleOperatingAgreementUpdate(body, bytes32(0), deadline, sig);
        vm.prank(guardian);
        vm.expectRevert(LegalBodyFactory.ZeroHash.selector);
        factory.scheduleOperatingAgreementUpdate(body, bytes32(0), deadline, "");
        assertEq(factory.amendmentNonce(body), 0);
        _assertNothingPending(body);
    }

    function test_schedule_replayRefused() public {
        bytes memory sig = _signAmendment(guardianPk, body, NEW, deadline);
        vm.prank(stranger);
        factory.scheduleOperatingAgreementUpdate(body, NEW, deadline, sig);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector); // the nonce moved to 1
        factory.scheduleOperatingAgreementUpdate(body, NEW, deadline, sig);
        assertEq(factory.amendmentNonce(body), 1);
    }

    /// Someone copies the signature from our relay's pending transaction and sends it first.
    /// Our relay's send then fails, and what is recorded is exactly what the guardian signed.
    function test_schedule_frontRunStillRecordsTheSameAmendment() public {
        bytes memory sig = _signAmendment(guardianPk, body, NEW, deadline);
        uint256 executableAt = block.timestamp + DELAY;
        vm.prank(stranger);
        factory.scheduleOperatingAgreementUpdate(body, NEW, deadline, sig);

        vm.prank(novi);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleOperatingAgreementUpdate(body, NEW, deadline, sig);

        (bytes32 h, uint256 at) = _pendingAmendment(body);
        assertEq(h, NEW);
        assertEq(at, executableAt);
        assertEq(LegalBody(body).scheduledAt(NEW), executableAt);
        assertEq(factory.amendmentNonce(body), 1);
    }

    // ------------------------------------------------------------------
    // Cancel
    // ------------------------------------------------------------------

    function test_cancel_bySignature_sentByStranger() public {
        uint256 executableAt = _scheduleBy(stranger, body, NEW);
        bytes memory sig = _signAmendmentCancel(guardianPk, body, deadline);

        // The cancel is the factory's own: it makes no call to the body.
        vm.expectCall(body, bytes(""), 0);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.OperatingAgreementUpdateCancelled(body, NEW);
        vm.prank(stranger);
        factory.cancelOperatingAgreementUpdate(body, deadline, sig);

        _assertNothingPending(body);
        assertEq(factory.amendmentNonce(body), 2, "the cancel uses a nonce");
        vm.warp(executableAt);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotPendingAmendment.selector, NEW));
        factory.executeOperatingAgreementUpdate(body, NEW);
    }

    function test_cancel_byDirectCallOfGuardian() public {
        uint256 executableAt = _scheduleBy(stranger, body, NEW);
        uint64 records = LegalBody(body).recordCount();

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.OperatingAgreementUpdateCancelled(body, NEW);
        vm.prank(guardian);
        factory.cancelOperatingAgreementUpdate(body, deadline, "");

        _assertNothingPending(body);
        assertEq(factory.amendmentNonce(body), 2, "the cancel uses a nonce");
        // The body is untouched: no veto, no record, its own schedule left as it was.
        assertFalse(LegalBody(body).vetoed(NEW));
        assertEq(LegalBody(body).recordCount(), records);
        assertEq(LegalBody(body).scheduledAt(NEW), executableAt);

        vm.warp(executableAt);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotPendingAmendment.selector, NEW));
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(_oa(body), OA);
    }

    /// A cancel uses up the nonce, so an approval the guardian signed before it and never sent is
    /// dead. A fresh one works.
    function test_cancel_voidsAnUnsentScheduleSignature() public {
        _scheduleBy(stranger, body, NEW);
        bytes memory unsent = _signAmendment(guardianPk, body, OTHER, deadline);

        vm.prank(guardian);
        factory.cancelOperatingAgreementUpdate(body, deadline, "");

        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleOperatingAgreementUpdate(body, OTHER, deadline, unsent);
        _assertNothingPending(body);

        _scheduleBy(stranger, body, OTHER);
        (bytes32 h,) = _pendingAmendment(body);
        assertEq(h, OTHER);
    }

    function test_cancel_nothingPending() public {
        vm.prank(guardian);
        vm.expectRevert(LegalBodyFactory.NoPendingAmendment.selector);
        factory.cancelOperatingAgreementUpdate(body, deadline, "");

        // An address the factory did not create has nothing pending either.
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.NoPendingAmendment.selector);
        factory.cancelOperatingAgreementUpdate(makeAddr("notABody"), deadline, "");

        // Nor does a body whose amendment was executed.
        vm.warp(_scheduleBy(stranger, body, NEW));
        factory.executeOperatingAgreementUpdate(body, NEW);
        uint256 d = block.timestamp + 1 hours;
        vm.prank(guardian);
        vm.expectRevert(LegalBodyFactory.NoPendingAmendment.selector);
        factory.cancelOperatingAgreementUpdate(body, d, "");
    }

    function test_cancel_strangerRefused() public {
        _scheduleBy(stranger, body, NEW);
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector);

        // No empty signature from anyone but the guardian, the factory's owner included.
        address[3] memory callers = [stranger, novi, idOwner];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(err);
            factory.cancelOperatingAgreementUpdate(body, deadline, "");
        }
        // No signature from another key.
        bytes[3] memory sigs = [
            _signAmendmentCancel(0xBAD, body, deadline),
            _signAmendmentCancel(ownerPk, body, deadline),
            // The guardian's approval of the amendment itself is not a cancel.
            _sign(guardianPk, factory.amendmentDigest(body, NEW, factory.amendmentNonce(body), deadline))
        ];
        for (uint256 i = 0; i < sigs.length; i++) {
            vm.prank(stranger);
            vm.expectRevert(err);
            factory.cancelOperatingAgreementUpdate(body, deadline, sigs[i]);
        }
        (bytes32 h,) = _pendingAmendment(body);
        assertEq(h, NEW);
        assertEq(factory.amendmentNonce(body), 1);
    }

    function test_cancel_deadlineWindow() public {
        _scheduleBy(stranger, body, NEW);
        uint256 past = block.timestamp - 1;
        bytes memory sig = _signAmendmentCancel(guardianPk, body, past);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadDeadline.selector);
        factory.cancelOperatingAgreementUpdate(body, past, sig);

        uint256 tooFar = block.timestamp + 24 hours + 1;
        sig = _signAmendmentCancel(guardianPk, body, tooFar);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadDeadline.selector);
        factory.cancelOperatingAgreementUpdate(body, tooFar, sig);

        // The last allowed deadline works.
        uint256 last = block.timestamp + 24 hours;
        sig = _signAmendmentCancel(guardianPk, body, last);
        vm.prank(stranger);
        factory.cancelOperatingAgreementUpdate(body, last, sig);
        _assertNothingPending(body);
    }

    /// A guardian that is an ERC-1271 wallet cancels by a signature its wallet accepts, sent by
    /// a stranger. The wallet decides: while it refuses, the same signature is refused.
    function test_cancel_bySignatureOfERC1271Guardian() public {
        uint256 walletPk = 0xD00D;
        MockERC1271Wallet wallet = new MockERC1271Wallet(vm.addr(walletPk));
        address wBody = _bodyFor(address(wallet), walletPk, block.timestamp + 2 hours);
        bytes memory approval = _signAmendment(walletPk, wBody, NEW, deadline);
        vm.prank(stranger);
        factory.scheduleOperatingAgreementUpdate(wBody, NEW, deadline, approval);
        assertEq(factory.amendmentNonce(wBody), 1);

        bytes memory sig = _signAmendmentCancel(walletPk, wBody, deadline);
        vm.prank(vm.addr(walletPk));
        wallet.setRefuseAll(true);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.cancelOperatingAgreementUpdate(wBody, deadline, sig);

        vm.prank(vm.addr(walletPk));
        wallet.setRefuseAll(false);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.OperatingAgreementUpdateCancelled(wBody, NEW);
        vm.prank(stranger);
        factory.cancelOperatingAgreementUpdate(wBody, deadline, sig);
        _assertNothingPending(wBody);
        assertEq(factory.amendmentNonce(wBody), 2);
    }

    /// An amendment that lapsed can still be cancelled, which clears it and uses the nonce.
    function test_cancel_lapsedAmendment() public {
        uint256 executableAt = _scheduleBy(stranger, body, NEW);
        vm.warp(executableAt + factory.EXECUTION_WINDOW() + 1);
        vm.expectRevert(LegalBodyFactory.AmendmentExpired.selector);
        factory.executeOperatingAgreementUpdate(body, NEW);

        uint256 d = block.timestamp + 1 hours;
        bytes memory sig = _signAmendmentCancel(guardianPk, body, d);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.OperatingAgreementUpdateCancelled(body, NEW);
        vm.prank(stranger);
        factory.cancelOperatingAgreementUpdate(body, d, sig);
        _assertNothingPending(body);
        assertEq(factory.amendmentNonce(body), 2);
    }

    /// The body runs a version whose guardian is another address with a real key. That key's
    /// signatures and its own calls are refused for both the schedule and the cancel; the
    /// recorded guardian's signatures pass.
    function test_schedule_andCancel_refuseTheGuardianTheBodyNames() public {
        uint256 wrongPk = 0xBADBAD;
        address wrongGuardian = vm.addr(wrongPk);
        _upgrade(body, _publish(address(new LegalBodyKeyedWrongGuardianMock(wrongGuardian))));
        assertEq(LegalBody(body).guardian(), wrongGuardian);
        (address recorded,,) = factory.bodyRecord(body);
        assertEq(recorded, guardian);
        uint256 d = block.timestamp + 1 hours;

        bytes memory wrongApproval = _signAmendment(wrongPk, body, NEW, d);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleOperatingAgreementUpdate(body, NEW, d, wrongApproval);
        vm.prank(wrongGuardian);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleOperatingAgreementUpdate(body, NEW, d, "");

        bytes memory approval = _signAmendment(guardianPk, body, NEW, d);
        vm.prank(stranger);
        factory.scheduleOperatingAgreementUpdate(body, NEW, d, approval);
        (bytes32 h,) = _pendingAmendment(body);
        assertEq(h, NEW);

        bytes memory wrongCancel = _signAmendmentCancel(wrongPk, body, d);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.cancelOperatingAgreementUpdate(body, d, wrongCancel);
        vm.prank(wrongGuardian);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.cancelOperatingAgreementUpdate(body, d, "");
        (h,) = _pendingAmendment(body);
        assertEq(h, NEW, "still pending");

        bytes memory cancel = _signAmendmentCancel(guardianPk, body, d);
        vm.prank(stranger);
        factory.cancelOperatingAgreementUpdate(body, d, cancel);
        _assertNothingPending(body);
        assertEq(factory.amendmentNonce(body), 2);
    }

    // ------------------------------------------------------------------
    // The guardian's veto on the body
    // ------------------------------------------------------------------

    /// The guardian's veto on the body blocks the hash: the factory's execution of it reverts,
    /// and no approval schedules it again until the guardian lifts the veto.
    function test_vetoOnTheBodyStillWorks() public {
        uint256 executableAt = _scheduleBy(stranger, body, NEW);
        vm.prank(guardian);
        LegalBody(body).cancelOperatingAgreementUpdate(NEW);
        assertTrue(LegalBody(body).vetoed(NEW));

        vm.warp(executableAt);
        vm.prank(stranger);
        vm.expectRevert(LegalBody.NotScheduled.selector);
        factory.executeOperatingAgreementUpdate(body, NEW);

        uint256 d = block.timestamp + 1 hours;
        vm.prank(guardian);
        vm.expectRevert(LegalBody.Vetoed.selector);
        factory.scheduleOperatingAgreementUpdate(body, NEW, d, "");

        vm.prank(guardian);
        LegalBody(body).liftVeto(NEW);
        vm.prank(guardian);
        factory.scheduleOperatingAgreementUpdate(body, NEW, d, "");
        uint256 at;
        (, at) = _pendingAmendment(body);
        vm.warp(at);
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(_oa(body), NEW);
    }

    // ------------------------------------------------------------------
    // Execute: the factory's recorded wait, then the 30-day window
    // ------------------------------------------------------------------

    function test_execute_windowEdges() public {
        assertEq(factory.EXECUTION_WINDOW(), 30 days);
        address second = _createWith(block.timestamp + 2 hours);
        address third = _createWith(block.timestamp + 3 hours);
        uint256 executableAt = _scheduleBy(stranger, body, NEW);
        assertEq(_scheduleBy(stranger, second, NEW), executableAt);
        assertEq(_scheduleBy(stranger, third, NEW), executableAt);

        vm.warp(executableAt - 1);
        vm.expectRevert(LegalBodyFactory.AmendmentTooEarly.selector);
        factory.executeOperatingAgreementUpdate(body, NEW);

        vm.warp(executableAt);
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(_oa(body), NEW, "executes at its first second");

        vm.warp(executableAt + 30 days);
        factory.executeOperatingAgreementUpdate(second, NEW);
        assertEq(_oa(second), NEW, "executes at the window's last second");

        vm.warp(executableAt + 30 days + 1);
        vm.expectRevert(LegalBodyFactory.AmendmentExpired.selector);
        factory.executeOperatingAgreementUpdate(third, NEW);
        assertEq(_oa(third), OA, "lapsed one second after the window");
        (bytes32 h,) = _pendingAmendment(third);
        assertEq(h, NEW, "the lapsed amendment stays recorded until replaced or cancelled");
    }

    /// A later version that shortens the body's own delay does not shorten an amendment's wait:
    /// the factory refuses before the time it recorded, even when the body would already allow
    /// the execution.
    function test_execute_waitsTheRecordedTimeWhenTheBodyWouldAllowEarlier() public {
        // `amendmentDelay` fills slot 2 on its own (test/layout/LegalBody.v1.json). One hour
        // there stands for a later version that shortened the body's delay.
        bytes32 delaySlot = bytes32(uint256(2));
        assertEq(uint256(vm.load(body, delaySlot)), DELAY, "the slot holds the body's delay");
        vm.store(body, delaySlot, bytes32(uint256(1 hours)));
        assertEq(LegalBody(body).amendmentDelay(), 1 hours);
        (, uint64 recordedDelay,) = factory.bodyRecord(body);
        assertEq(recordedDelay, DELAY, "the factory still records its delay");

        uint256 scheduled = block.timestamp;
        uint256 executableAt = _scheduleBy(stranger, body, NEW);
        assertEq(executableAt, scheduled + DELAY, "the factory waits the recorded delay");
        assertEq(LegalBody(body).scheduledAt(NEW), scheduled + 1 hours, "the body would wait one hour");

        vm.warp(scheduled + 1 hours + 1);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.AmendmentTooEarly.selector);
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(_oa(body), OA, "not executed before the recorded time");

        vm.warp(executableAt);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(_oa(body), NEW, "the body anchors the hash at the recorded time");
        _assertNothingPending(body);
    }

    /// The body's own wait is a second lock: when a later version keeps a longer delay than the
    /// factory recorded, the factory lets the execution through at its recorded time and the
    /// body still refuses it until its own wait is over.
    function test_execute_theBodysLongerWaitStillHolds() public {
        // `amendmentDelay` fills slot 2 on its own (test/layout/LegalBody.v1.json). 72 hours
        // there stands for a later version that lengthened the body's delay.
        bytes32 delaySlot = bytes32(uint256(2));
        assertEq(uint256(vm.load(body, delaySlot)), DELAY, "the slot holds the body's delay");
        vm.store(body, delaySlot, bytes32(uint256(72 hours)));
        assertEq(LegalBody(body).amendmentDelay(), 72 hours);
        (, uint64 recordedDelay,) = factory.bodyRecord(body);
        assertEq(recordedDelay, DELAY, "the factory still records its delay");

        uint256 scheduled = block.timestamp;
        uint256 executableAt = _scheduleBy(stranger, body, NEW);
        assertEq(executableAt, scheduled + DELAY, "the factory waits the recorded delay");
        assertEq(LegalBody(body).scheduledAt(NEW), scheduled + 72 hours, "the body waits its own 72 hours");

        vm.warp(executableAt);
        vm.prank(stranger);
        vm.expectRevert(LegalBody.TooEarly.selector);
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(_oa(body), OA, "not executed before the body's own wait is over");
        (bytes32 h, uint256 at) = _pendingAmendment(body);
        assertEq(h, NEW, "the amendment is still pending in the factory");
        assertEq(at, executableAt, "with the same recorded time");

        vm.warp(scheduled + 72 hours);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(_oa(body), NEW, "the body anchors the hash once its own wait is over");
        _assertNothingPending(body);
    }

    /// A lapsed amendment needs a fresh approval; the same text can be approved again.
    function test_execute_afterExpiry_guardianSignsAgain() public {
        uint256 executableAt = _scheduleBy(stranger, body, NEW);
        vm.warp(executableAt + 30 days + 1);
        vm.expectRevert(LegalBodyFactory.AmendmentExpired.selector);
        factory.executeOperatingAgreementUpdate(body, NEW);

        deadline = block.timestamp + 1 hours;
        uint256 again = _scheduleBy(stranger, body, NEW);
        assertEq(again, block.timestamp + DELAY, "the wait starts again");
        assertEq(factory.amendmentNonce(body), 2);
        assertEq(LegalBody(body).scheduledAt(NEW), again, "the body restarts its wait too");

        vm.warp(again);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(_oa(body), NEW);
        _assertNothingPending(body);
    }
}
