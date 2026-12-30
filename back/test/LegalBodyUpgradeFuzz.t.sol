// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LegalBodyFactory} from "../src/LegalBodyFactory.sol";
import {LegalBody} from "../src/LegalBody.sol";
import {LegalBodyUpgradeTestBase} from "./helpers/LegalBodyUpgradeBase.sol";
import {LegalBodyNumberedMock} from "./mocks/LegalBodyVersions.sol";
import {MockERC1271Wallet} from "./mocks/MockERC1271Wallet.sol";

contract LegalBodyUpgradeFuzzTest is LegalBodyUpgradeTestBase {
    address internal body;

    /// @dev The words of the change of guardian in this suite.
    string internal constant CHANGE_WORDS =
        "The guardian of this legal body changes to the new wallet, which takes it under the Charter now in force.";
    uint256 internal constant NEW_GUARDIAN_PK = 0xC0FFEE;

    function setUp() public override {
        super.setUp();
        body = _create();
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

    function _linkDigestOf(LegalBodyFactory.Link memory link) internal view returns (bytes32) {
        return factory.linkDigest(
            link.agentId, link.guardian, link.amendmentDelay, link.operatingAgreementHash, link.deadline
        );
    }

    /// @dev A body for `g` with `delay`, adopted with `adopterPk`'s signature; `oa` keeps each
    ///      link digest distinct.
    function _createFor(address g, uint256 adopterPk, uint256 delay, bytes32 oa) internal returns (address lb) {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signLink(ownerPk, agentId, g, delay, oa, deadline);
        lb = _createFrom(_linkOf(agentId, g, delay, oa, deadline), sig, adopterPk);
    }

    /// @dev Publishes `LegalBodyNumberedMock`s until `count` versions are listed.
    function _publishNumberedUpTo(uint256 count) internal {
        for (uint256 n = factory.versionCount() + 1; n <= count; n++) {
            // forge-lint: disable-next-line(unsafe-typecast)
            _publish(address(new LegalBodyNumberedMock(uint64(n))));
        }
    }

    function _expectScheduleRevert(address lb, uint256 version, uint256 deadline, bytes memory sig, bytes memory err)
        internal
    {
        vm.prank(stranger);
        vm.expectRevert(err);
        factory.scheduleLegalBodyUpgrade(lb, version, deadline, sig);
    }

    // ------------------------------------------------------------------
    // Execute: the window decides, the caller never does
    // ------------------------------------------------------------------

    /// Execution succeeds exactly inside [executableAt, executableAt + window] and reverts with
    /// the error naming the side it missed, whoever sends it.
    function testFuzz_executeSucceedsExactlyInsideWindow(address caller, uint256 offset) public {
        _publishV2();
        uint256 executableAt = _schedule(body, 2);
        uint256 windowEnd = executableAt + factory.EXECUTION_WINDOW();
        offset = bound(offset, 0, windowEnd - block.timestamp + 365 days);
        vm.warp(block.timestamp + offset);

        vm.prank(caller);
        if (block.timestamp < executableAt) {
            vm.expectRevert(LegalBodyFactory.UpgradeTooEarly.selector);
            factory.executeLegalBodyUpgrade(body);
        } else if (block.timestamp > windowEnd) {
            vm.expectRevert(LegalBodyFactory.UpgradeExpired.selector);
            factory.executeLegalBodyUpgrade(body);
        } else {
            factory.executeLegalBodyUpgrade(body);
            assertEq(factory.versionOf(body), 2);
            assertEq(_implementationOf(body), factory.versionInfo(2).implementation);
            assertEq(_pendingVersion(body), 0);
            return;
        }
        // A refused execute leaves the body where it was and the upgrade waiting.
        assertEq(factory.versionOf(body), 1);
        assertEq(_implementationOf(body), address(impl));
        assertEq(_pendingVersion(body), 2);
        assertEq(_executableAt(body), executableAt);
    }

    // ------------------------------------------------------------------
    // Schedule: only the guardian's key over the current nonce
    // ------------------------------------------------------------------

    /// Any key other than the guardian's is refused, and the refusal uses up no nonce: the
    /// guardian's own signature over the same nonce still works afterwards.
    function testFuzz_scheduleRefusesAnyOtherKey(uint256 pk) public {
        pk = boundPrivateKey(pk);
        vm.assume(pk != guardianPk);
        _publishV2();
        uint256 deadline = block.timestamp + 1 hours;

        _expectScheduleRevert(
            body,
            2,
            deadline,
            _signUpgrade(pk, body, 2, deadline),
            abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector)
        );
        assertEq(factory.upgradeNonce(body), 0);
        assertEq(_pendingVersion(body), 0);

        vm.prank(stranger);
        factory.scheduleLegalBodyUpgrade(body, 2, deadline, _signUpgrade(guardianPk, body, 2, deadline));
        assertEq(factory.upgradeNonce(body), 1);
        assertEq(_pendingVersion(body), 2);
    }

    /// The guardian's own key over any nonce but the current one is refused.
    function testFuzz_scheduleRefusesGuardianKeyOverOtherNonce(uint256 nonce) public {
        vm.assume(nonce != 0);
        _publishV2();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig =
            _sign(guardianPk, factory.upgradeDigest(body, 2, factory.versionInfo(2).implementation, nonce, deadline));
        _expectScheduleRevert(body, 2, deadline, sig, abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector));
        assertEq(factory.upgradeNonce(body), 0);
    }

    /// Arbitrary bytes are refused with BadSignature, never with an ECDSA library error: the
    /// factory recovers with `tryRecover`, which reports malformed input instead of reverting.
    function testFuzz_scheduleRefusesArbitrarySignatureBytes(bytes memory sig) public {
        _publishV2();
        _expectScheduleRevert(
            body, 2, block.timestamp + 1 hours, sig, abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector)
        );
    }

    /// The guardian's valid signature with any single bit flipped is refused.
    function testFuzz_scheduleRefusesGuardianSignatureWithOneBitFlipped(uint256 bit) public {
        _publishV2();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signUpgrade(guardianPk, body, 2, deadline);
        bit = bound(bit, 0, sig.length * 8 - 1);
        sig[bit / 8] = sig[bit / 8] ^ bytes1(uint8(1) << uint8(bit % 8));
        _expectScheduleRevert(body, 2, deadline, sig, abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector));
    }

    /// With an ERC-1271 guardian, a signature from any key but the wallet's signer is refused,
    /// and the signer's own signature is accepted.
    function testFuzz_scheduleErc1271GuardianRefusesOtherKeys(uint256 pk) public {
        uint256 walletSignerPk = 0xC0DE;
        pk = boundPrivateKey(pk);
        vm.assume(pk != walletSignerPk);
        MockERC1271Wallet wallet = new MockERC1271Wallet(vm.addr(walletSignerPk));
        address lb = _createFor(address(wallet), walletSignerPk, DELAY, keccak256("oa-1271"));
        _publishV2();
        uint256 deadline = block.timestamp + 1 hours;

        _expectScheduleRevert(
            lb,
            2,
            deadline,
            _signUpgrade(pk, lb, 2, deadline),
            abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector)
        );

        vm.prank(stranger);
        factory.scheduleLegalBodyUpgrade(lb, 2, deadline, _signUpgrade(walletSignerPk, lb, 2, deadline));
        assertEq(_pendingVersion(lb), 2);
    }

    // ------------------------------------------------------------------
    // Schedule: only a published, live, later version
    // ------------------------------------------------------------------

    /// Six versions are listed, the body runs `current`, and version `withdrawnVersion` is
    /// withdrawn. Scheduling `version` succeeds exactly when it is listed, not withdrawn and
    /// later than `current`; otherwise it fails with the first rule it breaks.
    function testFuzz_scheduleOnlyPublishedLiveLaterVersion(uint256 current, uint256 withdrawnVersion, uint256 version)
        public
    {
        uint256 count = 6;
        _publishNumberedUpTo(count);
        current = bound(current, 1, count - 1);
        withdrawnVersion = bound(withdrawnVersion, 2, count);
        version = bound(version, 0, count + 2);
        if (current > 1) _upgrade(body, current);
        vm.prank(novi);
        factory.withdrawVersion(withdrawnVersion);

        uint256 deadline = block.timestamp + 1 hours;
        address implementation_ =
            (version == 0 || version > count) ? address(0) : factory.versionInfo(version).implementation;
        bytes memory sig = _sign(
            guardianPk, factory.upgradeDigest(body, version, implementation_, factory.upgradeNonce(body), deadline)
        );
        uint256 nonceBefore = factory.upgradeNonce(body);

        bytes memory err;
        if (version == 0 || version > count) {
            err = abi.encodeWithSelector(LegalBodyFactory.UnknownVersion.selector, version);
        } else if (version == withdrawnVersion) {
            err = abi.encodeWithSelector(LegalBodyFactory.VersionIsWithdrawn.selector, version);
        } else if (version <= current) {
            err = abi.encodeWithSelector(LegalBodyFactory.NotNewerVersion.selector, version);
        }

        if (err.length != 0) {
            _expectScheduleRevert(body, version, deadline, sig, err);
            assertEq(_pendingVersion(body), 0);
            assertEq(factory.upgradeNonce(body), nonceBefore);
        } else {
            vm.prank(stranger);
            factory.scheduleLegalBodyUpgrade(body, version, deadline, sig);
            assertEq(_pendingVersion(body), version);
            assertEq(factory.upgradeNonce(body), nonceBefore + 1);
        }
    }

    /// A version number far beyond the list is unknown.
    function testFuzz_scheduleRefusesUnlistedVersion(uint256 version) public {
        vm.assume(version == 0 || version > factory.versionCount());
        bytes memory sig =
            _sign(guardianPk, factory.upgradeDigest(body, version, address(0), 0, block.timestamp + 1 hours));
        _expectScheduleRevert(
            body,
            version,
            block.timestamp + 1 hours,
            sig,
            abi.encodeWithSelector(LegalBodyFactory.UnknownVersion.selector, version)
        );
    }

    // ------------------------------------------------------------------
    // The delay recorded at creation
    // ------------------------------------------------------------------

    /// For any delay the factory accepts, the record holds it, the body holds it, and an upgrade
    /// scheduled at any later time becomes executable exactly that long after.
    function testFuzz_executableAtIsNowPlusRecordedDelay(uint256 delay, uint256 later) public {
        delay = bound(delay, factory.MIN_AMENDMENT_DELAY(), factory.MAX_AMENDMENT_DELAY());
        later = bound(later, 0, 3650 days);
        address lb = _createFor(guardian, guardianPk, delay, keccak256(abi.encode("oa", delay)));
        LegalBodyNumberedMock v2 = new LegalBodyNumberedMock(2);
        _publish(address(v2));

        (address recordedGuardian, uint64 recordedDelay, uint32 recordedVersion) = factory.bodyRecord(lb);
        assertEq(recordedGuardian, guardian);
        assertEq(recordedDelay, delay);
        assertEq(recordedVersion, 1);
        assertEq(LegalBody(lb).amendmentDelay(), delay);

        vm.warp(block.timestamp + later);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signUpgrade(guardianPk, lb, 2, deadline);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyUpgradeScheduled(lb, 2, address(v2), block.timestamp + delay);
        vm.prank(stranger);
        factory.scheduleLegalBodyUpgrade(lb, 2, deadline, sig);
        assertEq(_executableAt(lb), block.timestamp + delay);
    }

    // ------------------------------------------------------------------
    // The change of guardian: its wait and its window
    // ------------------------------------------------------------------

    /// For any delay from 48 hours to 30 days, a change of guardian completes exactly when the
    /// time since it was scheduled is from the longer of the delay and 14 days to 30 days after
    /// that, and is refused on either side with the error naming the side it missed. A refused
    /// completion leaves the guardian and the pending change as they were.
    function testFuzz_guardianChangeWindow(uint256 delay, uint256 wait) public {
        delay = bound(delay, 48 hours, 30 days);
        uint256 minWait = delay > 14 days ? delay : 14 days;
        // Before the wait ends, inside the window, and as long again after it.
        wait = bound(wait, 0, minWait + 60 days);
        address lb = _createFor(guardian, guardianPk, delay, keccak256(abi.encode("oa-change", delay)));
        address next = vm.addr(NEW_GUARDIAN_PK);

        uint256 start = vm.getBlockTimestamp();
        uint256 deadline = start + 1 hours;
        bytes32 digest = factory.guardianChangeDigest(
            CHANGE_WORDS,
            lb,
            guardian,
            next,
            LegalBody(lb).operatingAgreementHash(),
            factory.guardianNonce(lb),
            deadline
        );
        bytes memory currentSig = _sign(guardianPk, digest);
        bytes memory nextSig = _sign(NEW_GUARDIAN_PK, digest);
        vm.prank(stranger);
        factory.scheduleGuardianChange(lb, next, CHANGE_WORDS, deadline, currentSig, nextSig);
        (, uint64 executableAt,,) = factory.pendingGuardianChange(lb);
        assertEq(executableAt, start + minWait);

        vm.warp(start + wait);
        vm.prank(stranger);
        if (wait < minWait) {
            vm.expectRevert(LegalBodyFactory.GuardianChangeTooEarly.selector);
            factory.executeGuardianChange(lb);
        } else if (wait > minWait + 30 days) {
            vm.expectRevert(LegalBodyFactory.GuardianChangeExpired.selector);
            factory.executeGuardianChange(lb);
        } else {
            factory.executeGuardianChange(lb);
            (address completed,,) = factory.bodyRecord(lb);
            assertEq(completed, next);
            assertEq(LegalBody(lb).guardian(), next);
            (address nothingPending,,,) = factory.pendingGuardianChange(lb);
            assertEq(nothingPending, address(0));
            return;
        }
        (address recorded,,) = factory.bodyRecord(lb);
        assertEq(recorded, guardian);
        assertEq(LegalBody(lb).guardian(), guardian);
        (address pendingNew, uint64 pendingAt,,) = factory.pendingGuardianChange(lb);
        assertEq(pendingNew, next);
        assertEq(pendingAt, executableAt);
    }

    // ------------------------------------------------------------------
    // The adoption: its age and its words
    // ------------------------------------------------------------------

    /// A creation passes exactly when its adoption was signed at most 7 days before. A refused
    /// one leaves no body and the adoption unused.
    function testFuzz_adoptionAge(uint256 age) public {
        // Fresh, as much past the limit as inside it.
        age = bound(age, 0, 14 days);
        uint256 t = vm.getBlockTimestamp();
        LegalBodyFactory.Link memory link = _linkOf(agentId, guardian, DELAY, keccak256("oa-age"), t + 1 hours);
        bytes memory linkSig = _signLinkOf(ownerPk, link);
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, link, 1, t - age);
        address predicted = factory.predictLegalBody(_linkDigestOf(link));
        bytes32 adopted =
            factory.adoptionDigest(link, adoption.statement, adoption.agentKey, 1, factory.implementation(), t - age);

        vm.prank(novi);
        if (age <= 7 days) {
            address lb = factory.createLegalBody(link, linkSig, adoption);
            assertEq(lb, predicted);
            assertTrue(factory.isLegalBody(lb));
            assertEq(factory.versionOf(lb), 1);
        } else {
            vm.expectRevert(LegalBodyFactory.BadAdoptionTime.selector);
            factory.createLegalBody(link, linkSig, adoption);
            assertEq(predicted.code.length, 0);
            assertFalse(factory.isLegalBody(predicted));
            assertFalse(factory.adoptionUsed(adopted), "the adoption is not used up");
        }
    }

    /// A creation passes exactly when the words of adoption are 1 to 2048 bytes long, counted in
    /// bytes of their UTF-8 encoding and not in characters: the words are made of the two-byte
    /// "é". A refused one leaves no body.
    function testFuzz_statementLength(uint16 length) public {
        string memory words = _statementOfBytes(length);
        assertEq(bytes(words).length, length);
        uint256 t = vm.getBlockTimestamp();
        LegalBodyFactory.Link memory link = _linkOf(agentId, guardian, DELAY, keccak256("oa-statement"), t + 1 hours);
        bytes memory linkSig = _signLinkOf(ownerPk, link);
        bytes32 digest = factory.adoptionDigest(link, words, agentKey, 1, factory.implementation(), t);
        LegalBodyFactory.Adoption memory adoption = LegalBodyFactory.Adoption({
            statement: words, agentKey: agentKey, version: 1, issuedAt: t, signature: _sign(guardianPk, digest)
        });
        address predicted = factory.predictLegalBody(_linkDigestOf(link));

        vm.prank(novi);
        if (length >= 1 && length <= 2048) {
            address lb = factory.createLegalBody(link, linkSig, adoption);
            assertEq(lb, predicted);
            assertTrue(factory.isLegalBody(lb));
        } else {
            vm.expectRevert(LegalBodyFactory.BadStatement.selector);
            factory.createLegalBody(link, linkSig, adoption);
            assertEq(predicted.code.length, 0);
        }
    }
}
