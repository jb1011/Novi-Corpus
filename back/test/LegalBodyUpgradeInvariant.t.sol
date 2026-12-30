// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Utils} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Utils.sol";
import {LegalBody} from "../src/LegalBody.sol";
import {LegalBodyFactory} from "../src/LegalBodyFactory.sol";
import {ILegalBody} from "../src/interfaces/ILegalBody.sol";
import {LegalBodyUpgradeTestBase} from "./helpers/LegalBodyUpgradeBase.sol";
import {LegalBodyNumberedMock} from "./mocks/LegalBodyVersions.sol";

/// @dev Drives random sequences of every upgrade, amendment, dissolution and guardian action over
///      several bodies with different guardians and delays. Inputs are bounded so most calls
///      succeed; reverts are swallowed so the engine keeps exploring. Every action records, for
///      each existing body, whether its implementation slot moved outside an execute, whether its
///      version went down, whether its recorded guardian moved outside a completed change of
///      guardian, whether the factory's record and the body named different guardians, and
///      whether its record count went down. The schedule, cancel and execute actions look for a
///      body they can act on, so a run of 100 calls moves bodies through several versions and
///      guardians.
///      Bodies are created with the guardians of the first list; a change of guardian, and a
///      recovery wallet, take a key from the second list. `guardianOf` follows every completed
///      change, so the actions after it sign with the new guardian's key.
contract UpgradeHandler is Test {
    LegalBodyFactory public factory;
    address public novi;
    address public stranger;
    uint256 public ownerPk;
    uint256 public agentId;
    /// @dev The key the agent signs with, named in every adoption.
    address internal agentKey;

    uint256 internal constant MAX_BODIES = 6;
    uint256 internal constant MAX_VERSIONS = 16;

    /// @dev The words of every change of guardian and of every recovery this handler signs.
    string internal constant CHANGE_WORDS =
        "The guardian of this legal body changes to the new wallet, which takes it under the Charter now in force.";
    string internal constant RECOVERY_WORDS =
        "The recovery wallet takes this legal body over, under the Charter now in force.";

    /// @dev The guardians bodies are created with.
    uint256[] internal guardianPks;
    /// @dev The wallets a change of guardian moves to, and recovery wallets are named from.
    uint256[] internal newGuardianPks;
    address[] public bodies;

    // What each body was created with, to compare against for life. `guardianOf` follows each
    // completed change of guardian.
    mapping(address => address) public guardianOf;
    mapping(address => uint256) public delayOf;

    /// @dev How many adoptions `create` has signed. Each is dated one second before the one
    ///      before it, so no two carry the same digest.
    uint256 internal adoptions;

    // ghost state
    mapping(address => uint256) public lastVersion;
    mapping(uint256 => bool) public withdrawn;
    mapping(address => uint64) public lastRecordCount;
    bool public implementationMovedOutsideExecute;
    bool public versionDecreased;
    bool public movedToWithdrawnVersion;
    bool public executeLandedElsewhere;
    bool public recordAndBodyDisagree;
    bool public guardianMovedOutsideExecute;
    bool public recordCountDecreased;

    // successful calls per action
    uint256 public createOk;
    uint256 public createOnLaterVersionOk;
    uint256 public publishOk;
    uint256 public withdrawOk;
    uint256 public scheduleOk;
    uint256 public cancelDirectOk;
    uint256 public cancelBySigOk;
    uint256 public executeOk;
    uint256 public warpOk;
    uint256 public scheduleAmendmentOk;
    uint256 public executeAmendmentOk;
    uint256 public initiateDissolutionOk;
    uint256 public cancelDissolutionOk;
    uint256 public finalizeDissolutionOk;
    uint256 public scheduleAmendmentDirectOk;
    uint256 public cancelAmendmentOk;
    uint256 public scheduleGuardianChangeOk;
    uint256 public cancelGuardianChangeOk;
    uint256 public executeGuardianChangeOk;
    uint256 public setRecoveryWalletOk;
    uint256 public scheduleRecoveryOk;

    /// @dev What `tracked` reads of every existing body before an action.
    struct Snapshot {
        address[] implementation;
        uint256[] version;
        address[] recordedGuardian;
    }

    constructor(
        LegalBodyFactory factory_,
        address novi_,
        address stranger_,
        uint256 ownerPk_,
        uint256 agentId_,
        uint256[] memory guardianPks_,
        uint256[] memory newGuardianPks_
    ) {
        factory = factory_;
        novi = novi_;
        stranger = stranger_;
        ownerPk = ownerPk_;
        agentId = agentId_;
        guardianPks = guardianPks_;
        newGuardianPks = newGuardianPks_;
        agentKey = vm.addr(0xA6E7);
    }

    /// @dev Snapshots every existing body before the action; afterwards flags an implementation
    ///      slot that moved on a body other than `mayMove`, a version that went down, and a
    ///      recorded guardian that moved on any body.
    modifier tracked(address mayMove) {
        Snapshot memory s = _snapshot();
        _;
        _check(s, mayMove, address(0));
    }

    /// @dev As `tracked`, for the completion of a change of guardian: only `mayChange`'s
    ///      recorded guardian may move, and no implementation slot.
    modifier trackedGuardianChange(address mayChange) {
        Snapshot memory s = _snapshot();
        _;
        _check(s, address(0), mayChange);
    }

    function _snapshot() internal view returns (Snapshot memory s) {
        uint256 n = bodies.length;
        s.implementation = new address[](n);
        s.version = new uint256[](n);
        s.recordedGuardian = new address[](n);
        for (uint256 i; i < n; i++) {
            address b = bodies[i];
            s.implementation[i] = implementationOf(b);
            s.version[i] = factory.versionOf(b);
            s.recordedGuardian[i] = _recordedGuardian(b);
        }
    }

    function _check(Snapshot memory s, address mayMove, address guardianMayMove) internal {
        for (uint256 i; i < s.version.length; i++) {
            address b = bodies[i];
            if (b != mayMove && implementationOf(b) != s.implementation[i]) implementationMovedOutsideExecute = true;
            uint256 v = factory.versionOf(b);
            if (v < s.version[i] || v < lastVersion[b]) versionDecreased = true;
            lastVersion[b] = v;
            if (b != guardianMayMove && _recordedGuardian(b) != s.recordedGuardian[i]) {
                guardianMovedOutsideExecute = true;
            }
        }
        // Every body, one this action created included. Every version this handler publishes
        // inherits LegalBody, so every body runs a well-behaved version.
        for (uint256 i; i < bodies.length; i++) {
            address b = bodies[i];
            if (_recordedGuardian(b) != LegalBody(b).guardian()) recordAndBodyDisagree = true;
            uint64 count = LegalBody(b).recordCount();
            if (count < lastRecordCount[b]) recordCountDecreased = true;
            lastRecordCount[b] = count;
        }
    }

    function bodyCount() external view returns (uint256) {
        return bodies.length;
    }

    function implementationOf(address b) public view returns (address) {
        return address(uint160(uint256(vm.load(b, ERC1967Utils.IMPLEMENTATION_SLOT))));
    }

    function _recordedGuardian(address b) internal view returns (address g) {
        (g,,) = factory.bodyRecord(b);
    }

    function _body(uint256 seed) internal view returns (address) {
        return bodies[seed % bodies.length];
    }

    /// @dev The first body, counting from the seed's pick, that `wanted` accepts, or the seed's
    ///      pick, so an action with nothing to act on is still tried.
    function _firstBody(uint256 seed, function(address) internal view returns (bool) wanted)
        internal
        view
        returns (address)
    {
        uint256 n = bodies.length;
        for (uint256 i; i < n; i++) {
            address b = bodies[(seed % n + i) % n];
            if (wanted(b)) return b;
        }
        return _body(seed);
    }

    function _guardianPk(address b) internal view returns (uint256) {
        return _pkOf(guardianOf[b]);
    }

    /// @dev The key of a wallet from either list.
    function _pkOf(address wallet) internal view returns (uint256) {
        for (uint256 i; i < guardianPks.length; i++) {
            if (vm.addr(guardianPks[i]) == wallet) return guardianPks[i];
        }
        for (uint256 i; i < newGuardianPks.length; i++) {
            if (vm.addr(newGuardianPks[i]) == wallet) return newGuardianPks[i];
        }
        revert("unknown wallet");
    }

    /// @dev A key from the second list, from the seed's pick, whose wallet is not `avoid`.
    function _newGuardianPk(uint256 seed, address avoid) internal view returns (uint256 pk) {
        uint256 n = newGuardianPks.length;
        pk = newGuardianPks[seed % n];
        if (vm.addr(pk) == avoid) pk = newGuardianPks[(seed % n + 1) % n];
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    // ------------------------------------------------------------------
    // Actions
    // ------------------------------------------------------------------

    /// Creates a body for one of the guardians with a delay in the factory's range, on version 1,
    /// or, for an odd version seed, on a later version old enough to start on. Also called from
    /// setUp, which is how the run starts with three bodies.
    function create(uint256 guardianSeed, uint256 delaySeed, uint256 versionSeed) public tracked(address(0)) {
        if (bodies.length >= MAX_BODIES) return;
        uint256 gPk = guardianPks[guardianSeed % guardianPks.length];
        address g = vm.addr(gPk);
        // Delays stay in the lower part of the range: a run's clock moves in days, and a body
        // whose delay is a month would rarely see its upgrade executed.
        uint256 delay = bound(delaySeed, factory.MIN_AMENDMENT_DELAY(), factory.MIN_AMENDMENT_DELAY() + 8 days);
        bytes32 oa = keccak256(abi.encode("oa", bodies.length));
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(ownerPk, factory.linkDigest(agentId, g, delay, oa, deadline));
        LegalBodyFactory.Link memory link = LegalBodyFactory.Link({
            agentId: agentId, guardian: g, amendmentDelay: delay, operatingAgreementHash: oa, deadline: deadline
        });
        // The guardian adopts the start version, dated one second before the last adoption.
        uint256 version = _startVersion(versionSeed);
        uint256 issuedAt = vm.getBlockTimestamp() - adoptions++;
        string memory words = "I adopt this Charter for this agent.";
        bytes32 adopted = factory.adoptionDigest(
            link, words, agentKey, version, factory.versionInfo(version).implementation, issuedAt
        );
        LegalBodyFactory.Adoption memory adoption = LegalBodyFactory.Adoption({
            statement: words, agentKey: agentKey, version: version, issuedAt: issuedAt, signature: _sign(gPk, adopted)
        });
        vm.prank(novi);
        try factory.createLegalBody(link, sig, adoption) returns (address b) {
            bodies.push(b);
            guardianOf[b] = g;
            delayOf[b] = delay;
            lastVersion[b] = factory.versionOf(b);
            createOk++;
            if (version != 1) createOnLaterVersionOk++;
        } catch {}
    }

    /// @dev Version 1 for an even seed. For an odd one, the first live later version, from the
    ///      seed's pick, published at least `MIN_VERSION_AGE` ago, or version 1 when there is
    ///      none. Every version this handler publishes is well-behaved, so a body may start on
    ///      any of them once it is old enough.
    function _startVersion(uint256 versionSeed) internal view returns (uint256) {
        uint256 count = factory.versionCount();
        if (versionSeed % 2 == 0 || count < 2) return 1;
        uint256 span = count - 1;
        uint256 first = (versionSeed / 2) % span;
        uint256 minAge = factory.MIN_VERSION_AGE();
        for (uint256 k; k < span; k++) {
            uint256 v = 2 + (first + k) % span;
            if (!withdrawn[v] && uint256(factory.versionInfo(v).publishedAt) + minAge <= vm.getBlockTimestamp()) {
                return v;
            }
        }
        return 1;
    }

    /// Publishes a numbered version under the number it will get.
    function publish() public tracked(address(0)) {
        uint256 next = factory.versionCount() + 1;
        if (next > MAX_VERSIONS) return;
        // forge-lint: disable-next-line(unsafe-typecast)
        LegalBodyNumberedMock v = new LegalBodyNumberedMock(uint64(next));
        vm.prank(novi);
        try factory.publishVersion(address(v)) {
            publishOk++;
        } catch {}
    }

    /// Withdraws the first live version at or after the seed's pick. Never withdraws the last
    /// live later version, so scheduling stays possible for most of a run.
    function withdraw(uint256 seed) external tracked(address(0)) {
        // One call in four acts: withdrawing as often as publishing leaves nothing to move to.
        if (seed % 4 != 0) return;
        uint256 count = factory.versionCount();
        if (count < 3) return;
        uint256 live;
        for (uint256 v = 2; v <= count; v++) {
            if (!withdrawn[v]) live++;
        }
        if (live < 2) return;
        uint256 start = 2 + seed % (count - 1);
        for (uint256 k; k < count - 1; k++) {
            uint256 v = 2 + (start - 2 + k) % (count - 1);
            if (withdrawn[v]) continue;
            vm.prank(novi);
            try factory.withdrawVersion(v) {
                withdrawn[v] = true;
                withdrawOk++;
            } catch {}
            return;
        }
    }

    /// @dev A live version later than the one `b` runs, starting from the seed's pick, or zero.
    function _liveLaterVersion(address b, uint256 versionSeed) internal view returns (uint256) {
        uint256 count = factory.versionCount();
        uint256 current = factory.versionOf(b);
        if (current >= count) return 0;
        uint256 span = count - current;
        uint256 first = versionSeed % span;
        for (uint256 k; k < span; k++) {
            uint256 v = current + 1 + (first + k) % span;
            if (!withdrawn[v]) return v;
        }
        return 0;
    }

    /// @dev The first body, counting from the seed's pick, whose pending upgrade can still
    ///      execute: its version is live and its window has not passed. Falls back to the
    ///      seed's pick, so an execute with nothing to execute is still tried.
    function _bodyWithLivePending(uint256 bodySeed) internal view returns (address) {
        uint256 n = bodies.length;
        uint256 window = factory.EXECUTION_WINDOW();
        for (uint256 i; i < n; i++) {
            address b = bodies[(bodySeed % n + i) % n];
            (uint64 version, uint64 executableAt) = factory.pendingUpgrade(b);
            if (version != 0 && !withdrawn[version] && block.timestamp <= uint256(executableAt) + window) return b;
        }
        return _body(bodySeed);
    }

    /// The guardian of a body that has a live later version signs an upgrade to it; a stranger
    /// sends it.
    function schedule(uint256 bodySeed, uint256 versionSeed) public tracked(address(0)) {
        // The first body, counting from the seed's pick, that has a live later version to go to.
        address b;
        uint256 version;
        for (uint256 i; i < bodies.length && version == 0; i++) {
            b = bodies[(bodySeed % bodies.length + i) % bodies.length];
            version = _liveLaterVersion(b, versionSeed);
        }
        if (version == 0) return;
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(
            _guardianPk(b),
            factory.upgradeDigest(
                b, version, factory.versionInfo(version).implementation, factory.upgradeNonce(b), deadline
            )
        );
        vm.prank(stranger);
        try factory.scheduleLegalBodyUpgrade(b, version, deadline, sig) {
            scheduleOk++;
        } catch {}
    }

    function cancelDirect(uint256 bodySeed) external tracked(address(0)) {
        address b = _body(bodySeed);
        vm.prank(guardianOf[b]);
        try factory.cancelLegalBodyUpgrade(b) {
            cancelDirectOk++;
        } catch {}
    }

    function cancelBySig(uint256 bodySeed) external tracked(address(0)) {
        address b = _body(bodySeed);
        (uint64 version,) = factory.pendingUpgrade(b);
        if (version == 0) return;
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig =
            _sign(_guardianPk(b), factory.upgradeCancelDigest(b, version, factory.upgradeNonce(b), deadline));
        vm.prank(stranger);
        try factory.cancelLegalBodyUpgradeBySig(b, deadline, sig) {
            cancelBySigOk++;
        } catch {}
    }

    /// Picks a body whose pending upgrade can still execute, waits until shortly after it
    /// becomes executable (never back in time), then has `caller` execute. One call in eight
    /// waits past the window instead, so an expired upgrade is tried too.
    function execute(uint256 bodySeed, uint256 waitSeed, address caller)
        public
        tracked(_bodyWithLivePending(bodySeed))
    {
        address b = _bodyWithLivePending(bodySeed);
        (uint64 version, uint64 executableAt) = factory.pendingUpgrade(b);
        if (version != 0) {
            uint256 wait = waitSeed % 8 == 0
                ? factory.EXECUTION_WINDOW() + bound(waitSeed, 1, 2 days)
                : bound(waitSeed, 0, 6 hours);
            uint256 target = uint256(executableAt) + wait;
            if (target > block.timestamp) vm.warp(target);
        }
        bool wasWithdrawn = withdrawn[version];
        vm.prank(caller);
        try factory.executeLegalBodyUpgrade(b) {
            executeOk++;
            if (wasWithdrawn) movedToWithdrawnVersion = true;
            if (factory.versionOf(b) != version) executeLandedElsewhere = true;
            if (implementationOf(b) != factory.versionInfo(version).implementation) executeLandedElsewhere = true;
        } catch {}
    }

    function warp(uint256 dt) external tracked(address(0)) {
        // Short steps: the clock already moves whenever an upgrade, an amendment or a dissolution
        // is waited out, and long jumps would lapse every other pending upgrade.
        vm.warp(block.timestamp + bound(dt, 0, 12 hours));
        warpOk++;
    }

    function scheduleAmendment(uint256 bodySeed, uint256 hashSeed) external tracked(address(0)) {
        address b = _body(bodySeed);
        bytes32 newHash = keccak256(abi.encode("amendment", hashSeed));
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig =
            _sign(_guardianPk(b), factory.amendmentDigest(b, newHash, factory.amendmentNonce(b), deadline));
        vm.prank(novi);
        try factory.scheduleOperatingAgreementUpdate(b, newHash, deadline, sig) {
            scheduleAmendmentOk++;
        } catch {}
    }

    /// Waits out the pending amendment's delay if needed, then has a stranger execute it.
    function executeAmendment(uint256 bodySeed) external tracked(address(0)) {
        address b = _body(bodySeed);
        (bytes32 newHash,) = factory.pendingAmendment(b);
        if (newHash == bytes32(0)) return;
        uint256 at = LegalBody(b).scheduledAt(newHash);
        if (at > block.timestamp) vm.warp(at);
        vm.prank(stranger);
        try factory.executeOperatingAgreementUpdate(b, newHash) {
            executeAmendmentOk++;
        } catch {}
    }

    function initiateDissolution(uint256 bodySeed) external tracked(address(0)) {
        address b = _body(bodySeed);
        vm.prank(guardianOf[b]);
        try LegalBody(b).initiateDissolution() {
            initiateDissolutionOk++;
        } catch {}
    }

    function cancelDissolution(uint256 bodySeed) external tracked(address(0)) {
        address b = _body(bodySeed);
        vm.prank(guardianOf[b]);
        try LegalBody(b).cancelDissolution() {
            cancelDissolutionOk++;
        } catch {}
    }

    /// Waits out the dissolution delay if needed, then finalizes as the guardian.
    function finalizeDissolution(uint256 bodySeed) external tracked(address(0)) {
        address b = _body(bodySeed);
        LegalBody lb = LegalBody(b);
        if (lb.status() != ILegalBody.Status.WindingDown) return;
        uint256 at = lb.dissolutionExecutableAt();
        if (at > block.timestamp) vm.warp(at);
        vm.prank(guardianOf[b]);
        try lb.finalizeDissolution() {
            finalizeDissolutionOk++;
        } catch {}
    }

    /// The guardian schedules an amendment by its own call, with an empty signature.
    function scheduleAmendmentDirect(uint256 bodySeed, uint256 hashSeed) external tracked(address(0)) {
        address b = _body(bodySeed);
        bytes32 newHash = keccak256(abi.encode("amendment-direct", hashSeed));
        uint256 deadline = vm.getBlockTimestamp() + 1 hours;
        vm.prank(guardianOf[b]);
        try factory.scheduleOperatingAgreementUpdate(b, newHash, deadline, "") {
            scheduleAmendmentDirectOk++;
        } catch {}
    }

    function _hasPendingAmendment(address b) internal view returns (bool) {
        (bytes32 newHash,) = factory.pendingAmendment(b);
        return newHash != bytes32(0);
    }

    /// The guardian cancels the pending amendment of a body that has one: by its own call for an
    /// even mode seed, by a signature a stranger sends for an odd one.
    function cancelAmendment(uint256 bodySeed, uint256 modeSeed) external tracked(address(0)) {
        address b = _firstBody(bodySeed, _hasPendingAmendment);
        (bytes32 newHash,) = factory.pendingAmendment(b);
        if (newHash == bytes32(0)) return;
        uint256 deadline = vm.getBlockTimestamp() + 1 hours;
        address sender = guardianOf[b];
        bytes memory sig;
        if (modeSeed % 2 == 1) {
            sender = stranger;
            sig = _sign(_guardianPk(b), factory.amendmentCancelDigest(b, newHash, factory.amendmentNonce(b), deadline));
        }
        vm.prank(sender);
        try factory.cancelOperatingAgreementUpdate(b, deadline, sig) {
            cancelAmendmentOk++;
        } catch {}
    }

    /// The guardian and a wallet from the second list both sign a change of the guardian to that
    /// wallet; a stranger sends it.
    function scheduleGuardianChange(uint256 bodySeed, uint256 newSeed) external tracked(address(0)) {
        address b = _body(bodySeed);
        address current = guardianOf[b];
        uint256 newPk = _newGuardianPk(newSeed, current);
        address next = vm.addr(newPk);
        uint256 deadline = vm.getBlockTimestamp() + 1 hours;
        bytes32 digest = factory.guardianChangeDigest(
            CHANGE_WORDS, b, current, next, LegalBody(b).operatingAgreementHash(), factory.guardianNonce(b), deadline
        );
        bytes memory currentSig = _sign(_guardianPk(b), digest);
        bytes memory nextSig = _sign(newPk, digest);
        vm.prank(stranger);
        try factory.scheduleGuardianChange(b, next, CHANGE_WORDS, deadline, currentSig, nextSig) {
            scheduleGuardianChangeOk++;
        } catch {}
    }

    function _hasPendingChange(address b) internal view returns (bool) {
        (address next,,,) = factory.pendingGuardianChange(b);
        return next != address(0);
    }

    /// @dev A change of guardian that can still complete: its window has not passed, and the body
    ///      still anchors the fingerprint the wallet taking over accepted.
    function _hasLiveChange(address b) internal view returns (bool) {
        (address next, uint64 executableAt,, bytes32 hash) = factory.pendingGuardianChange(b);
        return next != address(0) && vm.getBlockTimestamp() <= uint256(executableAt) + factory.EXECUTION_WINDOW()
            && LegalBody(b).operatingAgreementHash() == hash;
    }

    /// The guardian cancels the pending change of guardian, a recovery included, of a body that
    /// has one: by its own call for an even mode seed, by a signature a stranger sends for an odd
    /// one.
    function cancelGuardianChange(uint256 bodySeed, uint256 modeSeed) external tracked(address(0)) {
        address b = _firstBody(bodySeed, _hasPendingChange);
        (address next,,,) = factory.pendingGuardianChange(b);
        if (next == address(0)) return;
        uint256 deadline = vm.getBlockTimestamp() + 1 hours;
        address sender = guardianOf[b];
        bytes memory sig;
        if (modeSeed % 2 == 1) {
            sender = stranger;
            sig = _sign(_guardianPk(b), factory.guardianChangeCancelDigest(b, next, factory.guardianNonce(b), deadline));
        }
        vm.prank(sender);
        try factory.cancelGuardianChange(b, deadline, sig) {
            cancelGuardianChangeOk++;
        } catch {}
    }

    /// Picks a body whose pending change of guardian can still complete, waits until shortly
    /// after its wait is over (never back in time), then has a stranger complete it. The handler
    /// then follows the new guardian.
    function executeGuardianChange(uint256 bodySeed, uint256 waitSeed)
        external
        trackedGuardianChange(_firstBody(bodySeed, _hasLiveChange))
    {
        address b = _firstBody(bodySeed, _hasLiveChange);
        (address next, uint64 executableAt,,) = factory.pendingGuardianChange(b);
        if (next != address(0)) {
            uint256 target = uint256(executableAt) + bound(waitSeed, 0, 6 hours);
            if (target > vm.getBlockTimestamp()) vm.warp(target);
        }
        vm.prank(stranger);
        try factory.executeGuardianChange(b) {
            executeGuardianChangeOk++;
            guardianOf[b] = next;
        } catch {}
    }

    /// The guardian names a wallet from the second list as the recovery wallet, or removes it for
    /// a wallet seed that is a multiple of four: by its own call for an even mode seed, by a
    /// signature a stranger sends for an odd one.
    function setRecoveryWallet(uint256 bodySeed, uint256 walletSeed, uint256 modeSeed) external tracked(address(0)) {
        address b = _body(bodySeed);
        address wallet = walletSeed % 4 == 0 ? address(0) : vm.addr(_newGuardianPk(walletSeed / 4, guardianOf[b]));
        uint256 deadline = vm.getBlockTimestamp() + 1 hours;
        address sender = guardianOf[b];
        bytes memory sig;
        if (modeSeed % 2 == 1) {
            sender = stranger;
            sig = _sign(_guardianPk(b), factory.recoveryWalletDigest(b, wallet, factory.guardianNonce(b), deadline));
        }
        vm.prank(sender);
        try factory.setRecoveryWallet(b, wallet, deadline, sig) {
            setRecoveryWalletOk++;
        } catch {}
    }

    /// @dev A body whose recovery wallet could start a recovery now: it has one, and no change of
    ///      guardian is pending that can still complete. Either nothing is pending, or the pending
    ///      change has lapsed, or its fingerprint is no longer the body's.
    function _canRecover(address b) internal view returns (bool) {
        if (factory.recoveryWallet(b) == address(0)) return false;
        (address next, uint64 executableAt,, bytes32 hash) = factory.pendingGuardianChange(b);
        return next == address(0) || vm.getBlockTimestamp() > uint256(executableAt) + factory.EXECUTION_WINDOW()
            || hash != LegalBody(b).operatingAgreementHash();
    }

    /// The recovery wallet of a body that can be recovered signs a recovery; a stranger sends it.
    function scheduleRecovery(uint256 bodySeed) external tracked(address(0)) {
        address b = _firstBody(bodySeed, _canRecover);
        address wallet = factory.recoveryWallet(b);
        if (wallet == address(0)) return;
        uint256 deadline = vm.getBlockTimestamp() + 1 hours;
        bytes32 digest = factory.guardianRecoveryDigest(
            RECOVERY_WORDS,
            b,
            guardianOf[b],
            wallet,
            LegalBody(b).operatingAgreementHash(),
            factory.guardianNonce(b),
            deadline
        );
        bytes memory sig = _sign(_pkOf(wallet), digest);
        vm.prank(stranger);
        try factory.scheduleGuardianRecovery(b, RECOVERY_WORDS, deadline, sig) {
            scheduleRecoveryOk++;
        } catch {}
    }
}

/// @dev A run is capped at 100 calls. The handler stops creating bodies at six and publishing at
///      sixteen versions, so a longer run mostly repeats calls that can no longer change anything.
/// forge-config: default.invariant.depth = 100
contract LegalBodyUpgradeInvariantTest is LegalBodyUpgradeTestBase {
    UpgradeHandler internal handler;

    /// @dev OpenZeppelin's `Initializable` storage location, computed the way its ERC-7201
    ///      annotation defines it.
    bytes32 internal constant INITIALIZABLE_SLOT =
        keccak256(abi.encode(uint256(keccak256("openzeppelin.storage.Initializable")) - 1)) & ~bytes32(uint256(0xff));

    function setUp() public override {
        super.setUp();
        uint256[] memory pks = new uint256[](3);
        pks[0] = guardianPk;
        pks[1] = 0xB0B2;
        pks[2] = 0xB0B3;
        // The wallets a change of guardian moves to, and recovery wallets are named from.
        uint256[] memory newPks = new uint256[](4);
        newPks[0] = 0xC1A1;
        newPks[1] = 0xC1A2;
        newPks[2] = 0xC1A3;
        newPks[3] = 0xC1A4;
        handler = new UpgradeHandler(factory, novi, stranger, ownerPk, agentId, pks, newPks);

        // Three bodies on version 1, one per guardian, each with its own delay.
        handler.create(0, DELAY, 0);
        handler.create(1, 3 days, 0);
        handler.create(2, 7 days, 0);
        assertEq(handler.bodyCount(), 3);
        // Two later versions, so scheduling can succeed from the first call.
        handler.publish();
        handler.publish();
        assertEq(factory.versionCount(), 3);
        // The slot is right: a fresh body reports version 1 there.
        assertEq(_initializedOf(handler.bodies(0)), 1);

        bytes4[] memory selectors = new bytes4[](20);
        selectors[0] = UpgradeHandler.create.selector;
        selectors[1] = UpgradeHandler.publish.selector;
        selectors[2] = UpgradeHandler.withdraw.selector;
        selectors[3] = UpgradeHandler.schedule.selector;
        selectors[4] = UpgradeHandler.cancelDirect.selector;
        selectors[5] = UpgradeHandler.cancelBySig.selector;
        selectors[6] = UpgradeHandler.execute.selector;
        selectors[7] = UpgradeHandler.warp.selector;
        selectors[8] = UpgradeHandler.scheduleAmendment.selector;
        selectors[9] = UpgradeHandler.executeAmendment.selector;
        selectors[10] = UpgradeHandler.initiateDissolution.selector;
        selectors[11] = UpgradeHandler.cancelDissolution.selector;
        selectors[12] = UpgradeHandler.finalizeDissolution.selector;
        selectors[13] = UpgradeHandler.scheduleAmendmentDirect.selector;
        selectors[14] = UpgradeHandler.cancelAmendment.selector;
        selectors[15] = UpgradeHandler.scheduleGuardianChange.selector;
        selectors[16] = UpgradeHandler.cancelGuardianChange.selector;
        selectors[17] = UpgradeHandler.executeGuardianChange.selector;
        selectors[18] = UpgradeHandler.setRecoveryWallet.selector;
        selectors[19] = UpgradeHandler.scheduleRecovery.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    function _initializedOf(address b) internal view returns (uint64) {
        return uint64(uint256(vm.load(b, INITIALIZABLE_SLOT)));
    }

    function _recordedGuardian(address b) internal view returns (address g) {
        (g,,) = factory.bodyRecord(b);
    }

    /// Sanity: the handler really moves a body, so the invariants cannot pass with no upgrade ever
    /// executed. Drives one schedule and one execute end to end.
    function test_handlerUpgradesABodyNonVacuous() public {
        address b = handler.bodies(0);
        handler.schedule(0, 0);
        assertEq(handler.scheduleOk(), 1);
        assertEq(_pendingVersion(b), 2);
        handler.execute(0, 1, stranger);
        assertEq(handler.executeOk(), 1);
        assertEq(factory.versionOf(b), 2);
        assertEq(_implementationOf(b), factory.versionInfo(2).implementation);
        assertFalse(handler.implementationMovedOutsideExecute());
        assertFalse(handler.executeLandedElsewhere());
    }

    /// Sanity: the handler really changes a guardian, by a change both wallets signed and by a
    /// recovery, so the guardian invariants cannot pass with no change ever completed. Each new
    /// action succeeds at least once, and the actions after each change sign with the key of the
    /// guardian it put in place.
    function test_handlerChangesAGuardianNonVacuous() public {
        address b = handler.bodies(0);
        address first = handler.guardianOf(b);

        // The guardian schedules an amendment by its own call, and cancels it by its own call.
        handler.scheduleAmendmentDirect(0, 1);
        assertEq(handler.scheduleAmendmentDirectOk(), 1);
        handler.cancelAmendment(0, 0);
        assertEq(handler.cancelAmendmentOk(), 1);
        // Another, which it cancels by a signature a stranger sends.
        handler.scheduleAmendmentDirect(0, 3);
        assertEq(handler.scheduleAmendmentDirectOk(), 2);
        handler.cancelAmendment(0, 1);
        assertEq(handler.cancelAmendmentOk(), 2);
        (bytes32 pendingHash,) = factory.pendingAmendment(b);
        assertEq(pendingHash, bytes32(0));

        // A change the guardian cancels by signature, and one it cancels by its own call.
        handler.scheduleGuardianChange(0, 0);
        assertEq(handler.scheduleGuardianChangeOk(), 1);
        handler.cancelGuardianChange(0, 1);
        assertEq(handler.cancelGuardianChangeOk(), 1);
        handler.scheduleGuardianChange(0, 2);
        assertEq(handler.scheduleGuardianChangeOk(), 2);
        handler.cancelGuardianChange(0, 0);
        assertEq(handler.cancelGuardianChangeOk(), 2);
        (address cancelled,,,) = factory.pendingGuardianChange(b);
        assertEq(cancelled, address(0));

        // A change that completes.
        handler.scheduleGuardianChange(0, 1);
        assertEq(handler.scheduleGuardianChangeOk(), 3);
        (address second,,,) = factory.pendingGuardianChange(b);
        assertTrue(second != address(0) && second != first);
        handler.executeGuardianChange(0, 0);
        assertEq(handler.executeGuardianChangeOk(), 1);
        assertEq(handler.guardianOf(b), second);
        assertEq(_recordedGuardian(b), second);
        assertEq(LegalBody(b).guardian(), second);

        // The new guardian names a recovery wallet by its own call, then removes it.
        handler.setRecoveryWallet(0, 1, 0);
        assertEq(handler.setRecoveryWalletOk(), 1);
        address named = factory.recoveryWallet(b);
        assertTrue(named != address(0) && named != second);
        handler.setRecoveryWallet(0, 4, 0);
        assertEq(handler.setRecoveryWalletOk(), 2);
        assertEq(factory.recoveryWallet(b), address(0));

        // It names one again by signature, and that wallet takes over.
        handler.setRecoveryWallet(0, 1, 1);
        assertEq(handler.setRecoveryWalletOk(), 3);
        address third = factory.recoveryWallet(b);
        assertTrue(third != address(0) && third != second);
        handler.scheduleRecovery(0);
        assertEq(handler.scheduleRecoveryOk(), 1);
        handler.executeGuardianChange(0, 0);
        assertEq(handler.executeGuardianChangeOk(), 2);
        assertEq(handler.guardianOf(b), third);
        assertEq(_recordedGuardian(b), third);
        assertEq(LegalBody(b).guardian(), third);

        // The next approval is signed with the recovered guardian's key.
        handler.scheduleAmendment(0, 2);
        assertEq(handler.scheduleAmendmentOk(), 1);

        assertFalse(handler.guardianMovedOutsideExecute());
        assertFalse(handler.recordAndBodyDisagree());
        assertFalse(handler.recordCountDecreased());
        assertFalse(handler.implementationMovedOutsideExecute());
    }

    /// Sanity: the handler's create action really starts a body on a later version once that
    /// version is old enough, so the invariants also cover a body that never ran version 1's
    /// code after its creation.
    function test_handlerCreatesOnALaterVersionNonVacuous() public {
        // Versions 2 and 3 were published in setUp; neither is old enough yet.
        handler.create(0, DELAY, 1);
        assertEq(handler.createOnLaterVersionOk(), 0);
        assertEq(factory.versionOf(handler.bodies(3)), 1);

        vm.warp(vm.getBlockTimestamp() + factory.MIN_VERSION_AGE());
        handler.create(0, DELAY, 1);
        assertEq(handler.createOnLaterVersionOk(), 1);
        address b = handler.bodies(4);
        uint256 version = factory.versionOf(b);
        assertGt(version, 1);
        assertEq(_implementationOf(b), factory.versionInfo(version).implementation);
        assertEq(_initializedOf(b), version);
        assertEq(handler.lastVersion(b), version);
    }

    /// A body's implementation slot always holds the implementation of the version the factory
    /// records for it.
    function invariant_implementationSlotMatchesVersion() public view {
        for (uint256 i; i < handler.bodyCount(); i++) {
            address b = handler.bodies(i);
            assertEq(_implementationOf(b), factory.versionInfo(factory.versionOf(b)).implementation);
        }
    }

    /// A body's version never goes down.
    function invariant_versionNeverDecreases() public view {
        assertFalse(handler.versionDecreased());
        for (uint256 i; i < handler.bodyCount(); i++) {
            address b = handler.bodies(i);
            assertGe(factory.versionOf(b), handler.lastVersion(b));
        }
    }

    /// Only an execute moves a body's code, and only the body it names, to the version pending.
    function invariant_implementationMovesOnlyOnExecute() public view {
        assertFalse(handler.implementationMovedOutsideExecute());
        assertFalse(handler.executeLandedElsewhere());
    }

    /// The factory stays every body's registrar; the body's delay and agent id, and the factory's
    /// record of the delay, never change. The body's guardian and the factory's record of it
    /// change only by a completed change of guardian, which the handler follows.
    function invariant_bodyConfigNeverChanges() public view {
        for (uint256 i; i < handler.bodyCount(); i++) {
            address b = handler.bodies(i);
            LegalBody lb = LegalBody(b);
            assertEq(lb.registrar(), address(factory));
            assertEq(lb.guardian(), handler.guardianOf(b));
            assertEq(lb.amendmentDelay(), handler.delayOf(b));
            assertEq(lb.agentId(), agentId);
            (address recordedGuardian, uint64 recordedDelay,) = factory.bodyRecord(b);
            assertEq(recordedGuardian, handler.guardianOf(b));
            assertEq(recordedDelay, handler.delayOf(b));
        }
    }

    /// No execute ever moves a body to a version that was withdrawn before it.
    function invariant_neverMovesToWithdrawnVersion() public view {
        assertFalse(handler.movedToWithdrawnVersion());
    }

    /// A pending upgrade names a listed version later than the body's.
    function invariant_pendingUpgradeIsListedAndNewer() public view {
        for (uint256 i; i < handler.bodyCount(); i++) {
            address b = handler.bodies(i);
            uint256 pending = _pendingVersion(b);
            if (pending != 0) {
                assertLe(pending, factory.versionCount());
                assertGt(pending, factory.versionOf(b));
            }
        }
    }

    /// The body's initialisation counter equals its version: every migration ran exactly once,
    /// under the number its version was published with. Read both from the storage slot and
    /// through the body's own getter, which is what the factory checks.
    function invariant_initializedEqualsVersion() public view {
        for (uint256 i; i < handler.bodyCount(); i++) {
            address b = handler.bodies(i);
            assertEq(_initializedOf(b), factory.versionOf(b));
            assertEq(LegalBody(payable(b)).initializedVersion(), factory.versionOf(b));
        }
    }

    /// The factory's record and the body always name the same guardian, after every action.
    function invariant_recordAndBodyAgreeOnTheGuardian() public view {
        assertFalse(handler.recordAndBodyDisagree());
        for (uint256 i; i < handler.bodyCount(); i++) {
            address b = handler.bodies(i);
            assertEq(_recordedGuardian(b), LegalBody(b).guardian());
        }
    }

    /// A body's recorded guardian moves only when a change of guardian of that body completes.
    function invariant_guardianMovesOnlyInsideAnExecutedChange() public view {
        assertFalse(handler.guardianMovedOutsideExecute());
    }

    /// A body's count of recorded changes never goes down.
    function invariant_recordCountNeverDecreases() public view {
        assertFalse(handler.recordCountDecreased());
        for (uint256 i; i < handler.bodyCount(); i++) {
            address b = handler.bodies(i);
            assertGe(LegalBody(b).recordCount(), handler.lastRecordCount(b));
        }
    }
}
