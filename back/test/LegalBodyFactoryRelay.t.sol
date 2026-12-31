// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {ControllerRelayHarness} from "./helpers/ControllerRelayHarness.sol";
import {ControllerSelectors} from "../src/libraries/ControllerSelectors.sol";
import {NoviController} from "../src/NoviController.sol";
import {LegalBodyFactory} from "../src/LegalBodyFactory.sol";
import {LegalBody} from "../src/LegalBody.sol";
import {LegalManager} from "../src/LegalManager.sol";
import {MockIdentityRegistry} from "./mocks/MockIdentityRegistry.sol";
import {LegalBodyV2Mock} from "./mocks/LegalBodyVersions.sol";

contract LegalBodyFactoryRelayTest is ControllerRelayHarness {
    MockIdentityRegistry internal registry;
    LegalBody internal impl;
    LegalBodyFactory internal factory;
    address internal stranger = makeAddr("stranger");
    uint256 internal ownerPk = 0xA11CE;
    uint256 internal guardianPk = 0xB0B;
    address internal guardian;
    uint256 internal agentId;
    bytes32 internal constant OA = keccak256("oa-manifest-v1");
    uint256 internal constant DELAY = 48 hours;

    function setUp() public {
        vm.warp(1_700_000_000);
        registry = new MockIdentityRegistry();
        (bytes4[] memory ps, address[] memory pt) = _registryPins(address(registry));
        controller = new NoviController(24 hours, admin, executor, _grantedSelectors(), ps, pt);
        impl = new LegalBody();
        factory = new LegalBodyFactory(address(impl), address(registry), address(controller));
        guardian = vm.addr(guardianPk);
        vm.prank(makeAddr("burn")); // a test contract cannot receive the registry's _safeMint
        registry.register("ipfs://burn-id-0");
        vm.prank(vm.addr(ownerPk));
        agentId = registry.register("ipfs://agent");
        _minimalCeremony(address(factory));
    }

    function _sig(uint256 pk, bytes32 d) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, d);
        return abi.encodePacked(r, s, v);
    }

    function _createCall(uint256 deadline) internal view returns (bytes memory) {
        bytes memory linkSig = _sig(ownerPk, factory.linkDigest(agentId, guardian, DELAY, OA, deadline));
        LegalBodyFactory.Link memory link = LegalBodyFactory.Link({
            agentId: agentId, guardian: guardian, amendmentDelay: DELAY, operatingAgreementHash: OA, deadline: deadline
        });
        // The guardian adopts version 1 now.
        string memory words = "I adopt this Charter for this agent.";
        address agentKey = vm.addr(0xA6E7);
        bytes memory adoptionSig = _sig(
            guardianPk, factory.adoptionDigest(link, words, agentKey, 1, address(impl), block.timestamp)
        );
        LegalBodyFactory.Adoption memory adoption = LegalBodyFactory.Adoption({
            statement: words, agentKey: agentKey, version: 1, issuedAt: block.timestamp, signature: adoptionSig
        });
        return abi.encodeCall(LegalBodyFactory.createLegalBody, (link, linkSig, adoption));
    }

    function _createViaRelay() internal returns (address body) {
        body = abi.decode(_relayOk(executor, address(factory), _createCall(block.timestamp + 1 hours)), (address));
    }

    /// @dev The deploy script labels the printed ceremony by position, so this order is load-bearing.
    function test_minimalGrantsOrder() public pure {
        bytes4[] memory s = ControllerSelectors.minimalGrants();
        assertEq(s.length, 2);
        assertEq(s[0], LegalBodyFactory.createLegalBody.selector);
        assertEq(s[1], LegalBodyFactory.scheduleOperatingAgreementUpdate.selector);
    }

    function test_minimalReleaseSelectorsOrder() public pure {
        bytes4[] memory s = ControllerSelectors.minimalReleaseSelectors();
        assertEq(s.length, 2);
        assertEq(s[0], LegalBodyFactory.publishVersion.selector);
        assertEq(s[1], LegalBodyFactory.withdrawVersion.selector);
    }

    /// The pins are the grants, then the release selectors, then the take-back selector, each
    /// once, each to the factory.
    function test_minimalPinsPairEverySelectorWithTheFactory() public view {
        bytes4[] memory grants = ControllerSelectors.minimalGrants();
        bytes4[] memory release = ControllerSelectors.minimalReleaseSelectors();
        bytes4[] memory takeBack = ControllerSelectors.minimalTakeBackSelectors();
        (bytes4[] memory s, address[] memory t) = ControllerSelectors.minimalPins(address(factory));
        assertEq(s.length, 5);
        assertEq(t.length, 5);
        assertEq(s[0], LegalBodyFactory.createLegalBody.selector);
        assertEq(s[1], LegalBodyFactory.scheduleOperatingAgreementUpdate.selector);
        assertEq(s[2], LegalBodyFactory.publishVersion.selector);
        assertEq(s[3], LegalBodyFactory.withdrawVersion.selector);
        assertEq(s[4], LegalBodyFactory.disavowLegalBody.selector);
        for (uint256 i = 0; i < grants.length; i++) {
            assertEq(s[i], grants[i]);
        }
        for (uint256 i = 0; i < release.length; i++) {
            assertEq(s[grants.length + i], release[i]);
        }
        for (uint256 i = 0; i < takeBack.length; i++) {
            assertEq(s[grants.length + release.length + i], takeBack[i]);
        }
        for (uint256 i = 0; i < s.length; i++) {
            assertEq(t[i], address(factory));
        }
    }

    function test_ceremony_pinsAndGrants() public view {
        bytes4[] memory s = ControllerSelectors.minimalGrants();
        for (uint256 i = 0; i < s.length; i++) {
            assertEq(controller.boundTarget(s[i]), address(factory));
            assertTrue(controller.hasRole(bytes32(s[i]), executor));
        }
        bytes4[] memory release = ControllerSelectors.minimalReleaseSelectors();
        for (uint256 i = 0; i < release.length; i++) {
            assertEq(controller.boundTarget(release[i]), address(factory), "release selector pinned");
            assertFalse(controller.hasRole(bytes32(release[i]), executor), "never granted to the executor");
            assertFalse(controller.hasRole(bytes32(release[i]), admin), "not held by the administrator");
        }
        assertEq(factory.owner(), address(controller), "owned from construction, no acceptOwnership ceremony");
    }

    function test_executorCannotRelayReleaseSelectors() public {
        bytes memory publish = abi.encodeCall(LegalBodyFactory.publishVersion, (address(impl)));
        (bool ok, bytes memory ret) = _relay(executor, address(factory), publish);
        assertFalse(ok);
        assertEq(
            ret,
            abi.encodeWithSelector(
                NoviController.NotAuthorized.selector, LegalBodyFactory.publishVersion.selector, executor
            )
        );
        (ok, ret) = _relay(executor, address(factory), abi.encodeCall(LegalBodyFactory.withdrawVersion, (1)));
        assertFalse(ok);
        assertEq(
            ret,
            abi.encodeWithSelector(
                NoviController.NotAuthorized.selector, LegalBodyFactory.withdrawVersion.selector, executor
            )
        );
        assertEq(factory.versionCount(), 1);
    }

    /// A release is one ceremony: a single-use helper holds the selector for one call.
    function test_releaseCeremonyPublishesAndWithdraws() public {
        LegalBodyV2Mock v2 = new LegalBodyV2Mock();
        bytes memory ret = _breakGlass(address(factory), abi.encodeCall(LegalBodyFactory.publishVersion, (address(v2))));
        assertEq(abi.decode(ret, (uint256)), 2);
        assertEq(factory.versionInfo(2).implementation, address(v2));

        _breakGlass(address(factory), abi.encodeCall(LegalBodyFactory.withdrawVersion, (2)));
        assertTrue(factory.versionInfo(2).withdrawn);
    }

    /// Even a holder of a release selector can reach nothing but the factory with it.
    function test_releaseSelectorIsPinnedToTheFactory() public {
        LegalBodyFactory decoy = new LegalBodyFactory(address(impl), address(registry), address(controller));
        address releaseKey = makeAddr("releaseKey");
        _grant(LegalBodyFactory.publishVersion.selector, releaseKey);
        (bool ok, bytes memory ret) =
            _relay(releaseKey, address(decoy), abi.encodeCall(LegalBodyFactory.publishVersion, (address(impl))));
        assertFalse(ok);
        assertEq(
            ret,
            abi.encodeWithSelector(
                NoviController.TargetNotBound.selector, LegalBodyFactory.publishVersion.selector, address(decoy)
            )
        );
    }

    // ── the take-back: pinned to the factory, granted to no one ──────────

    /// The hot key cannot take a body back.
    function test_takeBack_executorCannotRelayIt() public {
        address body = _createViaRelay();
        (bool ok, bytes memory ret) = _relay(
            executor, address(factory), abi.encodeCall(LegalBodyFactory.disavowLegalBody, (body, "a reason"))
        );
        assertFalse(ok);
        assertEq(
            ret,
            abi.encodeWithSelector(
                NoviController.NotAuthorized.selector, LegalBodyFactory.disavowLegalBody.selector, executor
            )
        );
        assertTrue(factory.isLegalBody(body));
    }

    /// Even a holder of the take-back selector can reach nothing but the factory with it.
    function test_takeBack_isPinnedToTheFactory() public {
        address body = _createViaRelay();
        LegalBodyFactory decoy = new LegalBodyFactory(address(impl), address(registry), address(controller));
        address takeBackKey = makeAddr("takeBackKey");
        _grant(LegalBodyFactory.disavowLegalBody.selector, takeBackKey);
        (bool ok, bytes memory ret) = _relay(
            takeBackKey, address(decoy), abi.encodeCall(LegalBodyFactory.disavowLegalBody, (body, "a reason"))
        );
        assertFalse(ok);
        assertEq(
            ret,
            abi.encodeWithSelector(
                NoviController.TargetNotBound.selector, LegalBodyFactory.disavowLegalBody.selector, address(decoy)
            )
        );
        assertTrue(factory.isLegalBody(body));
    }

    /// A take-back is one ceremony: a single-use helper holds the selector for one call, and
    /// afterwards no account holds it.
    function test_takeBack_coldCeremony() public {
        address body = _createViaRelay();
        bytes4 selector = LegalBodyFactory.disavowLegalBody.selector;
        bytes32 role = bytes32(selector);
        assertEq(controller.boundTarget(selector), address(factory), "pinned to the factory");
        assertFalse(controller.hasRole(role, executor), "the executor does not hold it");
        assertFalse(controller.hasRole(role, admin), "the administrator does not hold it");

        vm.recordLogs();
        _breakGlass(
            address(factory), abi.encodeCall(LegalBodyFactory.disavowLegalBody, (body, "created with a stolen key"))
        );
        assertFalse(factory.isLegalBody(body), "taken back");
        (,, bool disavowed) = factory.linkRecord(body);
        assertTrue(disavowed);

        // Every account the ceremony granted the role to gave it back; the helper is the only one.
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 roleGranted = keccak256("RoleGranted(bytes32,address,address)");
        uint256 grants;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(controller) || logs[i].topics[0] != roleGranted) continue;
            assertEq(logs[i].topics[1], role, "the ceremony grants only the take-back role");
            address account = address(uint160(uint256(logs[i].topics[2])));
            assertFalse(controller.hasRole(role, account), "the grant outlived the ceremony");
            grants++;
        }
        assertEq(grants, 1, "one single-use helper");
        assertFalse(controller.hasRole(role, executor), "the executor does not hold it");
        assertFalse(controller.hasRole(role, admin), "the administrator does not hold it");
    }

    function test_executorRelaysCreate() public {
        address body = _createViaRelay();
        assertEq(LegalBody(body).registrar(), address(factory));
        assertEq(factory.identityOwnerOf(body), vm.addr(ownerPk));
    }

    function test_createIsPinnedToTheFactory() public {
        LegalBodyFactory decoy = new LegalBodyFactory(address(impl), address(registry), address(controller));
        (bool ok, bytes memory ret) = _relay(executor, address(decoy), _createCall(block.timestamp + 1 hours));
        assertFalse(ok);
        assertEq(
            ret,
            abi.encodeWithSelector(
                NoviController.TargetNotBound.selector, LegalBodyFactory.createLegalBody.selector, address(decoy)
            )
        );
    }

    function test_strangerAndDirectCallsRefused() public {
        bytes memory data = _createCall(block.timestamp + 1 hours);
        (bool ok,) = _relay(stranger, address(factory), data);
        assertFalse(ok);
        vm.prank(executor);
        (ok,) = address(factory).call(data); // the executor is not the factory's owner
        assertFalse(ok);
    }

    function test_executorRelaysGuardianSignedAmendment() public {
        address body = _createViaRelay();
        bytes32 h = keccak256("oa-manifest-v2");
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory gsig = _sig(guardianPk, factory.amendmentDigest(body, h, 0, deadline));
        _relayOk(
            executor,
            address(factory),
            abi.encodeCall(LegalBodyFactory.scheduleOperatingAgreementUpdate, (body, h, deadline, gsig))
        );
        vm.warp(block.timestamp + DELAY);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(body, h);
        assertEq(LegalBody(body).operatingAgreementHash(), h);
    }

    function test_executorCannotAmendWithoutGuardian() public {
        address body = _createViaRelay();
        bytes32 h = keccak256("attacker-oa");
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory notGuardian = _sig(0xE0E0, factory.amendmentDigest(body, h, 0, deadline));
        (bool ok, bytes memory ret) = _relay(
            executor,
            address(factory),
            abi.encodeCall(LegalBodyFactory.scheduleOperatingAgreementUpdate, (body, h, deadline, notGuardian))
        );
        assertFalse(ok);
        assertEq(ret, abi.encodeWithSelector(LegalBodyFactory.BadSignature.selector));
    }

    function test_standingLegalManagerGrantDoesNotReachMinimalBodies() public {
        // The executor already holds LegalManager.scheduleOperatingAgreementUpdate for
        // full-product bodies. A Minimal body's registrar is the factory, so the relay is refused.
        address body = _createViaRelay();
        (bool ok, bytes memory ret) =
            _relay(executor, body, abi.encodeCall(LegalManager.scheduleOperatingAgreementUpdate, (keccak256("x"))));
        assertFalse(ok);
        assertEq(ret, abi.encodeWithSelector(LegalBody.NotRegistrar.selector));
    }

    function test_adminWithWildcardCannotDissolveOrSweep() public {
        address body = _createViaRelay();
        bytes32 wildcard = controller.WILDCARD_ROLE(); // read BEFORE the prank: a call in the arguments would consume it
        vm.prank(admin);
        controller.grantRole(wildcard, admin);

        (bool ok, bytes memory ret) = _relay(admin, body, abi.encodeCall(LegalBody.initiateDissolution, ()));
        assertFalse(ok);
        assertEq(ret, abi.encodeWithSelector(LegalBody.NotGuardian.selector));

        // Relaying a dissolution selector at the factory finds no such function.
        (ok,) = _relay(admin, address(factory), abi.encodeCall(LegalBody.initiateDissolution, ()));
        assertFalse(ok);

        // The guardian dissolves alone; nobody can cancel it.
        vm.prank(guardian);
        LegalBody(body).initiateDissolution();
        (ok, ret) = _relay(admin, body, abi.encodeCall(LegalBody.cancelDissolution, ()));
        assertFalse(ok);
        assertEq(ret, abi.encodeWithSelector(LegalBody.NotGuardian.selector));

        vm.warp(block.timestamp + DELAY);
        address[] memory tokens = new address[](0);
        (ok, ret) = _relay(admin, body, abi.encodeCall(LegalBody.sweep, (tokens, admin)));
        assertFalse(ok);
        assertEq(ret, abi.encodeWithSelector(LegalBody.NotGuardian.selector));
    }
}
