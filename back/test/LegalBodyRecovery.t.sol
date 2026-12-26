// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {LegalBody} from "../src/LegalBody.sol";
import {LegalBodyFactory} from "../src/LegalBodyFactory.sol";
import {ILegalBody} from "../src/interfaces/ILegalBody.sol";
import {LegalBodyUpgradeTestBase} from "./helpers/LegalBodyUpgradeBase.sol";
import {MockForwarder} from "./mocks/MockForwarder.sol";

/// @dev The optional recovery wallet. The guardian names, replaces or removes it at once. It can
///      do one thing: schedule a change of guardian to itself, which waits 30 days whatever the
///      body's delay. The guardian cancels it as it cancels its own change, and anyone completes
///      it as any other change. It is never a second approval.
contract LegalBodyRecoveryTest is LegalBodyUpgradeTestBase {
    bytes32 internal constant NEW = keccak256("oa-manifest-v2");
    /// @dev The words of every recovery in this suite.
    string internal constant RECOVERY_WORDS =
        "The recovery wallet takes this legal body over, under the Charter now in force.";
    /// @dev The words of every change of guardian in this suite.
    string internal constant STATEMENT =
        "The guardian of this legal body changes to the new wallet, which takes it under the Charter now in force.";

    /// @dev The recovery wallet: a plain key kept apart from the guardian's.
    uint256 internal recoveryPk = 0x5AFE;
    address internal recovery;
    uint256 internal newGuardianPk = 0xC0FFEE;
    address internal newGuardian;

    function setUp() public override {
        super.setUp();
        recovery = vm.addr(recoveryPk);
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

    function _pendingChange(address b) internal view returns (LegalBodyFactory.PendingGuardian memory p) {
        (p.newGuardian, p.executableAt, p.byRecovery, p.operatingAgreementHash) = factory.pendingGuardianChange(b);
    }

    function _recordedGuardian(address b) internal view returns (address g) {
        (g,,) = factory.bodyRecord(b);
    }

    function _assertNoChangePending(address b) internal view {
        LegalBodyFactory.PendingGuardian memory p = _pendingChange(b);
        assertEq(p.newGuardian, address(0), "no pending wallet");
        assertEq(p.executableAt, 0, "no pending time");
        assertFalse(p.byRecovery, "no pending recovery");
        assertEq(p.operatingAgreementHash, bytes32(0), "no pending fingerprint");
    }

    /// @dev The fixture guardian names `recovery` as the recovery wallet of `b`, by its own call.
    function _setRecovery(address b) internal {
        uint256 d = _deadline();
        vm.prank(guardian);
        factory.setRecoveryWallet(b, recovery, d, "");
        assertEq(factory.recoveryWallet(b), recovery);
    }

    /// @dev The digest of a recovery of `b` by `recovery` with `words`, over the guardian this
    ///      factory records, the body's fingerprint and its guardian nonce now.
    function _recoveryDigestOf(string memory words, address b, uint256 d) internal view returns (bytes32) {
        return factory.guardianRecoveryDigest(
            words, b, _recordedGuardian(b), recovery, LegalBody(b).operatingAgreementHash(), factory.guardianNonce(b), d
        );
    }

    function _recoveryDigest(address b, uint256 d) internal view returns (bytes32) {
        return _recoveryDigestOf(RECOVERY_WORDS, b, d);
    }

    /// @dev `recovery` signs a recovery of `b`; a stranger sends it. Returns when it can complete.
    function _scheduleRecovery(address b) internal returns (uint256 executableAt) {
        uint256 d = _deadline();
        bytes memory sig = _sign(recoveryPk, _recoveryDigest(b, d));
        vm.prank(stranger);
        factory.scheduleGuardianRecovery(b, RECOVERY_WORDS, d, sig);
        executableAt = _pendingChange(b).executableAt;
    }

    /// @dev `currentPk`'s key and `newPk`'s key each sign the change of `b` to `vm.addr(newPk)`;
    ///      a stranger sends both. Returns when the change can complete.
    function _scheduleChange(address b, uint256 currentPk, uint256 newPk) internal returns (uint256 executableAt) {
        uint256 d = _deadline();
        address next = vm.addr(newPk);
        bytes32 digest = factory.guardianChangeDigest(
            STATEMENT, b, vm.addr(currentPk), next, LegalBody(b).operatingAgreementHash(), factory.guardianNonce(b), d
        );
        bytes memory currentSig = _sign(currentPk, digest);
        bytes memory nextSig = _sign(newPk, digest);
        vm.prank(stranger);
        factory.scheduleGuardianChange(b, next, STATEMENT, d, currentSig, nextSig);
        executableAt = _pendingChange(b).executableAt;
    }

    /// @dev The fixture guardian signs an amendment of `b` to `h`; a stranger sends it. Returns when
    ///      it can execute.
    function _amend(address b, bytes32 h) internal returns (uint256 executableAt) {
        uint256 d = _deadline();
        bytes memory sig = _signAmendment(guardianPk, b, h, d);
        vm.prank(stranger);
        factory.scheduleOperatingAgreementUpdate(b, h, d, sig);
        (, executableAt) = _pendingAmendment(b);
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

    function _topic(address a) internal pure returns (bytes32) {
        return bytes32(uint256(uint160(a)));
    }

    /// @dev The fixture guardian names `wallet` as the recovery wallet of `b` (address(0) removes
    ///      it): by a signature over the guardian nonce now, which a stranger sends, or by its own
    ///      call.
    function _setWalletAs(address b, address wallet, bool bySignature) internal {
        uint256 d = _deadline();
        address sender = guardian;
        bytes memory sig;
        if (bySignature) {
            sender = stranger;
            sig = _sign(guardianPk, factory.recoveryWalletDigest(b, wallet, factory.guardianNonce(b), d));
        }
        vm.prank(sender);
        factory.setRecoveryWallet(b, wallet, d, sig);
    }

    /// @dev `logs` are `RecoveryWalletSet(b, previous, wallet)` from the factory, and nothing else.
    function _assertOnlyWalletSet(Vm.Log[] memory logs, address b, address previous, address wallet) internal view {
        assertEq(logs.length, 1, "one log and nothing else");
        assertEq(logs[0].emitter, address(factory));
        assertEq(logs[0].topics.length, 4);
        assertEq(logs[0].topics[0], LegalBodyFactory.RecoveryWalletSet.selector);
        assertEq(logs[0].topics[1], _topic(b));
        assertEq(logs[0].topics[2], _topic(previous), "previousWallet");
        assertEq(logs[0].topics[3], _topic(wallet), "wallet");
        assertEq(logs[0].data.length, 0);
    }

    /// @dev `logs` are `RecoveryWalletSet(b, previous, wallet)` then
    ///      `GuardianChangeCancelled(b, started)`, both from the factory, and nothing else.
    function _assertSetThenCancelled(Vm.Log[] memory logs, address b, address previous, address wallet, address started)
        internal
        view
    {
        assertEq(logs.length, 2, "the wallet's change and the cancel, and nothing else");
        assertEq(logs[0].emitter, address(factory));
        assertEq(logs[0].topics.length, 4);
        assertEq(logs[0].topics[0], LegalBodyFactory.RecoveryWalletSet.selector, "first the wallet's change");
        assertEq(logs[0].topics[1], _topic(b));
        assertEq(logs[0].topics[2], _topic(previous), "previousWallet");
        assertEq(logs[0].topics[3], _topic(wallet), "wallet");
        assertEq(logs[0].data.length, 0);
        assertEq(logs[1].emitter, address(factory));
        assertEq(logs[1].topics.length, 3);
        assertEq(logs[1].topics[0], LegalBodyFactory.GuardianChangeCancelled.selector, "then the cancel");
        assertEq(logs[1].topics[1], _topic(b));
        assertEq(logs[1].topics[2], _topic(started), "the wallet that started the recovery");
        assertEq(logs[1].data.length, 0);
    }

    // ------------------------------------------------------------------
    // The typed messages
    // ------------------------------------------------------------------

    function test_recoveryDigests_matchIndependentEncoding() public view {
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

        bytes32 walletType =
            keccak256("RecoveryWallet(address legalBody,address recoveryWallet,uint256 nonce,uint256 deadline)");
        bytes32 wallet = keccak256(
            abi.encodePacked("\x19\x01", domainSeparator, keccak256(abi.encode(walletType, body, recovery, uint256(5), d)))
        );
        assertEq(factory.RECOVERY_WALLET_TYPEHASH(), walletType);
        assertEq(factory.recoveryWalletDigest(body, recovery, 5, d), wallet);

        bytes32 recoveryType = keccak256(
            "GuardianRecovery(string statement,address legalBody,address currentGuardian,address recoveryWallet,bytes32 operatingAgreementHash,uint256 nonce,uint256 deadline)"
        );
        bytes32 recoveryStruct = keccak256(
            abi.encode(recoveryType, keccak256(bytes(RECOVERY_WORDS)), body, guardian, recovery, OA, uint256(5), d)
        );
        bytes32 recoveryDigest = keccak256(abi.encodePacked("\x19\x01", domainSeparator, recoveryStruct));
        assertEq(factory.GUARDIAN_RECOVERY_TYPEHASH(), recoveryType);
        assertEq(factory.guardianRecoveryDigest(RECOVERY_WORDS, body, guardian, recovery, OA, 5, d), recoveryDigest);

        // The words, the fingerprint, the current guardian and the wallet are each part of what is
        // signed.
        assertTrue(recoveryDigest != factory.guardianRecoveryDigest("Other words.", body, guardian, recovery, OA, 5, d));
        assertTrue(recoveryDigest != factory.guardianRecoveryDigest(RECOVERY_WORDS, body, guardian, recovery, NEW, 5, d));
        assertTrue(
            recoveryDigest != factory.guardianRecoveryDigest(RECOVERY_WORDS, body, newGuardian, recovery, OA, 5, d)
        );
        assertTrue(
            recoveryDigest != factory.guardianRecoveryDigest(RECOVERY_WORDS, body, guardian, newGuardian, OA, 5, d)
        );
        // Each message has its own type: a recovery is not a change of guardian over the same
        // fields, and naming a wallet is not cancelling a change to it.
        assertTrue(recoveryDigest != factory.guardianChangeDigest(RECOVERY_WORDS, body, guardian, recovery, OA, 5, d));
        assertTrue(wallet != factory.guardianChangeCancelDigest(body, recovery, 5, d));
        assertEq(factory.GUARDIAN_RECOVERY_DELAY(), 30 days);
    }

    function test_noRecoveryWalletByDefault() public {
        address body = _create();
        assertEq(factory.recoveryWallet(body), address(0));
        uint256 d = _deadline();

        // No one can start a recovery: not by a plain call, the guardian's included, and not with
        // a signature.
        address[3] memory callers = [stranger, guardian, recovery];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(LegalBodyFactory.NoRecoveryWallet.selector);
            factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, "");
        }
        bytes memory sig = _sign(recoveryPk, _recoveryDigest(body, d));
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.NoRecoveryWallet.selector);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, sig);
        _assertNoChangePending(body);
        assertEq(factory.guardianNonce(body), 0);

        // An address this factory did not create is refused as such first.
        address notABody = makeAddr("notABody");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotLegalBody.selector, notABody));
        factory.scheduleGuardianRecovery(notABody, RECOVERY_WORDS, d, "");
    }

    // ------------------------------------------------------------------
    // Naming, replacing and removing the wallet
    // ------------------------------------------------------------------

    function test_set_bySignature_sentByStranger() public {
        address body = _create();
        uint256 d = _deadline();
        bytes memory sig = _sign(guardianPk, factory.recoveryWalletDigest(body, recovery, 0, d));

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.RecoveryWalletSet(body, address(0), recovery);
        vm.prank(stranger);
        factory.setRecoveryWallet(body, recovery, d, sig);

        assertEq(factory.recoveryWallet(body), recovery);
        assertEq(factory.guardianNonce(body), 1, "naming a wallet uses a nonce");
        // It starts nothing: no change of guardian is pending, and the guardian stays the same in
        // the record and on the body.
        _assertNoChangePending(body);
        assertEq(_recordedGuardian(body), guardian);
        assertEq(LegalBody(body).guardian(), guardian);
    }

    function test_set_byDirectCallOfGuardian() public {
        address body = _create();
        uint256 d = _deadline();

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.RecoveryWalletSet(body, address(0), recovery);
        vm.prank(guardian);
        factory.setRecoveryWallet(body, recovery, d, "");

        assertEq(factory.recoveryWallet(body), recovery);
        assertEq(factory.guardianNonce(body), 1, "naming a wallet uses a nonce");
        _assertNoChangePending(body);
    }

    /// A guardian that is a contract with no signing feature names and removes a recovery wallet
    /// by plain calls. The wallet it names is such a contract too: it starts a recovery by a plain
    /// call, and the guardian cancels it the same way.
    function test_set_byDirectCallOfContractGuardian() public {
        MockForwarder current = new MockForwarder();
        address body = _createForCallOnlyGuardian(address(current), _now() + 2 hours);
        MockForwarder drawer = new MockForwarder();
        uint256 d = _deadline();
        bytes memory forged = _sign(0xBAD, factory.recoveryWalletDigest(body, address(drawer), 0, d));

        // Nobody else approves for the guardian, with or without bytes that look like a signature.
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.setRecoveryWallet(body, address(drawer), d, forged);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.setRecoveryWallet(body, address(drawer), d, "");
        assertEq(factory.recoveryWallet(body), address(0));

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.RecoveryWalletSet(body, address(0), address(drawer));
        current.forward(
            address(factory), abi.encodeCall(LegalBodyFactory.setRecoveryWallet, (body, address(drawer), d, bytes("")))
        );
        assertEq(factory.recoveryWallet(body), address(drawer));
        assertEq(factory.guardianNonce(body), 1);

        // The wallet it named starts a recovery by a plain call, and the guardian cancels it the
        // same way.
        drawer.forward(
            address(factory),
            abi.encodeCall(LegalBodyFactory.scheduleGuardianRecovery, (body, RECOVERY_WORDS, d, bytes("")))
        );
        LegalBodyFactory.PendingGuardian memory p = _pendingChange(body);
        assertEq(p.newGuardian, address(drawer));
        assertTrue(p.byRecovery);
        assertEq(factory.guardianNonce(body), 2);
        current.forward(address(factory), abi.encodeCall(LegalBodyFactory.cancelGuardianChange, (body, d, bytes(""))));
        _assertNoChangePending(body);
        assertEq(factory.guardianNonce(body), 3);

        // It removes the wallet by a plain call too.
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.RecoveryWalletSet(body, address(drawer), address(0));
        current.forward(
            address(factory), abi.encodeCall(LegalBodyFactory.setRecoveryWallet, (body, address(0), d, bytes("")))
        );
        assertEq(factory.recoveryWallet(body), address(0));
        assertEq(factory.guardianNonce(body), 4);
    }

    /// The guardian names a wallet, replaces it and removes it, each at once, and each event names
    /// the wallet it replaces.
    function test_set_replaceAndRemoveAtOnce() public {
        address body = _create();
        address second = makeAddr("secondRecoveryWallet");
        uint256 d = _deadline();

        vm.recordLogs();
        vm.prank(guardian);
        factory.setRecoveryWallet(body, recovery, d, "");
        assertEq(factory.recoveryWallet(body), recovery);
        vm.prank(guardian);
        factory.setRecoveryWallet(body, second, d, "");
        assertEq(factory.recoveryWallet(body), second);
        vm.prank(guardian);
        factory.setRecoveryWallet(body, address(0), d, "");
        assertEq(factory.recoveryWallet(body), address(0));
        Vm.Log[] memory logs = vm.getRecordedLogs();

        address[3] memory previous = [address(0), recovery, second];
        address[3] memory next = [recovery, second, address(0)];
        assertEq(logs.length, 3);
        for (uint256 i = 0; i < logs.length; i++) {
            assertEq(logs[i].emitter, address(factory));
            assertEq(logs[i].topics.length, 4);
            assertEq(logs[i].topics[0], LegalBodyFactory.RecoveryWalletSet.selector);
            assertEq(logs[i].topics[1], _topic(body));
            assertEq(logs[i].topics[2], _topic(previous[i]), "previousWallet");
            assertEq(logs[i].topics[3], _topic(next[i]), "wallet");
        }
        assertEq(factory.guardianNonce(body), 3);
        _assertNoChangePending(body);
    }

    /// Each refused wallet is named with the guardian's real approval, by its call and by its
    /// signature, so only the refusal stands in the way.
    function test_set_refusals() public {
        address body = _create();
        uint256 d = _deadline();
        address[4] memory candidates = [guardian, address(factory), novi, body];
        for (uint256 i = 0; i < candidates.length; i++) {
            vm.prank(guardian);
            vm.expectRevert(LegalBodyFactory.BadGuardian.selector);
            factory.setRecoveryWallet(body, candidates[i], d, "");
            bytes memory sig = _sign(guardianPk, factory.recoveryWalletDigest(body, candidates[i], 0, d));
            vm.prank(stranger);
            vm.expectRevert(LegalBodyFactory.BadGuardian.selector);
            factory.setRecoveryWallet(body, candidates[i], d, sig);
        }
        assertEq(factory.recoveryWallet(body), address(0));
        assertEq(factory.guardianNonce(body), 0);

        // An address this factory did not create.
        address notABody = makeAddr("notABody");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotLegalBody.selector, notABody));
        factory.setRecoveryWallet(notABody, recovery, d, "");
    }

    /// Only the guardian names the wallet. A stranger, the factory's owner, the identity owner and
    /// the wallet itself are refused, by a plain call and by their own signature.
    function test_set_strangerRefused() public {
        address body = _create();
        uint256 d = _deadline();
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector);

        address[4] memory callers = [stranger, novi, idOwner, recovery];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(err);
            factory.setRecoveryWallet(body, recovery, d, "");
        }
        bytes32 digest = factory.recoveryWalletDigest(body, recovery, 0, d);
        bytes[5] memory sigs = [
            _sign(0xBAD, digest),
            _sign(ownerPk, digest),
            _sign(recoveryPk, digest),
            // The guardian's approval of a change of guardian to the wallet does not name it.
            _sign(guardianPk, factory.guardianChangeDigest(STATEMENT, body, guardian, recovery, OA, 0, d)),
            // Nor does the guardian's naming of another wallet.
            _sign(guardianPk, factory.recoveryWalletDigest(body, makeAddr("other"), 0, d))
        ];
        for (uint256 i = 0; i < sigs.length; i++) {
            vm.prank(stranger);
            vm.expectRevert(err);
            factory.setRecoveryWallet(body, recovery, d, sigs[i]);
        }
        assertEq(factory.recoveryWallet(body), address(0));
        assertEq(factory.guardianNonce(body), 0);
    }

    /// A signature names the wallet once. Sent again it is refused, also after the guardian removed
    /// the wallet. Naming a wallet shares its nonce with the change of guardian, so a change
    /// scheduled after the guardian signed voids that signature too.
    function test_set_replayRefused() public {
        address body = _create();
        uint256 d = _deadline();
        bytes memory sig = _sign(guardianPk, factory.recoveryWalletDigest(body, recovery, 0, d));
        vm.prank(stranger);
        factory.setRecoveryWallet(body, recovery, d, sig);

        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.setRecoveryWallet(body, recovery, d, sig);

        vm.prank(guardian);
        factory.setRecoveryWallet(body, address(0), d, "");
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.setRecoveryWallet(body, recovery, d, sig);
        assertEq(factory.recoveryWallet(body), address(0));
        assertEq(factory.guardianNonce(body), 2);

        // Signed over nonce 2, then a change of guardian uses nonce 2: the signature is void.
        bytes memory unsent = _sign(guardianPk, factory.recoveryWalletDigest(body, recovery, 2, d));
        _scheduleChange(body, guardianPk, newGuardianPk);
        assertEq(factory.guardianNonce(body), 3);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.setRecoveryWallet(body, recovery, d, unsent);
        assertEq(factory.recoveryWallet(body), address(0));
    }

    /// Naming and then replacing the wallet leave a change the guardian scheduled exactly as it
    /// was, and that change still completes.
    function test_set_leavesAGuardiansChangeUntouched() public {
        address body = _create();
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        LegalBodyFactory.PendingGuardian memory before = _pendingChange(body);
        address second = makeAddr("secondRecoveryWallet");

        uint256 d = _deadline();
        vm.prank(guardian);
        factory.setRecoveryWallet(body, recovery, d, "");
        vm.prank(guardian);
        factory.setRecoveryWallet(body, second, d, "");
        assertEq(factory.recoveryWallet(body), second);

        LegalBodyFactory.PendingGuardian memory afterwards = _pendingChange(body);
        assertEq(afterwards.newGuardian, before.newGuardian);
        assertEq(afterwards.newGuardian, newGuardian);
        assertEq(afterwards.executableAt, before.executableAt);
        assertEq(afterwards.executableAt, at);
        assertFalse(afterwards.byRecovery);
        assertEq(afterwards.operatingAgreementHash, before.operatingAgreementHash);

        vm.warp(at);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.RecoveryWalletSet(body, second, address(0));
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChanged(body, guardian, newGuardian, false);
        vm.prank(stranger);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), newGuardian);
        assertEq(LegalBody(body).guardian(), newGuardian);
    }

    /// With nothing pending, naming a wallet, replacing it, naming the same wallet again and
    /// removing it each log one event, the wallet's change, and nothing else: by a signature a
    /// stranger sends, then by the guardian's own call.
    function test_set_emitsNoCancelWhenNothingIsPending() public {
        address body = _create();
        address second = makeAddr("secondRecoveryWallet");
        address[4] memory previous = [address(0), recovery, second, second];
        address[4] memory next = [recovery, second, second, address(0)];

        for (uint256 i = 0; i < 8; i++) {
            uint256 nonce = factory.guardianNonce(body);
            vm.recordLogs();
            _setWalletAs(body, next[i % 4], i < 4);
            _assertOnlyWalletSet(vm.getRecordedLogs(), body, previous[i % 4], next[i % 4]);
            assertEq(factory.recoveryWallet(body), next[i % 4]);
            assertEq(factory.guardianNonce(body), nonce + 1, "one nonce");
            _assertNoChangePending(body);
        }
    }

    /// A change the guardian scheduled is not a recovery: naming a wallet over it logs one event,
    /// the wallet's change, and the pending change stays exactly as it was.
    function test_set_emitsNoCancelOverAGuardiansChange() public {
        address body = _create();
        _scheduleChange(body, guardianPk, newGuardianPk);
        LegalBodyFactory.PendingGuardian memory before = _pendingChange(body);
        assertEq(before.newGuardian, newGuardian);
        assertFalse(before.byRecovery);
        uint256 nonce = factory.guardianNonce(body);

        uint256 d = _deadline();
        vm.recordLogs();
        vm.prank(guardian);
        factory.setRecoveryWallet(body, recovery, d, "");
        _assertOnlyWalletSet(vm.getRecordedLogs(), body, address(0), recovery);
        assertEq(factory.recoveryWallet(body), recovery);
        assertEq(factory.guardianNonce(body), nonce + 1, "one nonce");

        LegalBodyFactory.PendingGuardian memory afterwards = _pendingChange(body);
        assertEq(afterwards.newGuardian, before.newGuardian);
        assertEq(afterwards.executableAt, before.executableAt);
        assertEq(afterwards.byRecovery, before.byRecovery);
        assertEq(afterwards.operatingAgreementHash, before.operatingAgreementHash);
    }

    /// A recovery whose window has passed can no longer complete, but it is still the change
    /// recorded as pending. Removing the wallet, here by the guardian's own call, clears it too,
    /// with its cancel.
    function test_set_cancelsALapsedRecoveryToo() public {
        address body = _create();
        _setRecovery(body);
        uint256 at = _scheduleRecovery(body);
        vm.warp(at + factory.EXECUTION_WINDOW() + 1);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.GuardianChangeExpired.selector);
        factory.executeGuardianChange(body);
        LegalBodyFactory.PendingGuardian memory p = _pendingChange(body);
        assertEq(p.newGuardian, recovery, "the lapsed recovery is still recorded");
        assertTrue(p.byRecovery);
        uint256 nonce = factory.guardianNonce(body);

        uint256 d = _deadline();
        vm.recordLogs();
        vm.prank(guardian);
        factory.setRecoveryWallet(body, address(0), d, "");
        _assertSetThenCancelled(vm.getRecordedLogs(), body, recovery, address(0), recovery);
        _assertNoChangePending(body);
        assertEq(factory.recoveryWallet(body), address(0));
        assertEq(factory.guardianNonce(body), nonce + 1, "one nonce");
    }

    /// The recovery wallet cannot outrun its removal. Nothing is pending; the guardian signs the
    /// removal over the nonce now, and the wallet starts a recovery first, which uses that nonce
    /// up. The signed removal is refused. The guardian signs again over the next nonce, and that
    /// one call removes the wallet and cancels its recovery. The guardian's own call carries no
    /// nonce, so it needs no second try.
    function test_set_removalStillWorksAfterTheWalletFrontRunsIt() public {
        address signed = _create();
        address direct = _createWith(_now() + 2 hours);
        _setRecovery(signed);
        _setRecovery(direct);
        _assertNoChangePending(signed);
        _assertNoChangePending(direct);

        // By a signature a stranger sends.
        uint256 n = factory.guardianNonce(signed);
        uint256 d = _deadline();
        bytes memory removal = _sign(guardianPk, factory.recoveryWalletDigest(signed, address(0), n, d));
        uint256 at = _scheduleRecovery(signed);
        assertEq(factory.guardianNonce(signed), n + 1, "the recovery used up n");
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.setRecoveryWallet(signed, address(0), d, removal);
        assertEq(factory.recoveryWallet(signed), recovery);
        assertTrue(_pendingChange(signed).byRecovery);
        assertEq(factory.guardianNonce(signed), n + 1);

        bytes memory again = _sign(guardianPk, factory.recoveryWalletDigest(signed, address(0), n + 1, d));
        vm.recordLogs();
        vm.prank(stranger);
        factory.setRecoveryWallet(signed, address(0), d, again);
        _assertSetThenCancelled(vm.getRecordedLogs(), signed, recovery, address(0), recovery);
        assertEq(factory.recoveryWallet(signed), address(0));
        _assertNoChangePending(signed);
        assertEq(factory.guardianNonce(signed), n + 2);

        // By the guardian's own call, at the first try.
        uint256 m = factory.guardianNonce(direct);
        assertEq(_scheduleRecovery(direct), at);
        assertEq(factory.guardianNonce(direct), m + 1);
        vm.recordLogs();
        vm.prank(guardian);
        factory.setRecoveryWallet(direct, address(0), d, "");
        _assertSetThenCancelled(vm.getRecordedLogs(), direct, recovery, address(0), recovery);
        assertEq(factory.recoveryWallet(direct), address(0));
        _assertNoChangePending(direct);
        assertEq(factory.guardianNonce(direct), m + 2);

        // Neither recovery can complete, and the guardian stays.
        vm.warp(at);
        address[2] memory bodies = [signed, direct];
        for (uint256 i = 0; i < bodies.length; i++) {
            vm.prank(stranger);
            vm.expectRevert(LegalBodyFactory.NoPendingGuardianChange.selector);
            factory.executeGuardianChange(bodies[i]);
            assertEq(_recordedGuardian(bodies[i]), guardian);
            assertEq(LegalBody(bodies[i]).guardian(), guardian);
        }
    }

    // ------------------------------------------------------------------
    // The recovery
    // ------------------------------------------------------------------

    /// The story the wallet exists for. The guardian names a wallet and later loses its key, which
    /// is never used again. The wallet starts a recovery by its own call; 30 days later a stranger
    /// completes it; the wallet is the guardian, the recovery wallet is cleared, and the new
    /// guardian amends.
    function test_recovery_lostKeyStory() public {
        address body = _create();
        _setRecovery(body);
        // The guardian's key is lost from here on.
        vm.warp(_now() + 200 days);

        uint256 d = _deadline();
        uint256 at = _now() + 30 days;
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianRecoveryScheduled(body, guardian, recovery, at, OA, RECOVERY_WORDS, "");
        vm.prank(recovery);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, "");

        LegalBodyFactory.PendingGuardian memory p = _pendingChange(body);
        assertEq(p.newGuardian, recovery);
        assertEq(p.executableAt, at);
        assertTrue(p.byRecovery);
        assertEq(p.operatingAgreementHash, OA);
        assertEq(factory.guardianNonce(body), 2);

        vm.warp(at - 1);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.GuardianChangeTooEarly.selector);
        factory.executeGuardianChange(body);

        vm.warp(at);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.RecoveryWalletSet(body, recovery, address(0));
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChanged(body, guardian, recovery, true);
        vm.prank(stranger);
        factory.executeGuardianChange(body);

        assertEq(_recordedGuardian(body), recovery);
        assertEq(LegalBody(body).guardian(), recovery);
        assertEq(factory.recoveryWallet(body), address(0));
        _assertNoChangePending(body);

        // The new guardian amends by its own call, and the amendment executes after the delay.
        uint256 d2 = _deadline();
        vm.prank(recovery);
        factory.scheduleOperatingAgreementUpdate(body, NEW, d2, "");
        (bytes32 h, uint256 hAt) = _pendingAmendment(body);
        assertEq(h, NEW);
        vm.warp(hAt);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(LegalBody(body).operatingAgreementHash(), NEW);
    }

    function test_recovery_bySignature_sentByStranger() public {
        address body = _create();
        _setRecovery(body);
        uint256 d = _deadline();
        bytes memory sig = _sign(recoveryPk, _recoveryDigest(body, d));
        uint256 at = _now() + 30 days;

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianRecoveryScheduled(body, guardian, recovery, at, OA, RECOVERY_WORDS, sig);
        vm.prank(stranger);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, sig);

        LegalBodyFactory.PendingGuardian memory p = _pendingChange(body);
        assertEq(p.newGuardian, recovery);
        assertEq(p.executableAt, at);
        assertTrue(p.byRecovery);
        assertEq(p.operatingAgreementHash, OA);
        assertEq(factory.guardianNonce(body), 2);
        // Nothing changes during the wait.
        assertEq(_recordedGuardian(body), guardian);
        assertEq(LegalBody(body).guardian(), guardian);
        assertEq(factory.recoveryWallet(body), recovery);

        vm.warp(at);
        vm.recordLogs();
        vm.prank(stranger);
        factory.executeGuardianChange(body);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        // The factory's record and the body agree, and the factory's event says the change came by
        // recovery.
        assertEq(_recordedGuardian(body), recovery);
        assertEq(LegalBody(body).guardian(), recovery);
        assertEq(factory.recoveryWallet(body), address(0));
        Vm.Log memory last = logs[logs.length - 1];
        assertEq(last.emitter, address(factory));
        assertEq(last.topics[0], LegalBodyFactory.GuardianChanged.selector);
        assertEq(last.topics[2], _topic(guardian));
        assertEq(last.topics[3], _topic(recovery));
        assertTrue(abi.decode(last.data, (bool)), "byRecovery");
    }

    /// The wait is 30 days, for a body whose delay is 48 hours, whose own change of guardian
    /// would wait 14 days, and for one whose delay is 30 days.
    function test_recovery_waitIsThirtyDaysWhateverTheDelay() public {
        address shortBody = _create();
        address longBody = _bodyFor(guardian, guardianPk, 30 days, _now() + 2 hours);
        (, uint64 shortDelay,) = factory.bodyRecord(shortBody);
        (, uint64 longDelay,) = factory.bodyRecord(longBody);
        assertEq(shortDelay, 48 hours);
        assertEq(longDelay, 30 days);
        _setRecovery(shortBody);
        _setRecovery(longBody);

        uint256 start = _now();
        assertEq(_scheduleRecovery(shortBody), start + 30 days);
        assertEq(_scheduleRecovery(longBody), start + 30 days);

        vm.warp(start + 14 days);
        vm.expectRevert(LegalBodyFactory.GuardianChangeTooEarly.selector);
        factory.executeGuardianChange(shortBody);
        vm.warp(start + 30 days - 1);
        vm.expectRevert(LegalBodyFactory.GuardianChangeTooEarly.selector);
        factory.executeGuardianChange(shortBody);
        vm.expectRevert(LegalBodyFactory.GuardianChangeTooEarly.selector);
        factory.executeGuardianChange(longBody);

        vm.warp(start + 30 days);
        factory.executeGuardianChange(shortBody);
        factory.executeGuardianChange(longBody);
        assertEq(_recordedGuardian(shortBody), recovery);
        assertEq(_recordedGuardian(longBody), recovery);
        assertEq(LegalBody(shortBody).guardian(), recovery);
        assertEq(LegalBody(longBody).guardian(), recovery);
    }

    /// The guardian cancels a recovery as it cancels its own change: by a signature a stranger
    /// sends, and by its own call, here once the recovery is ripe. Then it removes the wallet,
    /// which can no longer start one.
    function test_recovery_guardianCancels() public {
        address body = _create();
        _setRecovery(body);
        uint256 at = _scheduleRecovery(body);
        uint256 d = _deadline();

        // The recovery wallet cannot cancel, by its call or by its signature.
        vm.prank(recovery);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.cancelGuardianChange(body, d, "");
        bytes32 cancelDigest = factory.guardianChangeCancelDigest(body, recovery, factory.guardianNonce(body), d);
        bytes memory walletCancel = _sign(recoveryPk, cancelDigest);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.cancelGuardianChange(body, d, walletCancel);

        // By the guardian's signature, sent by a stranger.
        bytes memory sig = _sign(guardianPk, cancelDigest);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChangeCancelled(body, recovery);
        vm.prank(stranger);
        factory.cancelGuardianChange(body, d, sig);
        _assertNoChangePending(body);
        assertEq(factory.guardianNonce(body), 3, "the cancel uses a nonce");
        assertEq(factory.recoveryWallet(body), recovery, "a cancel leaves the wallet named");
        vm.warp(at);
        vm.expectRevert(LegalBodyFactory.NoPendingGuardianChange.selector);
        factory.executeGuardianChange(body);

        // The wallet starts again; the guardian cancels by its own call once that one is ripe.
        vm.warp(_scheduleRecovery(body));
        uint256 d2 = _deadline();
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChangeCancelled(body, recovery);
        vm.prank(guardian);
        factory.cancelGuardianChange(body, d2, "");
        _assertNoChangePending(body);
        vm.expectRevert(LegalBodyFactory.NoPendingGuardianChange.selector);
        factory.executeGuardianChange(body);

        // The guardian removes the wallet, which can no longer start a recovery.
        vm.prank(guardian);
        factory.setRecoveryWallet(body, address(0), d2, "");
        vm.prank(recovery);
        vm.expectRevert(LegalBodyFactory.NoRecoveryWallet.selector);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d2, "");
        bytes memory walletSig = _sign(recoveryPk, _recoveryDigest(body, d2));
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.NoRecoveryWallet.selector);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d2, walletSig);
        assertEq(_recordedGuardian(body), guardian);
        assertEq(LegalBody(body).guardian(), guardian);
    }

    /// The guardian's own change comes first. While it is pending, ripe or not and up to the last
    /// second of its window, no recovery can start. One second after it lapsed, a recovery
    /// replaces it.
    function test_recovery_refusedWhileAChangeIsPending() public {
        address body = _create();
        _setRecovery(body);
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        uint256 nonce = factory.guardianNonce(body);

        uint256[3] memory times = [_now(), at, at + 30 days];
        for (uint256 i = 0; i < times.length; i++) {
            vm.warp(times[i]);
            uint256 d = _deadline();
            vm.prank(recovery);
            vm.expectRevert(LegalBodyFactory.GuardianChangePending.selector);
            factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, "");
            bytes memory sig = _sign(recoveryPk, _recoveryDigest(body, d));
            vm.prank(stranger);
            vm.expectRevert(LegalBodyFactory.GuardianChangePending.selector);
            factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, sig);
        }
        LegalBodyFactory.PendingGuardian memory p = _pendingChange(body);
        assertEq(p.newGuardian, newGuardian, "the guardian's change stays pending");
        assertFalse(p.byRecovery);
        assertEq(factory.guardianNonce(body), nonce);

        vm.warp(at + 30 days + 1);
        vm.expectRevert(LegalBodyFactory.GuardianChangeExpired.selector);
        factory.executeGuardianChange(body);
        uint256 recoveryAt = _scheduleRecovery(body);
        assertEq(recoveryAt, _now() + 30 days);
        p = _pendingChange(body);
        assertEq(p.newGuardian, recovery);
        assertTrue(p.byRecovery);
        assertEq(factory.guardianNonce(body), nonce + 1);
    }

    /// One recovery at a time: while one is pending, ripe or not and up to the last second of its
    /// window, a second is refused. One second after the first lapsed, a new one starts with a
    /// new wait of 30 days.
    function test_recovery_refusedWhileARecoveryIsPending() public {
        address body = _create();
        _setRecovery(body);
        uint256 at = _scheduleRecovery(body);
        uint256 nonce = factory.guardianNonce(body);

        uint256[3] memory times = [_now(), at, at + 30 days];
        for (uint256 i = 0; i < times.length; i++) {
            vm.warp(times[i]);
            uint256 d = _deadline();
            vm.prank(recovery);
            vm.expectRevert(LegalBodyFactory.GuardianChangePending.selector);
            factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, "");
            bytes memory sig = _sign(recoveryPk, _recoveryDigest(body, d));
            vm.prank(stranger);
            vm.expectRevert(LegalBodyFactory.GuardianChangePending.selector);
            factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, sig);
        }
        assertEq(_pendingChange(body).executableAt, at, "the first recovery is untouched");
        assertEq(factory.guardianNonce(body), nonce);

        vm.warp(at + 30 days + 1);
        vm.expectRevert(LegalBodyFactory.GuardianChangeExpired.selector);
        factory.executeGuardianChange(body);
        uint256 again = _scheduleRecovery(body);
        assertEq(again, _now() + 30 days, "the wait starts again");
        assertTrue(_pendingChange(body).byRecovery);
        assertEq(factory.guardianNonce(body), nonce + 1);

        vm.warp(again);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), recovery);
        assertEq(LegalBody(body).guardian(), recovery);
    }

    /// A recovery whose text changed under it can no longer complete, and it does not hold back
    /// the next one. The guardian names the wallet and approves an amendment; the wallet starts a
    /// recovery over the old fingerprint; the amendment executes during the wait. At the
    /// recovery's time it is refused, and in the same second the wallet starts a new one over the
    /// fingerprint now in force, with a fresh wait of 30 days, which completes.
    function test_recovery_restartsAtOnceAfterTheAgreementChanged() public {
        address body = _create();
        _setRecovery(body);
        uint256 amendAt = _amend(body, NEW);
        uint256 at = _scheduleRecovery(body);
        LegalBodyFactory.PendingGuardian memory p = _pendingChange(body);
        assertEq(p.operatingAgreementHash, OA, "the first recovery is over the old fingerprint");
        assertTrue(amendAt < at, "the amendment executes during the wait");

        vm.warp(amendAt);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(LegalBody(body).operatingAgreementHash(), NEW);

        vm.warp(at);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.AgreementChanged.selector);
        factory.executeGuardianChange(body);
        p = _pendingChange(body);
        assertEq(p.newGuardian, recovery, "the refused recovery stays recorded");
        assertEq(p.operatingAgreementHash, OA);
        uint256 nonce = factory.guardianNonce(body);

        // In the same second. A signature over the old fingerprint is refused; one over the
        // fingerprint now in force starts the new recovery.
        uint256 d = _deadline();
        bytes memory stale = _sign(
            recoveryPk, factory.guardianRecoveryDigest(RECOVERY_WORDS, body, guardian, recovery, OA, nonce, d)
        );
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, stale);

        uint256 again = at + 30 days;
        bytes memory sig = _sign(recoveryPk, _recoveryDigest(body, d));
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianRecoveryScheduled(body, guardian, recovery, again, NEW, RECOVERY_WORDS, sig);
        vm.prank(stranger);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, sig);
        p = _pendingChange(body);
        assertEq(p.newGuardian, recovery);
        assertEq(p.executableAt, again, "a fresh wait of 30 days");
        assertTrue(p.byRecovery);
        assertEq(p.operatingAgreementHash, NEW, "recorded over the new fingerprint");
        assertEq(factory.guardianNonce(body), nonce + 1);

        vm.warp(again - 1);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.GuardianChangeTooEarly.selector);
        factory.executeGuardianChange(body);

        vm.warp(again);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChanged(body, guardian, recovery, true);
        vm.prank(stranger);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), recovery);
        assertEq(LegalBody(body).guardian(), recovery);
        assertEq(factory.recoveryWallet(body), address(0));
        _assertNoChangePending(body);
    }

    /// The same with a change the guardian scheduled to another wallet. While the fingerprint it
    /// was scheduled over is in force, no recovery can start. Once an amendment has moved it, the
    /// change can no longer complete: at its time it is refused, and in the same second a
    /// recovery replaces it, with its own wait of 30 days, and completes.
    function test_recovery_replacesAGuardiansChangeThatCanNoLongerComplete() public {
        address body = _create();
        _setRecovery(body);
        uint256 amendAt = _amend(body, NEW);
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        LegalBodyFactory.PendingGuardian memory p = _pendingChange(body);
        assertEq(p.newGuardian, newGuardian);
        assertFalse(p.byRecovery);
        assertEq(p.operatingAgreementHash, OA);
        assertTrue(amendAt < at, "the amendment executes during the wait");

        uint256 d = _deadline();
        vm.prank(recovery);
        vm.expectRevert(LegalBodyFactory.GuardianChangePending.selector);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, "");

        vm.warp(amendAt);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(LegalBody(body).operatingAgreementHash(), NEW);

        vm.warp(at);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.AgreementChanged.selector);
        factory.executeGuardianChange(body);
        p = _pendingChange(body);
        assertEq(p.newGuardian, newGuardian, "the refused change stays recorded");
        assertFalse(p.byRecovery);
        uint256 nonce = factory.guardianNonce(body);

        // In the same second.
        uint256 recoveryAt = at + 30 days;
        uint256 d2 = _deadline();
        bytes memory sig = _sign(recoveryPk, _recoveryDigest(body, d2));
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianRecoveryScheduled(body, guardian, recovery, recoveryAt, NEW, RECOVERY_WORDS, sig);
        vm.prank(stranger);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d2, sig);
        p = _pendingChange(body);
        assertEq(p.newGuardian, recovery, "the recovery replaced the guardian's change");
        assertEq(p.executableAt, recoveryAt);
        assertTrue(p.byRecovery, "the pending change is now the recovery");
        assertEq(p.operatingAgreementHash, NEW);
        assertEq(factory.guardianNonce(body), nonce + 1);

        vm.warp(recoveryAt);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChanged(body, guardian, recovery, true);
        vm.prank(stranger);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), recovery);
        assertEq(LegalBody(body).guardian(), recovery);
        assertEq(factory.recoveryWallet(body), address(0));
        _assertNoChangePending(body);
    }

    /// The same, with the agreement moved to a fingerprint BELOW the one the change was scheduled
    /// over. The refusal asks whether the two fingerprints are equal, not which is higher: once
    /// the agreement has moved, either way, the change can no longer complete and a recovery
    /// starts.
    function test_recovery_startsWhenTheAgreementMovesToALowerFingerprint() public {
        bytes32 lower = bytes32(uint256(OA) - 1);
        address body = _create();
        _setRecovery(body);
        uint256 amendAt = _amend(body, lower);
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        assertEq(_pendingChange(body).operatingAgreementHash, OA);
        assertTrue(amendAt < at, "the amendment executes during the wait");

        vm.warp(amendAt);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(body, lower);
        assertEq(LegalBody(body).operatingAgreementHash(), lower);

        uint256 recoveryAt = _scheduleRecovery(body);
        LegalBodyFactory.PendingGuardian memory p = _pendingChange(body);
        assertEq(p.newGuardian, recovery, "the recovery replaced the guardian's change");
        assertTrue(p.byRecovery);
        assertEq(p.operatingAgreementHash, lower);
        assertEq(recoveryAt, amendAt + 30 days);
    }

    /// The refusal follows the fingerprint, not the history. A change is pending over the
    /// fingerprint OA. An amendment moves the body to NEW, and a recovery would then be accepted;
    /// a second amendment moves it back to OA before any recovery is sent. The change can complete
    /// again, so a recovery is refused again, and the change completes.
    function test_recovery_refusedAgainWhenTheAgreementChangesBack() public {
        address body = _create();
        _setRecovery(body);
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        LegalBodyFactory.PendingGuardian memory before = _pendingChange(body);
        assertEq(before.operatingAgreementHash, OA);
        uint256 nonce = factory.guardianNonce(body);

        uint256 firstAt = _amend(body, NEW);
        vm.warp(firstAt);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(LegalBody(body).operatingAgreementHash(), NEW);

        // A recovery would be accepted now.
        uint256 snap = vm.snapshotState();
        _scheduleRecovery(body);
        LegalBodyFactory.PendingGuardian memory p = _pendingChange(body);
        assertEq(p.newGuardian, recovery, "a recovery would be accepted over NEW");
        assertTrue(p.byRecovery);
        assertEq(p.operatingAgreementHash, NEW);
        vm.revertToState(snap);

        uint256 backAt = _amend(body, OA);
        assertTrue(backAt < at, "the second amendment executes during the wait too");
        vm.warp(backAt);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(body, OA);
        assertEq(LegalBody(body).operatingAgreementHash(), OA, "back to the fingerprint of the change");

        uint256 d = _deadline();
        vm.prank(recovery);
        vm.expectRevert(LegalBodyFactory.GuardianChangePending.selector);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, "");
        bytes memory sig = _sign(recoveryPk, _recoveryDigest(body, d));
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.GuardianChangePending.selector);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, sig);
        p = _pendingChange(body);
        assertEq(p.newGuardian, before.newGuardian, "the guardian's change stays pending");
        assertEq(p.executableAt, before.executableAt);
        assertFalse(p.byRecovery);
        assertEq(p.operatingAgreementHash, before.operatingAgreementHash);
        assertEq(factory.guardianNonce(body), nonce);

        vm.warp(at);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.RecoveryWalletSet(body, recovery, address(0));
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChanged(body, guardian, newGuardian, false);
        vm.prank(stranger);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), newGuardian);
        assertEq(LegalBody(body).guardian(), newGuardian);
    }

    /// A guardian's new change replaces a pending recovery, with its own wait and both wallets'
    /// approval; it is not a recovery, and completing it clears the recovery wallet.
    function test_recovery_guardiansScheduleReplacesIt() public {
        address body = _create();
        _setRecovery(body);
        uint256 recoveryAt = _scheduleRecovery(body);
        vm.warp(_now() + 20 days);

        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        assertEq(at, _now() + 14 days);
        LegalBodyFactory.PendingGuardian memory p = _pendingChange(body);
        assertEq(p.newGuardian, newGuardian);
        assertFalse(p.byRecovery, "no longer a recovery");
        assertEq(p.executableAt, at);
        assertEq(p.operatingAgreementHash, OA);
        assertTrue(at > recoveryAt, "the change's wait outlasts the recovery's");

        // At the recovery's time, the change pending is the guardian's and is not ripe yet.
        vm.warp(recoveryAt);
        vm.expectRevert(LegalBodyFactory.GuardianChangeTooEarly.selector);
        factory.executeGuardianChange(body);

        vm.warp(at);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.RecoveryWalletSet(body, recovery, address(0));
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChanged(body, guardian, newGuardian, false);
        vm.prank(stranger);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), newGuardian);
        assertEq(LegalBody(body).guardian(), newGuardian);
        assertEq(factory.recoveryWallet(body), address(0));
    }

    /// One signed removal ends a recovery the removed wallet started. The guardian signs the
    /// removal and a cancel over the next nonce at once, and a stranger sends them, the removal
    /// first. While its recovery is pending the wallet cannot start another. The removal clears
    /// the recovery, so the cancel then finds nothing to cancel. The removed wallet can neither
    /// complete the recovery nor start one, and the guardian stays the same in the record and on
    /// the body.
    function test_recovery_removedWalletCannotComplete() public {
        address body = _create();
        _setRecovery(body);
        uint256 at = _scheduleRecovery(body);
        uint256 nonce = factory.guardianNonce(body);

        uint256 d = _deadline();
        bytes memory removal = _sign(guardianPk, factory.recoveryWalletDigest(body, address(0), nonce, d));
        bytes memory cancel = _sign(guardianPk, factory.guardianChangeCancelDigest(body, recovery, nonce + 1, d));

        vm.prank(recovery);
        vm.expectRevert(LegalBodyFactory.GuardianChangePending.selector);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, "");
        vm.recordLogs();
        vm.prank(stranger);
        factory.setRecoveryWallet(body, address(0), d, removal);
        _assertSetThenCancelled(vm.getRecordedLogs(), body, recovery, address(0), recovery);
        assertEq(factory.recoveryWallet(body), address(0));
        _assertNoChangePending(body);
        assertEq(factory.guardianNonce(body), nonce + 1, "the removal alone uses one nonce");

        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.NoPendingGuardianChange.selector);
        factory.cancelGuardianChange(body, d, cancel);
        assertEq(factory.guardianNonce(body), nonce + 1);
        vm.prank(recovery);
        vm.expectRevert(LegalBodyFactory.NoRecoveryWallet.selector);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, "");

        vm.warp(at);
        vm.prank(recovery);
        vm.expectRevert(LegalBodyFactory.NoPendingGuardianChange.selector);
        factory.executeGuardianChange(body);
        uint256 d2 = _deadline();
        vm.prank(recovery);
        vm.expectRevert(LegalBodyFactory.NoRecoveryWallet.selector);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d2, "");
        bytes memory walletSig = _sign(recoveryPk, _recoveryDigest(body, d2));
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.NoRecoveryWallet.selector);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d2, walletSig);
        _assertNoChangePending(body);
        assertEq(_recordedGuardian(body), guardian);
        assertEq(LegalBody(body).guardian(), guardian);
    }

    /// Removing the wallet, replacing it by another and naming the same wallet again each cancel
    /// a recovery the wallet started, by a signature a stranger sends and by the guardian's own
    /// call. The one call clears the pending change, uses up one nonce and logs the wallet's
    /// change then the cancel, and nothing else; at the recovery's time there is nothing to
    /// complete. After a replacement the new wallet starts a recovery of its own at once, and the
    /// old wallet's approval is refused.
    function test_recovery_removalOrReplacementCancelsIt() public {
        address body = _create();
        address second = makeAddr("secondRecoveryWallet");
        address[3] memory targets = [address(0), second, recovery];
        _setRecovery(body);
        uint256 at = _scheduleRecovery(body);
        uint256 nonce = factory.guardianNonce(body);
        assertTrue(_pendingChange(body).byRecovery);

        for (uint256 i = 0; i < 6; i++) {
            uint256 beforeCall = vm.snapshotState();
            address target = targets[i / 2];

            vm.recordLogs();
            _setWalletAs(body, target, i % 2 == 0);
            _assertSetThenCancelled(vm.getRecordedLogs(), body, recovery, target, recovery);
            _assertNoChangePending(body);
            assertEq(factory.recoveryWallet(body), target);
            assertEq(factory.guardianNonce(body), nonce + 1, "one nonce");

            if (target == second) {
                uint256 afterReplacement = vm.snapshotState();
                // The old wallet's approval is refused, by its call and by its signature, over
                // the message the new wallet would sign and over one naming itself.
                uint256 d = _deadline();
                vm.prank(recovery);
                vm.expectRevert(LegalBodyFactory.BadSignature.selector);
                factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, "");
                bytes32[2] memory digests = [
                    factory.guardianRecoveryDigest(RECOVERY_WORDS, body, guardian, second, OA, nonce + 1, d),
                    _recoveryDigest(body, d)
                ];
                for (uint256 j = 0; j < digests.length; j++) {
                    bytes memory oldSig = _sign(recoveryPk, digests[j]);
                    vm.prank(stranger);
                    vm.expectRevert(LegalBodyFactory.BadSignature.selector);
                    factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, oldSig);
                }
                _assertNoChangePending(body);

                // The new wallet starts a recovery of its own at once, and it completes.
                uint256 secondAt = _now() + 30 days;
                vm.prank(second);
                factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, "");
                LegalBodyFactory.PendingGuardian memory p = _pendingChange(body);
                assertEq(p.newGuardian, second);
                assertTrue(p.byRecovery);
                assertEq(p.executableAt, secondAt);
                assertEq(p.operatingAgreementHash, OA);
                assertEq(factory.guardianNonce(body), nonce + 2);
                vm.warp(secondAt);
                vm.prank(stranger);
                factory.executeGuardianChange(body);
                assertEq(_recordedGuardian(body), second);
                assertEq(LegalBody(body).guardian(), second);
                vm.revertToState(afterReplacement);
            }

            // At the recovery's time there is nothing to complete, and the guardian stays.
            vm.warp(at);
            vm.prank(stranger);
            vm.expectRevert(LegalBodyFactory.NoPendingGuardianChange.selector);
            factory.executeGuardianChange(body);
            assertEq(_recordedGuardian(body), guardian);
            assertEq(LegalBody(body).guardian(), guardian);
            vm.revertToState(beforeCall);
        }
    }

    /// A recovery is allowed in any status: here the body is dissolved before its wallet is named,
    /// and the wallet, once guardian, sweeps what the body still holds.
    function test_recovery_onADissolvedBody() public {
        address body = _create();
        vm.prank(guardian);
        LegalBody(body).initiateDissolution();
        vm.warp(_now() + DELAY);
        vm.prank(guardian);
        LegalBody(body).finalizeDissolution();
        assertEq(uint8(LegalBody(body).status()), uint8(ILegalBody.Status.Dissolved));

        _setRecovery(body);
        uint256 at = _scheduleRecovery(body);
        assertEq(at, _now() + 30 days);
        vm.warp(at);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianChanged(body, guardian, recovery, true);
        vm.prank(stranger);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), recovery);
        assertEq(LegalBody(body).guardian(), recovery);
        assertEq(uint8(LegalBody(body).status()), uint8(ILegalBody.Status.Dissolved));

        vm.deal(body, 1 ether);
        address payee = makeAddr("payee");
        vm.prank(guardian);
        vm.expectRevert(LegalBody.NotGuardian.selector);
        LegalBody(body).sweepNative(payee);
        vm.prank(recovery);
        LegalBody(body).sweepNative(payee);
        assertEq(body.balance, 0);
        assertEq(payee.balance, 1 ether);
    }

    /// Only the recovery wallet starts a recovery. The guardian, a stranger, the factory's owner
    /// and the identity owner are refused, by a plain call and by their own signature, and so is
    /// a signature of the wallet over another message.
    function test_recovery_strangerCannotSchedule() public {
        address body = _create();
        _setRecovery(body);
        uint256 d = _deadline();
        uint256 nonce = factory.guardianNonce(body);
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector);

        address[4] memory callers = [stranger, guardian, novi, idOwner];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(err);
            factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, "");
        }
        bytes32 digest = _recoveryDigest(body, d);
        bytes[5] memory sigs = [
            _sign(0xBAD, digest),
            _sign(guardianPk, digest),
            _sign(ownerPk, digest),
            // The wallet's approval of a change of guardian to itself is not a recovery.
            _sign(recoveryPk, factory.guardianChangeDigest(RECOVERY_WORDS, body, guardian, recovery, OA, nonce, d)),
            // Nor are other words than the ones sent.
            _sign(recoveryPk, _recoveryDigestOf("Other words.", body, d))
        ];
        for (uint256 i = 0; i < sigs.length; i++) {
            vm.prank(stranger);
            vm.expectRevert(err);
            factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, sigs[i]);
        }
        _assertNoChangePending(body);
        assertEq(factory.guardianNonce(body), nonce);
    }

    /// The limit is in bytes: 1,024 two-byte characters are exactly the limit.
    function test_recovery_statementLimits() public {
        address body = _create();
        _setRecovery(body);
        uint256 d = _deadline();
        string[2] memory refused = ["", _statementOfBytes(2049)];
        assertEq(bytes(refused[1]).length, 2049);
        for (uint256 i = 0; i < refused.length; i++) {
            bytes memory sig = _sign(recoveryPk, _recoveryDigestOf(refused[i], body, d));
            vm.prank(stranger);
            vm.expectRevert(LegalBodyFactory.BadStatement.selector);
            factory.scheduleGuardianRecovery(body, refused[i], d, sig);
            vm.prank(recovery);
            vm.expectRevert(LegalBodyFactory.BadStatement.selector);
            factory.scheduleGuardianRecovery(body, refused[i], d, "");
        }
        _assertNoChangePending(body);

        string memory atLimit = _statementOfBytes(2048);
        assertEq(bytes(atLimit).length, 2048);
        assertEq(bytes(atLimit)[2046], bytes1(0xC3));
        assertEq(bytes(atLimit)[2047], bytes1(0xA9));
        bytes memory atLimitSig = _sign(recoveryPk, _recoveryDigestOf(atLimit, body, d));
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.GuardianRecoveryScheduled(body, guardian, recovery, _now() + 30 days, OA, atLimit, atLimitSig);
        vm.prank(stranger);
        factory.scheduleGuardianRecovery(body, atLimit, d, atLimitSig);
        assertEq(_pendingChange(body).newGuardian, recovery);
    }

    /// With a recovery wallet named, the guardian alone amends, upgrades and changes guardian
    /// (with the new wallet's approval), and none of it needs the recovery wallet. The recovery
    /// wallet, for its part, can do none of these, nor anything on the body.
    function test_recovery_isNeverASecondApproval() public {
        address body = _create();
        _publishV2();
        _setRecovery(body);
        uint256 d = _deadline();
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector);

        // The recovery wallet cannot act as the guardian.
        vm.prank(recovery);
        vm.expectRevert(err);
        factory.scheduleOperatingAgreementUpdate(body, NEW, d, "");
        vm.prank(recovery);
        vm.expectRevert(err);
        factory.scheduleLegalBodyUpgrade(body, 2, d, "");
        vm.prank(recovery);
        vm.expectRevert(LegalBody.NotGuardian.selector);
        LegalBody(body).initiateDissolution();
        vm.prank(recovery);
        vm.expectRevert(LegalBody.NotGuardian.selector);
        LegalBody(body).sweepNative(recovery);
        vm.prank(recovery);
        vm.expectRevert(LegalBody.NotGuardian.selector);
        LegalBody(body).cancelOperatingAgreementUpdate(NEW);

        // The guardian amends alone, by a signature a stranger sends.
        bytes memory amendment = _signAmendment(guardianPk, body, NEW, d);
        vm.prank(stranger);
        factory.scheduleOperatingAgreementUpdate(body, NEW, d, amendment);
        (, uint256 amendAt) = _pendingAmendment(body);
        vm.warp(amendAt);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(LegalBody(body).operatingAgreementHash(), NEW);

        // The guardian upgrades alone.
        uint256 d2 = _deadline();
        bytes memory upgrade = _signUpgrade(guardianPk, body, 2, d2);
        vm.prank(stranger);
        factory.scheduleLegalBodyUpgrade(body, 2, d2, upgrade);
        vm.warp(_executableAt(body));
        vm.prank(stranger);
        factory.executeLegalBodyUpgrade(body);
        assertEq(factory.versionOf(body), 2);

        // The guardian changes guardian with the new wallet's approval only.
        uint256 at = _scheduleChange(body, guardianPk, newGuardianPk);
        vm.warp(at);
        vm.prank(stranger);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), newGuardian);
        assertEq(LegalBody(body).guardian(), newGuardian);
        assertEq(factory.recoveryWallet(body), address(0), "the completed change cleared the wallet");
    }

    /// The refusals apply to the wallet again when it starts a recovery, because this factory's
    /// owner may have changed since the wallet was named; and again at completion.
    function test_recovery_refusalsAreCheckedAgain() public {
        address body = _create();
        _setRecovery(body);
        vm.prank(novi);
        factory.transferOwnership(recovery);
        vm.prank(recovery);
        factory.acceptOwnership();

        uint256 d = _deadline();
        bytes memory sig = _sign(recoveryPk, _recoveryDigest(body, d));
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadGuardian.selector);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, d, sig);
        _assertNoChangePending(body);

        // Once the ownership has passed on again, the wallet starts a recovery. If the wallet
        // becomes the owner during the wait, the recovery cannot complete.
        vm.prank(recovery);
        factory.transferOwnership(novi);
        vm.prank(novi);
        factory.acceptOwnership();
        uint256 at = _scheduleRecovery(body);
        vm.prank(novi);
        factory.transferOwnership(recovery);
        vm.prank(recovery);
        factory.acceptOwnership();
        vm.warp(at);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadGuardian.selector);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), guardian);
        assertEq(LegalBody(body).guardian(), guardian);
    }

    /// Both approvals carry a deadline at most 24 hours ahead, as every other approval does.
    function test_recovery_deadlineWindow() public {
        address body = _create();
        uint256[2] memory refused = [_now() - 1, _now() + 24 hours + 1];
        for (uint256 i = 0; i < refused.length; i++) {
            vm.prank(guardian);
            vm.expectRevert(LegalBodyFactory.BadDeadline.selector);
            factory.setRecoveryWallet(body, recovery, refused[i], "");
        }
        uint256 last = _now() + 24 hours;
        vm.prank(guardian);
        factory.setRecoveryWallet(body, recovery, last, "");
        assertEq(factory.recoveryWallet(body), recovery);

        for (uint256 i = 0; i < refused.length; i++) {
            vm.prank(recovery);
            vm.expectRevert(LegalBodyFactory.BadDeadline.selector);
            factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, refused[i], "");
        }
        vm.prank(recovery);
        factory.scheduleGuardianRecovery(body, RECOVERY_WORDS, last, "");
        assertTrue(_pendingChange(body).byRecovery);
    }
}
