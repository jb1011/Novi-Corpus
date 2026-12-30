// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LegalBody} from "../src/LegalBody.sol";
import {LegalBodyFactory} from "../src/LegalBodyFactory.sol";
import {ILegalBody} from "../src/interfaces/ILegalBody.sol";
import {LegalBodyUpgradeTestBase} from "./helpers/LegalBodyUpgradeBase.sol";
import {
    LegalBodyV2Mock,
    LegalBodyV3Mock,
    LegalBodyFaultyMock,
    LegalBodyChangesAgentMock,
    LegalBodyChangesFingerprintMock,
    LegalBodyMovesRegistrarMock,
    LegalBodyNumberedMock,
    LegalBodyReadsFactoryMock,
    LegalBodyUnreadableMock
} from "./mocks/LegalBodyVersions.sol";
import {MockERC1271Wallet} from "./mocks/MockERC1271Wallet.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @dev The guardian's adoption at creation: the words it signs, what the signature binds, the
///      limits on its age, its words and the agent's key, one adoption for one body, and the
///      version of the code a body starts on.
contract LegalBodyAdoptionTest is LegalBodyUpgradeTestBase {
    bytes32 internal constant ADOPTION_TYPE = keccak256(
        "LegalBodyAdoption(string statement,uint256 agentId,address agentKey,address guardian,uint256 amendmentDelay,bytes32 operatingAgreementHash,uint256 version,address implementation,uint256 issuedAt)"
    );

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    /// @dev `pk`'s signature over an adoption with these fields.
    function _signAdoption(
        uint256 pk,
        LegalBodyFactory.Link memory link,
        string memory words,
        address key,
        uint256 version,
        address implementation_,
        uint256 issuedAt
    ) internal view returns (bytes memory) {
        return _sign(pk, factory.adoptionDigest(link, words, key, version, implementation_, issuedAt));
    }

    /// @dev `pk`'s adoption of `link` with these words and agent key, on the listed `version`.
    function _adoptionOf(
        uint256 pk,
        LegalBodyFactory.Link memory link,
        string memory words,
        address key,
        uint256 version,
        uint256 issuedAt
    ) internal view returns (LegalBodyFactory.Adoption memory) {
        address implementation_ = factory.versionInfo(version).implementation;
        return LegalBodyFactory.Adoption({
            statement: words,
            agentKey: key,
            version: version,
            issuedAt: issuedAt,
            signature: _signAdoption(pk, link, words, key, version, implementation_, issuedAt)
        });
    }

    /// @dev The digest of `adoption` for `link`, as the factory computes it.
    function _adoptionDigestOf(LegalBodyFactory.Link memory link, LegalBodyFactory.Adoption memory adoption)
        internal
        view
        returns (bytes32)
    {
        address implementation_ = factory.versionInfo(adoption.version).implementation;
        return factory.adoptionDigest(
            link, adoption.statement, adoption.agentKey, adoption.version, implementation_, adoption.issuedAt
        );
    }

    function _linkDigestOf(LegalBodyFactory.Link memory link) internal view returns (bytes32) {
        return factory.linkDigest(
            link.agentId, link.guardian, link.amendmentDelay, link.operatingAgreementHash, link.deadline
        );
    }

    /// @dev The factory's owner sends `link`, signed by the identity owner, with `adoption`.
    function _send(LegalBodyFactory.Link memory link, LegalBodyFactory.Adoption memory adoption)
        internal
        returns (address body)
    {
        bytes memory linkSig = _signLinkOf(ownerPk, link);
        vm.prank(novi);
        body = factory.createLegalBody(link, linkSig, adoption);
    }

    /// @dev The fixture's body for `deadline`, adopted on `version` by the guardian at `issuedAt`.
    ///      Tests that warp take the time from `vm.getBlockTimestamp()` and pass it explicitly:
    ///      under the IR pipeline the optimizer may move a `block.timestamp` read, or an
    ///      expression built on it, across a `vm.warp`.
    function _createSignedAt(uint256 issuedAt, uint256 deadline, uint256 version) internal returns (address) {
        LegalBodyFactory.Link memory link = _link(deadline);
        return _send(link, _adoption(guardianPk, link, version, issuedAt));
    }

    /// @dev The factory's owner sends `link`, signed by the identity owner, with `adoption`, and
    ///      expects `err`.
    function _expectRefused(
        LegalBodyFactory.Link memory link,
        LegalBodyFactory.Adoption memory adoption,
        bytes memory err
    ) internal {
        bytes memory linkSig = _signLinkOf(ownerPk, link);
        vm.prank(novi);
        vm.expectRevert(err);
        factory.createLegalBody(link, linkSig, adoption);
    }

    function _domainSeparator() internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes("Novi LegalBodyFactory")),
                keccak256(bytes("1")),
                block.chainid,
                address(factory)
            )
        );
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

    // ------------------------------------------------------------------
    // The typed message
    // ------------------------------------------------------------------

    function test_adoptionDigest_matchesIndependentEncoding() public view {
        uint256 deadline = block.timestamp + 1 hours;
        uint256 issuedAt = block.timestamp - 1 days;
        LegalBodyFactory.Link memory link = _link(deadline);
        bytes32 structHash = keccak256(
            abi.encode(
                ADOPTION_TYPE,
                keccak256(bytes(WORDS)),
                agentId,
                agentKey,
                guardian,
                DELAY,
                OA,
                uint256(1),
                address(impl),
                issuedAt
            )
        );
        bytes32 expected = keccak256(abi.encodePacked("\x19\x01", _domainSeparator(), structHash));
        assertEq(factory.adoptionDigest(link, WORDS, agentKey, 1, address(impl), issuedAt), expected);
        assertEq(factory.ADOPTION_TYPEHASH(), ADOPTION_TYPE);
        // The link's deadline is not part of the adoption.
        link.deadline = deadline + 1;
        assertEq(factory.adoptionDigest(link, WORDS, agentKey, 1, address(impl), issuedAt), expected);
    }

    // ------------------------------------------------------------------
    // What is recorded
    // ------------------------------------------------------------------

    function test_create_emitsWordsAndBothSignatures() public {
        uint256 deadline = block.timestamp + 1 hours;
        LegalBodyFactory.Link memory link = _link(deadline);
        bytes memory linkSig = _signLinkOf(ownerPk, link);
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, link, 1, block.timestamp);
        bytes32 linkDigest = _linkDigestOf(link);
        bytes32 adoptionDigest = factory.adoptionDigest(link, WORDS, agentKey, 1, address(impl), block.timestamp);
        address predicted = factory.predictLegalBody(linkDigest);

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyCreated(
            agentId, predicted, idOwner, guardian, linkDigest, DELAY, OA, deadline, linkSig, 1, 0
        );
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyAdopted(
            predicted, guardian, agentKey, adoptionDigest, WORDS, 1, address(impl), block.timestamp, adoption.signature
        );
        vm.prank(novi);
        address body = factory.createLegalBody(link, linkSig, adoption);

        assertEq(body, predicted);
        // Anyone can check the guardian's signature again from the event alone.
        assertEq(ECDSA.recover(adoptionDigest, adoption.signature), guardian);
        assertTrue(factory.adoptionUsed(adoptionDigest));
    }

    function test_identityOwnerOf_andCreatedAt() public {
        uint256 t = vm.getBlockTimestamp() + 3 days;
        vm.warp(t);
        address body = _createSignedAt(t, t + 1 hours, 1);
        (address identityOwner, uint64 createdAt, bool disavowed) = factory.linkRecord(body);
        assertEq(identityOwner, idOwner);
        assertEq(createdAt, t);
        assertFalse(disavowed);
        assertEq(factory.identityOwnerOf(body), idOwner);
        assertTrue(factory.isLegalBody(body));

        (identityOwner, createdAt, disavowed) = factory.linkRecord(address(0xB0D1));
        assertEq(identityOwner, address(0));
        assertEq(createdAt, 0);
        assertFalse(disavowed);
        assertEq(factory.identityOwnerOf(address(0xB0D1)), address(0));
        assertFalse(factory.isLegalBody(address(0xB0D1)));
    }

    /// @dev Expects the next creation event to carry this link and this place in the thread.
    function _expectCreated(LegalBodyFactory.Link memory link, bytes memory linkSig, uint64 number, uint64 previous)
        internal
    {
        bytes32 linkDigest = _linkDigestOf(link);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyCreated(
            link.agentId,
            factory.predictLegalBody(linkDigest),
            idOwner,
            link.guardian,
            linkDigest,
            link.amendmentDelay,
            link.operatingAgreementHash,
            link.deadline,
            linkSig,
            number,
            previous
        );
    }

    /// Each creation names its number and the block of the creation before it, so anyone can
    /// walk back from the last one and list every body of this factory.
    function test_creationThread_listsEveryBody() public {
        assertEq(factory.creationCount(), 0);
        assertEq(factory.lastCreationBlock(), 0);
        uint64[3] memory blocks = [uint64(10), 10, 30];
        uint64[3] memory previous = [uint64(0), 10, 10];
        for (uint256 i = 0; i < 3; i++) {
            vm.roll(blocks[i]);
            LegalBodyFactory.Link memory link = _link(block.timestamp + 1 hours + i);
            bytes memory linkSig = _signLinkOf(ownerPk, link);
            LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, link, 1, block.timestamp - i);
            // forge-lint: disable-next-line(unsafe-typecast)
            _expectCreated(link, linkSig, uint64(i + 1), previous[i]);
            vm.prank(novi);
            factory.createLegalBody(link, linkSig, adoption);
        }
        assertEq(factory.creationCount(), 3);
        assertEq(factory.lastCreationBlock(), 30);
    }

    // ------------------------------------------------------------------
    // The guardian's signature
    // ------------------------------------------------------------------

    /// The guardian signs with one field changed and the true values are sent: each is refused.
    function test_create_everyAdoptedFieldIsBinding() public {
        uint256 t = vm.getBlockTimestamp();
        LegalBodyFactory.Link memory link = _link(t + 1 hours);
        LegalBodyFactory.Link memory changed;
        bytes[] memory sigs = new bytes[](9);

        changed = _link(t + 1 hours);
        changed.agentId = agentId + 1;
        sigs[0] = _signAdoption(guardianPk, changed, WORDS, agentKey, 1, address(impl), t);
        sigs[1] = _signAdoption(guardianPk, link, WORDS, makeAddr("otherAgentKey"), 1, address(impl), t);
        changed = _link(t + 1 hours);
        changed.guardian = makeAddr("otherGuardian");
        sigs[2] = _signAdoption(guardianPk, changed, WORDS, agentKey, 1, address(impl), t);
        changed = _link(t + 1 hours);
        changed.amendmentDelay = DELAY + 1;
        sigs[3] = _signAdoption(guardianPk, changed, WORDS, agentKey, 1, address(impl), t);
        changed = _link(t + 1 hours);
        changed.operatingAgreementHash = keccak256("other-oa");
        sigs[4] = _signAdoption(guardianPk, changed, WORDS, agentKey, 1, address(impl), t);
        sigs[5] = _signAdoption(guardianPk, link, WORDS, agentKey, 2, address(impl), t);
        sigs[6] = _signAdoption(guardianPk, link, WORDS, agentKey, 1, makeAddr("otherImplementation"), t);
        sigs[7] = _signAdoption(guardianPk, link, WORDS, agentKey, 1, address(impl), t - 1);
        bytes memory oneByteOff = bytes(WORDS);
        oneByteOff[0] = "i";
        sigs[8] = _signAdoption(guardianPk, link, string(oneByteOff), agentKey, 1, address(impl), t);

        for (uint256 i = 0; i < sigs.length; i++) {
            LegalBodyFactory.Adoption memory adoption = LegalBodyFactory.Adoption({
                statement: WORDS, agentKey: agentKey, version: 1, issuedAt: t, signature: sigs[i]
            });
            _expectRefused(link, adoption, abi.encodeWithSelector(LegalBodyFactory.BadAdoptionSignature.selector));
        }
        // The true signature over the true values is accepted.
        address body = _send(link, _adoption(guardianPk, link, 1, t));
        assertTrue(factory.isLegalBody(body));
    }

    function test_create_adoptionBySomeoneElseRefused() public {
        LegalBodyFactory.Link memory link = _link(block.timestamp + 1 hours);
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.BadAdoptionSignature.selector);
        // The identity owner and the agent's own key cannot adopt for the guardian.
        _expectRefused(link, _adoption(ownerPk, link, 1, block.timestamp), err);
        _expectRefused(link, _adoption(agentKeyPk, link, 1, block.timestamp), err);
        // An empty signature is no adoption: the sender is the factory's owner, never the guardian.
        LegalBodyFactory.Adoption memory empty = _adoption(guardianPk, link, 1, block.timestamp);
        empty.signature = "";
        _expectRefused(link, empty, err);
    }

    function test_create_erc1271Guardian() public {
        uint256 walletPk = 0xD00D;
        MockERC1271Wallet wallet = new MockERC1271Wallet(vm.addr(walletPk));
        uint256 t = vm.getBlockTimestamp();
        LegalBodyFactory.Link memory link = _linkOf(agentId, address(wallet), DELAY, OA, t + 1 hours);
        address body = _send(link, _adoption(walletPk, link, 1, t));
        assertEq(LegalBody(body).guardian(), address(wallet));
        (address recorded,,) = factory.bodyRecord(body);
        assertEq(recorded, address(wallet));

        vm.prank(vm.addr(walletPk));
        wallet.setRefuseAll(true);
        vm.warp(t + 1);
        link = _linkOf(agentId, address(wallet), DELAY, OA, t + 2 hours);
        _expectRefused(
            link,
            _adoption(walletPk, link, 1, t + 1),
            abi.encodeWithSelector(LegalBodyFactory.BadAdoptionSignature.selector)
        );
    }

    // ------------------------------------------------------------------
    // Limits: age, words, agent key, one body
    // ------------------------------------------------------------------

    function test_create_adoptionAgeEdges() public {
        uint256 now_ = block.timestamp;
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.BadAdoptionTime.selector);
        LegalBodyFactory.Link memory link = _link(now_ + 1 hours);
        _expectRefused(link, _adoption(guardianPk, link, 1, now_ + 1), err);
        _send(link, _adoption(guardianPk, link, 1, now_));

        link = _link(now_ + 2 hours);
        _send(link, _adoption(guardianPk, link, 1, now_ - 7 days));

        link = _link(now_ + 3 hours);
        _expectRefused(link, _adoption(guardianPk, link, 1, now_ - 7 days - 1), err);
        assertEq(factory.MAX_ADOPTION_AGE(), 7 days);
    }

    /// An adoption signed long ago is refused with the age error, however long ago: signed at
    /// time 0, at time 1, and at half the time now. The edges above only go one second past the
    /// limit.
    function test_create_adoptionSignedLongAgoRefused() public {
        uint256 t = vm.getBlockTimestamp();
        assertGt(t, 14 days);
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.BadAdoptionTime.selector);
        uint256[3] memory signedAt = [uint256(0), 1, t / 2];
        for (uint256 i = 0; i < signedAt.length; i++) {
            LegalBodyFactory.Link memory link = _link(t + 1 hours + i);
            _expectRefused(link, _adoption(guardianPk, link, 1, signedAt[i]), err);
        }
    }

    /// The limit is in bytes: 1,024 two-byte characters are exactly the limit.
    function test_create_statementLimits() public {
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.BadStatement.selector);
        LegalBodyFactory.Link memory link = _link(block.timestamp + 1 hours);
        _expectRefused(link, _adoptionOf(guardianPk, link, "", agentKey, 1, block.timestamp), err);

        string memory atLimit = _statementOfBytes(2048);
        assertEq(bytes(atLimit).length, 2048);
        assertEq(bytes(atLimit)[2046], bytes1(0xC3));
        assertEq(bytes(atLimit)[2047], bytes1(0xA9));
        address body = _send(link, _adoptionOf(guardianPk, link, atLimit, agentKey, 1, block.timestamp));
        assertTrue(factory.isLegalBody(body));

        string memory overLimit = _statementOfBytes(2049);
        assertEq(bytes(overLimit).length, 2049);
        link = _link(block.timestamp + 2 hours);
        _expectRefused(link, _adoptionOf(guardianPk, link, overLimit, agentKey, 1, block.timestamp), err);
        assertEq(factory.MAX_STATEMENT_BYTES(), 2048);
    }

    function test_create_agentKeyRefusals() public {
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.BadAgentKey.selector);
        LegalBodyFactory.Link memory link = _link(block.timestamp + 1 hours);
        _expectRefused(link, _adoptionOf(guardianPk, link, WORDS, address(0), 1, block.timestamp), err);
        _expectRefused(link, _adoptionOf(guardianPk, link, WORDS, guardian, 1, block.timestamp), err);

        LegalBodyFactory.Adoption memory adoption = _adoptionOf(guardianPk, link, WORDS, idOwner, 1, block.timestamp);
        vm.expectEmit(false, true, true, false, address(factory));
        emit LegalBodyFactory.LegalBodyAdopted(address(0), guardian, idOwner, bytes32(0), "", 0, address(0), 0, "");
        address body = _send(link, adoption);
        assertTrue(factory.isLegalBody(body), "the identity owner's address may be the agent's key");
    }

    function test_create_oneAdoptionOneBody() public {
        uint256 t = vm.getBlockTimestamp();
        LegalBodyFactory.Link memory first = _link(t + 1 hours);
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, first, 1, t);
        address body = _send(first, adoption);

        // A second link with another deadline: the adoption does not name the deadline, so the
        // same adoption would fit it, and is refused.
        LegalBodyFactory.Link memory second = _link(t + 2 hours);
        assertEq(_adoptionDigestOf(second, adoption), _adoptionDigestOf(first, adoption));
        _expectRefused(second, adoption, abi.encodeWithSelector(LegalBodyFactory.AdoptionAlreadyUsed.selector));

        // The guardian signs again, a second later: a second body.
        vm.warp(t + 1);
        address other = _send(second, _adoption(guardianPk, second, 1, t + 1));
        assertTrue(other != body);
        assertTrue(factory.isLegalBody(other));
    }

    // ------------------------------------------------------------------
    // The order of the checks
    // ------------------------------------------------------------------

    /// The link is checked before the adoption: a bad link sent with a bad adoption (no words)
    /// is refused with the link's error.
    function test_create_linkIsCheckedBeforeTheAdoption() public {
        uint256 t = vm.getBlockTimestamp();

        LegalBodyFactory.Link memory link = _link(t - 1);
        _expectRefused(
            link,
            _adoptionOf(guardianPk, link, "", agentKey, 1, t),
            abi.encodeWithSelector(LegalBodyFactory.BadDeadline.selector)
        );

        link = _linkOf(agentId, guardian, DELAY - 1, OA, t + 1 hours);
        _expectRefused(
            link,
            _adoptionOf(guardianPk, link, "", agentKey, 1, t),
            abi.encodeWithSelector(LegalBodyFactory.BadDelay.selector)
        );

        link = _link(t + 1 hours);
        bytes memory byStranger = _signLinkOf(0xBAD, link);
        LegalBodyFactory.Adoption memory noWords = _adoptionOf(guardianPk, link, "", agentKey, 1, t);
        vm.prank(novi);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector));
        factory.createLegalBody(link, byStranger, noWords);
    }

    /// The adoption's checks run in a fixed order: its age, its words, the agent's key, the
    /// version (listed, not withdrawn, old enough), the signature, and whether it was used. An
    /// adoption with two faults is refused with the earlier one's error.
    function test_create_adoptionChecksRunInOrder() public {
        uint256 t = vm.getBlockTimestamp();
        LegalBodyFactory.Link memory link = _link(t + 1 hours);

        // Too old, and no words.
        _expectRefused(
            link,
            _adoptionOf(guardianPk, link, "", agentKey, 1, t - 7 days - 1),
            abi.encodeWithSelector(LegalBodyFactory.BadAdoptionTime.selector)
        );
        // No words, and no agent key.
        _expectRefused(
            link,
            _adoptionOf(guardianPk, link, "", address(0), 1, t),
            abi.encodeWithSelector(LegalBodyFactory.BadStatement.selector)
        );
        // No agent key, and a version that is not listed.
        LegalBodyFactory.Adoption memory unlisted = LegalBodyFactory.Adoption({
            statement: WORDS,
            agentKey: address(0),
            version: 5,
            issuedAt: t,
            signature: _signAdoption(guardianPk, link, WORDS, address(0), 5, makeAddr("unpublished"), t)
        });
        _expectRefused(link, unlisted, abi.encodeWithSelector(LegalBodyFactory.BadAgentKey.selector));

        // A version withdrawn as soon as it was published, so also too young, signed by the
        // wrong key.
        _publishV2();
        vm.prank(novi);
        factory.withdrawVersion(2);
        _expectRefused(
            link,
            _adoption(ownerPk, link, 2, t),
            abi.encodeWithSelector(LegalBodyFactory.VersionIsWithdrawn.selector, 2)
        );
        // A version too young, signed by the wrong key.
        _publishV3();
        _expectRefused(
            link,
            _adoption(ownerPk, link, 3, t),
            abi.encodeWithSelector(LegalBodyFactory.VersionTooYoung.selector, 3)
        );

        // An adoption already used, sent again on another link it fits, with a bad signature.
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, link, 1, t);
        _send(link, adoption);
        LegalBodyFactory.Link memory other = _link(t + 2 hours);
        assertTrue(factory.adoptionUsed(_adoptionDigestOf(other, adoption)), "the adoption fits and is used");
        adoption.signature = _signAdoption(ownerPk, other, WORDS, agentKey, 1, address(impl), t);
        _expectRefused(other, adoption, abi.encodeWithSelector(LegalBodyFactory.BadAdoptionSignature.selector));
    }

    // ------------------------------------------------------------------
    // The version a body starts on
    // ------------------------------------------------------------------

    function test_create_onVersionTwoAndThree() public {
        LegalBodyV2Mock v2 = _publishV2();
        LegalBodyV3Mock v3 = _publishV3();
        LegalBodyNumberedMock v4 = new LegalBodyNumberedMock(4);
        assertEq(_publish(address(v4)), 4);
        uint256 t = vm.getBlockTimestamp() + 7 days;
        vm.warp(t);

        address b2 = _createSignedAt(t, t + 1 hours, 2);
        address b3 = _createSignedAt(t, t + 2 hours, 3);
        address b4 = _createSignedAt(t, t + 3 hours, 4);

        assertEq(factory.versionOf(b2), 2);
        assertEq(_implementationOf(b2), address(v2));
        assertEq(LegalBody(b2).initializedVersion(), 2);
        assertEq(LegalBodyV2Mock(b2).added(), 42);
        assertEq(LegalBodyV2Mock(b2).migrations(), 1);

        assertEq(factory.versionOf(b3), 3);
        assertEq(_implementationOf(b3), address(v3));
        assertEq(LegalBody(b3).initializedVersion(), 3);
        assertEq(LegalBodyV3Mock(b3).added(), 42, "version 2's step runs for a body that starts on 3");
        assertEq(LegalBodyV3Mock(b3).addedThree(), 7);
        assertEq(LegalBodyV3Mock(b3).migrations(), 1);

        assertEq(factory.versionOf(b4), 4);
        assertEq(_implementationOf(b4), address(v4));
        assertEq(LegalBody(b4).initializedVersion(), 4);
        assertEq(LegalBodyNumberedMock(b4).lastFromVersion(), 1, "the step is told the body leaves version 1");
        assertEq(LegalBodyNumberedMock(b4).migrations(), 1);

        address[3] memory bodies = [b2, b3, b4];
        for (uint256 i = 0; i < bodies.length; i++) {
            LegalBody lb = LegalBody(bodies[i]);
            assertEq(lb.registrar(), address(factory));
            assertEq(lb.guardian(), guardian);
            assertEq(lb.amendmentDelay(), DELAY);
            assertEq(lb.agentId(), agentId);
            assertEq(lb.operatingAgreementHash(), OA);
            assertEq(uint8(lb.status()), uint8(ILegalBody.Status.Active));
            assertEq(lb.recordCount(), 2, "the creation and the move to the start version");
            (address g, uint64 delay, uint32 version) = factory.bodyRecord(bodies[i]);
            assertEq(g, guardian);
            assertEq(delay, DELAY);
            assertEq(version, i + 2);
            assertEq(factory.identityOwnerOf(bodies[i]), idOwner);
        }
    }

    /// The body's address depends on the factory, the link and version 1's creation code only:
    /// one link gives one address, whatever version its guardian adopts.
    function test_create_addressDoesNotDependOnTheStartVersion() public {
        _publishV2();
        _publishV3();
        uint256 t = vm.getBlockTimestamp() + 7 days;
        vm.warp(t);
        LegalBodyFactory.Link memory link = _link(t + 1 hours);
        address predicted = factory.predictLegalBody(_linkDigestOf(link));

        for (uint256 version = 1; version <= 3; version++) {
            uint256 snapshot = vm.snapshotState();
            address body = _send(link, _adoption(guardianPk, link, version, t));
            assertEq(body, predicted);
            assertEq(factory.versionOf(body), version);
            vm.revertToState(snapshot);
        }
    }

    function test_create_versionAgeEdges() public {
        // Version 1 is exempt: a body can start on it at the factory's first second.
        uint256 start = vm.getBlockTimestamp();
        assertEq(factory.versionInfo(1).publishedAt, start);
        address first = _createSignedAt(start, start + 1 hours, 1);
        assertEq(factory.versionOf(first), 1);

        _publishV2();
        uint256 publishedAt = factory.versionInfo(2).publishedAt;
        assertEq(publishedAt, start);
        uint256 t = publishedAt + 7 days - 1;
        vm.warp(t);
        LegalBodyFactory.Link memory link = _link(t + 1 hours);
        _expectRefused(
            link,
            _adoption(guardianPk, link, 2, t),
            abi.encodeWithSelector(LegalBodyFactory.VersionTooYoung.selector, 2)
        );

        t = publishedAt + 7 days;
        vm.warp(t);
        link = _link(t + 1 hours);
        address body = _send(link, _adoption(guardianPk, link, 2, t));
        assertEq(factory.versionOf(body), 2);
        assertEq(factory.MIN_VERSION_AGE(), 7 days);
    }

    /// A later version can be started on at any time once it is seven days old, not only in the
    /// second it turns seven days old: one second after that, and on its thirtieth day.
    function test_create_versionAgeAfterTheSeventhDay() public {
        _publishV2();
        uint256 publishedAt = factory.versionInfo(2).publishedAt;
        uint256[2] memory times = [publishedAt + 7 days + 1, publishedAt + 30 days];
        for (uint256 i = 0; i < times.length; i++) {
            uint256 t = times[i];
            vm.warp(t);
            assertGt(t, publishedAt + factory.MIN_VERSION_AGE());
            address body = _createSignedAt(t, t + 1 hours, 2);
            assertEq(factory.versionOf(body), 2);
        }
    }

    function test_create_onWithdrawnVersionRefused() public {
        _publishV2();
        uint256 t = vm.getBlockTimestamp() + 7 days;
        vm.warp(t);
        vm.prank(novi);
        factory.withdrawVersion(2);
        LegalBodyFactory.Link memory link = _link(t + 1 hours);
        _expectRefused(
            link,
            _adoption(guardianPk, link, 2, t),
            abi.encodeWithSelector(LegalBodyFactory.VersionIsWithdrawn.selector, 2)
        );
    }

    function test_create_onUnknownVersionRefused() public {
        LegalBodyFactory.Link memory link = _link(block.timestamp + 1 hours);
        uint256[2] memory unknown = [uint256(0), 2];
        for (uint256 i = 0; i < unknown.length; i++) {
            address implementation_ = makeAddr("unpublished");
            LegalBodyFactory.Adoption memory adoption = LegalBodyFactory.Adoption({
                statement: WORDS,
                agentKey: agentKey,
                version: unknown[i],
                issuedAt: block.timestamp,
                signature: _signAdoption(guardianPk, link, WORDS, agentKey, unknown[i], implementation_, block.timestamp)
            });
            _expectRefused(link, adoption, abi.encodeWithSelector(LegalBodyFactory.UnknownVersion.selector, unknown[i]));
        }
    }

    function test_create_onVersionWhoseCodeChangedRefused() public {
        LegalBodyV2Mock v2 = _publishV2();
        LegalBodyV3Mock v3 = _publishV3();
        uint256 t = vm.getBlockTimestamp() + 7 days;
        vm.warp(t);
        LegalBodyFactory.Link memory link = _link(t + 1 hours);
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, link, 2, t);
        vm.etch(address(v2), address(v3).code);
        _expectRefused(link, adoption, abi.encodeWithSelector(LegalBodyFactory.VersionCodeChanged.selector, 2));
    }

    /// A version whose one-time step overwrites the guardian is refused as a start version, and
    /// the refusal leaves nothing behind: no body, and the adoption can still be used.
    function test_create_versionThatOverwritesTheGuardianIsRefused() public {
        _publish(address(new LegalBodyFaultyMock()));
        uint256 t = vm.getBlockTimestamp() + 7 days;
        vm.warp(t);
        LegalBodyFactory.Link memory link = _link(t + 1 hours);
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, link, 2, t);
        address predicted = factory.predictLegalBody(_linkDigestOf(link));

        _expectRefused(link, adoption, abi.encodeWithSelector(LegalBodyFactory.VersionBrokeBody.selector, 2));
        assertEq(predicted.code.length, 0, "no body at the predicted address");
        assertFalse(factory.adoptionUsed(_adoptionDigestOf(link, adoption)), "the adoption is not used up");
        assertFalse(factory.isLegalBody(predicted));
        assertEq(factory.creationCount(), 0);
    }

    /// A version whose one-time step gives the body another agent is refused as a start version,
    /// and the refusal leaves nothing behind.
    function test_create_versionThatChangesTheAgentIsRefused() public {
        _publish(address(new LegalBodyChangesAgentMock()));
        uint256 t = vm.getBlockTimestamp() + 7 days;
        vm.warp(t);
        LegalBodyFactory.Link memory link = _link(t + 1 hours);
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, link, 2, t);
        address predicted = factory.predictLegalBody(_linkDigestOf(link));

        _expectRefused(link, adoption, abi.encodeWithSelector(LegalBodyFactory.VersionBrokeBody.selector, 2));
        assertEq(predicted.code.length, 0, "no body at the predicted address");
        assertFalse(factory.adoptionUsed(_adoptionDigestOf(link, adoption)), "the adoption is not used up");
        assertFalse(factory.isLegalBody(predicted));
        assertEq(factory.creationCount(), 0);
    }

    /// A version whose one-time step gives the body another fingerprint is refused as a start
    /// version, and the refusal leaves nothing behind.
    function test_create_versionThatChangesTheFingerprintIsRefused() public {
        _publish(address(new LegalBodyChangesFingerprintMock()));
        uint256 t = vm.getBlockTimestamp() + 7 days;
        vm.warp(t);
        LegalBodyFactory.Link memory link = _link(t + 1 hours);
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, link, 2, t);
        address predicted = factory.predictLegalBody(_linkDigestOf(link));

        _expectRefused(link, adoption, abi.encodeWithSelector(LegalBodyFactory.VersionBrokeBody.selector, 2));
        assertEq(predicted.code.length, 0, "no body at the predicted address");
        assertFalse(factory.adoptionUsed(_adoptionDigestOf(link, adoption)), "the adoption is not used up");
        assertFalse(factory.isLegalBody(predicted));
        assertEq(factory.creationCount(), 0);
    }

    function test_create_versionThatMovesTheRegistrarIsRefused() public {
        _publish(address(new LegalBodyMovesRegistrarMock(makeAddr("laterFactory"))));
        uint256 t = vm.getBlockTimestamp() + 7 days;
        vm.warp(t);
        LegalBodyFactory.Link memory link = _link(t + 1 hours);
        _expectRefused(
            link,
            _adoption(guardianPk, link, 2, t),
            abi.encodeWithSelector(LegalBodyFactory.VersionBrokeBody.selector, 2)
        );
        assertEq(factory.predictLegalBody(_linkDigestOf(link)).code.length, 0);
    }

    /// The registrar check asks whether the body still answers to this factory, whichever side of
    /// the factory's address the other registrar is on: a version that hands the body to the
    /// address just below the factory's, and one that hands it to the address just above, are
    /// both refused. The mock's one-time step is version 2's, so each side starts from the same
    /// state.
    function test_create_versionThatMovesTheRegistrarIsRefusedOnBothSides() public {
        address[2] memory others = [address(uint160(address(factory)) - 1), address(uint160(address(factory)) + 1)];
        uint256 snap = vm.snapshotState();
        for (uint256 i = 0; i < others.length; i++) {
            vm.revertToState(snap);
            assertEq(_publish(address(new LegalBodyMovesRegistrarMock(others[i]))), 2);
            uint256 t = vm.getBlockTimestamp() + 7 days;
            vm.warp(t);
            LegalBodyFactory.Link memory link = _link(t + 1 hours);
            _expectRefused(
                link,
                _adoption(guardianPk, link, 2, t),
                abi.encodeWithSelector(LegalBodyFactory.VersionBrokeBody.selector, 2)
            );
            assertEq(factory.predictLegalBody(_linkDigestOf(link)).code.length, 0);
            assertEq(factory.creationCount(), 0);
        }
    }

    /// A version whose reads of the agent and the registrar revert through a body is refused as a
    /// start version, once it is old enough to be adopted: the check after the move reads the
    /// body's agent with a guarded read, which fails, and the whole creation reverts. Nothing is
    /// left behind.
    function test_create_versionWhoseReadsRevertIsRefused() public {
        _publish(address(new LegalBodyUnreadableMock()));
        uint256 t = vm.getBlockTimestamp() + factory.MIN_VERSION_AGE();
        vm.warp(t);
        LegalBodyFactory.Link memory link = _link(t + 1 hours);
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, link, 2, t);
        address predicted = factory.predictLegalBody(_linkDigestOf(link));

        // The agent read well before the move and fails after it.
        _expectRefused(link, adoption, abi.encodeWithSelector(LegalBodyFactory.VersionBrokeBody.selector, 2));
        assertEq(predicted.code.length, 0, "no body at the predicted address");
        assertFalse(factory.isLegalBody(predicted));
        assertFalse(factory.adoptionUsed(_adoptionDigestOf(link, adoption)), "the adoption is not used up");
        assertEq(factory.creationCount(), 0);
    }

    /// The factory's records exist when the start version's one-time step runs: the step reads
    /// the guardian, the delay and the identity owner from the factory. The record already names
    /// the version the body is moving to, as it does in an upgrade, and the step is told the
    /// body leaves version 1.
    function test_create_recordsAreWrittenBeforeTheMove() public {
        _publish(address(new LegalBodyReadsFactoryMock()));
        uint256 t = vm.getBlockTimestamp() + 7 days;
        vm.warp(t);
        address body = _createSignedAt(t, t + 1 hours, 2);
        LegalBodyReadsFactoryMock reader = LegalBodyReadsFactoryMock(body);
        assertEq(reader.seenGuardian(), guardian);
        assertEq(reader.seenDelay(), DELAY);
        assertEq(reader.seenVersion(), 2);
        assertEq(reader.seenIdentityOwner(), idOwner);
        assertEq(reader.seenFromVersion(), 1);
        (address g, uint64 delay, uint32 version) = factory.bodyRecord(body);
        assertEq(g, guardian);
        assertEq(delay, DELAY);
        assertEq(version, 2);
    }
}
