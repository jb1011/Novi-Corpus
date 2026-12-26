// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LegalBody} from "../src/LegalBody.sol";
import {LegalBodyFactory} from "../src/LegalBodyFactory.sol";
import {LegalManager} from "../src/LegalManager.sol";
import {ILegalBody} from "../src/interfaces/ILegalBody.sol";
import {LegalBodyUpgradeTestBase} from "./helpers/LegalBodyUpgradeBase.sol";
import {
    LegalBodyV2Mock,
    LegalBodyV3Mock,
    LegalBodyFaultyMock,
    LegalBodySwitchedFaultyMock,
    LegalBodyRestoresRecordMock,
    LegalBodyChangesAgentMock,
    LegalBodyChangesFingerprintMock,
    LegalBodyChangesStatusMock,
    LegalBodyUnreadableMock,
    LegalBodySwitchedUnreadableMock,
    LegalBodyNoMigrateMock,
    LegalBodyRevertingMigrateMock,
    LegalBodyMovesRegistrarMock,
    LegalBodyNumberedMock,
    LegalBodyUncountedMigrateMock,
    LegalBodyReentrantMigrateMock,
    LegalBodyExtraStatusMock
} from "./mocks/LegalBodyVersions.sol";
import {MockERC1271Wallet} from "./mocks/MockERC1271Wallet.sol";
import {MockForwarder} from "./mocks/MockForwarder.sol";
import {RevertingInitializer} from "./mocks/RevertingInitializer.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC1967} from "@openzeppelin/contracts/interfaces/IERC1967.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ERC1967Utils} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Utils.sol";
import {UpgradeableBeacon} from "@openzeppelin/contracts/proxy/beacon/UpgradeableBeacon.sol";
import {BeaconProxy} from "@openzeppelin/contracts/proxy/beacon/BeaconProxy.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts/proxy/utils/UUPSUpgradeable.sol";
import {Errors} from "@openzeppelin/contracts/utils/Errors.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";

/// @dev Looks like a locked logic contract on every check but one: its `initialize` succeeds.
contract OpenInitializeLogic {
    function registrar() external pure returns (address) {
        return address(0);
    }

    function initialize(address, address, uint256, uint256, bytes32) external {}

    function proxiableUUID() external pure returns (bytes32) {
        return ERC1967Utils.IMPLEMENTATION_SLOT;
    }
}

/// @dev Looks like a locked logic contract on every check but one: its UUPS slot is not ERC-1967's.
contract WrongSlotLogic {
    function registrar() external pure returns (address) {
        return address(0);
    }

    function initialize(address, address, uint256, uint256, bytes32) external pure {
        revert Initializable.InvalidInitialization();
    }

    function proxiableUUID() external pure returns (bytes32) {
        return bytes32(uint256(1));
    }
}

/// @dev Looks like a locked logic contract on every check, but its `initialize` reverts with the
///      `InvalidInitialization` selector followed by one more word.
contract SelectorAndMoreBytesLogic {
    function registrar() external pure returns (address) {
        return address(0);
    }

    function initialize(address, address, uint256, uint256, bytes32) external pure {
        bytes memory reason = abi.encodePacked(Initializable.InvalidInitialization.selector, uint256(1));
        assembly {
            revert(add(reason, 0x20), mload(reason))
        }
    }

    function proxiableUUID() external pure returns (bytes32) {
        return ERC1967Utils.IMPLEMENTATION_SLOT;
    }
}

/// @dev A look-alike of a locked logic contract whose answer to each of the three checks
///      `publishVersion` makes is set at deployment: the address `registrar()` answers, the bytes
///      `initialize` reverts with, whether `proxiableUUID()` answers at all, and the slot it
///      answers. With no `proxiableUUID()` it reverts with no data, as a contract without the
///      function does. The honest setting (an empty registrar, `InvalidInitialization`, the
///      ERC-1967 slot) passes all three, so a target can be made wrong on one check alone.
contract ProbeLookAlike {
    address private immutable REGISTRAR;
    bool private immutable HAS_PROXIABLE_UUID;
    bytes32 private immutable SLOT;
    bytes private initializeReason;

    constructor(address registrar_, bytes memory initializeReason_, bool hasProxiableUUID_, bytes32 slot_) {
        REGISTRAR = registrar_;
        initializeReason = initializeReason_;
        HAS_PROXIABLE_UUID = hasProxiableUUID_;
        SLOT = slot_;
    }

    function registrar() external view returns (address) {
        return REGISTRAR;
    }

    function initialize(address, address, uint256, uint256, bytes32) external view {
        bytes memory reason = initializeReason;
        assembly {
            revert(add(reason, 0x20), mload(reason))
        }
    }

    function proxiableUUID() external view returns (bytes32) {
        if (!HAS_PROXIABLE_UUID) revert();
        return SLOT;
    }
}

abstract contract LegalBodyUpgradeUnitBase is LegalBodyUpgradeTestBase {
    address internal body;

    function setUp() public virtual override {
        super.setUp();
        body = _create();
    }

    /// @dev A body of this factory for the same identity, with guardian `g`, who adopts with
    ///      `adopterPk`'s signature.
    function _createFor(address g, uint256 adopterPk, uint256 deadline) internal returns (address created) {
        bytes memory sig = _signLink(ownerPk, agentId, g, DELAY, OA, deadline);
        created = _createFrom(_linkOf(agentId, g, DELAY, OA, deadline), sig, adopterPk);
    }

    function _record(address b) internal view returns (address g, uint64 delay, uint32 version) {
        return factory.bodyRecord(b);
    }

    /// @dev Sends a guardian-signed schedule for `version` and expects `err`. The signature is
    ///      valid unless `sig` is given.
    function _expectScheduleRevert(address b, uint256 version, uint256 deadline, bytes memory sig, bytes memory err)
        internal
    {
        vm.prank(stranger);
        vm.expectRevert(err);
        factory.scheduleLegalBodyUpgrade(b, version, deadline, sig);
    }

    function _point(address b) internal {
        bytes memory pointer = factory.encodePointer(b);
        vm.prank(idOwner);
        registry.setMetadata(agentId, "legalBody", pointer);
    }
}

contract LegalBodyUpgradeCreationTest is LegalBodyUpgradeUnitBase {
    function test_creation_bodyIsProxyOfVersionOne() public view {
        assertEq(_implementationOf(body), address(impl));
        assertEq(factory.versionOf(body), 1);
    }

    function test_creation_predictedAddressMatches() public {
        uint256 deadline = block.timestamp + 2 hours;
        address predicted = factory.predictLegalBody(factory.linkDigest(agentId, guardian, DELAY, OA, deadline));
        assertEq(_createWith(deadline), predicted);
    }

    /// A body starts on the version its guardian adopted, at the address predicted before any
    /// publication: version 1 when the guardian adopts it after a publication, version 2 when
    /// the guardian adopts that.
    function test_creation_startsOnAdoptedVersion_predictionUnmovedByPublication() public {
        uint256 start = vm.getBlockTimestamp();
        uint256 deadline = start + 2 hours;
        bytes32 digest = factory.linkDigest(agentId, guardian, DELAY, OA, deadline);
        address before = factory.predictLegalBody(digest);
        // A link the identity owner signs a week later, once version 2 is old enough.
        uint256 otherDeadline = start + 7 days + 1 hours;
        bytes32 otherDigest = factory.linkDigest(agentId, guardian, DELAY, OA, otherDeadline);
        address otherBefore = factory.predictLegalBody(otherDigest);
        LegalBodyV2Mock published = _publishV2();
        assertEq(factory.predictLegalBody(digest), before);
        assertEq(factory.predictLegalBody(otherDigest), otherBefore);

        address created = _createWith(deadline);
        assertEq(created, before);
        assertEq(_implementationOf(created), address(impl), "adopted version 1 after a publication");
        assertEq(factory.versionOf(created), 1);

        vm.warp(start + 7 days);
        address onTwo = _createAt(otherDeadline, 2);
        assertEq(onTwo, otherBefore, "the adopted version does not move the address");
        assertEq(_implementationOf(onTwo), address(published), "adopted version 2");
        assertEq(factory.versionOf(onTwo), 2);
    }

    function test_creation_bodiesShareCodeHash() public {
        address second = _createWith(block.timestamp + 2 hours);
        assertTrue(second != body);
        assertEq(second.codehash, body.codehash);
    }

    function test_creation_recordHoldsGuardianDelayAndVersionOne() public view {
        (address g, uint64 delay, uint32 version) = _record(body);
        assertEq(g, guardian);
        assertEq(delay, DELAY);
        assertEq(version, 1);
        assertEq(factory.versionOf(address(0xB0D1)), 0);
    }

    function test_constructor_publishesVersionOne() public {
        address expected = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        vm.expectEmit(true, true, true, true, expected);
        emit LegalBodyFactory.VersionPublished(1, address(impl), address(impl).codehash);
        LegalBodyFactory f = new LegalBodyFactory(address(impl), address(registry), novi);
        assertEq(address(f), expected);
        assertEq(f.versionCount(), 1);
        LegalBodyFactory.Version memory v = f.versionInfo(1);
        assertEq(v.implementation, address(impl));
        assertEq(v.codehash, address(impl).codehash);
        assertEq(v.publishedAt, block.timestamp);
        assertFalse(v.withdrawn);
        assertEq(f.versionOfImplementation(address(impl)), 1);
    }
}

contract LegalBodyUpgradePublishTest is LegalBodyUpgradeUnitBase {
    function _expectPublishRevert(address target, bytes memory err) internal {
        vm.prank(novi);
        vm.expectRevert(err);
        factory.publishVersion(target);
    }

    function _notImplementation(address target) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(LegalBodyFactory.NotImplementation.selector, target);
    }

    function test_publish_ownerOnly() public {
        LegalBodyV2Mock v2 = new LegalBodyV2Mock();
        address[3] memory callers = [stranger, guardian, idOwner];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, callers[i]));
            factory.publishVersion(address(v2));
        }
        assertEq(factory.versionCount(), 1);
    }

    function test_publish_refusesAddressWithoutCode() public {
        address empty = makeAddr("empty");
        _expectPublishRevert(empty, abi.encodeWithSelector(LegalBodyFactory.NotContract.selector, empty));
    }

    function test_publish_refusesDuplicate() public {
        LegalBodyV2Mock v2 = _publishV2();
        _expectPublishRevert(address(v2), abi.encodeWithSelector(LegalBodyFactory.VersionExists.selector, address(v2)));
        _expectPublishRevert(
            address(impl), abi.encodeWithSelector(LegalBodyFactory.VersionExists.selector, address(impl))
        );
    }

    /// A locked LegalManager has no upgrade entry point: a body moved to it could never leave it.
    /// It has no `registrar()`, so the probe's call itself reverts, with no factory error.
    function test_publish_refusesPlainLegalManager() public {
        LegalManager plain = new LegalManager();
        vm.prank(novi);
        vm.expectRevert();
        factory.publishVersion(address(plain));
        assertEq(factory.versionCount(), 1);
    }

    /// Its `initialize` succeeds; the refusal rolls that initialisation back.
    function test_publish_refusesUninitialisedERC1967Proxy() public {
        address proxy = address(new ERC1967Proxy(address(impl), ""));
        _expectPublishRevert(proxy, _notImplementation(proxy));
        assertEq(LegalBody(proxy).registrar(), address(0), "the probe left no trace");
    }

    function test_publish_refusesLiveBody() public {
        _expectPublishRevert(body, _notImplementation(body));
    }

    function test_publish_refusesUninitialisedBeaconProxy() public {
        UpgradeableBeacon beacon = new UpgradeableBeacon(address(impl), address(this));
        address proxy = address(new BeaconProxy(address(beacon), ""));
        _expectPublishRevert(proxy, _notImplementation(proxy));
        assertEq(LegalBody(proxy).registrar(), address(0), "the probe left no trace");
    }

    function test_publish_refusesContractWhoseInitializeSucceeds() public {
        OpenInitializeLogic open = new OpenInitializeLogic();
        _expectPublishRevert(address(open), _notImplementation(address(open)));
    }

    function test_publish_refusesInitializeRevertingOtherwise() public {
        RevertingInitializer bad = new RevertingInitializer();
        _expectPublishRevert(address(bad), _notImplementation(address(bad)));
    }

    function test_publish_refusesWrongProxiableSlot() public {
        WrongSlotLogic wrong = new WrongSlotLogic();
        _expectPublishRevert(address(wrong), _notImplementation(address(wrong)));
    }

    /// The probe of `initialize` reads the error's selector, the first 4 bytes of the reason,
    /// and nothing after them: a target that reverts with `InvalidInitialization` followed by
    /// more bytes passes it, and is published like any other locked logic contract.
    function test_publish_acceptsInitializeRevertingWithTheSelectorAndMoreBytes() public {
        SelectorAndMoreBytesLogic extra = new SelectorAndMoreBytesLogic();
        (bool ok, bytes memory reason) =
            address(extra).call(abi.encodeCall(LegalBody.initialize, (address(1), address(2), 1 hours, 0, bytes32(0))));
        assertFalse(ok);
        assertEq(reason, abi.encodePacked(Initializable.InvalidInitialization.selector, uint256(1)));
        assertEq(reason.length, 36);

        vm.prank(novi);
        uint256 version = factory.publishVersion(address(extra));
        assertEq(version, 2);
        assertEq(factory.versionCount(), 2);
        assertEq(factory.versionInfo(2).implementation, address(extra));
        assertEq(factory.versionOfImplementation(address(extra)), 2);
    }

    /// @dev A probe look-alike that passes all three checks.
    function _honestLookAlike() internal returns (ProbeLookAlike) {
        return new ProbeLookAlike(
            address(0),
            abi.encodeWithSelector(Initializable.InvalidInitialization.selector),
            true,
            ERC1967Utils.IMPLEMENTATION_SLOT
        );
    }

    /// @dev Expects the publication of `target` to be refused with `NotImplementation`, and the
    ///      list to stay as it was.
    function _expectLookAlikeRefused(ProbeLookAlike target) internal {
        _expectPublishRevert(address(target), _notImplementation(address(target)));
        assertEq(factory.versionCount(), 1);
    }

    /// The honest look-alike is published, so each refusal below comes from the one setting it
    /// changes.
    function test_publish_acceptsTheHonestProbeLookAlike() public {
        ProbeLookAlike honest = _honestLookAlike();
        assertEq(_publish(address(honest)), 2);
        assertEq(factory.versionInfo(2).implementation, address(honest));
    }

    /// The first check alone: a target with a registrar, honest on the other two.
    function test_publish_refusesRegistrarSetAlone() public {
        _expectLookAlikeRefused(
            new ProbeLookAlike(
                makeAddr("someRegistrar"),
                abi.encodeWithSelector(Initializable.InvalidInitialization.selector),
                true,
                ERC1967Utils.IMPLEMENTATION_SLOT
            )
        );
    }

    /// The second check alone: `initialize` reverts with a 4-byte error one below the
    /// `InvalidInitialization` selector, then one above it, the other two checks honest.
    function test_publish_refusesWrongInitializeErrorAlone() public {
        uint32 right = uint32(Initializable.InvalidInitialization.selector);
        bytes4[2] memory wrong = [bytes4(right - 1), bytes4(right + 1)];
        for (uint256 i = 0; i < wrong.length; i++) {
            _expectLookAlikeRefused(
                new ProbeLookAlike(address(0), abi.encodePacked(wrong[i]), true, ERC1967Utils.IMPLEMENTATION_SLOT)
            );
        }
    }

    /// The third check alone: `proxiableUUID()` answers a slot one below the ERC-1967 slot, then
    /// one above it, the other two checks honest.
    function test_publish_refusesWrongSlotOnEitherSideAlone() public {
        uint256 right = uint256(ERC1967Utils.IMPLEMENTATION_SLOT);
        bytes32[2] memory wrong = [bytes32(right - 1), bytes32(right + 1)];
        for (uint256 i = 0; i < wrong.length; i++) {
            _expectLookAlikeRefused(
                new ProbeLookAlike(
                    address(0), abi.encodeWithSelector(Initializable.InvalidInitialization.selector), true, wrong[i]
                )
            );
        }
    }

    /// The third check alone: a target with no `proxiableUUID()`, honest on the other two, which
    /// a body moved to it could never leave.
    function test_publish_refusesNoProxiableUUIDAlone() public {
        _expectLookAlikeRefused(
            new ProbeLookAlike(
                address(0), abi.encodeWithSelector(Initializable.InvalidInitialization.selector), false, bytes32(0)
            )
        );
    }

    /// The registry has no `registrar()`: the probe's call itself reverts, with no factory error.
    function test_publish_refusesNonLegalManager() public {
        vm.prank(novi);
        vm.expectRevert();
        factory.publishVersion(address(registry));
        assertEq(factory.versionCount(), 1);
    }

    function test_publish_emitsAndStores() public {
        vm.warp(block.timestamp + 5 days);
        LegalBodyV2Mock v2 = new LegalBodyV2Mock();
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.VersionPublished(2, address(v2), address(v2).codehash);
        vm.prank(novi);
        uint256 version = factory.publishVersion(address(v2));

        assertEq(version, 2);
        assertEq(factory.versionCount(), 2);
        LegalBodyFactory.Version memory v = factory.versionInfo(2);
        assertEq(v.implementation, address(v2));
        assertEq(v.codehash, address(v2).codehash);
        assertEq(v.publishedAt, block.timestamp);
        assertFalse(v.withdrawn);
        assertEq(factory.versionOfImplementation(address(v2)), 2);
    }

    function test_publish_changesNoBody() public {
        _publishV2();
        _publishV3();
        assertEq(factory.versionOf(body), 1);
        assertEq(_implementationOf(body), address(impl));
        (,, uint32 version) = _record(body);
        assertEq(version, 1);
        assertEq(_pendingVersion(body), 0);
    }
}

contract LegalBodyUpgradeWithdrawTest is LegalBodyUpgradeUnitBase {
    LegalBodyV2Mock internal v2;

    function setUp() public override {
        super.setUp();
        v2 = _publishV2();
    }

    function _withdraw(uint256 version) internal {
        vm.prank(novi);
        factory.withdrawVersion(version);
    }

    function _expectWithdrawRevert(uint256 version, bytes memory err) internal {
        vm.prank(novi);
        vm.expectRevert(err);
        factory.withdrawVersion(version);
    }

    function test_withdraw_ownerOnly() public {
        address[3] memory callers = [stranger, guardian, idOwner];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, callers[i]));
            factory.withdrawVersion(2);
        }
        assertFalse(factory.versionInfo(2).withdrawn);
    }

    function test_withdraw_refusesVersionOne() public {
        _expectWithdrawRevert(1, abi.encodeWithSelector(LegalBodyFactory.FirstVersionCannotBeWithdrawn.selector));
    }

    function test_withdraw_refusesUnknownVersion() public {
        _expectWithdrawRevert(0, abi.encodeWithSelector(LegalBodyFactory.UnknownVersion.selector, 0));
        _expectWithdrawRevert(3, abi.encodeWithSelector(LegalBodyFactory.UnknownVersion.selector, 3));
    }

    function test_withdraw_refusesTwice() public {
        _withdraw(2);
        _expectWithdrawRevert(2, abi.encodeWithSelector(LegalBodyFactory.VersionIsWithdrawn.selector, 2));
    }

    function test_withdraw_emitsAndMarks() public {
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.VersionWithdrawn(2, address(v2));
        _withdraw(2);
        LegalBodyFactory.Version memory v = factory.versionInfo(2);
        assertTrue(v.withdrawn);
        assertEq(v.implementation, address(v2), "the entry stays listed");
        assertEq(factory.versionCount(), 2);
    }

    function test_withdraw_stopsWaitingUpgrade() public {
        uint256 executableAt = _schedule(body, 2);
        _withdraw(2);
        vm.warp(executableAt);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.VersionIsWithdrawn.selector, 2));
        factory.executeLegalBodyUpgrade(body);
        assertEq(_implementationOf(body), address(impl));
        assertEq(factory.versionOf(body), 1);
    }

    function test_withdraw_stopsScheduling() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signUpgrade(guardianPk, body, 2, deadline);
        _withdraw(2);
        _expectScheduleRevert(
            body, 2, deadline, sig, abi.encodeWithSelector(LegalBodyFactory.VersionIsWithdrawn.selector, 2)
        );
        assertEq(factory.upgradeNonce(body), 0);
    }

    function test_withdraw_bodyOnItStaysAndCanMoveOn() public {
        _upgrade(body, 2);
        _withdraw(2);
        assertEq(factory.versionOf(body), 2);
        assertEq(_implementationOf(body), address(v2));

        LegalBodyV3Mock v3 = _publishV3();
        _upgrade(body, 3);
        assertEq(factory.versionOf(body), 3);
        assertEq(_implementationOf(body), address(v3));
    }
}

contract LegalBodyUpgradeScheduleTest is LegalBodyUpgradeUnitBase {
    LegalBodyV2Mock internal v2;
    LegalBodyV3Mock internal v3;
    uint256 internal deadline;

    function setUp() public override {
        super.setUp();
        v2 = _publishV2();
        v3 = _publishV3();
        deadline = block.timestamp + 1 hours;
    }

    function _badSignature() internal pure returns (bytes memory) {
        return abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector);
    }

    function test_schedule_refusesStrangerSignature() public {
        bytes memory sig = _signUpgrade(0xDEAD, body, 2, deadline);
        _expectScheduleRevert(body, 2, deadline, sig, _badSignature());
    }

    function test_schedule_refusesIdentityOwnerSignature() public {
        bytes memory sig = _signUpgrade(ownerPk, body, 2, deadline);
        _expectScheduleRevert(body, 2, deadline, sig, _badSignature());
    }

    function test_schedule_refusesUsedNonce() public {
        bytes memory sig = _signUpgrade(guardianPk, body, 2, deadline);
        vm.prank(stranger);
        factory.scheduleLegalBodyUpgrade(body, 2, deadline, sig);
        _expectScheduleRevert(body, 2, deadline, sig, _badSignature());
        assertEq(factory.upgradeNonce(body), 1);
    }

    function test_schedule_refusesSignatureForAnotherBody() public {
        address second = _createWith(block.timestamp + 2 hours);
        bytes memory sig = _signUpgrade(guardianPk, second, 2, deadline);
        _expectScheduleRevert(body, 2, deadline, sig, _badSignature());
    }

    function test_schedule_refusesSignatureForAnotherVersion() public {
        bytes memory sig = _signUpgrade(guardianPk, body, 3, deadline);
        _expectScheduleRevert(body, 2, deadline, sig, _badSignature());
    }

    function test_schedule_refusesPastDeadline() public {
        uint256 past = block.timestamp - 1;
        bytes memory sig = _signUpgrade(guardianPk, body, 2, past);
        _expectScheduleRevert(body, 2, past, sig, abi.encodeWithSelector(LegalBodyFactory.BadDeadline.selector));
    }

    function test_schedule_refusesDeadlineTooFar() public {
        uint256 far = block.timestamp + 24 hours + 1;
        bytes memory sig = _signUpgrade(guardianPk, body, 2, far);
        _expectScheduleRevert(body, 2, far, sig, abi.encodeWithSelector(LegalBodyFactory.BadDeadline.selector));
    }

    function test_schedule_acceptsDeadlineBounds() public {
        bytes memory sig = _signUpgrade(guardianPk, body, 2, block.timestamp + 24 hours);
        vm.prank(stranger);
        factory.scheduleLegalBodyUpgrade(body, 2, block.timestamp + 24 hours, sig);
        sig = _signUpgrade(guardianPk, body, 3, block.timestamp);
        vm.prank(stranger);
        factory.scheduleLegalBodyUpgrade(body, 3, block.timestamp, sig);
        assertEq(_pendingVersion(body), 3);
    }

    function test_schedule_refusesUnpublishedVersion() public {
        address unpublished = address(new LegalBodyNumberedMock(4));
        bytes memory sig = _sign(guardianPk, factory.upgradeDigest(body, 4, unpublished, 0, deadline));
        _expectScheduleRevert(
            body, 4, deadline, sig, abi.encodeWithSelector(LegalBodyFactory.UnknownVersion.selector, 4)
        );
        sig = _sign(guardianPk, factory.upgradeDigest(body, 0, address(0), 0, deadline));
        _expectScheduleRevert(
            body, 0, deadline, sig, abi.encodeWithSelector(LegalBodyFactory.UnknownVersion.selector, 0)
        );
    }

    function test_schedule_refusesCurrentVersion() public {
        bytes memory sig = _signUpgrade(guardianPk, body, 1, deadline);
        _expectScheduleRevert(
            body, 1, deadline, sig, abi.encodeWithSelector(LegalBodyFactory.NotNewerVersion.selector, 1)
        );
    }

    function test_schedule_refusesOlderVersion() public {
        _upgrade(body, 3);
        uint256 d = block.timestamp + 1 hours;
        bytes memory sig = _signUpgrade(guardianPk, body, 2, d);
        _expectScheduleRevert(body, 2, d, sig, abi.encodeWithSelector(LegalBodyFactory.NotNewerVersion.selector, 2));
        sig = _signUpgrade(guardianPk, body, 3, d);
        _expectScheduleRevert(body, 3, d, sig, abi.encodeWithSelector(LegalBodyFactory.NotNewerVersion.selector, 3));
    }

    function test_schedule_refusesBodyOfAnotherFactory() public {
        LegalBodyFactory other = new LegalBodyFactory(address(impl), address(registry), novi);
        bytes memory link = _sign(ownerPk, other.linkDigest(agentId, guardian, DELAY, OA, deadline));
        LegalBodyFactory.Link memory otherLink = _link(deadline);
        bytes memory adoptionSig =
            _sign(guardianPk, other.adoptionDigest(otherLink, WORDS, agentKey, 1, address(impl), block.timestamp));
        LegalBodyFactory.Adoption memory adoption = LegalBodyFactory.Adoption({
            statement: WORDS, agentKey: agentKey, version: 1, issuedAt: block.timestamp, signature: adoptionSig
        });
        vm.prank(novi);
        address foreign = other.createLegalBody(otherLink, link, adoption);
        bytes memory sig = _sign(guardianPk, factory.upgradeDigest(foreign, 2, address(v2), 0, deadline));
        _expectScheduleRevert(
            foreign, 2, deadline, sig, abi.encodeWithSelector(LegalBodyFactory.NotLegalBody.selector, foreign)
        );
    }

    function test_schedule_refusesNonBody() public {
        address notBody = address(impl);
        bytes memory sig = _sign(guardianPk, factory.upgradeDigest(notBody, 2, address(v2), 0, deadline));
        _expectScheduleRevert(
            notBody, 2, deadline, sig, abi.encodeWithSelector(LegalBodyFactory.NotLegalBody.selector, notBody)
        );
    }

    function test_schedule_refusesMalformedSignature() public {
        bytes memory sig = _signUpgrade(guardianPk, body, 2, deadline);
        bytes memory shortSig = new bytes(64);
        for (uint256 i = 0; i < 64; i++) {
            shortSig[i] = sig[i];
        }
        _expectScheduleRevert(body, 2, deadline, shortSig, _badSignature());
        _expectScheduleRevert(body, 2, deadline, abi.encodePacked(sig, uint8(0)), _badSignature());
    }

    function test_schedule_acceptsERC1271Guardian() public {
        uint256 walletPk = 0xC0FFEE;
        MockERC1271Wallet wallet = new MockERC1271Wallet(vm.addr(walletPk));
        address walletBody = _createFor(address(wallet), walletPk, block.timestamp + 2 hours);
        bytes memory sig = _sign(walletPk, factory.upgradeDigest(walletBody, 2, address(v2), 0, deadline));
        vm.prank(stranger);
        factory.scheduleLegalBodyUpgrade(walletBody, 2, deadline, sig);
        assertEq(_pendingVersion(walletBody), 2);
    }

    function test_schedule_acceptsEIP7702Guardian() public {
        _delegate7702(guardian);
        bytes memory sig = _signUpgrade(guardianPk, body, 2, deadline);
        vm.prank(stranger);
        factory.scheduleLegalBodyUpgrade(body, 2, deadline, sig);
        assertEq(_pendingVersion(body), 2);
    }

    function test_schedule_sentByAnyoneRecordsAndEmits() public {
        bytes memory sig = _signUpgrade(guardianPk, body, 2, deadline);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyUpgradeScheduled(body, 2, address(v2), block.timestamp + DELAY);
        vm.prank(address(0xCAFE));
        factory.scheduleLegalBodyUpgrade(body, 2, deadline, sig);

        (uint64 version, uint64 executableAt) = factory.pendingUpgrade(body);
        assertEq(version, 2);
        assertEq(executableAt, block.timestamp + DELAY);
        assertEq(factory.upgradeNonce(body), 1);
        assertEq(_implementationOf(body), address(impl), "scheduling moves nothing");
    }

    function test_schedule_secondReplacesFirstAndRestartsDelay() public {
        _schedule(body, 2);
        vm.warp(block.timestamp + 1 days);
        uint256 executableAt = _schedule(body, 3);
        assertEq(_pendingVersion(body), 3);
        assertEq(executableAt, block.timestamp + DELAY);
        assertEq(factory.upgradeNonce(body), 2);
    }

    /// The guardian approves an upgrade by calling, with an empty signature. Nobody else can
    /// send an empty one, the factory's owner included.
    function test_scheduleUpgrade_byDirectCallOfGuardian() public {
        address[3] memory callers = [stranger, novi, idOwner];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(LegalBodyFactory.BadSignature.selector);
            factory.scheduleLegalBodyUpgrade(body, 2, deadline, "");
        }
        assertEq(factory.upgradeNonce(body), 0);

        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyUpgradeScheduled(body, 2, address(v2), block.timestamp + DELAY);
        vm.prank(guardian);
        factory.scheduleLegalBodyUpgrade(body, 2, deadline, "");
        assertEq(_pendingVersion(body), 2);
        assertEq(_executableAt(body), block.timestamp + DELAY);
        assertEq(factory.upgradeNonce(body), 1, "a direct call uses the nonce");

        vm.warp(_executableAt(body));
        vm.prank(stranger);
        factory.executeLegalBodyUpgrade(body);
        assertEq(factory.versionOf(body), 2);
    }

    /// A guardian that is a contract with no signing feature schedules, cancels and schedules
    /// again by plain calls.
    function test_scheduleUpgrade_byDirectCallOfContractGuardian() public {
        MockForwarder wallet = new MockForwarder();
        address wBody = _createForCallOnlyGuardian(address(wallet), block.timestamp + 2 hours);
        _expectScheduleRevert(wBody, 2, deadline, "", _badSignature());

        wallet.forward(
            address(factory), abi.encodeCall(LegalBodyFactory.scheduleLegalBodyUpgrade, (wBody, 2, deadline, bytes("")))
        );
        assertEq(_pendingVersion(wBody), 2);
        assertEq(factory.upgradeNonce(wBody), 1);

        wallet.forward(address(factory), abi.encodeCall(LegalBodyFactory.cancelLegalBodyUpgrade, (wBody)));
        assertEq(_pendingVersion(wBody), 0);
        assertEq(factory.upgradeNonce(wBody), 2);

        wallet.forward(
            address(factory), abi.encodeCall(LegalBodyFactory.scheduleLegalBodyUpgrade, (wBody, 3, deadline, bytes("")))
        );
        assertEq(_pendingVersion(wBody), 3);
        assertEq(factory.upgradeNonce(wBody), 3);

        vm.warp(_executableAt(wBody));
        vm.prank(stranger);
        factory.executeLegalBodyUpgrade(wBody);
        assertEq(factory.versionOf(wBody), 3);
        assertEq(_implementationOf(wBody), address(v3));
    }

    function test_upgradeDigest_matchesIndependentEncoding() public view {
        bytes32 typeHash = keccak256(
            "LegalBodyUpgrade(address legalBody,uint256 version,address implementation,uint256 nonce,uint256 deadline)"
        );
        bytes32 structHash = keccak256(abi.encode(typeHash, body, uint256(2), address(v2), uint256(5), deadline));
        bytes32 expected = keccak256(abi.encodePacked("\x19\x01", _domainSeparator(), structHash));
        assertEq(factory.upgradeDigest(body, 2, address(v2), 5, deadline), expected);
        assertEq(factory.UPGRADE_TYPEHASH(), typeHash);
    }

    function test_upgradeCancelDigest_matchesIndependentEncoding() public view {
        bytes32 typeHash =
            keccak256("LegalBodyUpgradeCancel(address legalBody,uint256 version,uint256 nonce,uint256 deadline)");
        bytes32 structHash = keccak256(abi.encode(typeHash, body, uint256(2), uint256(5), deadline));
        bytes32 expected = keccak256(abi.encodePacked("\x19\x01", _domainSeparator(), structHash));
        assertEq(factory.upgradeCancelDigest(body, 2, 5, deadline), expected);
        assertEq(factory.UPGRADE_CANCEL_TYPEHASH(), typeHash);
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
}

contract LegalBodyUpgradeCancelTest is LegalBodyUpgradeUnitBase {
    function setUp() public override {
        super.setUp();
        _publishV2();
    }

    function test_cancel_guardianOnly() public {
        _schedule(body, 2);
        address[3] memory callers = [novi, idOwner, stranger];
        assertTrue(idOwner != guardian);
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(LegalBodyFactory.NotGuardian.selector);
            factory.cancelLegalBodyUpgrade(body);
        }
        assertEq(_pendingVersion(body), 2);
    }

    function test_cancel_refusesNonBody() public {
        vm.prank(guardian);
        vm.expectRevert(LegalBodyFactory.NotGuardian.selector);
        factory.cancelLegalBodyUpgrade(makeAddr("notABody"));
    }

    function test_cancel_refusesNothingPending() public {
        vm.prank(guardian);
        vm.expectRevert(LegalBodyFactory.NoPendingUpgrade.selector);
        factory.cancelLegalBodyUpgrade(body);
    }

    function test_cancel_emitsAndClears() public {
        _schedule(body, 2);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyUpgradeCancelled(body, 2);
        vm.prank(guardian);
        factory.cancelLegalBodyUpgrade(body);
        (uint64 version, uint64 executableAt) = factory.pendingUpgrade(body);
        assertEq(version, 0);
        assertEq(executableAt, 0);
    }

    /// An upgrade signed on one chain cannot be scheduled after the chain id changes.
    function test_schedule_refusesSignatureFromAnotherChainId() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signUpgrade(guardianPk, body, 2, deadline);
        vm.chainId(block.chainid + 1);
        _expectScheduleRevert(body, 2, deadline, sig, abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector));
        assertEq(factory.upgradeNonce(body), 0);
    }

    /// An upgrade that was not executed inside its window is dead, and the guardian can sign it
    /// again.
    function test_schedule_againAfterTheWindowLapsed() public {
        uint256 executableAt = _schedule(body, 2);
        vm.warp(executableAt + factory.EXECUTION_WINDOW() + 1);
        vm.expectRevert(LegalBodyFactory.UpgradeExpired.selector);
        factory.executeLegalBodyUpgrade(body);
        assertEq(_pendingVersion(body), 2, "the lapsed upgrade is still recorded");

        _upgrade(body, 2);
        assertEq(factory.versionOf(body), 2);
        assertEq(factory.upgradeNonce(body), 2);
    }

    function test_cancel_thenExecuteRefused() public {
        uint256 executableAt = _schedule(body, 2);
        vm.prank(guardian);
        factory.cancelLegalBodyUpgrade(body);
        vm.warp(executableAt);
        vm.expectRevert(LegalBodyFactory.NoPendingUpgrade.selector);
        factory.executeLegalBodyUpgrade(body);
        assertEq(_implementationOf(body), address(impl));
    }

    /// A direct cancel uses up the nonce, so a signature the guardian made before it and never
    /// sent is dead. A fresh signature works.
    function test_cancel_usesNonceAndVoidsAnUnsentSignature() public {
        if (factory.versionCount() < 3) _publishV3();
        _schedule(body, 2);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory unsent = _signUpgrade(guardianPk, body, 3, deadline);

        vm.prank(guardian);
        factory.cancelLegalBodyUpgrade(body);
        assertEq(factory.upgradeNonce(body), 2, "a direct cancel uses the nonce");
        _expectScheduleRevert(body, 3, deadline, unsent, abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector));
        assertEq(_pendingVersion(body), 0, "nothing was scheduled");

        _upgrade(body, 2);
        assertEq(factory.versionOf(body), 2);
        assertEq(factory.upgradeNonce(body), 3);
    }

    /// Each cancel adds exactly one to the nonce, from any value it starts at, not only after a
    /// first schedule: a second direct cancel starts at 3, a cancel by signature after it at 5.
    function test_cancel_countsTheNonceByOneFromAnyValue() public {
        _schedule(body, 2);
        vm.prank(guardian);
        factory.cancelLegalBodyUpgrade(body);
        assertEq(factory.upgradeNonce(body), 2);

        _schedule(body, 2);
        uint256 before = factory.upgradeNonce(body);
        assertGe(before, 2, "from 2 on, doubling the nonce is not adding one");
        vm.prank(guardian);
        factory.cancelLegalBodyUpgrade(body);
        assertEq(factory.upgradeNonce(body), before + 1, "a direct cancel adds one");

        _schedule(body, 2);
        before = factory.upgradeNonce(body);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signCancel(guardianPk, body, deadline);
        vm.prank(stranger);
        factory.cancelLegalBodyUpgradeBySig(body, deadline, sig);
        assertEq(factory.upgradeNonce(body), before + 1, "a cancel by signature adds one");
    }
}

contract LegalBodyUpgradeCancelBySigTest is LegalBodyUpgradeUnitBase {
    uint256 internal deadline;

    function setUp() public override {
        super.setUp();
        _publishV2();
        _publishV3();
        deadline = block.timestamp + 1 hours;
    }

    function _expectCancelRevert(address b, uint256 d, bytes memory sig, bytes memory err) internal {
        vm.prank(stranger);
        vm.expectRevert(err);
        factory.cancelLegalBodyUpgradeBySig(b, d, sig);
    }

    function test_cancelBySig_sentByStrangerUsesNonce() public {
        _schedule(body, 2);
        bytes memory sig = _signCancel(guardianPk, body, deadline);
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyUpgradeCancelled(body, 2);
        vm.prank(stranger);
        factory.cancelLegalBodyUpgradeBySig(body, deadline, sig);
        assertEq(_pendingVersion(body), 0);
        assertEq(factory.upgradeNonce(body), 2);
    }

    function test_cancelBySig_refusesWrongSigner() public {
        _schedule(body, 2);
        bytes memory sig = _signCancel(ownerPk, body, deadline);
        _expectCancelRevert(body, deadline, sig, abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector));
        assertEq(_pendingVersion(body), 2);
    }

    function test_cancelBySig_refusesPastDeadline() public {
        _schedule(body, 2);
        uint256 past = block.timestamp - 1;
        bytes memory sig = _signCancel(guardianPk, body, past);
        _expectCancelRevert(body, past, sig, abi.encodeWithSelector(LegalBodyFactory.BadDeadline.selector));
    }

    function test_cancelBySig_refusesDeadlineTooFar() public {
        _schedule(body, 2);
        uint256 far = block.timestamp + 24 hours + 1;
        bytes memory sig = _signCancel(guardianPk, body, far);
        _expectCancelRevert(body, far, sig, abi.encodeWithSelector(LegalBodyFactory.BadDeadline.selector));
    }

    function test_cancelBySig_refusesReuse() public {
        _schedule(body, 2);
        bytes memory sig = _signCancel(guardianPk, body, deadline);
        vm.prank(stranger);
        factory.cancelLegalBodyUpgradeBySig(body, deadline, sig);
        _expectCancelRevert(body, deadline, sig, abi.encodeWithSelector(LegalBodyFactory.NoPendingUpgrade.selector));
        // Same version pending again: the used nonce still kills the old signature.
        _schedule(body, 2);
        _expectCancelRevert(body, deadline, sig, abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector));
        assertEq(_pendingVersion(body), 2);
    }

    function test_cancelBySig_signatureDeadAfterNewSchedule() public {
        _schedule(body, 2);
        bytes memory sig = _signCancel(guardianPk, body, deadline);
        _schedule(body, 2);
        _expectCancelRevert(body, deadline, sig, abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector));
        assertEq(_pendingVersion(body), 2);
    }

    function test_cancelBySig_refusesSignatureForAnotherBody() public {
        address second = _createWith(block.timestamp + 2 hours);
        _schedule(body, 2);
        _schedule(second, 2);
        bytes memory sig = _signCancel(guardianPk, second, deadline);
        _expectCancelRevert(body, deadline, sig, abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector));
        assertEq(_pendingVersion(body), 2);
    }

    /// Checked before the deadline and the signature: an empty signature and a zero deadline
    /// still give this error.
    function test_cancelBySig_refusesNothingPending() public {
        _expectCancelRevert(body, 0, "", abi.encodeWithSelector(LegalBodyFactory.NoPendingUpgrade.selector));
    }

    function test_cancelBySig_refusesNonBody() public {
        address notBody = makeAddr("notABody");
        _expectCancelRevert(
            notBody, deadline, "", abi.encodeWithSelector(LegalBodyFactory.NotLegalBody.selector, notBody)
        );
    }
}

contract LegalBodyUpgradeExecuteTest is LegalBodyUpgradeUnitBase {
    LegalBodyV2Mock internal v2;
    LegalBodyV3Mock internal v3;

    function setUp() public override {
        super.setUp();
        v2 = _publishV2();
        v3 = _publishV3();
    }

    function _execute(address caller) internal {
        vm.prank(caller);
        factory.executeLegalBodyUpgrade(body);
    }

    function _expectExecuteRevert(bytes memory err) internal {
        vm.prank(stranger);
        vm.expectRevert(err);
        factory.executeLegalBodyUpgrade(body);
    }

    function _assertOnVersionOne() internal view {
        assertEq(_implementationOf(body), address(impl));
        assertEq(factory.versionOf(body), 1);
    }

    function test_execute_refusesOneSecondEarly() public {
        uint256 executableAt = _schedule(body, 2);
        vm.warp(executableAt - 1);
        _expectExecuteRevert(abi.encodeWithSelector(LegalBodyFactory.UpgradeTooEarly.selector));
        _assertOnVersionOne();
    }

    function test_execute_atDelay() public {
        uint256 executableAt = _schedule(body, 2);
        vm.warp(executableAt);
        _execute(stranger);
        assertEq(factory.versionOf(body), 2);
    }

    function test_execute_atLastSecondOfWindow() public {
        uint256 executableAt = _schedule(body, 2);
        vm.warp(executableAt + factory.EXECUTION_WINDOW());
        _execute(stranger);
        assertEq(factory.versionOf(body), 2);
    }

    function test_execute_refusesAfterWindow() public {
        uint256 executableAt = _schedule(body, 2);
        vm.warp(executableAt + 30 days + 1);
        _expectExecuteRevert(abi.encodeWithSelector(LegalBodyFactory.UpgradeExpired.selector));
        _assertOnVersionOne();
        assertEq(_pendingVersion(body), 2);
    }

    function test_execute_byAnyone() public {
        vm.warp(_schedule(body, 2));
        _execute(address(0xCAFE));
        assertEq(_implementationOf(body), address(v2));
    }

    function test_execute_refusesTwice() public {
        vm.warp(_schedule(body, 2));
        _execute(stranger);
        _expectExecuteRevert(abi.encodeWithSelector(LegalBodyFactory.NoPendingUpgrade.selector));
        assertEq(LegalBodyV2Mock(payable(body)).migrations(), 1);
    }

    function test_execute_refusesNothingPending() public {
        _expectExecuteRevert(abi.encodeWithSelector(LegalBodyFactory.NoPendingUpgrade.selector));
    }

    function test_execute_supersededVersionNeverApplied() public {
        _schedule(body, 3);
        uint256 executableAt = _schedule(body, 2);
        vm.warp(executableAt);
        _execute(stranger);
        assertEq(factory.versionOf(body), 2);
        assertEq(_implementationOf(body), address(v2));
        _expectExecuteRevert(abi.encodeWithSelector(LegalBodyFactory.NoPendingUpgrade.selector));
        assertEq(_implementationOf(body), address(v2));
    }

    function test_execute_refusesChangedCode() public {
        uint256 executableAt = _schedule(body, 2);
        vm.etch(address(v2), address(v3).code);
        vm.warp(executableAt);
        _expectExecuteRevert(abi.encodeWithSelector(LegalBodyFactory.VersionCodeChanged.selector, 2));
        _assertOnVersionOne();
    }

    /// A changed code is refused whichever side of the published hash its own hash falls on.
    /// The mocks' code hashes change with every build, so the test does not name two codes: it
    /// adds two bytes to the published code, tries each of their 65,536 values in one buffer,
    /// and keeps the first code whose hash is below the published one and the first whose hash
    /// is above. Two bytes, not one: with 256 tries, about one build in 130 would have a
    /// published hash so near one end that no code is found on the narrow side.
    function test_execute_refusesChangedCodeWithAHashBelowOrAbove() public {
        uint256 executableAt = _schedule(body, 2);
        bytes memory published = address(v2).code;
        bytes32 publishedHash = factory.versionInfo(2).codehash;
        assertEq(keccak256(published), publishedHash);
        bytes memory candidate = abi.encodePacked(published, uint16(0));
        uint256 last = candidate.length - 1;
        bytes memory below;
        bytes memory above;
        for (uint256 i = 0; i < 65536 && (below.length == 0 || above.length == 0); i++) {
            candidate[last - 1] = bytes1(uint8(i >> 8));
            candidate[last] = bytes1(uint8(i));
            if (keccak256(candidate) < publishedHash) {
                if (below.length == 0) below = bytes.concat(candidate);
            } else if (above.length == 0) {
                above = bytes.concat(candidate);
            }
        }
        assertEq(below.length, published.length + 2, "a code was found below");
        assertEq(above.length, published.length + 2, "a code was found above");
        assertLt(uint256(keccak256(below)), uint256(publishedHash), "a code whose hash is below");
        assertGt(uint256(keccak256(above)), uint256(publishedHash), "a code whose hash is above");

        vm.warp(executableAt);
        bytes[2] memory changed = [below, above];
        for (uint256 i = 0; i < changed.length; i++) {
            vm.etch(address(v2), changed[i]);
            _expectExecuteRevert(abi.encodeWithSelector(LegalBodyFactory.VersionCodeChanged.selector, 2));
            _assertOnVersionOne();
        }
    }

    function test_execute_revertingMigrationLeavesBodyAndPending() public {
        LegalBodyRevertingMigrateMock bad = new LegalBodyRevertingMigrateMock();
        uint256 version = _publish(address(bad));
        uint256 executableAt = _schedule(body, version);
        vm.warp(executableAt);
        _expectExecuteRevert(abi.encodeWithSelector(LegalBodyRevertingMigrateMock.MigrationFailed.selector));
        _assertOnVersionOne();
        (,, uint32 recorded) = _record(body);
        assertEq(recorded, 1);
        (uint64 pendingVersion, uint64 pendingAt) = factory.pendingUpgrade(body);
        assertEq(pendingVersion, version);
        assertEq(pendingAt, executableAt);
    }

    function test_execute_emitsBothEventsAndMoves() public {
        vm.warp(_schedule(body, 2));
        vm.expectEmit(true, true, true, true, body);
        emit IERC1967.Upgraded(address(v2));
        vm.expectEmit(true, true, true, true, address(factory));
        emit LegalBodyFactory.LegalBodyUpgraded(body, 2, address(v2));
        _execute(stranger);

        assertEq(factory.versionOf(body), 2);
        assertEq(_implementationOf(body), address(v2));
        (address g, uint64 delay, uint32 version) = _record(body);
        assertEq(version, 2);
        assertEq(g, guardian);
        assertEq(delay, DELAY);
        assertEq(_pendingVersion(body), 0);
        assertEq(LegalBodyV2Mock(payable(body)).versionLabel(), "v2");
    }
}

contract LegalBodyUpgradeMigrationTest is LegalBodyUpgradeUnitBase {
    function test_migrate_stepwiseAndSkipEndAlike() public {
        _publishV2();
        _publishV3();
        address skipper = _createWith(block.timestamp + 2 hours);

        _upgrade(body, 2);
        _upgrade(body, 3);
        _upgrade(skipper, 3);

        LegalBodyV3Mock stepwise = LegalBodyV3Mock(payable(body));
        LegalBodyV3Mock skipped = LegalBodyV3Mock(payable(skipper));
        assertEq(stepwise.added(), 42);
        assertEq(stepwise.addedThree(), 7);
        assertEq(skipped.added(), 42);
        assertEq(skipped.addedThree(), 7);
        assertEq(stepwise.migrations(), 2);
        assertEq(skipped.migrations(), 1);
    }

    function test_migrate_stepNeverRunsTwice() public {
        _publishV2();
        _publishV3();
        _upgrade(body, 2);
        assertEq(LegalBodyV2Mock(payable(body)).added(), 42);
        assertEq(LegalBodyV2Mock(payable(body)).migrations(), 1);
        _upgrade(body, 3);
        assertEq(LegalBodyV3Mock(payable(body)).added(), 42, "version 2's step is not run again");
        assertEq(LegalBodyV3Mock(payable(body)).migrations(), 2);
    }

    function test_migrate_versionWithoutMigrateNeverApplies() public {
        LegalBodyNoMigrateMock noMigrate = new LegalBodyNoMigrateMock();
        uint256 version = _publish(address(noMigrate));
        uint256 executableAt = _schedule(body, version);
        vm.warp(executableAt);
        vm.prank(stranger);
        vm.expectRevert(Errors.FailedCall.selector);
        factory.executeLegalBodyUpgrade(body);
        assertEq(_implementationOf(body), address(impl));
        assertEq(factory.versionOf(body), 1);
        assertEq(_pendingVersion(body), version);
    }

    /// The body's counter follows its version, whether it moves one version at a time or skips.
    function test_migrate_counterFollowsTheVersion() public {
        _publishV2();
        _publishV3();
        address skipper = _createWith(block.timestamp + 2 hours);
        assertEq(LegalBody(payable(body)).initializedVersion(), 1);

        _upgrade(body, 2);
        assertEq(LegalBody(payable(body)).initializedVersion(), 2);
        _upgrade(body, 3);
        assertEq(LegalBody(payable(body)).initializedVersion(), 3);
        _upgrade(skipper, 3);
        assertEq(LegalBody(payable(skipper)).initializedVersion(), 3);

        // The logic contracts themselves are locked at the largest value.
        assertEq(impl.initializedVersion(), type(uint64).max);
    }

    /// A version whose step is numbered above the number it is listed under cannot be applied:
    /// it would leave the body unable to take the next version.
    function test_migrate_refusesStepNumberedAboveTheVersion() public {
        uint256 version = _publish(address(new LegalBodyNumberedMock(3)));
        assertEq(version, 2);
        _expectMismatch(body, version, 3);
    }

    /// A version whose step is numbered below its listing passes `reinitializer` for a body that
    /// skips to it, and is refused all the same.
    function test_migrate_refusesStepNumberedBelowTheVersion() public {
        _publishV2();
        uint256 version = _publish(address(new LegalBodyNumberedMock(2)));
        assertEq(version, 3);
        _expectMismatch(body, version, 2);
    }

    /// A step that does not count itself leaves the counter where it was, and is refused.
    function test_migrate_refusesStepThatDoesNotCountItself() public {
        uint256 version = _publish(address(new LegalBodyUncountedMigrateMock()));
        _expectMismatch(body, version, 1);
    }

    /// Schedules `version` for `legalBody`, waits, and expects the execute to revert because the
    /// body's counter would be `initialized`; nothing moved and the upgrade is still pending.
    function _expectMismatch(address legalBody, uint256 version, uint256 initialized) internal {
        uint256 executableAt = _schedule(legalBody, version);
        vm.warp(executableAt);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.MigrationNumberMismatch.selector, version, initialized));
        factory.executeLegalBodyUpgrade(legalBody);
        assertEq(_implementationOf(legalBody), address(impl));
        assertEq(factory.versionOf(legalBody), 1);
        assertEq(_pendingVersion(legalBody), version);
        assertEq(LegalBody(payable(legalBody)).initializedVersion(), 1);
    }

    /// A migration that calls back into the factory cannot execute the upgrade a second time:
    /// the pending upgrade was cleared before the body's code was called.
    function test_migrate_cannotReenterTheUpgrade() public {
        uint256 version = _publish(address(new LegalBodyReentrantMigrateMock()));
        _upgrade(body, version);
        LegalBodyReentrantMigrateMock upgraded = LegalBodyReentrantMigrateMock(payable(body));
        assertFalse(upgraded.reentered(), "the second execute went through");
        assertEq(upgraded.refusal(), abi.encodeWithSelector(LegalBodyFactory.NoPendingUpgrade.selector));
        assertEq(factory.versionOf(body), version);
        assertEq(LegalBody(payable(body)).initializedVersion(), version);
    }

    function test_migrate_directCallRefused() public {
        _publishV2();
        _upgrade(body, 2);
        address[4] memory callers = [guardian, novi, idOwner, stranger];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(LegalBody.NotRegistrar.selector);
            LegalBodyV2Mock(payable(body)).migrate(1);
        }
        assertEq(LegalBodyV2Mock(payable(body)).added(), 42);
    }

    function test_migrate_secondRunByRegistrarRefused() public {
        _publishV2();
        _upgrade(body, 2);
        vm.prank(address(factory));
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        LegalBodyV2Mock(payable(body)).migrate(1);
        assertEq(LegalBodyV2Mock(payable(body)).added(), 42);
        assertEq(LegalBodyV2Mock(payable(body)).migrations(), 1);
    }
}

/// @dev The check after every move: the body must still name the guardian the factory records,
///      the same agent, the same fingerprint and the same status, or the upgrade reverts
///      `VersionBrokeBody`.
contract LegalBodyUpgradeCheckTest is LegalBodyUpgradeUnitBase {
    /// @dev Schedules `version`, waits, and expects the execute to revert `VersionBrokeBody`.
    ///      Nothing moved: the upgrade is still pending, the record still says version 1, and the
    ///      body still runs version 1's code with its guardian, agent, fingerprint and the Active
    ///      status.
    function _expectBroke(uint256 version) internal {
        uint256 executableAt = _schedule(body, version);
        vm.warp(executableAt);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.VersionBrokeBody.selector, version));
        factory.executeLegalBodyUpgrade(body);

        (uint64 pendingVersion, uint64 pendingAt) = factory.pendingUpgrade(body);
        assertEq(pendingVersion, version, "the upgrade is still pending");
        assertEq(pendingAt, executableAt);
        (,, uint32 recorded) = _record(body);
        assertEq(recorded, 1, "the record still says version 1");
        assertEq(_implementationOf(body), address(impl), "the body's code");
        LegalBody lb = LegalBody(body);
        assertEq(lb.guardian(), guardian, "the body's guardian");
        assertEq(lb.agentId(), agentId, "the body's agent");
        assertEq(lb.operatingAgreementHash(), OA, "the body's fingerprint");
        assertEq(uint8(lb.status()), uint8(ILegalBody.Status.Active), "the body's status");
        assertEq(lb.initializedVersion(), 1);
    }

    function test_upgrade_versionThatOverwritesTheGuardianIsRefused() public {
        _expectBroke(_publish(address(new LegalBodyFaultyMock())));
    }

    function test_upgrade_versionThatChangesTheAgentIsRefused() public {
        _expectBroke(_publish(address(new LegalBodyChangesAgentMock())));
    }

    function test_upgrade_versionThatChangesTheFingerprintIsRefused() public {
        _expectBroke(_publish(address(new LegalBodyChangesFingerprintMock())));
    }

    /// The body's status reads well before the move and reverts after it.
    function test_upgrade_versionThatMakesTheStatusUnreadableIsRefused() public {
        _expectBroke(_publish(address(new LegalBodyExtraStatusMock())));
    }

    function test_upgrade_versionThatChangesTheStatusIsRefused() public {
        _expectBroke(_publish(address(new LegalBodyChangesStatusMock())));
    }

    /// The body's agent reads well before the move and reverts after it.
    function test_upgrade_versionWhoseReadsRevertIsRefused() public {
        _expectBroke(_publish(address(new LegalBodyUnreadableMock())));
    }

    /// A body on a version whose reads of its agent and fingerprint already revert can still be
    /// repaired: a read that failed before the move is not compared after it. The guardian in
    /// the factory's record approves a sound version 3, and afterwards both reads answer what
    /// the body had at creation.
    function test_upgrade_repairsABodyWhoseReadsAlreadyFail() public {
        _publish(address(new LegalBodySwitchedUnreadableMock()));
        _upgrade(body, 2);
        LegalBodySwitchedUnreadableMock(payable(body)).switchOnFault();
        vm.expectRevert(LegalBodySwitchedUnreadableMock.Unreadable.selector);
        LegalBody(body).agentId();
        vm.expectRevert(LegalBodySwitchedUnreadableMock.Unreadable.selector);
        LegalBody(body).operatingAgreementHash();

        LegalBodyV3Mock v3 = _publishV3();
        _upgrade(body, 3);
        assertEq(factory.versionOf(body), 3);
        assertEq(_implementationOf(body), address(v3));
        assertEq(LegalBody(body).agentId(), agentId, "the agent the body had at creation");
        assertEq(LegalBody(body).operatingAgreementHash(), OA, "the fingerprint the body had at creation");
        assertEq(LegalBody(body).guardian(), guardian);
    }

    /// A body whose status read already fails can still move: a read that failed before the move
    /// is not compared after it. The mocked revert stands for the whole execute, so the status
    /// fails to read on both sides of the move; once it is cleared, the body answers the status
    /// it had.
    function test_upgrade_repairsABodyWhoseStatusReadAlreadyFails() public {
        LegalBodyV2Mock v2 = _publishV2();
        vm.warp(_schedule(body, 2));
        vm.mockCallRevert(body, abi.encodeWithSignature("status()"), "");
        (bool ok,) = body.staticcall(abi.encodeWithSignature("status()"));
        assertFalse(ok, "the status read fails before the move");

        vm.prank(stranger);
        factory.executeLegalBodyUpgrade(body);
        vm.clearMockedCalls();
        assertEq(factory.versionOf(body), 2);
        assertEq(_implementationOf(body), address(v2));
        assertEq(uint8(LegalBody(body).status()), uint8(ILegalBody.Status.Active), "the status the body had");
    }

    /// A version that both leaves the counter short of its number and overwrites the guardian is
    /// refused for the counter. LegalBodyFaultyMock's step is numbered 2: listed as version 3, it
    /// runs for a body on version 1, overwrites the guardian and leaves the counter at 2.
    function test_upgrade_counterMismatchStillComesFirst() public {
        _publishV2();
        uint256 version = _publish(address(new LegalBodyFaultyMock()));
        assertEq(version, 3);
        uint256 executableAt = _schedule(body, version);
        vm.warp(executableAt);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.MigrationNumberMismatch.selector, 3, 2));
        factory.executeLegalBodyUpgrade(body);
        assertEq(_pendingVersion(body), version);
        assertEq(_implementationOf(body), address(impl));
        assertEq(LegalBody(body).guardian(), guardian);
    }
}

/// @dev The body runs a faulty version that rewrote its guardian and delay after the move. The
///      factory still reads only its own record. Version 3 is the repair, the only kind of
///      version such a body can move on to.
contract LegalBodyUpgradeRecordTest is LegalBodyUpgradeUnitBase {
    address internal wrongGuardian;

    function setUp() public override {
        super.setUp();
        _publish(address(new LegalBodySwitchedFaultyMock(address(0xBAD))));
        _upgrade(body, 2);
        LegalBodySwitchedFaultyMock(payable(body)).switchOnFault();
        _publish(address(new LegalBodyRestoresRecordMock()));
        wrongGuardian = LegalBody(body).guardian();
    }

    function test_record_faultyVersionRewritesBodyNotRecord() public view {
        LegalBodySwitchedFaultyMock faulty = LegalBodySwitchedFaultyMock(payable(body));
        assertEq(wrongGuardian, faulty.WRONG_GUARDIAN());
        assertEq(LegalBody(body).amendmentDelay(), faulty.WRONG_DELAY());
        (address g, uint64 delay, uint32 version) = _record(body);
        assertEq(g, guardian);
        assertEq(delay, DELAY);
        assertEq(version, 2);
    }

    function test_record_nextUpgradeWaitsRecordedDelay() public {
        uint256 scheduledAt = block.timestamp;
        uint256 executableAt = _schedule(body, 3);
        assertEq(executableAt, scheduledAt + DELAY);
        vm.warp(scheduledAt + 1 hours);
        vm.expectRevert(LegalBodyFactory.UpgradeTooEarly.selector);
        factory.executeLegalBodyUpgrade(body);
        vm.warp(executableAt);
        factory.executeLegalBodyUpgrade(body);
        assertEq(factory.versionOf(body), 3);
    }

    function test_record_wrongGuardianCannotCancel() public {
        _schedule(body, 3);
        vm.prank(wrongGuardian);
        vm.expectRevert(LegalBodyFactory.NotGuardian.selector);
        factory.cancelLegalBodyUpgrade(body);
        vm.prank(guardian);
        factory.cancelLegalBodyUpgrade(body);
        assertEq(_pendingVersion(body), 0);
    }

    function test_record_wrongGuardianCannotSchedule() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signUpgrade(0xDEAD, body, 3, deadline);
        vm.prank(wrongGuardian);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.scheduleLegalBodyUpgrade(body, 3, deadline, sig);
    }
}

/// @dev The body names a guardian whose key the test holds: that key's real signatures are
///      still refused, because the factory reads only its own record.
contract LegalBodyUpgradeRecordKnownKeyTest is LegalBodyUpgradeUnitBase {
    uint256 internal constant WRONG_PK = 0xBADBAD;

    function setUp() public override {
        super.setUp();
        _publish(address(new LegalBodySwitchedFaultyMock(vm.addr(WRONG_PK))));
        _upgrade(body, 2);
        LegalBodySwitchedFaultyMock(payable(body)).switchOnFault();
        _publishV3();
    }

    function test_record_bodyGuardianSignatureRefusedForSchedule() public {
        assertEq(LegalBody(body).guardian(), vm.addr(WRONG_PK));
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signUpgrade(WRONG_PK, body, 3, deadline);
        _expectScheduleRevert(body, 3, deadline, sig, abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector));
        sig = _signUpgrade(guardianPk, body, 3, deadline);
        vm.prank(stranger);
        factory.scheduleLegalBodyUpgrade(body, 3, deadline, sig);
        assertEq(_executableAt(body), block.timestamp + DELAY);
    }

    function test_record_bodyGuardianSignatureRefusedForCancel() public {
        _schedule(body, 3);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signCancel(WRONG_PK, body, deadline);
        vm.prank(stranger);
        vm.expectRevert(LegalBodyFactory.BadSignature.selector);
        factory.cancelLegalBodyUpgradeBySig(body, deadline, sig);
        assertEq(_pendingVersion(body), 3);
    }
}

contract LegalBodyUpgradeLockTest is LegalBodyUpgradeUnitBase {
    /// @dev Every party but the registrar is refused a direct upgrade of `b`.
    function _assertLocked(address b) internal {
        address target = address(new LegalBodyV3Mock());
        address[5] memory callers = [guardian, novi, idOwner, stranger, LegalBody(b).guardian()];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(LegalBody.NotRegistrar.selector);
            LegalBody(payable(b)).upgradeToAndCall(target, "");
        }
    }

    function test_lock_versionOne() public {
        _assertLocked(body);
    }

    function test_lock_afterV2AndMovesOn() public {
        _publishV2();
        _upgrade(body, 2);
        _assertLocked(body);
        LegalBodyV3Mock v3 = _publishV3();
        _upgrade(body, 3);
        assertEq(_implementationOf(body), address(v3));
    }

    function test_lock_afterV3AndMovesOn() public {
        _publishV2();
        _publishV3();
        _upgrade(body, 3);
        _assertLocked(body);
        LegalBodyNumberedMock v4 = new LegalBodyNumberedMock(4);
        _publish(address(v4));
        _upgrade(body, 4);
        assertEq(_implementationOf(body), address(v4));
    }

    /// The body runs a faulty version that rewrote its guardian after the move. It stays locked,
    /// and moves on to the version that repairs it.
    function test_lock_afterFaultyAndMovesOn() public {
        _publish(address(new LegalBodySwitchedFaultyMock(address(0xBAD))));
        _upgrade(body, 2);
        LegalBodySwitchedFaultyMock(payable(body)).switchOnFault();
        _assertLocked(body);
        LegalBodyRestoresRecordMock repair = new LegalBodyRestoresRecordMock();
        _publish(address(repair));
        _upgrade(body, 3);
        assertEq(_implementationOf(body), address(repair));
    }

    function test_lock_afterNumberedAndMovesOn() public {
        _publish(address(new LegalBodyNumberedMock(2)));
        _upgrade(body, 2);
        _assertLocked(body);
        LegalBodyNumberedMock v3 = new LegalBodyNumberedMock(3);
        _publish(address(v3));
        _upgrade(body, 3);
        assertEq(_implementationOf(body), address(v3));
        assertEq(LegalBodyNumberedMock(payable(body)).lastFromVersion(), 2);
    }

    /// Once the registrar moved, the factory is refused like everyone else.
    function test_lock_afterRegistrarMoved() public {
        address newRegistrar = makeAddr("laterFactory");
        _publish(address(new LegalBodyMovesRegistrarMock(newRegistrar)));
        _upgrade(body, 2);
        assertEq(LegalBody(body).registrar(), newRegistrar);
        _assertLocked(body);
        _publishV3();
        vm.warp(_schedule(body, 3));
        vm.expectRevert(LegalBody.NotRegistrar.selector);
        factory.executeLegalBodyUpgrade(body);
    }
}

contract LegalBodyUpgradeStatusTest is LegalBodyUpgradeUnitBase {
    LegalBodyV2Mock internal v2;

    function setUp() public override {
        super.setUp();
        v2 = _publishV2();
    }

    function _status() internal view returns (ILegalBody.Status) {
        return LegalBody(body).status();
    }

    function test_status_upgradeWhileWindingDown() public {
        vm.prank(guardian);
        LegalBody(body).initiateDissolution();
        _upgrade(body, 2);
        assertEq(_implementationOf(body), address(v2));
        assertEq(uint8(_status()), uint8(ILegalBody.Status.WindingDown));
    }

    function test_status_upgradeWhileDissolved() public {
        vm.prank(guardian);
        LegalBody(body).initiateDissolution();
        vm.warp(block.timestamp + DELAY);
        vm.prank(guardian);
        LegalBody(body).finalizeDissolution();
        _upgrade(body, 2);
        assertEq(_implementationOf(body), address(v2));
        assertEq(uint8(_status()), uint8(ILegalBody.Status.Dissolved));
    }

    function test_status_dissolutionDuringDelayDoesNotStopUpgrade() public {
        uint256 executableAt = _schedule(body, 2);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(guardian);
        LegalBody(body).initiateDissolution();
        vm.warp(executableAt);
        factory.executeLegalBodyUpgrade(body);
        assertEq(_implementationOf(body), address(v2));
        assertEq(uint8(_status()), uint8(ILegalBody.Status.WindingDown));
    }
}

contract LegalBodyUpgradeCoexistenceTest is LegalBodyUpgradeUnitBase {
    bytes32 internal constant NEW = keccak256("oa-manifest-v2");
    LegalBodyV2Mock internal v2;

    function setUp() public override {
        super.setUp();
        v2 = _publishV2();
    }

    function _scheduleAmendment(bytes32 h) internal {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(guardianPk, factory.amendmentDigest(body, h, factory.amendmentNonce(body), deadline));
        vm.prank(novi);
        factory.scheduleOperatingAgreementUpdate(body, h, deadline, sig);
    }

    function _oa() internal view returns (bytes32) {
        return LegalBody(body).operatingAgreementHash();
    }

    function test_coexist_upgradeThenAmendment() public {
        _scheduleAmendment(NEW);
        uint256 amendmentAt = LegalBody(body).scheduledAt(NEW);
        uint256 executableAt = _schedule(body, 2);
        vm.warp(executableAt);
        factory.executeLegalBodyUpgrade(body);

        (bytes32 pendingHash,) = _pendingAmendment(body);
        assertEq(pendingHash, NEW, "the factory still holds the amendment");
        assertEq(LegalBody(body).scheduledAt(NEW), amendmentAt, "the body still holds its time");
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(_oa(), NEW);
        assertEq(_implementationOf(body), address(v2));
    }

    function test_coexist_amendmentThenUpgrade() public {
        _scheduleAmendment(NEW);
        uint256 executableAt = _schedule(body, 2);
        vm.warp(executableAt);
        factory.executeOperatingAgreementUpdate(body, NEW);
        assertEq(_oa(), NEW);
        factory.executeLegalBodyUpgrade(body);
        assertEq(_implementationOf(body), address(v2));
        assertEq(_oa(), NEW, "the upgrade keeps the amended agreement");
    }
}

contract LegalBodyUpgradeBodyTest is LegalBodyUpgradeUnitBase {
    function test_body_upgradeRefusedToNonRegistrars() public {
        LegalBodyV2Mock v2 = new LegalBodyV2Mock();
        address[3] memory callers = [guardian, novi, stranger];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(LegalBody.NotRegistrar.selector);
            LegalBody(payable(body)).upgradeToAndCall(address(v2), "");
        }
        assertEq(_implementationOf(body), address(impl));
    }

    function test_body_logicContractRefusesUpgrade() public {
        LegalBodyV2Mock v2 = new LegalBodyV2Mock();
        vm.prank(address(factory));
        vm.expectRevert(UUPSUpgradeable.UUPSUnauthorizedCallContext.selector);
        impl.upgradeToAndCall(address(v2), "");
    }

    /// The logic contract names the ERC-1967 implementation slot, and only the logic contract
    /// answers: the same call through a body is refused.
    function test_body_proxiableUUIDAnswersOnlyOnTheLogicContract() public {
        assertEq(impl.proxiableUUID(), ERC1967Utils.IMPLEMENTATION_SLOT);
        vm.expectRevert(UUPSUpgradeable.UUPSUnauthorizedCallContext.selector);
        LegalBody(payable(body)).proxiableUUID();
    }

    function test_body_initializeRefused() public {
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        impl.initialize(address(1), address(2), 1 hours, 0, bytes32(0));
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        LegalBody(body).initialize(address(1), address(2), 1 hours, 0, bytes32(0));
    }
}

contract LegalBodyUpgradeLinkTest is LegalBodyUpgradeUnitBase {
    function test_linked_returnsBody() public {
        _point(body);
        assertEq(factory.linkedLegalBody(agentId), body);
    }

    function test_linked_zeroOnceRegistrarMoved() public {
        _point(body);
        assertEq(factory.linkedLegalBody(agentId), body);
        _publish(address(new LegalBodyMovesRegistrarMock(makeAddr("laterFactory"))));
        _upgrade(body, 2);
        assertEq(factory.linkedLegalBody(agentId), address(0));
    }

    /// A body that reports a status this factory does not know is not linked, and the read does
    /// not revert.
    function test_linked_zeroForAStatusTheFactoryDoesNotKnow() public {
        _point(body);
        assertEq(factory.linkedLegalBody(agentId), body);
        // What a later version with a fourth status would answer.
        vm.mockCall(body, abi.encodeWithSignature("status()"), abi.encode(uint256(3)));
        assertEq(factory.linkedLegalBody(agentId), address(0));
    }

    /// A body whose status cannot be read at all is not linked either. The factory refuses a move
    /// to a version that leaves the status unreadable, so the revert is mocked.
    function test_linked_zeroWhenTheStatusReadReverts() public {
        _point(body);
        assertEq(factory.linkedLegalBody(agentId), body);
        vm.mockCallRevert(body, abi.encodeWithSignature("status()"), "");
        (bool ok,) = body.staticcall(abi.encodeWithSignature("status()"));
        assertFalse(ok, "the body's own status read reverts");
        assertEq(factory.linkedLegalBody(agentId), address(0));
    }

    function test_linked_survivesOrdinaryUpgrade() public {
        _point(body);
        _publishV2();
        _upgrade(body, 2);
        assertEq(factory.linkedLegalBody(agentId), body);
    }
}
