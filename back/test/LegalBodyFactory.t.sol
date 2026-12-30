// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {LegalBody} from "../src/LegalBody.sol";
import {LegalBodyFactory} from "../src/LegalBodyFactory.sol";
import {LegalManager} from "../src/LegalManager.sol";
import {ILegalBody} from "../src/interfaces/ILegalBody.sol";
import {MockIdentityRegistry} from "./mocks/MockIdentityRegistry.sol";
import {MockERC1271Wallet} from "./mocks/MockERC1271Wallet.sol";
import {RevertingInitializer} from "./mocks/RevertingInitializer.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ERC1967Utils} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Utils.sol";
import {UpgradeableBeacon} from "@openzeppelin/contracts/proxy/beacon/UpgradeableBeacon.sol";
import {BeaconProxy} from "@openzeppelin/contracts/proxy/beacon/BeaconProxy.sol";

abstract contract LegalBodyFactoryTestBase is Test {
    MockIdentityRegistry internal registry;
    LegalBody internal impl;
    LegalBodyFactory internal factory;

    /// @dev Stand-in for the NoviController: the factory's owner.
    address internal novi = makeAddr("novi");
    address internal stranger = makeAddr("stranger");

    uint256 internal ownerPk = 0xA11CE;
    address internal idOwner;
    uint256 internal guardianPk = 0xB0B;
    address internal guardian;
    uint256 internal agentId;
    /// @dev The key the agent signs with, named in every adoption.
    uint256 internal agentKeyPk = 0xA6E7;
    address internal agentKey;

    bytes32 internal constant OA = keccak256("oa-manifest-v1");
    uint256 internal constant DELAY = 48 hours;
    /// @dev The words of adoption every fixture adoption carries.
    string internal constant WORDS = "I adopt this Charter for this agent.";
    /// @dev How many adoptions the creation helpers below have signed.
    uint256 internal fixtureAdoptions;

    function setUp() public virtual {
        vm.warp(1_700_000_000);
        registry = new MockIdentityRegistry();
        impl = new LegalBody();
        factory = new LegalBodyFactory(address(impl), address(registry), novi);
        idOwner = vm.addr(ownerPk);
        guardian = vm.addr(guardianPk);
        agentKey = vm.addr(agentKeyPk);
        vm.prank(makeAddr("burn")); // a test contract cannot receive the registry's _safeMint
        registry.register("ipfs://burn-id-0"); // agentId 0 goes to a throwaway EOA, so real ids are non-zero
        vm.prank(idOwner);
        agentId = registry.register("ipfs://agent");
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _signLink(uint256 pk, uint256 id, address g, uint256 delay, bytes32 oa, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        return _sign(pk, factory.linkDigest(id, g, delay, oa, deadline));
    }

    /// @dev `pk`'s signature over `link`.
    function _signLinkOf(uint256 pk, LegalBodyFactory.Link memory link) internal view returns (bytes memory) {
        return _signLink(pk, link.agentId, link.guardian, link.amendmentDelay, link.operatingAgreementHash, link.deadline);
    }

    /// @dev The fixture's link: its identity, guardian, delay and fingerprint, with `deadline`.
    function _link(uint256 deadline) internal view returns (LegalBodyFactory.Link memory) {
        return _linkOf(agentId, guardian, DELAY, OA, deadline);
    }

    function _linkOf(uint256 id, address g, uint256 delay, bytes32 oa, uint256 deadline)
        internal
        pure
        returns (LegalBodyFactory.Link memory)
    {
        return LegalBodyFactory.Link({
            agentId: id, guardian: g, amendmentDelay: delay, operatingAgreementHash: oa, deadline: deadline
        });
    }

    /// @dev `pk`'s adoption of `link` with the fixture's words and agent key, on the published
    ///      `version`, signed at `issuedAt`. Reverts for a version the factory does not list.
    function _adoption(uint256 pk, LegalBodyFactory.Link memory link, uint256 version, uint256 issuedAt)
        internal
        view
        returns (LegalBodyFactory.Adoption memory)
    {
        address implementation_ = factory.versionInfo(version).implementation;
        bytes32 digest = factory.adoptionDigest(link, WORDS, agentKey, version, implementation_, issuedAt);
        return LegalBodyFactory.Adoption({
            statement: WORDS, agentKey: agentKey, version: version, issuedAt: issuedAt, signature: _sign(pk, digest)
        });
    }

    /// @dev When the creation helpers date their next adoption. Each body needs an adoption of
    ///      its own, and an adoption does not name the link's deadline, so two bodies for the same
    ///      identity, guardian, delay and fingerprint made in one second would carry the same
    ///      one. Each adoption these helpers sign is dated one second before the previous one.
    ///      The time is read through the cheatcode: under the IR pipeline the optimizer may move a
    ///      `block.timestamp` read across a `vm.warp` in the calling test.
    function _nextIssuedAt() internal returns (uint256) {
        return vm.getBlockTimestamp() - fixtureAdoptions++;
    }

    function _create() internal returns (address body) {
        return _createWith(block.timestamp + 1 hours);
    }

    /// @dev The fixture's body for `deadline`, on version 1.
    function _createWith(uint256 deadline) internal returns (address body) {
        return _createAt(deadline, 1);
    }

    /// @dev The fixture's body, on the version its guardian adopted.
    function _createOn(uint256 version) internal returns (address body) {
        return _createAt(block.timestamp + 1 hours, version);
    }

    /// @dev The identity owner links with `deadline`, the guardian adopts `version`, and the
    ///      factory's owner sends both.
    function _createAt(uint256 deadline, uint256 version) internal returns (address body) {
        LegalBodyFactory.Link memory link = _link(deadline);
        bytes memory sig = _signLinkOf(ownerPk, link);
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, link, version, _nextIssuedAt());
        vm.prank(novi);
        body = factory.createLegalBody(link, sig, adoption);
    }

    /// @dev Sends `link` with the identity owner's `linkSig` and `adopterPk`'s adoption of version
    ///      1, as the factory's owner.
    function _createFrom(LegalBodyFactory.Link memory link, bytes memory linkSig, uint256 adopterPk)
        internal
        returns (address body)
    {
        LegalBodyFactory.Adoption memory adoption = _adoption(adopterPk, link, 1, _nextIssuedAt());
        vm.prank(novi);
        body = factory.createLegalBody(link, linkSig, adoption);
    }

    /// @dev The fixture's body for guardian `g`, a contract account with no ERC-1271, which can
    ///      approve only by calling. Such a wallet cannot sign an adoption, so its ERC-1271
    ///      answer is mocked for this creation alone: it stands for a wallet that accepted the
    ///      adoption and answers no signature afterwards (a smart account whose signature
    ///      handler was removed). The mock is cleared right after, and the helper checks that
    ///      `g` answers no signature. `vm.clearMockedCalls()` clears every mock, not only this
    ///      one, so a caller must not set its own mocks before calling this helper.
    function _createForCallOnlyGuardian(address g, uint256 deadline) internal returns (address body) {
        LegalBodyFactory.Link memory link = _linkOf(agentId, g, DELAY, OA, deadline);
        bytes memory sig = _signLinkOf(ownerPk, link);
        LegalBodyFactory.Adoption memory adoption = _adoption(0xBAD, link, 1, _nextIssuedAt());
        vm.mockCall(
            g, abi.encodeWithSelector(IERC1271.isValidSignature.selector), abi.encode(IERC1271.isValidSignature.selector)
        );
        vm.prank(novi);
        body = factory.createLegalBody(link, sig, adoption);
        vm.clearMockedCalls();
        (bool answers,) =
            g.staticcall(abi.encodeWithSelector(IERC1271.isValidSignature.selector, bytes32(0), bytes("")));
        assertFalse(answers, "the guardian answers no signature after its creation");
    }

    /// @dev Gives `account` the code an EIP-7702 delegation leaves on an EOA: the designator
    ///      0xef0100 followed by the delegate's address. The delegate here has no ERC-1271.
    function _delegate7702(address account) internal {
        vm.etch(account, abi.encodePacked(hex"ef0100", makeAddr("batchDelegate")));
        assertEq(account.code.length, 23);
    }

    /// @dev Sends a link for the fixture's identity with `g`, `delay` and `deadline`, the identity
    ///      owner's signature `sig`, and the fixture guardian's adoption of version 1, and expects
    ///      `err`. The link is checked before the adoption.
    function _expectCreateRevert(
        bytes memory err,
        address g,
        uint256 delay,
        uint256 deadline,
        bytes memory sig
    ) internal {
        LegalBodyFactory.Link memory link = _linkOf(agentId, g, delay, OA, deadline);
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, link, 1, block.timestamp);
        vm.prank(novi);
        vm.expectRevert(err);
        factory.createLegalBody(link, sig, adoption);
    }
}

contract LegalBodyFactoryConstructionTest is LegalBodyFactoryTestBase {
    function test_constructor_setsImmutablesAndOwner() public view {
        assertEq(factory.implementation(), address(impl));
        assertEq(address(factory.identityRegistry()), address(registry));
        assertEq(factory.owner(), novi);
    }

    function test_constructor_refusesNonContracts() public {
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotContract.selector, address(0xBEEF)));
        new LegalBodyFactory(address(0xBEEF), address(registry), novi);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotContract.selector, address(0xBEEF)));
        new LegalBodyFactory(address(impl), address(0xBEEF), novi);
    }

    function test_constructor_acceptsLockedImplementation() public {
        LegalBody locked = new LegalBody();
        LegalBodyFactory f = new LegalBodyFactory(address(locked), address(registry), novi);
        assertEq(f.implementation(), address(locked));
    }

    /// An existing full-product body is a BeaconProxy. Cloning it would forward every body to an
    /// upgradeable beacon, so it must be refused.
    function test_constructor_refusesInitialisedBeaconProxy() public {
        UpgradeableBeacon beacon = new UpgradeableBeacon(address(impl), address(this));
        bytes memory init =
            abi.encodeCall(LegalBody.initialize, (makeAddr("platform"), makeAddr("fpGuardian"), 1 hours, 7, bytes32(0)));
        address proxy = address(new BeaconProxy(address(beacon), init));
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotImplementation.selector, proxy));
        new LegalBodyFactory(proxy, address(registry), novi);
    }

    /// An uninitialised proxy has an empty `registrar` too; the initialisation probe catches it,
    /// and the constructor's revert rolls the probe's initialisation back.
    function test_constructor_refusesUninitialisedBeaconProxy() public {
        UpgradeableBeacon beacon = new UpgradeableBeacon(address(impl), address(this));
        address proxy = address(new BeaconProxy(address(beacon), ""));
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotImplementation.selector, proxy));
        new LegalBodyFactory(proxy, address(registry), novi);
        assertEq(LegalBody(proxy).registrar(), address(0), "the probe left no trace");
    }

    function test_constructor_refusesUninitialisedClone() public {
        address clone = Clones.clone(address(impl));
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotImplementation.selector, clone));
        new LegalBodyFactory(clone, address(registry), novi);
    }

    function test_constructor_refusesNonLegalManager() public {
        vm.expectRevert(); // the registry has no registrar(): the call itself reverts
        new LegalBodyFactory(address(registry), address(registry), novi);
    }

    function test_constructor_refusesBeaconItself() public {
        UpgradeableBeacon beacon = new UpgradeableBeacon(address(impl), address(this));
        vm.expectRevert(); // a beacon has no registrar(): the call itself reverts
        new LegalBodyFactory(address(beacon), address(registry), novi);
    }

    function test_constructor_refusesZeroOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableInvalidOwner.selector, address(0)));
        new LegalBodyFactory(address(impl), address(registry), address(0));
    }

    function test_renounceOwnership_disabled() public {
        vm.prank(novi);
        vm.expectRevert(LegalBodyFactory.OwnershipRenounceDisabled.selector);
        factory.renounceOwnership();
    }

    function test_ownership_twoStepHandover() public {
        address next = makeAddr("nextController");
        vm.prank(novi);
        factory.transferOwnership(next);
        assertEq(factory.owner(), novi);
        vm.prank(next);
        factory.acceptOwnership();
        assertEq(factory.owner(), next);
    }
}

/// @dev The constructor refusals, each tested on a fixture that never builds a factory itself.
///      The shared fixture constructs one in `setUp`, so a broken constructor check would fail
///      every test there at setup, before any test body that targets it runs.
contract LegalBodyFactoryConstructorRefusalTest is Test {
    MockIdentityRegistry internal registry;
    LegalBody internal impl;
    address internal novi = makeAddr("novi");

    function setUp() public {
        registry = new MockIdentityRegistry();
        impl = new LegalBody();
    }

    /// @notice Valid input is accepted, so the refusals below cannot be a constructor that
    ///         refuses everything.
    function test_constructor_acceptsFreshImplementationAndRegistry() public {
        LegalBodyFactory f = new LegalBodyFactory(address(impl), address(registry), novi);
        assertEq(f.implementation(), address(impl));
        assertEq(address(f.identityRegistry()), address(registry));
    }

    /// @notice A bad registry alone is refused with that registry's own address, so the
    ///         registry check cannot be satisfied by the implementation check.
    function test_constructor_refusesNonContractRegistryAlone() public {
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotContract.selector, address(0xBEEF)));
        new LegalBodyFactory(address(impl), address(0xBEEF), novi);
    }

    /// @notice A bad implementation alone is refused with that implementation's own address, so
    ///         the implementation check cannot be satisfied by the registry check.
    function test_constructor_refusesNonContractImplementationAlone() public {
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotContract.selector, address(0xBEEF)));
        new LegalBodyFactory(address(0xBEEF), address(registry), novi);
    }

    /// @notice A target with an empty `registrar` whose `initialize` reverts with any error other
    ///         than `InvalidInitialization` has not proven its initialisers are locked, so it is
    ///         refused.
    function test_constructor_refusesImplementationWhoseInitializeRevertsOtherwise() public {
        RevertingInitializer bad = new RevertingInitializer();
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotImplementation.selector, address(bad)));
        new LegalBodyFactory(address(bad), address(registry), novi);
    }

    /// @notice A locked LegalManager with no upgrade entry point is refused: a body created
    ///         on it could never leave it. It has no `registrar()`, so the first check's call
    ///         itself reverts, with no factory error.
    function test_constructor_refusesPlainLegalManager() public {
        LegalManager plain = new LegalManager();
        vm.expectRevert();
        new LegalBodyFactory(address(plain), address(registry), novi);
    }

    /// @notice A locked target that already has a registrar is refused. An initialised beacon
    ///         proxy passes the initialisation probe (a second `initialize` reverts with
    ///         `InvalidInitialization`), but two checks refuse it: the empty-registrar check,
    ///         and the `proxiableUUID()` check, since LegalBody's `proxiableUUID()` reverts when
    ///         it is reached through a proxy. The registrar check alone is tested by
    ///         `test_publish_refusesRegistrarSetAlone` (LegalBodyUpgrade.t.sol).
    function test_constructor_refusesLockedTargetWithRegistrarSet() public {
        UpgradeableBeacon beacon = new UpgradeableBeacon(address(impl), address(this));
        bytes memory init =
            abi.encodeCall(LegalBody.initialize, (makeAddr("platform"), makeAddr("fpGuardian"), 1 hours, 7, bytes32(0)));
        address proxy = address(new BeaconProxy(address(beacon), init));
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotImplementation.selector, proxy));
        new LegalBodyFactory(proxy, address(registry), novi);
    }
}

contract LegalBodyFactoryCreateTest is LegalBodyFactoryTestBase {
    function test_linkDigest_matchesIndependentEncoding() public view {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 typeHash = keccak256(
            "LegalBodyLink(uint256 agentId,address guardian,uint256 amendmentDelay,bytes32 operatingAgreementHash,uint256 deadline)"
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
        bytes32 structHash = keccak256(abi.encode(typeHash, agentId, guardian, DELAY, OA, deadline));
        bytes32 expected = keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
        assertEq(factory.linkDigest(agentId, guardian, DELAY, OA, deadline), expected);
        assertEq(factory.LINK_TYPEHASH(), typeHash);
    }

    function test_create_happyPath() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 digest = factory.linkDigest(agentId, guardian, DELAY, OA, deadline);
        address predicted = factory.predictLegalBody(digest);
        bytes memory sig = _signLink(ownerPk, agentId, guardian, DELAY, OA, deadline);

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyCreated(agentId, predicted, idOwner, guardian, digest, DELAY, OA, deadline, sig, 1, 0);
        address body = _createWith(deadline);

        assertEq(body, predicted, "deterministic address");
        LegalBody lb = LegalBody(body);
        assertEq(lb.registrar(), address(factory));
        assertEq(lb.guardian(), guardian);
        assertEq(lb.amendmentDelay(), DELAY);
        assertEq(uint8(lb.status()), uint8(ILegalBody.Status.Active));
        assertEq(lb.operatingAgreementHash(), OA);
        assertEq(lb.agentId(), agentId);
        assertEq(lb.recordCount(), 1, "creation is the body's first record");
        assertEq(lb.lastRecordBlock(), block.number, "recorded in the creation block");
        assertEq(factory.identityOwnerOf(body), idOwner);
        assertTrue(factory.isLegalBody(body));
        assertEq(
            address(uint160(uint256(vm.load(body, ERC1967Utils.IMPLEMENTATION_SLOT)))),
            address(impl),
            "an ERC-1967 proxy of version 1"
        );
    }

    function test_create_cloneCannotBeReinitialised() public {
        address body = _create();
        vm.expectRevert(); // Initializable: InvalidInitialization
        LegalBody(body).initialize(stranger, stranger, DELAY, agentId, OA);
    }

    function test_create_onlyOwner() public {
        uint256 deadline = block.timestamp + 1 hours;
        LegalBodyFactory.Link memory link = _link(deadline);
        bytes memory sig = _signLink(ownerPk, agentId, guardian, DELAY, OA, deadline);
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, link, 1, block.timestamp);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        factory.createLegalBody(link, sig, adoption);
    }

    function test_create_deadlineWindow() public {
        uint256 past = block.timestamp - 1;
        _expectCreateRevert(
            abi.encodeWithSelector(LegalBodyFactory.BadDeadline.selector), guardian, DELAY, past,
            _signLink(ownerPk, agentId, guardian, DELAY, OA, past)
        );
        uint256 tooFar = block.timestamp + 24 hours + 1;
        _expectCreateRevert(
            abi.encodeWithSelector(LegalBodyFactory.BadDeadline.selector), guardian, DELAY, tooFar,
            _signLink(ownerPk, agentId, guardian, DELAY, OA, tooFar)
        );
        // Both edges are inclusive.
        _createWith(block.timestamp);
        _createWith(block.timestamp + 24 hours);
    }

    function test_create_delayBounds() public {
        uint256 deadline = block.timestamp + 1 hours;
        uint256[2] memory bad = [uint256(48 hours - 1), uint256(30 days + 1)];
        for (uint256 i = 0; i < bad.length; i++) {
            _expectCreateRevert(
                abi.encodeWithSelector(LegalBodyFactory.BadDelay.selector), guardian, bad[i], deadline,
                _signLink(ownerPk, agentId, guardian, bad[i], OA, deadline)
            );
        }
        uint256[2] memory good = [uint256(48 hours), uint256(30 days)];
        for (uint256 i = 0; i < good.length; i++) {
            bytes memory sig = _signLink(ownerPk, agentId, guardian, good[i], OA, deadline);
            _createFrom(_linkOf(agentId, guardian, good[i], OA, deadline), sig, guardianPk);
        }
    }

    function test_create_maxDelayStillLetsGuardianDissolve() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signLink(ownerPk, agentId, guardian, 30 days, OA, deadline);
        address body = _createFrom(_linkOf(agentId, guardian, 30 days, OA, deadline), sig, guardianPk);
        vm.prank(guardian);
        LegalBody(body).initiateDissolution();
        vm.warp(block.timestamp + 30 days);
        vm.prank(guardian);
        LegalBody(body).finalizeDissolution();
        assertEq(uint8(LegalBody(body).status()), uint8(ILegalBody.Status.Dissolved));
    }

    function test_create_refusesUnusableGuardians() public {
        uint256 deadline = block.timestamp + 1 hours;
        address[3] memory bad = [address(0), novi, address(factory)];
        for (uint256 i = 0; i < bad.length; i++) {
            _expectCreateRevert(
                abi.encodeWithSelector(LegalBodyFactory.BadGuardian.selector), bad[i], DELAY, deadline,
                _signLink(ownerPk, agentId, bad[i], DELAY, OA, deadline)
            );
        }
    }

    function test_create_guardianMayEqualIdentityOwner() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signLink(ownerPk, agentId, idOwner, DELAY, OA, deadline);
        // The identity owner is the guardian, so it adopts too.
        address body = _createFrom(_linkOf(agentId, idOwner, DELAY, OA, deadline), sig, ownerPk);
        assertEq(LegalBody(body).guardian(), idOwner);
    }

    function test_create_everySignedFieldIsBinding() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signLink(ownerPk, agentId, guardian, DELAY, OA, deadline);
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector);
        // A different guardian, delay, OA hash or deadline than signed.
        _expectCreateRevert(err, makeAddr("otherGuardian"), DELAY, deadline, sig);
        _expectCreateRevert(err, guardian, DELAY + 1, deadline, sig);
        _expectCreateRevert(err, guardian, DELAY, deadline - 1, sig);
        LegalBodyFactory.Link memory otherOa = _linkOf(agentId, guardian, DELAY, keccak256("other-oa"), deadline);
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, otherOa, 1, block.timestamp);
        vm.prank(novi);
        vm.expectRevert(err);
        factory.createLegalBody(otherOa, sig, adoption);
        // A different agentId (owned by the same key, so only the signed field differs).
        vm.prank(idOwner);
        uint256 otherId = registry.register("ipfs://other");
        LegalBodyFactory.Link memory otherAgent = _linkOf(otherId, guardian, DELAY, OA, deadline);
        adoption = _adoption(guardianPk, otherAgent, 1, block.timestamp);
        vm.prank(novi);
        vm.expectRevert(err);
        factory.createLegalBody(otherAgent, sig, adoption);
    }

    function test_create_signerMustBeCurrentOwner() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory byStranger = _signLink(0xBAD, agentId, guardian, DELAY, OA, deadline);
        _expectCreateRevert(
            abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector), guardian, DELAY, deadline, byStranger
        );
        // A link signed by the owner, then the identity is transferred before the deploy: refused.
        bytes memory byOldOwner = _signLink(ownerPk, agentId, guardian, DELAY, OA, deadline);
        vm.prank(idOwner);
        registry.transferFrom(idOwner, makeAddr("buyer"), agentId);
        _expectCreateRevert(
            abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector), guardian, DELAY, deadline, byOldOwner
        );
    }

    function test_create_revertsOnMalformedSignatures() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 digest = factory.linkDigest(agentId, guardian, DELAY, OA, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerPk, digest);
        bytes memory err = abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector);
        // 64-byte compact (EIP-2098) form is not accepted.
        bytes32 vs = bytes32(uint256(s) | (uint256(v - 27) << 255));
        _expectCreateRevert(err, guardian, DELAY, deadline, abi.encodePacked(r, vs));
        // Wrong v.
        _expectCreateRevert(err, guardian, DELAY, deadline, abi.encodePacked(r, s, uint8(29)));
        // High-s twin of a valid signature.
        uint256 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes32 highS = bytes32(n - uint256(s));
        uint8 flippedV = v == 27 ? 28 : 27;
        _expectCreateRevert(err, guardian, DELAY, deadline, abi.encodePacked(r, highS, flippedV));
        // Empty.
        _expectCreateRevert(err, guardian, DELAY, deadline, "");
    }

    /// The link is checked before the adoption, so a replay of both reverts on the address.
    function test_create_replayRevertsWithExistingAddress() public {
        uint256 deadline = block.timestamp + 1 hours;
        LegalBodyFactory.Link memory link = _link(deadline);
        bytes memory sig = _signLink(ownerPk, agentId, guardian, DELAY, OA, deadline);
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, link, 1, block.timestamp);
        vm.prank(novi);
        address body = factory.createLegalBody(link, sig, adoption);
        vm.prank(novi);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.LegalBodyExists.selector, body));
        factory.createLegalBody(link, sig, adoption);
    }

    function test_create_secondLinkMakesSecondBody() public {
        address first = _createWith(block.timestamp + 1 hours);
        address second = _createWith(block.timestamp + 2 hours);
        assertTrue(first != second);
        assertTrue(factory.isLegalBody(first) && factory.isLegalBody(second));
    }

    function test_create_erc1271Owner() public {
        uint256 walletSignerPk = 0xC0FFEE;
        MockERC1271Wallet wallet = new MockERC1271Wallet(vm.addr(walletSignerPk));
        vm.prank(vm.addr(walletSignerPk));
        bytes memory ret = wallet.execute(address(registry), abi.encodeCall(registry.register, ("ipfs://wallet")));
        uint256 walletAgent = abi.decode(ret, (uint256));

        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(walletSignerPk, factory.linkDigest(walletAgent, guardian, DELAY, OA, deadline));
        address body = _createFrom(_linkOf(walletAgent, guardian, DELAY, OA, deadline), sig, guardianPk);
        assertEq(factory.identityOwnerOf(body), address(wallet));

        vm.prank(vm.addr(walletSignerPk));
        wallet.setRefuseAll(true);
        uint256 d2 = block.timestamp + 2 hours;
        bytes memory sig2 = _sign(walletSignerPk, factory.linkDigest(walletAgent, guardian, DELAY, OA, d2));
        LegalBodyFactory.Link memory link2 = _linkOf(walletAgent, guardian, DELAY, OA, d2);
        LegalBodyFactory.Adoption memory adoption2 = _adoption(guardianPk, link2, 1, block.timestamp);
        vm.prank(novi);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.createLegalBody(link2, sig2, adoption2);
    }

    /// An EIP-7702 delegated owner signs the link with its own EOA key, as the identity
    /// registry already accepts for it.
    function test_create_eip7702OwnerSignsWithItsKey() public {
        uint256 pk7702 = 0x7702;
        address owner7702 = vm.addr(pk7702);
        vm.prank(owner7702); // registered while still a plain EOA: the mint's receiver check needs no code
        uint256 id = registry.register("ipfs://7702");
        _delegate7702(owner7702);

        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(pk7702, factory.linkDigest(id, guardian, DELAY, OA, deadline));
        address body = _createFrom(_linkOf(id, guardian, DELAY, OA, deadline), sig, guardianPk);
        assertEq(factory.identityOwnerOf(body), owner7702);

        // Another key still cannot sign for it.
        uint256 d2 = block.timestamp + 2 hours;
        bytes memory bad = _sign(0xBAD, factory.linkDigest(id, guardian, DELAY, OA, d2));
        LegalBodyFactory.Link memory link2 = _linkOf(id, guardian, DELAY, OA, d2);
        LegalBodyFactory.Adoption memory adoption2 = _adoption(guardianPk, link2, 1, block.timestamp);
        vm.prank(novi);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.createLegalBody(link2, bad, adoption2);
    }

    function test_create_unknownAgentIdReverts() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signLink(ownerPk, 999, guardian, DELAY, OA, deadline);
        LegalBodyFactory.Link memory link = _linkOf(999, guardian, DELAY, OA, deadline);
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, link, 1, block.timestamp);
        vm.prank(novi);
        vm.expectRevert(); // registry: nonexistent token
        factory.createLegalBody(link, sig, adoption);
    }

    function test_create_gasRegressionGuard() public {
        uint256 deadline = block.timestamp + 1 hours;
        LegalBodyFactory.Link memory link = _link(deadline);
        bytes memory sig = _signLink(ownerPk, agentId, guardian, DELAY, OA, deadline);
        LegalBodyFactory.Adoption memory adoption = _adoption(guardianPk, link, 1, block.timestamp);
        vm.prank(novi);
        uint256 before = gasleft();
        factory.createLegalBody(link, sig, adoption);
        uint256 used = before - gasleft();
        // About 397,900 measured with the fixture's words: a body is a full ERC-1967 proxy with
        // two records in the factory, and the body records its own creation (one storage slot and
        // the Recorded event). The adoption adds a second signature check, its used mark, the
        // creation thread's slot, and the words and both signatures in the two events. The bound
        // leaves about 10 %.
        assertLt(used, 438_000, "createLegalBody grew; re-measure and justify");
    }
}

contract LegalBodyFactoryAmendmentTest is LegalBodyFactoryTestBase {
    address internal body;
    bytes32 internal constant NEW = keccak256("oa-manifest-v2");

    function setUp() public override {
        super.setUp();
        body = _create();
    }

    function _signAmendment(uint256 pk, address lb, bytes32 h, uint256 nonce, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        return _sign(pk, factory.amendmentDigest(lb, h, nonce, deadline));
    }

    function _schedule(bytes32 h) internal {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signAmendment(guardianPk, body, h, factory.amendmentNonce(body), deadline);
        vm.prank(novi);
        factory.scheduleOperatingAgreementUpdate(body, h, deadline, sig);
    }

    function test_amendmentDigest_matchesIndependentEncoding() public view {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 typeHash =
            keccak256("OperatingAgreementUpdate(address legalBody,bytes32 newHash,uint256 nonce,uint256 deadline)");
        bytes32 domainSeparator = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes("Novi LegalBodyFactory")),
                keccak256(bytes("1")),
                block.chainid,
                address(factory)
            )
        );
        bytes32 structHash = keccak256(abi.encode(typeHash, body, NEW, uint256(0), deadline));
        assertEq(
            factory.amendmentDigest(body, NEW, 0, deadline),
            keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash))
        );
        assertEq(factory.AMENDMENT_TYPEHASH(), typeHash);
    }

    function test_schedule_thenStrangerExecutesAfterDelay() public {
        _schedule(NEW);
        assertEq(factory.amendmentNonce(body), 1);
        assertEq(LegalBody(body).scheduledAt(NEW), block.timestamp + DELAY);

        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.AmendmentTooEarly.selector);
        factory.executeOperatingAgreementUpdate(body, NEW);

        vm.warp(block.timestamp + DELAY);
        vm.prank(stranger); // permissionless: nobody can sit on a guardian-approved amendment
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(LegalBody(body).operatingAgreementHash(), NEW);
    }

    function test_schedule_requiresGuardianSignature() public {
        uint256 deadline = block.timestamp + 1 hours;
        uint256[2] memory wrongKeys = [ownerPk, uint256(0xBAD)];
        for (uint256 i = 0; i < wrongKeys.length; i++) {
            bytes memory sig = _signAmendment(wrongKeys[i], body, NEW, 0, deadline);
            vm.prank(novi);
            vm.expectRevert(LegalBodyFactory.BadSignature.selector);
            factory.scheduleOperatingAgreementUpdate(body, NEW, deadline, sig);
        }
        // Signed for a different hash, nonce or body.
        bytes memory otherHash = _signAmendment(guardianPk, body, keccak256("x"), 0, deadline);
        bytes memory otherNonce = _signAmendment(guardianPk, body, NEW, 1, deadline);
        address otherBody = _createWith(block.timestamp + 2 hours);
        bytes memory forOtherBody = _signAmendment(guardianPk, otherBody, NEW, 0, deadline);
        bytes[3] memory sigs = [otherHash, otherNonce, forOtherBody];
        for (uint256 i = 0; i < sigs.length; i++) {
            vm.prank(novi);
            vm.expectRevert(LegalBodyFactory.BadSignature.selector);
            factory.scheduleOperatingAgreementUpdate(body, NEW, deadline, sigs[i]);
        }
    }

    function test_schedule_signatureCannotBeReplayed() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signAmendment(guardianPk, body, NEW, 0, deadline);
        vm.prank(novi);
        factory.scheduleOperatingAgreementUpdate(body, NEW, deadline, sig);
        vm.prank(novi);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector); // nonce moved to 1
        factory.scheduleOperatingAgreementUpdate(body, NEW, deadline, sig);
    }

    function test_schedule_deadlineWindow() public {
        uint256 tooFar = block.timestamp + 24 hours + 1;
        bytes memory sig = _signAmendment(guardianPk, body, NEW, 0, tooFar);
        vm.prank(novi);
        vm.expectRevert(LegalBodyFactory.BadDeadline.selector);
        factory.scheduleOperatingAgreementUpdate(body, NEW, tooFar, sig);
    }

    function test_schedule_andExecute_refuseForeignBodies() public {
        LegalBody foreign = LegalBody(Clones_clone(address(impl)));
        foreign.initialize(address(factory), guardian, DELAY, agentId, OA); // look-alike naming us as registrar
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signAmendment(guardianPk, address(foreign), NEW, 0, deadline);
        vm.prank(novi);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotLegalBody.selector, address(foreign)));
        factory.scheduleOperatingAgreementUpdate(address(foreign), NEW, deadline, sig);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotLegalBody.selector, address(foreign)));
        factory.executeOperatingAgreementUpdate(address(foreign), NEW);
    }

    function test_guardianVetoAfterScheduleBlocksExecute() public {
        _schedule(NEW);
        vm.prank(guardian);
        LegalBody(body).cancelOperatingAgreementUpdate(NEW);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(LegalBody.NotScheduled.selector);
        factory.executeOperatingAgreementUpdate(body, NEW);
        // A vetoed hash cannot be scheduled again, even with a fresh guardian signature...
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signAmendment(guardianPk, body, NEW, factory.amendmentNonce(body), deadline);
        vm.prank(novi);
        vm.expectRevert(LegalBody.Vetoed.selector);
        factory.scheduleOperatingAgreementUpdate(body, NEW, deadline, sig);
        // ...until the guardian lifts the veto; then a signature for the current nonce works.
        vm.prank(guardian);
        LegalBody(body).liftVeto(NEW);
        vm.prank(novi);
        factory.scheduleOperatingAgreementUpdate(body, NEW, deadline, sig);
    }

    function _oa() internal view returns (bytes32) {
        return LegalBody(body).operatingAgreementHash();
    }

    /// @dev The hash pending on `lb` in the factory.
    function _pending(address lb) internal view returns (bytes32 newHash) {
        (newHash,) = factory.pendingAmendment(lb);
    }

    /// The guardian approves A, then approves B to replace it and never vetoes A. Once B has run,
    /// A must never run, however long anyone waits.
    function test_supersededAmendmentNeverExecutes() public {
        bytes32 a = keccak256("oa-v2-with-typo");
        bytes32 b = keccak256("oa-v2-fixed");
        _schedule(a);
        assertEq(_pending(body), a);
        vm.warp(block.timestamp + 1 hours);
        _schedule(b);
        assertEq(_pending(body), b, "a new schedule supersedes the older one");
        vm.warp(block.timestamp + DELAY);
        factory.executeOperatingAgreementUpdate(body, b);
        assertEq(_oa(), b);

        vm.warp(block.timestamp + 90 days);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotPendingAmendment.selector, a));
        factory.executeOperatingAgreementUpdate(body, a);
        assertEq(_oa(), b, "the agreement never rolls back");
    }

    /// Both approvals matured at once: nobody can pick the order; only the last one runs.
    function test_onlyLastScheduledAmendmentExecutes() public {
        bytes32 a = keccak256("older");
        bytes32 b = keccak256("newer");
        _schedule(a);
        vm.warp(block.timestamp + 1 hours);
        _schedule(b);
        vm.warp(block.timestamp + DELAY);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotPendingAmendment.selector, a));
        factory.executeOperatingAgreementUpdate(body, a);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(body, b);
        assertEq(_oa(), b);
    }

    function test_executedAmendmentCannotExecuteAgain() public {
        _schedule(NEW);
        vm.warp(block.timestamp + DELAY);
        factory.executeOperatingAgreementUpdate(body, NEW);
        (bytes32 pendingHash, uint64 pendingAt) = factory.pendingAmendment(body);
        assertEq(pendingHash, bytes32(0), "cleared on execution");
        assertEq(pendingAt, 0, "cleared on execution");
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotPendingAmendment.selector, NEW));
        factory.executeOperatingAgreementUpdate(body, NEW);
    }

    /// A veto of the pending hash blocks it; the next signed schedule of another hash works.
    function test_vetoedPendingAmendment_thenNewScheduleWorks() public {
        _schedule(NEW);
        vm.prank(guardian);
        LegalBody(body).cancelOperatingAgreementUpdate(NEW);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        vm.expectRevert(LegalBody.NotScheduled.selector);
        factory.executeOperatingAgreementUpdate(body, NEW);

        bytes32 other = keccak256("oa-manifest-v3");
        _schedule(other);
        assertEq(_pending(body), other);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        factory.executeOperatingAgreementUpdate(body, other);
        assertEq(_oa(), other);
    }

    function test_executeZeroHashReverts() public {
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotPendingAmendment.selector, bytes32(0)));
        factory.executeOperatingAgreementUpdate(body, bytes32(0));
    }

    /// An EIP-7702 delegated guardian approves an amendment with its own EOA key.
    function test_eip7702GuardianSignsAmendment() public {
        uint256 pk7702 = 0x7702;
        address guardian7702 = vm.addr(pk7702);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory link = _signLink(ownerPk, agentId, guardian7702, DELAY, OA, deadline);
        address gBody = _createFrom(_linkOf(agentId, guardian7702, DELAY, OA, deadline), link, pk7702);
        _delegate7702(guardian7702);

        bytes memory bad = _sign(0xBAD, factory.amendmentDigest(gBody, NEW, 0, deadline));
        vm.prank(novi);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleOperatingAgreementUpdate(gBody, NEW, deadline, bad);

        bytes memory sig = _sign(pk7702, factory.amendmentDigest(gBody, NEW, 0, deadline));
        vm.prank(novi);
        factory.scheduleOperatingAgreementUpdate(gBody, NEW, deadline, sig);
        assertEq(_pending(gBody), NEW);
    }

    function test_erc1271Guardian() public {
        uint256 walletSignerPk = 0xD00D;
        MockERC1271Wallet gWallet = new MockERC1271Wallet(vm.addr(walletSignerPk));
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory link = _signLink(ownerPk, agentId, address(gWallet), DELAY, OA, deadline);
        address wBody = _createFrom(_linkOf(agentId, address(gWallet), DELAY, OA, deadline), link, walletSignerPk);
        bytes memory sig = _sign(walletSignerPk, factory.amendmentDigest(wBody, NEW, 0, deadline));
        vm.prank(novi);
        factory.scheduleOperatingAgreementUpdate(wBody, NEW, deadline, sig);
        assertEq(factory.amendmentNonce(wBody), 1);
    }

    /// The factory's whole external surface, exactly. Anything added (a dissolution, sweep or
    /// veto path, or anything else) fails this test until it is reviewed and listed. The
    /// amendment and upgrade functions are listed: the two schedules need the guardian's
    /// approval, and the three cancels are the guardian's own. The change of guardian is
    /// listed: its schedule needs both the guardian's and the new wallet's approval, its cancel
    /// is the guardian's own, and its completion only carries out what both approved. The
    /// recovery wallet is listed: the guardian alone names it, and all it can do is start a
    /// change of guardian to itself, which the guardian can cancel during its wait. The re-link
    /// is listed: it needs both the identity's owner, read from the registry, and the guardian,
    /// and it changes only which owner the factory records. The take-back is listed: it is the
    /// owner's, only in a body's first 14 days, and it changes only what the factory says about the
    /// body, never the body. The guardian's veto of a text stays on the body.
    function _expectedSignatures() internal pure returns (string[83] memory) {
        return [
            "ADOPTION_TYPEHASH()",
            "AMENDMENT_CANCEL_TYPEHASH()",
            "AMENDMENT_TYPEHASH()",
            "DISAVOWAL_WINDOW()",
            "EXECUTION_WINDOW()",
            "GUARDIAN_CHANGE_CANCEL_TYPEHASH()",
            "GUARDIAN_CHANGE_MIN_DELAY()",
            "GUARDIAN_CHANGE_TYPEHASH()",
            "GUARDIAN_RECOVERY_DELAY()",
            "GUARDIAN_RECOVERY_TYPEHASH()",
            "LINK_TYPEHASH()",
            "MAX_ADOPTION_AGE()",
            "MAX_AMENDMENT_DELAY()",
            "MAX_REASON_BYTES()",
            "MAX_SIGNATURE_WINDOW()",
            "MAX_STATEMENT_BYTES()",
            "MIN_AMENDMENT_DELAY()",
            "MIN_VERSION_AGE()",
            "POINTER_KEY()",
            "POINTER_VERSION()",
            "RECOVERY_WALLET_TYPEHASH()",
            "RELINK_TYPEHASH()",
            "UPGRADE_CANCEL_TYPEHASH()",
            "UPGRADE_TYPEHASH()",
            "acceptOwnership()",
            "adoptionDigest((uint256,address,uint256,bytes32,uint256),string,address,uint256,address,uint256)",
            "adoptionUsed(bytes32)",
            "amendmentCancelDigest(address,bytes32,uint256,uint256)",
            "amendmentDigest(address,bytes32,uint256,uint256)",
            "amendmentNonce(address)",
            "bodyRecord(address)",
            "cancelGuardianChange(address,uint256,bytes)",
            "cancelLegalBodyUpgrade(address)",
            "cancelLegalBodyUpgradeBySig(address,uint256,bytes)",
            "cancelOperatingAgreementUpdate(address,uint256,bytes)",
            "createLegalBody((uint256,address,uint256,bytes32,uint256),bytes,(string,address,uint256,uint256,bytes))",
            "creationCount()",
            "disavowLegalBody(address,string)",
            "eip712Domain()",
            "encodePointer(address)",
            "executeGuardianChange(address)",
            "executeLegalBodyUpgrade(address)",
            "executeOperatingAgreementUpdate(address,bytes32)",
            "guardianChangeCancelDigest(address,address,uint256,uint256)",
            "guardianChangeDigest(string,address,address,address,bytes32,uint256,uint256)",
            "guardianNonce(address)",
            "guardianRecoveryDigest(string,address,address,address,bytes32,uint256,uint256)",
            "identityOwnerOf(address)",
            "identityRegistry()",
            "implementation()",
            "isLegalBody(address)",
            "lastCreationBlock()",
            "linkDigest(uint256,address,uint256,bytes32,uint256)",
            "linkRecord(address)",
            "linkedLegalBody(uint256)",
            "owner()",
            "pendingAmendment(address)",
            "pendingGuardianChange(address)",
            "pendingOwner()",
            "pendingUpgrade(address)",
            "predictLegalBody(bytes32)",
            "proxyInitCodeHash()",
            "publishVersion(address)",
            "recoveryWallet(address)",
            "recoveryWalletDigest(address,address,uint256,uint256)",
            "relink(address,uint256,bytes,bytes)",
            "relinkDigest(address,uint256,address,uint256,uint256)",
            "relinkNonce(address)",
            "renounceOwnership()",
            "scheduleGuardianChange(address,address,string,uint256,bytes,bytes)",
            "scheduleGuardianRecovery(address,string,uint256,bytes)",
            "scheduleLegalBodyUpgrade(address,uint256,uint256,bytes)",
            "scheduleOperatingAgreementUpdate(address,bytes32,uint256,bytes)",
            "setRecoveryWallet(address,address,uint256,bytes)",
            "transferOwnership(address)",
            "upgradeCancelDigest(address,uint256,uint256,uint256)",
            "upgradeDigest(address,uint256,address,uint256,uint256)",
            "upgradeNonce(address)",
            "versionCount()",
            "versionInfo(uint256)",
            "versionOf(address)",
            "versionOfImplementation(address)",
            "withdrawVersion(uint256)"
        ];
    }

    function test_factoryExposesNoDissolutionSweepOrVetoPath() public {
        string memory json = vm.readFile("out/LegalBodyFactory.sol/LegalBodyFactory.json");
        string[] memory actual = vm.parseJsonKeys(json, ".methodIdentifiers");
        string[83] memory expected = _expectedSignatures();
        // Same size, and every expected signature present exactly once: the two sets are equal.
        assertEq(actual.length, expected.length, "the factory's external surface changed");
        for (uint256 i = 0; i < expected.length; i++) {
            uint256 hits;
            for (uint256 j = 0; j < actual.length; j++) {
                if (keccak256(bytes(actual[j])) == keccak256(bytes(expected[i]))) hits++;
            }
            assertEq(hits, 1, expected[i]);
        }
        // Behavioural half: the factory's owner cannot start or cancel a dissolution.
        vm.prank(novi);
        vm.expectRevert(LegalBody.NotGuardian.selector);
        LegalBody(body).initiateDissolution();
        vm.prank(guardian);
        LegalBody(body).initiateDissolution();
        vm.prank(novi); // novi owns the factory, which is the body's registrar, not its guardian
        vm.expectRevert(LegalBody.NotGuardian.selector);
        LegalBody(body).cancelDissolution();
        vm.prank(guardian); // the guardian withdraws its own dissolution
        LegalBody(body).cancelDissolution();
        assertEq(uint8(LegalBody(body).status()), uint8(ILegalBody.Status.Active));
    }

    function Clones_clone(address implementation_) internal returns (address) {
        return Clones.clone(implementation_);
    }
}

contract LegalBodyFactoryPredicateTest is LegalBodyFactoryTestBase {
    address internal body;

    function setUp() public override {
        super.setUp();
        body = _create();
    }

    function _point(bytes memory value) internal {
        vm.prank(idOwner);
        registry.setMetadata(agentId, "legalBody", value);
    }

    function test_encodePointer_isAbiTuple() public view {
        bytes memory p = factory.encodePointer(body);
        assertEq(p.length, 96);
        assertEq(p, abi.encode(uint8(1), block.chainid, body));
    }

    function test_linked_whenOwnerPointsAtBody() public {
        assertEq(factory.linkedLegalBody(agentId), address(0), "no pointer yet");
        _point(factory.encodePointer(body));
        assertEq(factory.linkedLegalBody(agentId), body);
    }

    function test_pointerDecidesBetweenSeveralBodies() public {
        address second = _createWith(block.timestamp + 2 hours);
        _point(factory.encodePointer(second));
        assertEq(factory.linkedLegalBody(agentId), second);
        _point(factory.encodePointer(body));
        assertEq(factory.linkedLegalBody(agentId), body);
    }

    function test_malformedPointersNeverRevertAndNeverLink() public {
        bytes[] memory bad = new bytes[](9);
        bad[0] = "";
        bad[1] = abi.encodePacked(uint8(1), uint64(block.chainid), body);              // packed 29 bytes
        bad[2] = abi.encode(uint8(2), block.chainid, body);                            // wrong version
        bad[3] = abi.encode(uint8(1), block.chainid + 1, body);                        // another chain
        bad[4] = abi.encodePacked(abi.encode(uint8(1), block.chainid, body), uint8(0)); // 97 bytes
        bad[5] = abi.encode(uint8(1), block.chainid, uint256(uint160(body)) | (uint256(1) << 200)); // dirty high bits
        bad[6] = abi.encode(uint8(1), block.chainid, address(impl));                    // not made here
        bad[7] = abi.encode(uint8(1), block.chainid, makeAddr("eoa"));                  // no code
        bad[8] = abi.encode(uint256(1) << 8 | 1, block.chainid, body);                  // version word with extra bits
        for (uint256 i = 0; i < bad.length; i++) {
            _point(bad[i]);
            assertEq(factory.linkedLegalBody(agentId), address(0));
        }
    }

    function test_pointerCopiedOntoAnotherAgentDoesNotLink() public {
        vm.prank(idOwner);
        uint256 otherId = registry.register("ipfs://other");
        bytes memory pointer = factory.encodePointer(body); // read before the prank, which the next call consumes
        vm.prank(idOwner);
        registry.setMetadata(otherId, "legalBody", pointer);
        assertEq(factory.linkedLegalBody(otherId), address(0), "body names a different agentId");
    }

    /// The same check the other way round: the owner writes, under this identity, the pointer of
    /// the body of another identity it holds, one with a HIGHER id. That body names the other
    /// agent, so it does not link here, though it links under its own identity.
    function test_pointerOfAHigherAgentsBodyDoesNotLink() public {
        vm.prank(idOwner);
        uint256 otherId = registry.register("ipfs://other");
        assertGt(otherId, agentId, "the other identity has the higher id");
        LegalBodyFactory.Link memory link = _linkOf(otherId, guardian, DELAY, OA, block.timestamp + 2 hours);
        address otherBody = _createFrom(link, _signLinkOf(ownerPk, link), guardianPk);
        bytes memory pointer = factory.encodePointer(otherBody); // read before the prank, which the next call consumes

        vm.prank(idOwner);
        registry.setMetadata(otherId, "legalBody", pointer);
        assertEq(factory.linkedLegalBody(otherId), otherBody, "linked under its own identity");

        _point(pointer);
        assertEq(factory.linkedLegalBody(agentId), address(0), "body names a different agentId");
    }

    /// A registry read that reverts means not linked: the view answers address(0) and does not
    /// revert. The registry's `ownerOf` reverts for an identity that no longer exists; its
    /// `getMetadata` is made to revert the same way. Once the registry answers again, the body
    /// links again, so nothing but the failed read made the answer.
    function test_registryReadThatRevertsMeansNotLinked() public {
        _point(factory.encodePointer(body));
        assertEq(factory.linkedLegalBody(agentId), body);

        vm.mockCallRevert(
            address(registry),
            abi.encodeCall(registry.ownerOf, (agentId)),
            abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, agentId)
        );
        assertEq(factory.linkedLegalBody(agentId), address(0), "ownerOf reverts");
        vm.clearMockedCalls();
        assertEq(factory.linkedLegalBody(agentId), body, "ownerOf answers again");

        vm.mockCallRevert(address(registry), abi.encodeCall(registry.getMetadata, (agentId, "legalBody")), "");
        assertEq(factory.linkedLegalBody(agentId), address(0), "getMetadata reverts");
        vm.clearMockedCalls();
        assertEq(factory.linkedLegalBody(agentId), body, "getMetadata answers again");
    }

    /// The version and the chain id are each compared as a whole word: a pointer whose version
    /// word or chain-id word has a bit set above its low 128 bits is malformed, whatever its low
    /// bits say.
    function test_pointerWithAHighBitInTheVersionOrChainIdDoesNotLink() public {
        uint256[2] memory highBits = [uint256(1) << 128, uint256(1) << 255];
        for (uint256 i = 0; i < highBits.length; i++) {
            _point(abi.encode(uint256(1) | highBits[i], block.chainid, body));
            assertEq(factory.linkedLegalBody(agentId), address(0), "a high bit in the version word");
            _point(abi.encode(uint256(1), block.chainid | highBits[i], body));
            assertEq(factory.linkedLegalBody(agentId), address(0), "a high bit in the chain-id word");
        }
        _point(factory.encodePointer(body));
        assertEq(factory.linkedLegalBody(agentId), body, "the well-formed pointer links");
    }

    /// The version and the chain id must each be equal, not merely no higher: a pointer of
    /// version 0, and one written for a chain with a lower id (an Arc mainnet pointer, 5042,
    /// read on Arc testnet, 5042002), do not link. The malformed pointers above are all higher.
    function test_pointerWithALowerVersionOrChainIdDoesNotLink() public {
        _point(abi.encode(uint256(0), block.chainid, body));
        assertEq(factory.linkedLegalBody(agentId), address(0), "version 0");
        _point(abi.encode(uint256(1), block.chainid - 1, body));
        assertEq(factory.linkedLegalBody(agentId), address(0), "a lower chain id");
        _point(abi.encode(uint256(1), uint256(0), body));
        assertEq(factory.linkedLegalBody(agentId), address(0), "chain id 0");
        _point(factory.encodePointer(body));
        assertEq(factory.linkedLegalBody(agentId), body, "the well-formed pointer links");
    }

    function test_identityTransferBreaksLinkButPointerSurvives() public {
        bytes memory p = factory.encodePointer(body);
        _point(p);
        address buyer = makeAddr("buyer");
        vm.prank(idOwner);
        registry.transferFrom(idOwner, buyer, agentId);
        assertEq(registry.getMetadata(agentId, "legalBody"), p);
        assertEq(factory.linkedLegalBody(agentId), address(0));
        // The buyer and the guardian re-link the body, and the pointer that stayed links again.
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory guardianSig = _sign(guardianPk, factory.relinkDigest(body, agentId, buyer, 0, deadline));
        vm.prank(buyer);
        factory.relink(body, deadline, "", guardianSig);
        assertEq(factory.linkedLegalBody(agentId), body, "linked again after a re-link");
    }

    function test_dissolutionBreaksLink() public {
        _point(factory.encodePointer(body));
        vm.prank(guardian);
        LegalBody(body).initiateDissolution();
        assertEq(factory.linkedLegalBody(agentId), address(0), "winding down is not linked");
    }

    function test_guardianCancelsOwnDissolutionAndLinkReturns() public {
        _point(factory.encodePointer(body));
        assertEq(factory.linkedLegalBody(agentId), body);
        vm.prank(guardian);
        LegalBody(body).initiateDissolution();
        assertEq(factory.linkedLegalBody(agentId), address(0), "winding down is not linked");
        vm.prank(guardian);
        LegalBody(body).cancelDissolution();
        assertEq(factory.linkedLegalBody(agentId), body, "a cancelled dissolution links again");
    }

    function test_clearedPointerUnlinks() public {
        _point(factory.encodePointer(body));
        _point("");
        assertEq(factory.linkedLegalBody(agentId), address(0));
    }

    function test_unknownAgentIdReturnsZero() public view {
        assertEq(factory.linkedLegalBody(424242), address(0));
    }
}
