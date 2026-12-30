// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ControllerRelayHarness} from "./helpers/ControllerRelayHarness.sol";
import {DeployMinimalLocal} from "./DeployMinimal.t.sol";
import {MockIdentityRegistry} from "./mocks/MockIdentityRegistry.sol";
import {
    LegalBodyFaultyMock,
    LegalBodySwitchedFaultyMock,
    LegalBodyNoMigrateMock,
    LegalBodyNumberedMock,
    LegalBodyUncountedMigrateMock,
    LegalBodyV2Mock,
    LegalBodyV3Mock
} from "./mocks/LegalBodyVersions.sol";
import {DeployMinimal} from "../script/DeployMinimal.s.sol";
import {LegalBody} from "../src/LegalBody.sol";
import {LegalBodyFactory} from "../src/LegalBodyFactory.sol";
import {NoviController} from "../src/NoviController.sol";
import {IIdentityRegistry} from "../src/interfaces/IIdentityRegistry.sol";
import {ILegalBody} from "../src/interfaces/ILegalBody.sol";
import {ILegalBodyVersion} from "../src/interfaces/ILegalBodyVersion.sol";
import {ERC1967Utils} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Utils.sol";
import {Errors} from "@openzeppelin/contracts/utils/Errors.sol";

/// @notice A dress rehearsal of a release: it publishes the candidate version the way the
///         administrator will, moves fresh legal bodies to it with a guardian's signature, and
///         checks that each body ends on the candidate's number with its guardian, delay, registrar
///         and identity unchanged, its functions still working and its upgrade lock still in
///         place. The concrete contracts differ only in where the deployed stack and the
///         candidate come from (`_stack`).
abstract contract LegalBodyReleaseRehearsal is ControllerRelayHarness {
    bytes32 internal constant OA = keccak256("rehearsal-operating-agreement");

    LegalBodyFactory internal factory;
    IIdentityRegistry internal registry;
    address internal candidate;
    uint256 internal candidateVersion;
    bool internal rehearsing;

    address internal guardian;
    uint256 internal guardianPk;
    address internal idOwner;
    uint256 internal idOwnerPk;
    address internal stranger = makeAddr("rehearsalStranger");
    uint256 internal delay;

    modifier onlyRehearsal() {
        vm.skip(!rehearsing);
        _;
    }

    /// @dev The deployed factory, the address holding its create grant, and the candidate's
    ///      address. A zero factory skips every test. Versions the candidate must follow are
    ///      already listed when this returns, so the candidate takes the next number.
    function _stack() internal virtual returns (address factory_, address executor_, address candidate_);

    function setUp() public {
        (address factory_, address executor_, address candidate_) = _stack();
        if (factory_ == address(0)) return;
        rehearsing = true;

        factory = LegalBodyFactory(factory_);
        controller = NoviController(factory.owner());
        admin = controller.defaultAdmin();
        executor = executor_;
        require(
            controller.hasRole(bytes32(LegalBodyFactory.createLegalBody.selector), executor),
            "REHEARSAL_EXECUTOR does not hold the create grant"
        );
        registry = factory.identityRegistry();
        delay = factory.MIN_AMENDMENT_DELAY();

        candidate = candidate_;
        require(candidate.code.length > 0, "the candidate is not a contract on this chain");
        candidateVersion = factory.versionCount() + 1;

        (guardian, guardianPk) = makeAddrAndKey("rehearsalGuardian");
        (idOwner, idOwnerPk) = makeAddrAndKey("rehearsalIdentityOwner");
    }

    function _sig(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    /// @dev A fresh identity and a fresh body for it, created through the controller the way
    ///      the backend creates one.
    function _createBody(string memory uri) internal returns (address body) {
        vm.prank(idOwner);
        uint256 agentId = registry.register(uri);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory linkSig = _sig(idOwnerPk, factory.linkDigest(agentId, guardian, delay, OA, deadline));
        LegalBodyFactory.Link memory link = LegalBodyFactory.Link({
            agentId: agentId, guardian: guardian, amendmentDelay: delay, operatingAgreementHash: OA, deadline: deadline
        });
        // The guardian adopts version 1 now, the version a body of the deployed factory starts on
        // before the candidate is published.
        string memory words = "I adopt this Charter for this agent.";
        address agentKey = vm.addr(0xA6E7);
        bytes memory adoptionSig = _sig(
            guardianPk, factory.adoptionDigest(link, words, agentKey, 1, factory.implementation(), block.timestamp)
        );
        LegalBodyFactory.Adoption memory adoption = LegalBodyFactory.Adoption({
            statement: words, agentKey: agentKey, version: 1, issuedAt: block.timestamp, signature: adoptionSig
        });
        bytes memory ret = _relayOk(
            executor, address(factory), abi.encodeCall(LegalBodyFactory.createLegalBody, (link, linkSig, adoption))
        );
        body = abi.decode(ret, (address));
    }

    /// @dev The administrator's ceremony: a single-use helper holds the selector for one call.
    function _publishCandidate() internal {
        bytes memory ret = _breakGlass(address(factory), abi.encodeCall(LegalBodyFactory.publishVersion, (candidate)));
        assertEq(abi.decode(ret, (uint256)), candidateVersion, "the number the candidate is listed under");
        assertEq(factory.versionInfo(candidateVersion).implementation, candidate);
    }

    /// @dev The guardian signs, a stranger schedules, and the delay passes.
    function _scheduleMove(address body, uint256 version) internal {
        uint256 deadline = block.timestamp + 1 hours;
        address implementation = factory.versionInfo(version).implementation;
        bytes memory sig = _sig(
            guardianPk, factory.upgradeDigest(body, version, implementation, factory.upgradeNonce(body), deadline)
        );
        vm.prank(stranger);
        factory.scheduleLegalBodyUpgrade(body, version, deadline, sig);
        vm.warp(block.timestamp + delay);
    }

    /// @dev A scheduled move, then a stranger executes it.
    function _moveTo(address body, uint256 version) internal {
        _scheduleMove(body, version);
        vm.prank(stranger);
        factory.executeLegalBodyUpgrade(body);
    }

    /// @dev What must hold for a body that has just moved to `version`.
    function _assertOnVersion(address body, uint256 version, uint256 agentId) internal view {
        assertEq(factory.versionOf(body), version, "the factory's record of the body's version");
        assertEq(
            address(uint160(uint256(vm.load(body, ERC1967Utils.IMPLEMENTATION_SLOT)))),
            factory.versionInfo(version).implementation,
            "the code the body points at"
        );
        assertEq(LegalBody(payable(body)).initializedVersion(), version, "the body's counter");

        LegalBody lb = LegalBody(body);
        assertEq(lb.registrar(), address(factory), "the registrar");
        assertEq(lb.guardian(), guardian, "the guardian");
        assertEq(lb.amendmentDelay(), delay, "the delay");
        assertEq(uint8(lb.status()), uint8(ILegalBody.Status.Active), "the status");
        assertEq(lb.operatingAgreementHash(), OA, "the operating agreement hash");
        assertEq(lb.agentId(), agentId, "the identity");
        (address recordedGuardian, uint64 recordedDelay,) = factory.bodyRecord(body);
        assertEq(recordedGuardian, guardian, "the factory's record of the guardian");
        assertEq(recordedDelay, delay, "the factory's record of the delay");
    }

    /// @dev The body's own functions still work on the new code: a guardian-signed amendment
    ///      goes through, and the guardian can start and cancel a dissolution.
    function _assertStillWorks(address body) internal {
        bytes32 newHash = keccak256("rehearsal-operating-agreement-2");
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig =
            _sig(guardianPk, factory.amendmentDigest(body, newHash, factory.amendmentNonce(body), deadline));
        _relayOk(
            executor,
            address(factory),
            abi.encodeCall(LegalBodyFactory.scheduleOperatingAgreementUpdate, (body, newHash, deadline, sig))
        );
        vm.warp(block.timestamp + delay);
        vm.prank(stranger);
        factory.executeOperatingAgreementUpdate(body, newHash);
        LegalBody lb = LegalBody(body);
        assertEq(lb.operatingAgreementHash(), newHash, "the amendment took effect");

        vm.prank(guardian);
        lb.initiateDissolution();
        assertEq(uint8(lb.status()), uint8(ILegalBody.Status.WindingDown));
        vm.prank(guardian);
        lb.cancelDissolution();
        assertEq(uint8(lb.status()), uint8(ILegalBody.Status.Active));
    }

    /// @dev The upgrade lock still holds on the candidate's code. The direct calls below use a
    ///      bare `vm.expectRevert()`: the candidate is known only by its address and may word its
    ///      refusals differently from the first version, so only the fact of the revert can be
    ///      required. Each call would succeed if the lock were gone: the upgrade targets version
    ///      1's code, a valid logic contract, and the second migration comes from the registrar.
    function _assertLockHolds(address body) internal {
        address older = factory.versionInfo(1).implementation;
        address[3] memory callers = [guardian, stranger, executor];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert();
            LegalBody(payable(body)).upgradeToAndCall(older, "");
        }
        assertEq(LegalBody(body).registrar(), address(factory), "the registrar after the move");

        // The one-time step cannot run a second time, not even when the registrar calls it.
        vm.prank(address(factory));
        vm.expectRevert();
        ILegalBodyVersion(body).migrate(1);
        vm.prank(stranger);
        vm.expectRevert();
        ILegalBodyVersion(body).migrate(1);

        // The factory's own refusal is known: the body cannot be moved to the candidate again.
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.NotNewerVersion.selector, candidateVersion));
        factory.scheduleLegalBodyUpgrade(body, candidateVersion, block.timestamp + 1 hours, "");
    }

    /// A body on every earlier version that is still live moves straight to the candidate. Each
    /// body is created on version 1 and moved to its starting version before the candidate is
    /// published. A withdrawn version is passed over, because no body can be moved to it.
    function test_rehearsal_bodiesMoveFromEveryEarlierLiveVersion() public onlyRehearsal {
        uint256 earlier = candidateVersion - 1;
        address[] memory bodies = new address[](earlier);
        uint256[] memory startedOn = new uint256[](earlier);
        uint256 count;
        for (uint256 k = 1; k <= earlier; k++) {
            if (factory.versionInfo(k).withdrawn) continue;
            address body = _createBody(string.concat("ipfs://release-rehearsal-from-", vm.toString(k)));
            if (k > 1) _moveTo(body, k);
            bodies[count] = body;
            startedOn[count] = k;
            count++;
        }
        assertGt(count, 0, "version 1 is always live");

        _publishCandidate();

        for (uint256 i = 0; i < count; i++) {
            address body = bodies[i];
            assertEq(factory.versionOf(body), startedOn[i], "publishing moves no body");
            uint256 agentId = LegalBody(body).agentId();
            _moveTo(body, candidateVersion);
            _assertOnVersion(body, candidateVersion, agentId);
            _assertStillWorks(body);
            _assertLockHolds(body);
        }
    }

    /// The administrator can withdraw the candidate afterwards; a body on it stays on it.
    function test_rehearsal_candidateCanBeWithdrawn() public onlyRehearsal {
        address body = _createBody("ipfs://release-rehearsal-withdraw");
        _publishCandidate();
        _moveTo(body, candidateVersion);

        _breakGlass(address(factory), abi.encodeCall(LegalBodyFactory.withdrawVersion, (candidateVersion)));
        assertTrue(factory.versionInfo(candidateVersion).withdrawn);
        assertEq(factory.versionOf(body), candidateVersion);
    }
}

/// @notice The rehearsal against a factory that is already deployed, run on a fork of its chain
///         before the real ceremony. Nothing is broadcast.
/// @dev    Skipped when no REHEARSAL_* variable is set, so the default `forge test` stays green.
///         When any of them is set but REHEARSAL_FACTORY is missing or empty, setUp reverts: the
///         operator meant to rehearse, and a skip would read as a pass. Env:
///           REHEARSAL_RPC_URL          the chain to fork
///           REHEARSAL_FACTORY          the deployed LegalBodyFactory
///           REHEARSAL_EXECUTOR         the address that holds the factory's create grant
///           REHEARSAL_IMPLEMENTATION   the candidate, already deployed on that chain, or
///           REHEARSAL_CANDIDATE        the candidate's build artifact from `forge build`, for
///                                      example "out/LegalBodyV2.sol/LegalBodyV2.json", which
///                                      the test deploys on the fork
///         Rehearse the deployed address before the ceremony: it is the code bodies will run.
contract LegalBodyReleaseRehearsalTest is LegalBodyReleaseRehearsal {
    function _env(string memory name) internal view returns (string memory) {
        return vm.envOr(name, string(""));
    }

    function _stack() internal override returns (address factory_, address executor_, address candidate_) {
        string memory factoryVar = _env("REHEARSAL_FACTORY");
        if (bytes(factoryVar).length == 0) {
            bool meantToRehearse = bytes(_env("REHEARSAL_RPC_URL")).length > 0
                || bytes(_env("REHEARSAL_EXECUTOR")).length > 0 || bytes(_env("REHEARSAL_IMPLEMENTATION")).length > 0
                || bytes(_env("REHEARSAL_CANDIDATE")).length > 0;
            require(!meantToRehearse, "REHEARSAL_FACTORY is not set but other REHEARSAL_ variables are");
            return (address(0), address(0), address(0));
        }

        vm.createSelectFork(vm.envString("REHEARSAL_RPC_URL"));
        // The live identity registry's code uses PUSH0, which the project's paris pin lacks, and
        // the fork does not take the chain's own EVM version. This sets how code runs, not how it
        // was built: the rehearsal still deploys and calls the paris build that ships, and
        // FOUNDRY_EVM_VERSION (which would rebuild the whole project) is not needed.
        vm.setEvmVersion("shanghai");
        factory_ = vm.parseAddress(factoryVar);
        require(factory_.code.length > 0, "REHEARSAL_FACTORY is not a contract on this chain");
        executor_ = vm.envAddress("REHEARSAL_EXECUTOR");

        string memory implementationVar = _env("REHEARSAL_IMPLEMENTATION");
        candidate_ = bytes(implementationVar).length > 0
            ? vm.parseAddress(implementationVar)
            : deployCode(vm.envString("REHEARSAL_CANDIDATE"));
    }
}

/// @notice The rehearsal on a local chain, so every `forge test` runs it unskipped: the stack
///         comes from the shipped deploy script against the mock registry, and the candidate is
///         one of the version mocks. Each concrete contract lists the versions before its
///         candidate (`_priorVersions`) and names the candidate (`_deployCandidate`).
abstract contract LegalBodyReleaseRehearsalLocal is LegalBodyReleaseRehearsal {
    DeployMinimal.Deployment internal d;

    function _priorVersions() internal virtual;

    function _deployCandidate() internal virtual returns (address);

    function _stack() internal override returns (address factory_, address executor_, address candidate_) {
        vm.warp(1_700_000_000);
        (address deployer, uint256 deployerPk) = makeAddrAndKey("rehearsalDeployer");
        vm.deal(deployer, 100 ether);
        MockIdentityRegistry mockRegistry = new MockIdentityRegistry();
        vm.prank(makeAddr("burn")); // keeps the test identities off id 0
        mockRegistry.register("ipfs://burn-id-0");

        DeployMinimalLocal script = new DeployMinimalLocal(address(mockRegistry));
        d = script.deploy(
            DeployMinimal.Config({
                deployerKey: deployerPk,
                chainId: block.chainid,
                registry: address(mockRegistry),
                admin: admin,
                executor: executor,
                adminDelay: 24 hours
            })
        );
        controller = d.controller;
        _priorVersions();
        return (address(d.factory), executor, _deployCandidate());
    }

    function _publishPrior(address implementation) internal {
        _breakGlass(address(d.factory), abi.encodeCall(LegalBodyFactory.publishVersion, (implementation)));
    }
}

/// @notice The candidate is version 2: only version 1 is listed before it. Also shows that the
///         rehearsal fails on each faulty candidate the release runbook's result table names.
contract LegalBodyReleaseRehearsalLocalCandidateTwoTest is LegalBodyReleaseRehearsalLocal {
    function _priorVersions() internal override {}

    function _deployCandidate() internal override returns (address) {
        return address(new LegalBodyV2Mock());
    }

    function test_rehearsal_localCandidateIsVersionTwo() public view {
        assertEq(candidateVersion, 2);
        assertEq(factory.versionCount(), 1);
    }

    /// @dev External, so a failing assertion inside it is a revert the test can expect.
    function publishCandidateOnce() external {
        _publishCandidate();
    }

    /// @dev External, so a failing assertion inside it is a revert the test can expect.
    function assertOnCandidate(address body, uint256 agentId) external view {
        _assertOnVersion(body, candidateVersion, agentId);
    }

    /// @dev Publishes the current `candidate` and schedules a fresh body's move to it.
    function _bodyWaitingForCandidate() internal returns (address body) {
        body = _createBody("ipfs://release-rehearsal-bad-candidate");
        _publishCandidate();
        _scheduleMove(body, candidateVersion);
    }

    /// A migration numbered for version 3 but listed as version 2 is refused at execution.
    function test_rehearsal_failsOnWrongMigrationNumber() public {
        candidate = address(new LegalBodyNumberedMock(3));
        address body = _bodyWaitingForCandidate();
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.MigrationNumberMismatch.selector, 2, 3));
        factory.executeLegalBodyUpgrade(body);
    }

    /// A migration that overwrites the guardian is refused at execution.
    function test_rehearsal_failsWhenTheMigrationOverwritesTheGuardian() public {
        candidate = address(new LegalBodyFaultyMock());
        address body = _bodyWaitingForCandidate();
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.VersionBrokeBody.selector, 2));
        factory.executeLegalBodyUpgrade(body);
    }

    /// A migration that does not count itself leaves the counter at 1 and is refused.
    function test_rehearsal_failsOnUncountedMigration() public {
        candidate = address(new LegalBodyUncountedMigrateMock());
        address body = _bodyWaitingForCandidate();
        vm.expectRevert(abi.encodeWithSelector(LegalBodyFactory.MigrationNumberMismatch.selector, 2, 1));
        factory.executeLegalBodyUpgrade(body);
    }

    /// A candidate with no `migrate` cannot be applied.
    function test_rehearsal_failsWithoutMigrate() public {
        candidate = address(new LegalBodyNoMigrateMock());
        address body = _bodyWaitingForCandidate();
        vm.expectRevert(Errors.FailedCall.selector);
        factory.executeLegalBodyUpgrade(body);
    }

    /// A candidate the factory refuses to list fails the ceremony. Version 1's code is already
    /// listed, so publishing it again is refused.
    function test_rehearsal_failsWhenTheFactoryRefusesTheCandidate() public {
        candidate = factory.versionInfo(1).implementation;
        vm.expectRevert(bytes("break-glass ceremony did not succeed"));
        this.publishCandidateOnce();
    }

    /// A candidate that rewrites the guardian and the delay after its move applies, and the
    /// rehearsal's checks after the move catch it. (A migration that rewrites the guardian is
    /// refused by the factory itself, with `VersionBrokeBody`; this candidate's one-time step is
    /// clean, and its fault is switched on after the move.) The assertion message carries both
    /// addresses, so the revert is matched without its text, and the cause is shown by reading
    /// the guardian afterwards.
    function test_rehearsal_failsWhenTheGuardianChangesAfterTheMove() public {
        candidate = address(new LegalBodySwitchedFaultyMock(address(0xBAD)));
        address body = _bodyWaitingForCandidate();
        uint256 agentId = LegalBody(body).agentId();
        factory.executeLegalBodyUpgrade(body);
        LegalBodySwitchedFaultyMock(payable(body)).switchOnFault();

        vm.expectRevert();
        this.assertOnCandidate(body, agentId);
        assertEq(LegalBody(body).guardian(), address(0xBAD), "the candidate rewrote the guardian");
    }
}

/// @notice The candidate is version 3 and version 2 is live: bodies start on version 1 and on 2.
contract LegalBodyReleaseRehearsalLocalAfterLiveTwoTest is LegalBodyReleaseRehearsalLocal {
    function _priorVersions() internal override {
        _publishPrior(address(new LegalBodyV2Mock()));
    }

    function _deployCandidate() internal override returns (address) {
        return address(new LegalBodyV3Mock());
    }

    function test_rehearsal_localCandidateIsVersionThreeAfterLiveTwo() public view {
        assertEq(candidateVersion, 3);
        assertFalse(factory.versionInfo(2).withdrawn);
    }
}

/// @notice The candidate is version 3 and version 2 is withdrawn: bodies start on version 1 only.
contract LegalBodyReleaseRehearsalLocalAfterWithdrawnTwoTest is LegalBodyReleaseRehearsalLocal {
    function _priorVersions() internal override {
        _publishPrior(address(new LegalBodyV2Mock()));
        _breakGlass(address(d.factory), abi.encodeCall(LegalBodyFactory.withdrawVersion, (2)));
    }

    function _deployCandidate() internal override returns (address) {
        return address(new LegalBodyV3Mock());
    }

    function test_rehearsal_localCandidateIsVersionThreeAfterWithdrawnTwo() public view {
        assertEq(candidateVersion, 3);
        assertTrue(factory.versionInfo(2).withdrawn);
    }
}
