// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ERC1967Utils} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Utils.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {ReentrancyGuardUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/ReentrancyGuardUpgradeable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LegalBody} from "../src/LegalBody.sol";
import {ILegalBody} from "../src/interfaces/ILegalBody.sol";
import {ILegalBodyVersion} from "../src/interfaces/ILegalBodyVersion.sol";
import {LegalBodyV2Mock} from "./mocks/LegalBodyVersions.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";
import {ReentrantGuardianToken, ReentrantGuardianPayee} from "./mocks/ReentrantLegalManagerActor.sol";

/// @notice The legal body alone, behind an ERC-1967 proxy. A plain address stands in the
///         registrar's place, so each rule of the body is tested without the factory.
contract LegalBodyTest is Test {
    LegalBody internal impl;
    LegalBody internal body;

    address internal registrar = makeAddr("registrar");
    address internal guardian = makeAddr("guardian");
    address internal stranger = makeAddr("stranger");
    address internal payout = makeAddr("payout");

    bytes32 internal constant OA = keccak256("oa-1");
    uint256 internal constant DELAY = 48 hours;
    uint256 internal constant AGENT_ID = 7;

    function setUp() public {
        impl = new LegalBody();
        body = _proxy();
        vm.roll(100);
        body.initialize(registrar, guardian, DELAY, AGENT_ID, OA);
    }

    /// @dev A fresh, uninitialised body on `impl`.
    function _proxy() internal returns (LegalBody) {
        return LegalBody(address(new ERC1967Proxy(address(impl), "")));
    }

    function _status() internal view returns (uint8) {
        return uint8(body.status());
    }

    // ------------------------------------------------------------------
    // Initialisation and the logic contract
    // ------------------------------------------------------------------

    function test_initialize_setsEveryField() public {
        assertEq(body.registrar(), registrar);
        assertEq(body.guardian(), guardian);
        assertEq(body.amendmentDelay(), DELAY);
        assertEq(body.agentId(), AGENT_ID);
        assertEq(body.operatingAgreementHash(), OA);
        assertEq(body.initializedVersion(), 1);
        assertEq(_status(), uint8(ILegalBody.Status.Active));
        assertEq(body.recordCount(), 1);
        assertEq(body.lastRecordBlock(), 100);
        assertEq(body.dissolutionExecutableAt(), 0);

        // Creation is record number 1, with no record before it.
        LegalBody other = _proxy();
        vm.roll(150);
        vm.expectEmit(true, false, false, true, address(other));
        emit LegalBody.Recorded(1, 0);
        other.initialize(registrar, guardian, DELAY, AGENT_ID, OA);
        assertEq(other.lastRecordBlock(), 150);
    }

    function test_initialize_refusals() public {
        _expectInitializeRevert(address(0), guardian, DELAY, LegalBody.ZeroAddress.selector);
        _expectInitializeRevert(registrar, address(0), DELAY, LegalBody.ZeroAddress.selector);
        _expectInitializeRevert(registrar, registrar, DELAY, LegalBody.RolesMustDiffer.selector);
        _expectInitializeRevert(registrar, guardian, 59 minutes, LegalBody.DelayTooShort.selector);
        _expectInitializeRevert(registrar, guardian, 366 days, LegalBody.DelayTooLong.selector);
        // Both bounds are inclusive.
        _proxy().initialize(registrar, guardian, 1 hours, AGENT_ID, OA);
        _proxy().initialize(registrar, guardian, 365 days, AGENT_ID, OA);

        vm.expectRevert(Initializable.InvalidInitialization.selector);
        body.initialize(stranger, makeAddr("otherGuardian"), DELAY, AGENT_ID, OA);
    }

    function _expectInitializeRevert(address registrar_, address guardian_, uint256 delay, bytes4 err) internal {
        LegalBody fresh = _proxy();
        vm.expectRevert(err);
        fresh.initialize(registrar_, guardian_, delay, AGENT_ID, OA);
    }

    function test_logicContractIsLocked() public {
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        impl.initialize(registrar, guardian, DELAY, AGENT_ID, OA);
        assertEq(impl.registrar(), address(0));
    }

    function test_nativeSendIsRefused() public {
        (bool ok,) = address(body).call{value: 1}("");
        assertFalse(ok, "a plain native send");
        (ok,) = address(body).call{value: 1}(hex"deadbeef");
        assertFalse(ok, "a native send with unknown calldata");
        (ok,) = address(body).call(hex"deadbeef");
        assertFalse(ok, "unknown calldata with no value");
        assertEq(address(body).balance, 0);
    }

    // ------------------------------------------------------------------
    // Sweeps: the guardian's, in any status, at any time
    // ------------------------------------------------------------------

    function test_sweep_anyTimeByGuardianOnly() public {
        MockUSDC usdc = new MockUSDC();
        address[] memory tokens = new address[](1);
        tokens[0] = address(usdc);

        // Active.
        _fund(usdc);
        address[2] memory refused = [registrar, stranger];
        for (uint256 i; i < refused.length; i++) {
            vm.startPrank(refused[i]);
            vm.expectRevert(LegalBody.NotGuardian.selector);
            body.sweep(tokens, payout);
            vm.expectRevert(LegalBody.NotGuardian.selector);
            body.sweepNative(payout);
            vm.stopPrank();
        }
        vm.startPrank(guardian);
        vm.expectRevert(LegalBody.ZeroAddress.selector);
        body.sweep(tokens, address(0));
        vm.expectRevert(LegalBody.ZeroAddress.selector);
        body.sweepNative(address(0));
        vm.stopPrank();
        _guardianSweeps(usdc, tokens, 1);

        // WindingDown, before the dissolution's wait is over.
        vm.prank(guardian);
        body.initiateDissolution();
        assertLt(block.timestamp, body.dissolutionExecutableAt());
        _fund(usdc);
        _guardianSweeps(usdc, tokens, 2);

        // Dissolved.
        vm.warp(block.timestamp + DELAY);
        vm.prank(guardian);
        body.finalizeDissolution();
        assertEq(_status(), uint8(ILegalBody.Status.Dissolved));
        _fund(usdc);
        _guardianSweeps(usdc, tokens, 3);
    }

    function _fund(MockUSDC usdc) internal {
        usdc.mint(address(body), 5);
        vm.deal(address(body), 3);
    }

    /// @dev The guardian sweeps the 5 tokens and 3 wei the body holds. `round` counts the sweeps
    ///      the payout has received so far, this one included.
    function _guardianSweeps(MockUSDC usdc, address[] memory tokens, uint256 round) internal {
        uint64 records = body.recordCount();
        vm.expectEmit(true, true, false, true, address(body));
        emit LegalBody.AssetsSwept(address(usdc), payout, 5);
        vm.prank(guardian);
        body.sweep(tokens, payout);
        vm.expectEmit(true, false, false, true, address(body));
        emit LegalBody.NativeSwept(payout, 3);
        vm.prank(guardian);
        body.sweepNative(payout);
        assertEq(usdc.balanceOf(address(body)), 0);
        assertEq(address(body).balance, 0);
        assertEq(usdc.balanceOf(payout), 5 * round);
        assertEq(payout.balance, 3 * round);
        assertEq(body.recordCount(), records, "a sweep is not a recorded change");
    }

    /// A token the body holds none of is passed over, as the NatSpec says: no transfer is called
    /// on it and no `AssetsSwept` names it. So a token that refuses a transfer of 0 does not stop
    /// the sweep of the others.
    function test_sweep_passesOverATokenWithNoBalance() public {
        MockUSDC empty = new MockUSDC();
        MockUSDC funded = new MockUSDC();
        funded.mint(address(body), 5);
        address[] memory tokens = new address[](2);
        tokens[0] = address(empty);
        tokens[1] = address(funded);
        // The empty token stands for one that refuses a transfer of 0.
        vm.mockCallRevert(address(empty), abi.encodeCall(IERC20.transfer, (payout, 0)), "no transfer of 0");
        vm.expectCall(address(empty), abi.encodeCall(IERC20.transfer, (payout, 0)), 0);

        vm.recordLogs();
        vm.prank(guardian);
        body.sweep(tokens, payout);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(funded.balanceOf(payout), 5);
        assertEq(funded.balanceOf(address(body)), 0);
        uint256 swept;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(body) && logs[i].topics[0] == LegalBody.AssetsSwept.selector) {
                swept++;
                assertEq(logs[i].topics[1], bytes32(uint256(uint160(address(funded)))), "only the funded token");
            }
        }
        assertEq(swept, 1, "one AssetsSwept");
    }

    /// With no native balance, `sweepNative` sends nothing: it makes no call to the payee, so a
    /// payee that refuses every payment does not make it revert, and it emits no `NativeSwept`.
    function test_sweepNative_withNothingDoesNothing() public {
        assertEq(address(body).balance, 0);
        // The payee stands for a wallet that refuses every payment.
        vm.mockCallRevert(payout, bytes(""), "refused");
        vm.expectCall(payout, bytes(""), 0);

        vm.recordLogs();
        vm.prank(guardian);
        body.sweepNative(payout);
        assertEq(vm.getRecordedLogs().length, 0, "no event");
    }

    /// The re-entrant caller is the guardian itself, so its inner call passes the role check and
    /// only the reentrancy guard can refuse it.
    function test_sweep_reentrancyGuarded() public {
        ReentrantGuardianToken token = new ReentrantGuardianToken();
        LegalBody tokenBody = _proxy();
        tokenBody.initialize(registrar, address(token), DELAY, AGENT_ID, OA);
        token.mint(address(tokenBody), 1_000);
        token.arm(address(tokenBody));
        address[] memory tokens = new address[](1);
        tokens[0] = address(token);
        vm.prank(address(token));
        vm.expectRevert(ReentrancyGuardUpgradeable.ReentrancyGuardReentrantCall.selector);
        tokenBody.sweep(tokens, payout);
        assertEq(token.balanceOf(address(tokenBody)), 1_000, "the whole sweep reverted");

        // The native sweep: the payee is the guardian and re-enters from `receive`. The inner
        // call's revert fails the payment.
        ReentrantGuardianPayee payee = new ReentrantGuardianPayee();
        LegalBody nativeBody = _proxy();
        nativeBody.initialize(registrar, address(payee), DELAY, AGENT_ID, OA);
        payee.arm(address(nativeBody));
        vm.deal(address(nativeBody), 1 ether);
        vm.prank(address(payee));
        vm.expectRevert(LegalBody.NativeSweepFailed.selector);
        nativeBody.sweepNative(address(payee));
        assertEq(address(nativeBody).balance, 1 ether, "the whole sweep reverted");
    }

    // ------------------------------------------------------------------
    // Dissolution: the guardian's alone
    // ------------------------------------------------------------------

    function test_dissolution_guardianOnly() public {
        address[2] memory refused = [registrar, stranger];
        for (uint256 i; i < refused.length; i++) {
            vm.prank(refused[i]);
            vm.expectRevert(LegalBody.NotGuardian.selector);
            body.initiateDissolution();
        }
        vm.prank(guardian);
        body.initiateDissolution();
        assertEq(_status(), uint8(ILegalBody.Status.WindingDown));

        for (uint256 i; i < refused.length; i++) {
            vm.prank(refused[i]);
            vm.expectRevert(LegalBody.NotGuardian.selector);
            body.cancelDissolution();
        }
        vm.expectEmit(true, false, false, true, address(body));
        emit LegalBody.DissolutionCancelled(guardian);
        vm.prank(guardian);
        body.cancelDissolution();
        assertEq(_status(), uint8(ILegalBody.Status.Active));
        assertEq(body.dissolutionExecutableAt(), 0);

        uint256 executableAt = block.timestamp + DELAY;
        vm.expectEmit(true, false, false, true, address(body));
        emit LegalBody.DissolutionInitiated(guardian, executableAt);
        vm.prank(guardian);
        body.initiateDissolution();
        assertEq(body.dissolutionExecutableAt(), executableAt);

        vm.warp(executableAt - 1);
        vm.prank(guardian);
        vm.expectRevert(LegalBody.TooEarly.selector);
        body.finalizeDissolution();

        vm.warp(executableAt);
        for (uint256 i; i < refused.length; i++) {
            vm.prank(refused[i]);
            vm.expectRevert(LegalBody.NotGuardian.selector);
            body.finalizeDissolution();
        }
        vm.expectEmit(false, false, false, true, address(body));
        emit LegalBody.Dissolved();
        vm.prank(guardian);
        body.finalizeDissolution();
        assertEq(_status(), uint8(ILegalBody.Status.Dissolved));
    }

    /// A dissolution starts only from Active. While WindingDown a second start would restart the
    /// wait; once Dissolved a start would take the body back to WindingDown. Both are refused and
    /// change nothing.
    function test_initiateDissolution_onlyWhileActive() public {
        vm.prank(guardian);
        body.initiateDissolution();
        uint256 executableAt = body.dissolutionExecutableAt();
        uint64 records = body.recordCount();

        // WindingDown, an hour later: a second start would move the end of the wait an hour on.
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        vm.prank(guardian);
        vm.expectRevert(LegalBody.NotActive.selector);
        body.initiateDissolution();
        assertEq(_status(), uint8(ILegalBody.Status.WindingDown));
        assertEq(body.dissolutionExecutableAt(), executableAt, "the wait did not restart");
        assertEq(body.recordCount(), records);

        // Dissolved.
        vm.warp(executableAt);
        vm.prank(guardian);
        body.finalizeDissolution();
        records = body.recordCount();
        vm.prank(guardian);
        vm.expectRevert(LegalBody.NotActive.selector);
        body.initiateDissolution();
        assertEq(_status(), uint8(ILegalBody.Status.Dissolved), "dissolved is final");
        assertEq(body.dissolutionExecutableAt(), executableAt);
        assertEq(body.recordCount(), records);
    }

    /// A cancel needs a dissolution under way. On an Active body there is nothing to cancel; on a
    /// Dissolved body a cancel would take it back to Active, and dissolved is final.
    function test_cancelDissolution_onlyWhileWindingDown() public {
        // Active.
        uint64 records = body.recordCount();
        vm.prank(guardian);
        vm.expectRevert(LegalBody.NotWindingDown.selector);
        body.cancelDissolution();
        assertEq(_status(), uint8(ILegalBody.Status.Active));
        assertEq(body.recordCount(), records);

        // Dissolved.
        vm.prank(guardian);
        body.initiateDissolution();
        uint256 executableAt = body.dissolutionExecutableAt();
        vm.warp(executableAt);
        vm.prank(guardian);
        body.finalizeDissolution();
        records = body.recordCount();
        vm.prank(guardian);
        vm.expectRevert(LegalBody.NotWindingDown.selector);
        body.cancelDissolution();
        assertEq(_status(), uint8(ILegalBody.Status.Dissolved), "dissolved is final");
        assertEq(body.dissolutionExecutableAt(), executableAt);
        assertEq(body.recordCount(), records);
    }

    /// A finalize needs a dissolution under way. On an Active body no wait was ever started
    /// (`dissolutionExecutableAt` is zero, so the time check alone would pass) and the body would
    /// be dissolved at once; on a Dissolved body the dissolution would be recorded a second time.
    function test_finalizeDissolution_onlyWhileWindingDown() public {
        // Active.
        uint64 records = body.recordCount();
        assertEq(body.dissolutionExecutableAt(), 0);
        vm.prank(guardian);
        vm.expectRevert(LegalBody.NotWindingDown.selector);
        body.finalizeDissolution();
        assertEq(_status(), uint8(ILegalBody.Status.Active), "an Active body is not dissolved at once");
        assertEq(body.recordCount(), records);

        // Dissolved.
        vm.prank(guardian);
        body.initiateDissolution();
        vm.warp(body.dissolutionExecutableAt());
        vm.prank(guardian);
        body.finalizeDissolution();
        records = body.recordCount();
        vm.prank(guardian);
        vm.expectRevert(LegalBody.NotWindingDown.selector);
        body.finalizeDissolution();
        assertEq(_status(), uint8(ILegalBody.Status.Dissolved));
        assertEq(body.recordCount(), records, "the dissolution is recorded once");
    }

    /// The end of the wait is a floor, not a single second: a guardian who comes back a day after
    /// it still finalises.
    function test_finalizeDissolution_worksLongAfterTheWait() public {
        vm.prank(guardian);
        body.initiateDissolution();
        uint256 executableAt = body.dissolutionExecutableAt();
        vm.warp(executableAt + 1 days);
        vm.expectEmit(false, false, false, true, address(body));
        emit LegalBody.Dissolved();
        vm.prank(guardian);
        body.finalizeDissolution();
        assertEq(_status(), uint8(ILegalBody.Status.Dissolved));
    }

    /// A cancel and a finalize are each one recorded step, on the thread after the step before.
    function test_cancelAndFinalizeDissolution_areRecorded() public {
        // Creation is record 1, at block 100.
        vm.roll(200);
        vm.prank(guardian);
        body.initiateDissolution(); // record 2, block 200

        vm.roll(300);
        vm.expectEmit(true, false, false, true, address(body));
        emit LegalBody.Recorded(3, 200);
        vm.prank(guardian);
        body.cancelDissolution();
        assertEq(body.recordCount(), 3, "the cancel is recorded");
        assertEq(body.lastRecordBlock(), 300);

        vm.roll(400);
        vm.prank(guardian);
        body.initiateDissolution(); // record 4, block 400
        vm.warp(body.dissolutionExecutableAt());

        vm.roll(500);
        vm.expectEmit(true, false, false, true, address(body));
        emit LegalBody.Recorded(5, 400);
        vm.prank(guardian);
        body.finalizeDissolution();
        assertEq(body.recordCount(), 5, "the finalize is recorded");
        assertEq(body.lastRecordBlock(), 500);
    }

    // ------------------------------------------------------------------
    // The guardian wallet: set by the registrar
    // ------------------------------------------------------------------

    function test_setGuardian_registrarOnly() public {
        address next = makeAddr("nextGuardian");
        address[2] memory refused = [guardian, stranger];
        for (uint256 i; i < refused.length; i++) {
            vm.prank(refused[i]);
            vm.expectRevert(LegalBody.NotRegistrar.selector);
            body.setGuardian(next);
        }
        vm.startPrank(registrar);
        vm.expectRevert(LegalBody.ZeroAddress.selector);
        body.setGuardian(address(0));
        vm.expectRevert(LegalBody.RolesMustDiffer.selector);
        body.setGuardian(registrar);
        vm.expectEmit(true, true, false, true, address(body));
        emit LegalBody.GuardianChanged(guardian, next);
        body.setGuardian(next);
        vm.stopPrank();
        assertEq(body.guardian(), next);

        bytes32 h = keccak256("oa-2");
        vm.prank(guardian);
        vm.expectRevert(LegalBody.NotGuardian.selector);
        body.cancelOperatingAgreementUpdate(h);
        vm.prank(next);
        body.cancelOperatingAgreementUpdate(h);
        assertTrue(body.vetoed(h));
    }

    function test_setGuardian_inEveryStatus() public {
        address second = makeAddr("secondGuardian");
        address third = makeAddr("thirdGuardian");
        address fourth = makeAddr("fourthGuardian");

        _setGuardian(second);
        assertEq(_status(), uint8(ILegalBody.Status.Active));

        vm.prank(second);
        body.initiateDissolution();
        _setGuardian(third);
        assertEq(_status(), uint8(ILegalBody.Status.WindingDown));

        vm.warp(body.dissolutionExecutableAt());
        vm.prank(third);
        body.finalizeDissolution();
        _setGuardian(fourth);
        assertEq(_status(), uint8(ILegalBody.Status.Dissolved));
    }

    /// @dev The registrar sets `next`, and the change is one recorded step.
    function _setGuardian(address next) internal {
        uint64 records = body.recordCount();
        vm.prank(registrar);
        body.setGuardian(next);
        assertEq(body.guardian(), next);
        assertEq(body.recordCount(), records + 1);
    }

    // ------------------------------------------------------------------
    // Amendments: scheduled and executed by the registrar, vetoed by the guardian
    // ------------------------------------------------------------------

    function test_amendment_scheduleVetoLiftExecute() public {
        bytes32 next = keccak256("oa-2");
        address[2] memory notRegistrar = [guardian, stranger];
        for (uint256 i; i < notRegistrar.length; i++) {
            vm.prank(notRegistrar[i]);
            vm.expectRevert(LegalBody.NotRegistrar.selector);
            body.scheduleOperatingAgreementUpdate(next);
        }
        vm.expectEmit(true, false, false, true, address(body));
        emit LegalBody.AmendmentScheduled(next, vm.getBlockTimestamp() + DELAY);
        vm.prank(registrar);
        body.scheduleOperatingAgreementUpdate(next);
        assertEq(body.scheduledAt(next), vm.getBlockTimestamp() + DELAY);

        // Not before the delay.
        vm.warp(vm.getBlockTimestamp() + DELAY - 1);
        vm.prank(registrar);
        vm.expectRevert(LegalBody.TooEarly.selector);
        body.executeOperatingAgreementUpdate(next);

        // The guardian's veto clears the schedule and blocks the hash until lifted.
        vm.prank(registrar);
        vm.expectRevert(LegalBody.NotGuardian.selector);
        body.cancelOperatingAgreementUpdate(next);
        vm.expectEmit(true, false, false, true, address(body));
        emit LegalBody.AmendmentVetoed(next);
        vm.prank(guardian);
        body.cancelOperatingAgreementUpdate(next);
        assertEq(body.scheduledAt(next), 0);
        assertTrue(body.vetoed(next));
        vm.warp(vm.getBlockTimestamp() + 1);
        vm.startPrank(registrar);
        vm.expectRevert(LegalBody.NotScheduled.selector);
        body.executeOperatingAgreementUpdate(next);
        vm.expectRevert(LegalBody.Vetoed.selector);
        body.scheduleOperatingAgreementUpdate(next);
        vm.expectRevert(LegalBody.NotGuardian.selector);
        body.liftVeto(next);
        vm.stopPrank();

        // Only a vetoed hash can be lifted.
        vm.prank(guardian);
        vm.expectRevert(LegalBody.NotVetoed.selector);
        body.liftVeto(keccak256("never-vetoed"));
        vm.expectEmit(true, false, false, true, address(body));
        emit LegalBody.VetoLifted(next);
        vm.prank(guardian);
        body.liftVeto(next);
        assertFalse(body.vetoed(next));

        // Scheduled again, it executes after the full delay, by the registrar only.
        vm.prank(registrar);
        body.scheduleOperatingAgreementUpdate(next);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        for (uint256 i; i < notRegistrar.length; i++) {
            vm.prank(notRegistrar[i]);
            vm.expectRevert(LegalBody.NotRegistrar.selector);
            body.executeOperatingAgreementUpdate(next);
        }
        vm.expectEmit(true, false, false, true, address(body));
        emit LegalBody.OperatingAgreementUpdated(next);
        vm.prank(registrar);
        body.executeOperatingAgreementUpdate(next);
        assertEq(body.operatingAgreementHash(), next);
        assertEq(body.scheduledAt(next), 0, "an executed amendment is cleared");

        // Only while Active: an amendment that matured is held back once a dissolution starts.
        bytes32 third = keccak256("oa-3");
        vm.prank(registrar);
        body.scheduleOperatingAgreementUpdate(third);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        vm.prank(guardian);
        body.initiateDissolution();
        vm.startPrank(registrar);
        vm.expectRevert(LegalBody.NotActive.selector);
        body.executeOperatingAgreementUpdate(third);
        vm.expectRevert(LegalBody.NotActive.selector);
        body.scheduleOperatingAgreementUpdate(keccak256("oa-4"));
        vm.stopPrank();
        assertEq(body.operatingAgreementHash(), next);
    }

    // ------------------------------------------------------------------
    // Upgrades and the history thread
    // ------------------------------------------------------------------

    function test_upgrade_registrarOnlyAndRecorded() public {
        LegalBodyV2Mock v2 = new LegalBodyV2Mock();
        bytes memory step = abi.encodeCall(ILegalBodyVersion.migrate, (1));
        address[2] memory refused = [guardian, stranger];
        for (uint256 i; i < refused.length; i++) {
            vm.prank(refused[i]);
            vm.expectRevert(LegalBody.NotRegistrar.selector);
            body.upgradeToAndCall(address(v2), step);
        }

        uint64 records = body.recordCount();
        vm.roll(250);
        vm.expectEmit(true, false, false, true, address(body));
        emit LegalBody.Recorded(records + 1, 100);
        vm.prank(registrar);
        body.upgradeToAndCall(address(v2), step);

        assertEq(body.recordCount(), records + 1);
        assertEq(body.lastRecordBlock(), 250);
        assertEq(address(uint160(uint256(vm.load(address(body), ERC1967Utils.IMPLEMENTATION_SLOT)))), address(v2));
        assertEq(body.initializedVersion(), 2);
        assertEq(LegalBodyV2Mock(address(body)).added(), 42, "the version's one-time step ran");
    }

    function test_historyThread_walksBackToCreation() public {
        vm.recordLogs();
        bytes32 next = keccak256("oa-2");
        vm.roll(200);
        vm.prank(registrar); body.scheduleOperatingAgreementUpdate(next);
        vm.warp(block.timestamp + 48 hours);
        vm.prank(registrar); body.executeOperatingAgreementUpdate(next);             // record 2, block 200
        vm.roll(300);
        vm.prank(registrar); body.setGuardian(makeAddr("g2"));                        // record 3, block 300
        LegalBodyV2Mock v2 = new LegalBodyV2Mock();
        vm.prank(registrar);
        body.upgradeToAndCall(address(v2), abi.encodeCall(ILegalBodyVersion.migrate, (1))); // record 4, block 300
        vm.roll(400);
        vm.prank(makeAddr("g2")); body.initiateDissolution();                         // record 5, block 400

        assertEq(body.recordCount(), 5);
        assertEq(body.lastRecordBlock(), 400);
        uint64[2][4] memory expected = [[uint64(2), 100], [uint64(3), 200], [uint64(4), 300], [uint64(5), 300]];
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 seen;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] != LegalBody.Recorded.selector) continue;
            assertEq(uint256(logs[i].topics[1]), expected[seen][0]);
            assertEq(abi.decode(logs[i].data, (uint64)), expected[seen][1]);
            seen++;
        }
        assertEq(seen, 4);
    }

    function test_scheduleAndVetoAreNotRecorded() public {
        bytes32 next = keccak256("oa-2");
        uint64 records = body.recordCount();
        uint64 lastBlock = body.lastRecordBlock();
        vm.roll(200);
        vm.prank(registrar);
        body.scheduleOperatingAgreementUpdate(next);
        vm.prank(guardian);
        body.cancelOperatingAgreementUpdate(next);
        vm.prank(guardian);
        body.liftVeto(next);
        assertEq(body.recordCount(), records);
        assertEq(body.lastRecordBlock(), lastBlock);
    }
}
