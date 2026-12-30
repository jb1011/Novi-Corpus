// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LegalBody} from "../src/LegalBody.sol";
import {LegalBodyFactory} from "../src/LegalBodyFactory.sol";
import {ILegalBody} from "../src/interfaces/ILegalBody.sol";
import {LegalBodyUpgradeTestBase} from "./helpers/LegalBodyUpgradeBase.sol";
import {LegalBodyMovesRegistrarMock, LegalBodySwitchedUnreadableMock} from "./mocks/LegalBodyVersions.sol";
import {MockERC1271Wallet} from "./mocks/MockERC1271Wallet.sol";
import {MockForwarder} from "./mocks/MockForwarder.sol";

/// @dev The re-link, and the link check. When the identity moves to another wallet the body is no
///      longer linked and its pointer stays. The identity's owner, read from the registry, and the
///      guardian in the factory's record approve one message, and anyone sends it: the factory
///      records the new owner and the body is linked again at the same address. The link check
///      reads the body's agent, status and registrar in a way no version of the body's code can
///      make revert.
contract LegalBodyRelinkTest is LegalBodyUpgradeTestBase {
    bytes32 internal constant RELINK_TYPE =
        keccak256("LegalBodyRelink(address legalBody,uint256 agentId,address identityOwner,uint256 nonce,uint256 deadline)");
    /// @dev The words of every change of guardian in this suite.
    string internal constant STATEMENT =
        "The guardian of this legal body changes to the new wallet, which takes it under the Charter now in force.";

    /// @dev The wallet the identity moves to.
    uint256 internal newOwnerPk = 0x5E77;
    address internal newOwner;
    uint256 internal newGuardianPk = 0xC0FFEE;
    address internal newGuardian;

    address internal body;

    function setUp() public override {
        super.setUp();
        newOwner = vm.addr(newOwnerPk);
        newGuardian = vm.addr(newGuardianPk);
        body = _create();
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

    /// @dev The wallet holding the fixture's identity writes the pointer to `b`.
    function _point(address b) internal {
        bytes memory pointer = factory.encodePointer(b);
        address holder = registry.ownerOf(agentId);
        vm.prank(holder);
        registry.setMetadata(agentId, "legalBody", pointer);
    }

    /// @dev The wallet holding the fixture's identity sends it to `to`.
    function _transfer(address to) internal {
        address from = registry.ownerOf(agentId);
        vm.prank(from);
        registry.transferFrom(from, to, agentId);
    }

    function _linked() internal view returns (address) {
        return factory.linkedLegalBody(agentId);
    }

    /// @dev The digest of a re-link of `b` to the identity's owner in the registry now, over the
    ///      body's re-link nonce now.
    function _relinkDigest(address b, uint256 d) internal view returns (bytes32) {
        return factory.relinkDigest(b, agentId, registry.ownerOf(agentId), factory.relinkNonce(b), d);
    }

    /// @dev `identityPk`'s key and `guardianPk_`'s key each sign the re-link of `b`; a stranger
    ///      sends both.
    function _relinkBySig(address b, uint256 identityPk, uint256 guardianPk_) internal {
        uint256 d = _deadline();
        bytes32 digest = _relinkDigest(b, d);
        bytes memory identitySig = _sign(identityPk, digest);
        bytes memory guardianSig = _sign(guardianPk_, digest);
        vm.prank(stranger);
        factory.relink(b, d, identitySig, guardianSig);
    }

    /// @dev A stranger sends a re-link of `b` with these two approvals and expects `BadSignature`.
    function _expectRefused(address b, uint256 d, bytes memory identitySig, bytes memory guardianSig) internal {
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.relink(b, d, identitySig, guardianSig);
    }

    function _recordedGuardian(address b) internal view returns (address g) {
        (g,,) = factory.bodyRecord(b);
    }

    function _changeAt(address b) internal view returns (uint256 executableAt) {
        (, executableAt,,) = factory.pendingGuardianChange(b);
    }

    /// @dev `currentPk`'s key and `newPk`'s key each sign the change of `b`'s guardian to
    ///      `vm.addr(newPk)`; a stranger sends both.
    function _scheduleChange(address b, uint256 currentPk, uint256 newPk) internal {
        uint256 d = _deadline();
        address next = vm.addr(newPk);
        bytes32 digest = factory.guardianChangeDigest(
            STATEMENT, b, vm.addr(currentPk), next, LegalBody(b).operatingAgreementHash(), factory.guardianNonce(b), d
        );
        bytes memory currentSig = _sign(currentPk, digest);
        bytes memory nextSig = _sign(newPk, digest);
        vm.prank(stranger);
        factory.scheduleGuardianChange(b, next, STATEMENT, d, currentSig, nextSig);
    }

    /// @dev Waits until the change pending on `b` can complete, and a stranger completes it.
    function _completeChange(address b) internal {
        vm.warp(_changeAt(b));
        vm.prank(stranger);
        factory.executeGuardianChange(b);
    }

    /// @dev The usual case: the guardian holds the identity on its own wallet. The fixture's
    ///      identity owner creates a body with itself as guardian and points at it; the guardian
    ///      changes to wallet B by both wallets' approval, and the identity follows to B. B is
    ///      then both the identity's owner and the guardian, and the body is not linked until B
    ///      re-links it.
    function _ownersWalletMovesTo(uint256 walletPk) internal returns (address b) {
        LegalBodyFactory.Link memory link = _linkOf(agentId, idOwner, DELAY, OA, _deadline());
        b = _createFrom(link, _signLinkOf(ownerPk, link), ownerPk);
        _point(b);
        assertEq(_linked(), b);

        address wallet = vm.addr(walletPk);
        _scheduleChange(b, ownerPk, walletPk);
        _completeChange(b);
        assertEq(_recordedGuardian(b), wallet);
        assertEq(LegalBody(b).guardian(), wallet);
        assertEq(factory.relinkNonce(b), 1, "the completed change used up a re-link nonce");
        assertEq(_linked(), b, "a change of guardian alone leaves the link as it was");

        _transfer(wallet);
        assertEq(_linked(), address(0), "the identity moved: not linked");
    }

    // ------------------------------------------------------------------
    // The typed message
    // ------------------------------------------------------------------

    function test_relinkDigest_matchesIndependentEncoding() public view {
        assertEq(factory.RELINK_TYPEHASH(), RELINK_TYPE);
        address b = address(0xB0D1);
        uint256 id = 42;
        address o = address(0x0123);
        uint256 nonce = 3;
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
        bytes32 structHash = keccak256(abi.encode(RELINK_TYPE, b, id, o, nonce, d));
        bytes32 expected = keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
        assertEq(factory.relinkDigest(b, id, o, nonce, d), expected);

        // Every field is bound.
        assertTrue(factory.relinkDigest(address(0xB0D2), id, o, nonce, d) != expected, "legalBody");
        assertTrue(factory.relinkDigest(b, id + 1, o, nonce, d) != expected, "agentId");
        assertTrue(factory.relinkDigest(b, id, address(0x0124), nonce, d) != expected, "identityOwner");
        assertTrue(factory.relinkDigest(b, id, o, nonce + 1, d) != expected, "nonce");
        assertTrue(factory.relinkDigest(b, id, o, nonce, d + 1) != expected, "deadline");
    }

    // ------------------------------------------------------------------
    // The re-link
    // ------------------------------------------------------------------

    /// The identity moves, the link breaks and the pointer stays. The new owner and the guardian
    /// sign one message, a stranger sends it, and the same body is linked again.
    function test_relink_restoresTheLinkAfterATransfer() public {
        _point(body);
        assertEq(_linked(), body);
        (, uint64 createdAt,) = factory.linkRecord(body);

        _transfer(newOwner);
        assertEq(_linked(), address(0), "the identity moved: not linked");
        assertEq(registry.getMetadata(agentId, "legalBody"), factory.encodePointer(body), "the pointer stays");

        uint256 d = _deadline();
        bytes32 digest = factory.relinkDigest(body, agentId, newOwner, 0, d);
        bytes memory ownerSig = _sign(newOwnerPk, digest);
        bytes memory guardianSig = _sign(guardianPk, digest);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyRelinked(body, agentId, idOwner, newOwner);
        vm.prank(stranger);
        factory.relink(body, d, ownerSig, guardianSig);

        assertEq(_linked(), body, "linked again, at the same address");
        assertEq(factory.identityOwnerOf(body), newOwner);
        assertEq(factory.relinkNonce(body), 1);
        (address recorded, uint64 createdAfter, bool disavowed) = factory.linkRecord(body);
        assertEq(recorded, newOwner);
        assertEq(createdAfter, createdAt, "the time of creation stays");
        assertFalse(disavowed);
        assertTrue(factory.isLegalBody(body));
        // The body and every other record are as they were.
        assertEq(LegalBody(body).agentId(), agentId);
        assertEq(_recordedGuardian(body), guardian);
        assertEq(LegalBody(body).guardian(), guardian);
        assertEq(factory.amendmentNonce(body), 0);
        assertEq(factory.upgradeNonce(body), 0);
        assertEq(factory.guardianNonce(body), 0);
    }

    /// Neither wallet's approval is enough alone, one wallet's signature does not count for the
    /// other, and the wallet the identity left cannot approve for the one that holds it now.
    function test_relink_needsBothApprovals() public {
        _point(body);
        _transfer(newOwner);
        uint256 d = _deadline();
        bytes32 digest = factory.relinkDigest(body, agentId, newOwner, 0, d);
        bytes memory ownerSig = _sign(newOwnerPk, digest);
        bytes memory guardianSig = _sign(guardianPk, digest);
        bytes memory previousOwnerSig = _sign(ownerPk, digest);
        bytes memory forged = _sign(0xBAD, digest);

        _expectRefused(body, d, ownerSig, "");
        _expectRefused(body, d, "", guardianSig);
        _expectRefused(body, d, "", "");
        _expectRefused(body, d, ownerSig, ownerSig);
        _expectRefused(body, d, guardianSig, guardianSig);
        _expectRefused(body, d, previousOwnerSig, guardianSig);
        _expectRefused(body, d, ownerSig, forged);
        _expectRefused(body, d, forged, guardianSig);

        // A wallet's own call approves for itself alone.
        vm.prank(idOwner);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.relink(body, d, "", guardianSig);
        vm.prank(guardian);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.relink(body, d, "", "");
        vm.prank(newOwner);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.relink(body, d, "", "");

        assertEq(factory.identityOwnerOf(body), idOwner);
        assertEq(factory.relinkNonce(body), 0);
        assertEq(_linked(), address(0));

        // Both together.
        vm.prank(stranger);
        factory.relink(body, d, ownerSig, guardianSig);
        assertEq(_linked(), body);
    }

    /// The identity's owner is the registry's answer, never the caller's: a wallet that does not
    /// hold the identity cannot approve for it, even with the guardian's approval.
    function test_relink_ownerIsReadFromTheRegistry() public {
        _point(body);
        _transfer(newOwner);
        address impostor = vm.addr(0xBAD);
        uint256 d = _deadline();

        // A message naming the impostor as the identity's owner, signed by it and by the guardian.
        bytes32 impostorDigest = factory.relinkDigest(body, agentId, impostor, 0, d);
        _expectRefused(body, d, _sign(0xBAD, impostorDigest), _sign(guardianPk, impostorDigest));
        // The impostor's signature over the message that names the registry's owner.
        bytes32 digest = factory.relinkDigest(body, agentId, newOwner, 0, d);
        bytes memory guardianSig = _sign(guardianPk, digest);
        _expectRefused(body, d, _sign(0xBAD, digest), guardianSig);
        // The impostor's own call.
        vm.prank(impostor);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.relink(body, d, "", guardianSig);

        assertEq(factory.identityOwnerOf(body), idOwner);
        assertEq(_linked(), address(0));

        // The registry's owner approves.
        vm.prank(newOwner);
        factory.relink(body, d, "", guardianSig);
        assertEq(factory.identityOwnerOf(body), newOwner);
        assertEq(_linked(), body);
    }

    /// One wallet that is both the identity's owner and the guardian signs once, and the same
    /// signature is sent for both.
    function test_relink_sameWalletIsOwnerAndGuardian_oneSignatureTwice() public {
        uint256 walletPk = 0xB2;
        address wallet = vm.addr(walletPk);
        address b = _ownersWalletMovesTo(walletPk);

        uint256 d = _deadline();
        bytes memory sig = _sign(walletPk, factory.relinkDigest(b, agentId, wallet, 1, d));
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyRelinked(b, agentId, idOwner, wallet);
        vm.prank(stranger);
        factory.relink(b, d, sig, sig);

        assertEq(_linked(), b);
        assertEq(factory.identityOwnerOf(b), wallet);
        assertEq(factory.relinkNonce(b), 2);
    }

    /// One wallet that is both the identity's owner and the guardian re-links by one plain call
    /// with two empty signatures. No other caller can.
    function test_relink_sameWalletIsOwnerAndGuardian_onePlainCallTwoEmptySignatures() public {
        address wallet = vm.addr(0xB2);
        address b = _ownersWalletMovesTo(0xB2);

        uint256 d = _deadline();
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.relink(b, d, "", "");
        // The wallet the identity and the guardianship left is neither of the two now.
        vm.prank(idOwner);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.relink(b, d, "", "");

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyRelinked(b, agentId, idOwner, wallet);
        vm.prank(wallet);
        factory.relink(b, d, "", "");

        assertEq(_linked(), b);
        assertEq(factory.identityOwnerOf(b), wallet);
        assertEq(factory.relinkNonce(b), 2);
    }

    /// A guardian that is a contract with no signing feature approves by a plain call, with the
    /// identity's owner's signature. Nobody else approves for it.
    function test_relink_byDirectCallOfContractGuardian() public {
        MockForwarder current = new MockForwarder();
        address b = _createForCallOnlyGuardian(address(current), _now() + 2 hours);
        _point(b);
        assertEq(_linked(), b);
        _transfer(newOwner);
        assertEq(_linked(), address(0));

        uint256 d = _deadline();
        bytes32 digest = factory.relinkDigest(b, agentId, newOwner, 0, d);
        bytes memory ownerSig = _sign(newOwnerPk, digest);
        // Nobody else approves for the guardian, with or without bytes that look like a signature.
        _expectRefused(b, d, ownerSig, _sign(0xBAD, digest));
        _expectRefused(b, d, ownerSig, "");
        vm.prank(newOwner);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.relink(b, d, "", "");

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyRelinked(b, agentId, idOwner, newOwner);
        current.forward(address(factory), abi.encodeCall(LegalBodyFactory.relink, (b, d, ownerSig, bytes(""))));
        assertEq(_linked(), b);
        assertEq(factory.identityOwnerOf(b), newOwner);
        assertEq(factory.relinkNonce(b), 1);
    }

    /// The identity moves to a contract wallet that signs by ERC-1271. Its signature, with the
    /// guardian's, re-links the body when a stranger sends them; a signature its signer did not
    /// make is refused.
    function test_relink_erc1271IdentityOwnerSigns() public {
        uint256 walletSignerPk = 0xD00D;
        MockERC1271Wallet wallet = new MockERC1271Wallet(vm.addr(walletSignerPk));
        _point(body);
        _transfer(address(wallet));
        assertEq(_linked(), address(0));

        uint256 d = _deadline();
        bytes32 digest = factory.relinkDigest(body, agentId, address(wallet), 0, d);
        bytes memory guardianSig = _sign(guardianPk, digest);
        _expectRefused(body, d, _sign(0xBAD, digest), guardianSig);

        bytes memory walletSig = _sign(walletSignerPk, digest);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyRelinked(body, agentId, idOwner, address(wallet));
        vm.prank(stranger);
        factory.relink(body, d, walletSig, guardianSig);
        assertEq(_linked(), body);
        assertEq(factory.identityOwnerOf(body), address(wallet));
        assertEq(factory.relinkNonce(body), 1);
    }

    /// A re-link is refused when the registry already names the recorded owner, so it never uses
    /// a nonce for nothing. An identity that moves away and comes back without a re-link is
    /// linked again by itself.
    function test_relink_sameOwnerRefused() public {
        _point(body);
        uint256 d = _deadline();
        bytes32 digest = factory.relinkDigest(body, agentId, idOwner, 0, d);
        bytes memory ownerSig = _sign(ownerPk, digest);
        bytes memory guardianSig = _sign(guardianPk, digest);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.SameIdentityOwner.selector);
        factory.relink(body, d, ownerSig, guardianSig);

        _transfer(newOwner);
        assertEq(_linked(), address(0));
        _transfer(idOwner);
        assertEq(_linked(), body, "back with the recorded owner: linked again");
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.SameIdentityOwner.selector);
        factory.relink(body, d, ownerSig, guardianSig);
        vm.prank(idOwner);
        vm.expectRevert(LegalBodyFactory.SameIdentityOwner.selector);
        factory.relink(body, d, "", guardianSig);
        assertEq(factory.relinkNonce(body), 0);
    }

    /// Approvals that were used cannot be used again, even within their deadline and when the
    /// identity is back where they named it.
    function test_relink_replayRefused() public {
        _point(body);
        _transfer(newOwner);
        uint256 d = _deadline();
        bytes32 digest = factory.relinkDigest(body, agentId, newOwner, 0, d);
        bytes memory ownerSig = _sign(newOwnerPk, digest);
        bytes memory guardianSig = _sign(guardianPk, digest);
        vm.prank(stranger);
        factory.relink(body, d, ownerSig, guardianSig);

        // Sent again at once: the record already names that owner.
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.SameIdentityOwner.selector);
        factory.relink(body, d, ownerSig, guardianSig);

        // The identity goes back and its first owner re-links; then it moves to the new owner
        // again. The first approvals name that owner and are within their deadline: they are
        // spent all the same.
        _transfer(idOwner);
        _relinkBySig(body, ownerPk, guardianPk);
        assertEq(factory.relinkNonce(body), 2);
        _transfer(newOwner);
        _expectRefused(body, d, ownerSig, guardianSig);
        assertEq(factory.identityOwnerOf(body), idOwner);

        // Fresh approvals over the nonce now.
        _relinkBySig(body, newOwnerPk, guardianPk);
        assertEq(factory.identityOwnerOf(body), newOwner);
        assertEq(factory.relinkNonce(body), 3);
        assertEq(_linked(), body);
    }

    /// A completed change of guardian uses up the re-link nonce: approvals given before it
    /// completed are void, the new guardian's included.
    function test_relink_signatureFromBeforeAGuardianChangeRefused() public {
        _point(body);
        _transfer(newOwner);
        _scheduleChange(body, guardianPk, newGuardianPk);
        vm.warp(_changeAt(body));

        uint256 d = _deadline();
        bytes32 before = factory.relinkDigest(body, agentId, newOwner, 0, d);
        bytes memory ownerSig = _sign(newOwnerPk, before);
        bytes memory oldGuardianSig = _sign(guardianPk, before);
        bytes memory newGuardianSig = _sign(newGuardianPk, before);

        vm.prank(stranger);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), newGuardian);
        assertEq(factory.relinkNonce(body), 1);

        _expectRefused(body, d, ownerSig, oldGuardianSig);
        _expectRefused(body, d, ownerSig, newGuardianSig);
        // Over the nonce now, the old guardian's approval no longer counts.
        bytes32 digest = factory.relinkDigest(body, agentId, newOwner, 1, d);
        _expectRefused(body, d, _sign(newOwnerPk, digest), _sign(guardianPk, digest));
        assertEq(factory.identityOwnerOf(body), idOwner);

        _relinkBySig(body, newOwnerPk, newGuardianPk);
        assertEq(factory.identityOwnerOf(body), newOwner);
        assertEq(factory.relinkNonce(body), 2);
        assertEq(_linked(), body);
    }

    /// The same, one re-link later, so the change completes at a re-link nonce of 1, not 0. The
    /// new guardian approved a re-link over that nonce before it took over; the completed change
    /// moves the nonce to 2, so that approval is void. A fresh pair over the nonce now works.
    function test_relink_signatureFromBeforeAGuardianChangeRefused_afterAnEarlierRelink() public {
        _point(body);
        _transfer(newOwner);
        _relinkBySig(body, newOwnerPk, guardianPk);
        assertEq(factory.relinkNonce(body), 1);
        assertEq(_linked(), body);

        _transfer(idOwner);
        assertEq(_linked(), address(0), "the identity moved again: not linked");
        _scheduleChange(body, guardianPk, newGuardianPk);
        vm.warp(_changeAt(body));

        uint256 d = _deadline();
        bytes32 before = factory.relinkDigest(body, agentId, idOwner, 1, d);
        bytes memory ownerSig = _sign(ownerPk, before);
        bytes memory newGuardianSig = _sign(newGuardianPk, before);

        vm.prank(stranger);
        factory.executeGuardianChange(body);
        assertEq(_recordedGuardian(body), newGuardian);
        assertEq(factory.relinkNonce(body), 2, "the completed change adds one to the re-link nonce");

        _expectRefused(body, d, ownerSig, newGuardianSig);
        assertEq(factory.identityOwnerOf(body), newOwner);

        _relinkBySig(body, ownerPk, newGuardianPk);
        assertEq(factory.identityOwnerOf(body), idOwner);
        assertEq(factory.relinkNonce(body), 3);
        assertEq(_linked(), body);
    }

    /// The identity goes from A to B and back to A, re-linked each time: B's by signatures a
    /// stranger sends, A's by A's own call with the guardian's signature.
    function test_relink_awayAndBack() public {
        _point(body);
        _transfer(newOwner);
        _relinkBySig(body, newOwnerPk, guardianPk);
        assertEq(_linked(), body);
        assertEq(factory.identityOwnerOf(body), newOwner);

        _transfer(idOwner);
        assertEq(_linked(), address(0), "the record names the owner the identity left");

        uint256 d = _deadline();
        bytes memory guardianSig = _sign(guardianPk, factory.relinkDigest(body, agentId, idOwner, 1, d));
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyRelinked(body, agentId, newOwner, idOwner);
        vm.prank(idOwner);
        factory.relink(body, d, "", guardianSig);

        assertEq(_linked(), body);
        assertEq(factory.identityOwnerOf(body), idOwner);
        assertEq(factory.relinkNonce(body), 2);
    }

    /// A re-link keeps the agent the body names. A pointer copied onto another identity of the new
    /// owner does not link, and a re-link is approved by the owner of the body's own agent, not by
    /// the owner of another.
    function test_relink_neverPointsAtAnotherAgent() public {
        _point(body);
        _transfer(newOwner);
        _relinkBySig(body, newOwnerPk, guardianPk);
        assertEq(_linked(), body);

        vm.prank(newOwner);
        uint256 otherId = registry.register("ipfs://other");
        bytes memory pointer = factory.encodePointer(body);
        vm.prank(newOwner);
        registry.setMetadata(otherId, "legalBody", pointer);
        assertEq(factory.linkedLegalBody(otherId), address(0), "the body names its own agent");
        assertEq(LegalBody(body).agentId(), agentId);

        // The body's identity leaves the new owner, who keeps the other one: it cannot re-link.
        _transfer(idOwner);
        uint256 d = _deadline();
        bytes32 digest = factory.relinkDigest(body, otherId, newOwner, 1, d);
        _expectRefused(body, d, _sign(newOwnerPk, digest), _sign(guardianPk, digest));
        digest = factory.relinkDigest(body, agentId, newOwner, 1, d);
        bytes memory guardianSig = _sign(guardianPk, digest);
        _expectRefused(body, d, _sign(newOwnerPk, digest), guardianSig);
        vm.prank(newOwner);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.relink(body, d, "", guardianSig);
        assertEq(factory.linkedLegalBody(otherId), address(0));
        assertEq(_linked(), address(0));
    }

    /// A body winding down, and then dissolved, is re-linked as any other: the record changes and
    /// the body stays unlinked, since it is not Active.
    function test_relink_onADissolvedBody() public {
        _point(body);
        vm.prank(guardian);
        LegalBody(body).initiateDissolution();

        _transfer(newOwner);
        _relinkBySig(body, newOwnerPk, guardianPk);
        assertEq(factory.identityOwnerOf(body), newOwner, "re-linked while winding down");
        assertEq(_linked(), address(0), "winding down is not linked");

        vm.warp(_now() + DELAY);
        vm.prank(guardian);
        LegalBody(body).finalizeDissolution();
        assertEq(uint8(LegalBody(body).status()), uint8(ILegalBody.Status.Dissolved));

        address heir = makeAddr("heir");
        _transfer(heir);
        uint256 d = _deadline();
        bytes memory guardianSig = _sign(guardianPk, factory.relinkDigest(body, agentId, heir, 1, d));
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyRelinked(body, agentId, newOwner, heir);
        vm.prank(heir);
        factory.relink(body, d, "", guardianSig);
        assertEq(factory.identityOwnerOf(body), heir, "re-linked once dissolved");
        assertEq(factory.relinkNonce(body), 2);
        assertEq(_linked(), address(0), "a dissolved body is not linked");
    }

    /// A body whose code no longer answers its agent cannot be re-linked: the factory cannot know
    /// which identity's owner to ask.
    function test_relink_unreadableBody() public {
        _point(body);
        _publish(address(new LegalBodySwitchedUnreadableMock()));
        _upgrade(body, 2);
        LegalBodySwitchedUnreadableMock(body).switchOnFault();
        _transfer(newOwner);

        uint256 d = _deadline();
        bytes32 digest = factory.relinkDigest(body, agentId, newOwner, 0, d);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.UnreadableBody.selector, body));
        factory.relink(body, d, _sign(newOwnerPk, digest), _sign(guardianPk, digest));
        assertEq(factory.identityOwnerOf(body), idOwner);
        assertEq(factory.relinkNonce(body), 0);
    }

    /// The checks before the approvals: a body of this factory, then a deadline within the window.
    function test_relink_refusesForeignBodiesAndBadDeadlines() public {
        _transfer(newOwner);
        uint256 t = _now();
        vm.prank(newOwner);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotLegalBody.selector, address(impl)));
        factory.relink(address(impl), t + 1 hours, "", "");
        vm.prank(newOwner);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotLegalBody.selector, stranger));
        factory.relink(stranger, t - 1, "", "");

        bytes memory guardianSig = _sign(guardianPk, factory.relinkDigest(body, agentId, newOwner, 0, t - 1));
        vm.prank(newOwner);
        vm.expectRevert(LegalBodyFactory.BadDeadline.selector);
        factory.relink(body, t - 1, "", guardianSig);
        uint256 far = t + factory.MAX_SIGNATURE_WINDOW() + 1;
        guardianSig = _sign(guardianPk, factory.relinkDigest(body, agentId, newOwner, 0, far));
        vm.prank(newOwner);
        vm.expectRevert(LegalBodyFactory.BadDeadline.selector);
        factory.relink(body, far, "", guardianSig);

        // A deadline at this very second is still good.
        guardianSig = _sign(guardianPk, factory.relinkDigest(body, agentId, newOwner, 0, t));
        vm.prank(newOwner);
        factory.relink(body, t, "", guardianSig);
        assertEq(factory.identityOwnerOf(body), newOwner);
    }

    // ------------------------------------------------------------------
    // The link check
    // ------------------------------------------------------------------

    /// The body on a version whose reads of its agent and registrar revert: the link check says
    /// not linked and does not revert.
    function test_linked_neverRevertsOnAnUnreadableBody() public {
        LegalBodySwitchedUnreadableMock unreadable = new LegalBodySwitchedUnreadableMock();
        // On the logic contract itself the two reads answer, so it can be published.
        assertEq(unreadable.registrar(), address(0));
        assertEq(unreadable.agentId(), 0);
        _publish(address(unreadable));

        _point(body);
        assertEq(_linked(), body);
        _upgrade(body, 2);
        LegalBodySwitchedUnreadableMock(body).switchOnFault();
        // Through the body, both reads revert.
        vm.expectRevert(LegalBodySwitchedUnreadableMock.Unreadable.selector);
        LegalBodySwitchedUnreadableMock(body).agentId();
        vm.expectRevert(LegalBodySwitchedUnreadableMock.Unreadable.selector);
        LegalBodySwitchedUnreadableMock(body).registrar();
        // The body still reports Active: "not linked" comes from the guarded read of its agent.
        assertEq(uint8(LegalBodySwitchedUnreadableMock(body).status()), uint8(ILegalBody.Status.Active));

        assertEq(_linked(), address(0));
    }

    /// Each read of the body is taken only as one 32-byte word: a read that reverts, or answers
    /// shorter or longer, means not linked, and so does a registrar word with bits above the
    /// address.
    function test_linked_takesOnlyOneWellFormedWord() public {
        _point(body);
        assertEq(_linked(), body);

        bytes4[3] memory getters =
            [ILegalBody.agentId.selector, ILegalBody.status.selector, ILegalBody.registrar.selector];
        for (uint256 i = 0; i < getters.length; i++) {
            bytes memory call = abi.encodeWithSelector(getters[i]);
            vm.mockCallRevert(body, call, "");
            assertEq(_linked(), address(0), "a read that reverts");
            vm.clearMockedCalls();
            assertEq(_linked(), body);

            (bool ok, bytes memory word) = body.staticcall(call);
            assertTrue(ok);
            assertEq(word.length, 32);
            vm.mockCall(body, call, abi.encodePacked(word, uint256(0)));
            assertEq(_linked(), address(0), "a longer answer");
            vm.clearMockedCalls();
            vm.mockCall(body, call, abi.encodePacked(bytes31(bytes32(word) << 8)));
            assertEq(_linked(), address(0), "a shorter answer");
            vm.clearMockedCalls();
            assertEq(_linked(), body);
        }

        vm.mockCall(
            body,
            abi.encodeWithSelector(ILegalBody.registrar.selector),
            abi.encode(uint256(uint160(address(factory))) | (uint256(1) << 200))
        );
        assertEq(_linked(), address(0), "a registrar word with bits above the address");
        vm.clearMockedCalls();
        assertEq(_linked(), body);
    }

    /// A body handed to another registrar by a later version still names its agent and is Active,
    /// and is not linked here.
    function test_linked_registrarMovedMeansNotLinked() public {
        _point(body);
        assertEq(_linked(), body);
        address laterFactory = makeAddr("laterFactory");
        _publish(address(new LegalBodyMovesRegistrarMock(laterFactory)));
        _upgrade(body, 2);

        assertEq(LegalBody(body).registrar(), laterFactory);
        assertEq(LegalBody(body).agentId(), agentId);
        assertEq(uint8(LegalBody(body).status()), uint8(ILegalBody.Status.Active));
        assertEq(factory.identityOwnerOf(body), idOwner);
        assertEq(_linked(), address(0));
    }
}
