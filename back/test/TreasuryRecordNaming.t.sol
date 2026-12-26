// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {TreasuryRecord} from "../src/TreasuryRecord.sol";
import {ILegalBodyFactoryReads} from "../src/interfaces/ILegalBodyFactoryReads.sol";
import {MockERC1271Wallet} from "./mocks/MockERC1271Wallet.sol";
import {MockForwarder} from "./mocks/MockForwarder.sol";
import {TreasuryTestBase} from "./helpers/TreasuryTestBase.sol";

/// @dev The record's approvals, the treasury both sides agree on, and the agent's key. The
///      guardian is the one the factory records at the moment of each write; it approves by a
///      signature anyone may send, or by its own call with an empty signature. A treasury counts
///      only when the guardian named it and it accepted the legal body by its own call. Each
///      guardian write uses up the legal body's one nonce and adds one to its thread; an
///      acceptance does neither.
contract TreasuryRecordNamingTest is TreasuryTestBase {
    address internal safe = makeAddr("safe");
    address internal otherSafe = makeAddr("otherSafe");
    address internal otherKey = makeAddr("otherKey");

    /// @dev The guardian of a stranger's body.
    uint256 internal malloryPk = 0x3A11;
    uint256 internal newGuardianPk = 0xC0FFEE;
    address internal newGuardian = vm.addr(newGuardianPk);

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    /// @dev Nothing the guardian's writes change has moved for `body`.
    function _assertUntouched(address body) internal view {
        assertEq(record.recordNonce(body), 0, "nonce untouched");
        assertEq(record.namedTreasuryOf(body), address(0), "naming untouched");
        assertEq(record.agentKeyOf(body), address(0), "key untouched");
        (uint64 count, uint64 lastBlock) = _thread(body);
        assertEq(count, 0, "thread count untouched");
        assertEq(lastBlock, 0, "thread block untouched");
    }

    // ------------------------------------------------------------------
    // Construction and digests
    // ------------------------------------------------------------------

    function test_constructor_zeroFactoryRefused() public {
        vm.expectRevert(TreasuryRecord.ZeroAddress.selector);
        new TreasuryRecord(address(0));
    }

    function test_constructor_readsTheFactoryItWasGiven() public view {
        assertEq(address(record.factory()), address(factory));
        assertEq(record.MAX_SIGNATURE_WINDOW(), 24 hours);
    }

    function test_digests_matchIndependentEncoding() public view {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Novi Corpus Treasury Record"),
                keccak256("1"),
                block.chainid,
                address(record)
            )
        );
        address body = address(0xB0D1);
        uint256 nonce = 7;
        uint256 deadline = 1_700_003_600;

        bytes32 naming = keccak256(
            abi.encode(
                keccak256("TreasuryNaming(address legalBody,address treasury,uint256 nonce,uint256 deadline)"),
                body,
                safe,
                nonce,
                deadline
            )
        );
        assertEq(
            record.treasuryNamingDigest(body, safe, nonce, deadline),
            keccak256(abi.encodePacked("\x19\x01", domain, naming)),
            "naming digest"
        );

        bytes32 key = keccak256(
            abi.encode(
                keccak256("AgentKey(address legalBody,address agentKey,uint256 nonce,uint256 deadline)"),
                body,
                safe,
                nonce,
                deadline
            )
        );
        assertEq(
            record.agentKeyDigest(body, safe, nonce, deadline),
            keccak256(abi.encodePacked("\x19\x01", domain, key)),
            "agent key digest"
        );

        assertTrue(
            record.treasuryNamingDigest(body, safe, nonce, deadline) != record.agentKeyDigest(body, safe, nonce, deadline),
            "the two messages differ over the same fields"
        );
    }

    // ------------------------------------------------------------------
    // setTreasury: approvals
    // ------------------------------------------------------------------

    function test_setTreasury_bySignature_sentByStranger() public {
        address body = _bodyOf(guardianPk);
        vm.roll(100);
        uint256 d = _deadline();
        bytes memory sig = _signNaming(guardianPk, body, safe, d);
        assertEq(record.recordNonce(body), 0);

        vm.recordLogs();
        vm.prank(stranger);
        record.setTreasury(body, safe, d, sig);

        _assertWriteLogs(vm.getRecordedLogs(), TreasuryRecord.TreasuryNamed.selector, body, address(0), safe, 1, 0);
        assertEq(record.namedTreasuryOf(body), safe);
        assertEq(record.recordNonce(body), 1);
        (uint64 count, uint64 lastBlock) = _thread(body);
        assertEq(count, 1);
        assertEq(lastBlock, vm.getBlockNumber());
        assertEq(lastBlock, 100);
        assertEq(record.treasuryOf(body), address(0), "named, not yet accepted");
    }

    function test_setTreasury_byDirectCallOfGuardian() public {
        address body = _bodyOf(guardianPk);
        uint256 d = _deadline();

        vm.recordLogs();
        vm.prank(guardian);
        record.setTreasury(body, safe, d, "");

        _assertWriteLogs(vm.getRecordedLogs(), TreasuryRecord.TreasuryNamed.selector, body, address(0), safe, 1, 0);
        assertEq(record.namedTreasuryOf(body), safe);
        assertEq(record.recordNonce(body), 1, "the direct call uses up the nonce too");
        (uint64 count,) = _thread(body);
        assertEq(count, 1);
    }

    function test_setTreasury_byDirectCallOfContractGuardian() public {
        (address body, MockForwarder wallet) = _bodyOfContractGuardian();
        // The treasury is a contract account too.
        MockForwarder treasury = new MockForwarder();
        uint256 d = _deadline();

        // A guardian with no signing feature approves nothing by a signature.
        bytes memory sig = _sign(guardianPk, record.treasuryNamingDigest(body, address(treasury), 0, d));
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setTreasury(body, address(treasury), d, sig);

        vm.recordLogs();
        wallet.forward(address(record), abi.encodeCall(TreasuryRecord.setTreasury, (body, address(treasury), d, "")));
        _assertWriteLogs(
            vm.getRecordedLogs(), TreasuryRecord.TreasuryNamed.selector, body, address(0), address(treasury), 1, 0
        );
        assertEq(record.namedTreasuryOf(body), address(treasury));
        assertEq(record.recordNonce(body), 1);
        assertEq(record.treasuryOf(body), address(0));

        // The treasury accepts the legal body by its own call.
        treasury.forward(address(record), abi.encodeCall(TreasuryRecord.acceptLegalBody, (body)));
        assertTrue(record.hasAccepted(address(treasury), body));
        assertEq(record.treasuryOf(body), address(treasury));
    }

    function test_setTreasury_by1271Guardian() public {
        (address body, MockERC1271Wallet wallet) = _bodyOf1271Guardian();
        uint256 d = _deadline();
        bytes memory sig = _signNaming(walletSignerPk, body, safe, d);

        vm.recordLogs();
        vm.prank(stranger);
        record.setTreasury(body, safe, d, sig);
        _assertWriteLogs(vm.getRecordedLogs(), TreasuryRecord.TreasuryNamed.selector, body, address(0), safe, 1, 0);
        assertEq(record.namedTreasuryOf(body), safe);
        assertEq(record.recordNonce(body), 1);

        // The answer is the wallet's: once it refuses every signature, its signer's key approves
        // nothing.
        vm.prank(vm.addr(walletSignerPk));
        wallet.setRefuseAll(true);
        bytes memory next = _signNaming(walletSignerPk, body, otherSafe, d);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setTreasury(body, otherSafe, d, next);
        assertEq(record.namedTreasuryOf(body), safe);
    }

    function test_setTreasury_by7702Guardian() public {
        address body = _bodyOf(guardianPk);
        // After the body's creation the guardian's account is delegated (EIP-7702): it now has
        // code, and no ERC-1271.
        _delegate7702(guardian);
        uint256 d = _deadline();

        // Its own key's signature still approves, sent by anyone.
        bytes memory sig = _signNaming(guardianPk, body, safe, d);
        vm.recordLogs();
        vm.prank(stranger);
        record.setTreasury(body, safe, d, sig);
        _assertWriteLogs(vm.getRecordedLogs(), TreasuryRecord.TreasuryNamed.selector, body, address(0), safe, 1, 0);
        assertEq(record.namedTreasuryOf(body), safe);
        assertEq(record.recordNonce(body), 1);

        // Another key's signature goes to the account's ERC-1271, which it does not answer.
        bytes memory wrong = _signNaming(0xBAD, body, otherSafe, d);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setTreasury(body, otherSafe, d, wrong);
        assertEq(record.namedTreasuryOf(body), safe);
    }

    function test_setTreasury_strangerWithoutSignatureRefused() public {
        address body = _bodyOf(guardianPk);
        uint256 d = _deadline();
        address[3] memory callers = [stranger, agentKey, idOwner];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(TreasuryRecord.BadSignature.selector);
            record.setTreasury(body, safe, d, "");
        }
        _assertUntouched(body);
    }

    function test_setTreasury_wrongKeyRefused() public {
        address body = _bodyOf(guardianPk);
        uint256 d = _deadline();
        uint256[3] memory wrongKeys = [uint256(0xBAD), agentKeyPk, ownerPk];
        for (uint256 i; i < wrongKeys.length; ++i) {
            bytes memory sig = _signNaming(wrongKeys[i], body, safe, d);
            vm.prank(stranger);
            vm.expectRevert(TreasuryRecord.BadSignature.selector);
            record.setTreasury(body, safe, d, sig);
        }

        // A signature that is not empty is checked as a signature, even when the guardian sends it.
        bytes memory wrong = _signNaming(0xBAD, body, safe, d);
        vm.prank(guardian);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setTreasury(body, safe, d, wrong);

        // A malformed signature is refused, never a panic.
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setTreasury(body, safe, d, hex"1234");

        _assertUntouched(body);
    }

    function test_setTreasury_signatureBindsTreasuryAndDeadline() public {
        address body = _bodyOf(guardianPk);
        uint256 d = _deadline();
        bytes memory sig = _signNaming(guardianPk, body, safe, d);

        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setTreasury(body, otherSafe, d, sig);

        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setTreasury(body, safe, d + 1, sig);

        _assertUntouched(body);
        vm.prank(stranger);
        record.setTreasury(body, safe, d, sig);
        assertEq(record.namedTreasuryOf(body), safe);
    }

    function test_setTreasury_replayRefused() public {
        address body = _bodyOf(guardianPk);
        uint256 d = _deadline();
        bytes memory sig = _signNaming(guardianPk, body, safe, d);
        vm.prank(stranger);
        record.setTreasury(body, safe, d, sig);

        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setTreasury(body, safe, d, sig);
        assertEq(record.recordNonce(body), 1);
        (uint64 count,) = _thread(body);
        assertEq(count, 1);

        // The guardian's own call uses up the nonce the same way: a signature over nonce 1, made
        // before that call and never sent, is refused after it.
        bytes memory unsent = _signNaming(guardianPk, body, otherSafe, d);
        vm.prank(guardian);
        record.setTreasury(body, otherSafe, d, "");
        assertEq(record.recordNonce(body), 2);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setTreasury(body, otherSafe, d, unsent);
    }

    function test_setTreasury_signatureForAnotherBodyRefused() public {
        address bodyA = _bodyOf(guardianPk);
        address bodyB = _bodyOf(guardianPk);
        assertTrue(bodyA != bodyB);
        assertEq(_guardianInFactory(bodyA), guardian);
        assertEq(_guardianInFactory(bodyB), guardian);
        uint256 d = _deadline();

        // Both bodies are at nonce 0, so only the legal body in the message tells them apart.
        bytes memory sig = _signNaming(guardianPk, bodyA, safe, d);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setTreasury(bodyB, safe, d, sig);
        _assertUntouched(bodyB);

        vm.prank(stranger);
        record.setTreasury(bodyA, safe, d, sig);
        assertEq(record.namedTreasuryOf(bodyA), safe);
        _assertUntouched(bodyB);
    }

    function test_setTreasury_deadlineEdges() public {
        address body = _bodyOf(guardianPk);
        uint256 t = _now();

        // At the time of the block: passes.
        bytes memory sig = _signNaming(guardianPk, body, safe, t);
        vm.prank(stranger);
        record.setTreasury(body, safe, t, sig);
        assertEq(record.namedTreasuryOf(body), safe);

        // At the far end of the window: passes.
        sig = _signNaming(guardianPk, body, otherSafe, t + 24 hours);
        vm.prank(stranger);
        record.setTreasury(body, otherSafe, t + 24 hours, sig);
        assertEq(record.namedTreasuryOf(body), otherSafe);

        // One second past.
        sig = _signNaming(guardianPk, body, safe, t - 1);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadDeadline.selector);
        record.setTreasury(body, safe, t - 1, sig);

        // One second beyond the window.
        sig = _signNaming(guardianPk, body, safe, t + 24 hours + 1);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadDeadline.selector);
        record.setTreasury(body, safe, t + 24 hours + 1, sig);

        // The deadline binds the guardian's own call too.
        vm.prank(guardian);
        vm.expectRevert(TreasuryRecord.BadDeadline.selector);
        record.setTreasury(body, safe, t - 1, "");
        assertEq(record.recordNonce(body), 2);

        // A signature sent at its deadline's last second passes; one second later it is refused.
        uint256 d = t + 1 hours;
        sig = _signNaming(guardianPk, body, safe, d);
        vm.warp(d + 1);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadDeadline.selector);
        record.setTreasury(body, safe, d, sig);
        vm.warp(d);
        vm.prank(stranger);
        record.setTreasury(body, safe, d, sig);
        assertEq(record.namedTreasuryOf(body), safe);
        assertEq(record.recordNonce(body), 3);
    }

    function test_setTreasury_refusals() public {
        address body = _bodyOf(guardianPk);
        uint256 d = _deadline();
        address[4] memory refused = [guardian, body, address(factory), address(record)];
        for (uint256 i; i < refused.length; ++i) {
            bytes memory sig = _signNaming(guardianPk, body, refused[i], d);
            vm.prank(stranger);
            vm.expectRevert(TreasuryRecord.BadTreasury.selector);
            record.setTreasury(body, refused[i], d, sig);

            vm.prank(guardian);
            vm.expectRevert(TreasuryRecord.BadTreasury.selector);
            record.setTreasury(body, refused[i], d, "");
        }
        _assertUntouched(body);
    }

    /// Each refusal above is of one address exactly: the addresses just below and just above the
    /// factory's, the record's and the legal body's are ordinary treasuries, and the guardian
    /// names each of them.
    function test_setTreasury_addressesBesideTheRefusedOnesAccepted() public {
        address body = _bodyOf(guardianPk);
        uint256 nonce = record.recordNonce(body);
        address[3] memory refused = [address(factory), address(record), body];
        for (uint256 i; i < refused.length; ++i) {
            address[2] memory beside = [address(uint160(refused[i]) - 1), address(uint160(refused[i]) + 1)];
            for (uint256 j; j < beside.length; ++j) {
                _nameBy(guardianPk, body, beside[j]);
                assertEq(record.namedTreasuryOf(body), beside[j]);
            }
        }
        assertEq(record.recordNonce(body), nonce + 6, "six namings");
    }

    function test_setTreasury_unknownAddressRefused() public {
        address nobody = makeAddr("nobody");
        uint256 d = _deadline();
        bytes memory noGuardian = abi.encodeWithSelector(TreasuryRecord.NoGuardian.selector, nobody);

        vm.prank(stranger);
        vm.expectRevert(noGuardian);
        record.setTreasury(nobody, safe, d, "");

        // The address's own call approves nothing.
        vm.prank(nobody);
        vm.expectRevert(noGuardian);
        record.setTreasury(nobody, safe, d, "");

        // An empty guardian approves nothing, even for a caller that would equal it.
        vm.prank(address(0));
        vm.expectRevert(noGuardian);
        record.setTreasury(nobody, safe, d, "");

        // Nor does any signature.
        bytes memory sig = _sign(guardianPk, record.treasuryNamingDigest(nobody, safe, 0, d));
        vm.prank(stranger);
        vm.expectRevert(noGuardian);
        record.setTreasury(nobody, safe, d, sig);

        // The same for the agent's key, and for contracts that are not legal bodies.
        vm.prank(stranger);
        vm.expectRevert(noGuardian);
        record.setAgentKey(nobody, agentKey, d, "");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.NoGuardian.selector, address(record)));
        record.setTreasury(address(record), safe, d, "");

        _assertUntouched(nobody);
    }

    function test_setTreasury_zeroClears() public {
        address body = _bodyOf(guardianPk);
        vm.roll(10);
        _nameBy(guardianPk, body, safe);
        _accept(safe, body);
        assertEq(record.treasuryOf(body), safe);

        vm.roll(20);
        uint256 d = _deadline();
        bytes memory sig = _signNaming(guardianPk, body, address(0), d);
        vm.recordLogs();
        vm.prank(stranger);
        record.setTreasury(body, address(0), d, sig);

        _assertWriteLogs(vm.getRecordedLogs(), TreasuryRecord.TreasuryNamed.selector, body, safe, address(0), 2, 10);
        assertEq(record.namedTreasuryOf(body), address(0));
        assertEq(record.treasuryOf(body), address(0));
        assertEq(record.recordNonce(body), 2);
        (uint64 count, uint64 lastBlock) = _thread(body);
        assertEq(count, 2);
        assertEq(lastBlock, 20);
        assertTrue(record.hasAccepted(safe, body), "the Safe's own acceptance stays");

        // Naming it again brings it back, with no new acceptance.
        _nameBy(guardianPk, body, safe);
        assertEq(record.treasuryOf(body), safe);
    }

    // ------------------------------------------------------------------
    // treasuryOf: both sides
    // ------------------------------------------------------------------

    function test_treasuryOf_needsBothSides() public {
        address bodyA = _bodyOf(guardianPk);
        address bodyB = _bodyOf(guardianPk);

        // Named first, then accepted.
        _nameBy(guardianPk, bodyA, safe);
        assertEq(record.namedTreasuryOf(bodyA), safe);
        assertEq(record.treasuryOf(bodyA), address(0), "named only");
        _accept(safe, bodyA);
        assertEq(record.treasuryOf(bodyA), safe, "named, then accepted");

        // Accepted first, then named.
        _accept(otherSafe, bodyB);
        assertTrue(record.hasAccepted(otherSafe, bodyB));
        assertEq(record.treasuryOf(bodyB), address(0), "accepted only");
        _nameBy(guardianPk, bodyB, otherSafe);
        assertEq(record.treasuryOf(bodyB), otherSafe, "accepted, then named");
    }

    function test_treasuryOf_mistypedAddressNeverCounts() public {
        address body = _bodyOf(guardianPk);
        // One character off the Safe's address: nobody holds it, so nobody can accept from it.
        address typo = address(uint160(safe) ^ 1);
        _accept(safe, body);
        _nameBy(guardianPk, body, typo);

        assertEq(record.namedTreasuryOf(body), typo);
        assertFalse(record.hasAccepted(typo, body));
        assertEq(record.treasuryOf(body), address(0));

        // Naming the right address fixes it: the Safe's acceptance already stands.
        _nameBy(guardianPk, body, safe);
        assertEq(record.treasuryOf(body), safe);
    }

    function test_treasuryOf_strangersBodyNamingAnotherCompanysSafe() public {
        address bodyA = _bodyOf(guardianPk);
        address bodyM = _bodyOf(malloryPk);
        _nameBy(guardianPk, bodyA, safe);
        _accept(safe, bodyA);

        // A stranger's body names Acme's Safe, which accepted only Acme's body.
        _nameBy(malloryPk, bodyM, safe);
        assertEq(record.namedTreasuryOf(bodyM), safe);
        assertFalse(record.hasAccepted(safe, bodyM));
        assertEq(record.treasuryOf(bodyM), address(0));
        assertEq(record.treasuryOf(bodyA), safe);
    }

    function test_withdrawAcceptance_zeroesTreasuryOf() public {
        address body = _bodyOf(guardianPk);
        _nameBy(guardianPk, body, safe);
        _accept(safe, body);
        assertEq(record.treasuryOf(body), safe);
        uint256 nonce = record.recordNonce(body);

        vm.recordLogs();
        vm.prank(safe);
        record.withdrawAcceptance(body);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        _assertTwoAddresses(logs[0], TreasuryRecord.AcceptanceWithdrawn.selector, safe, body);
        assertFalse(record.hasAccepted(safe, body));
        assertEq(record.treasuryOf(body), address(0));
        assertEq(record.namedTreasuryOf(body), safe, "the guardian's naming stays");

        // Accepting again brings it back, with no new approval of the guardian.
        vm.recordLogs();
        vm.prank(safe);
        record.acceptLegalBody(body);
        logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        _assertTwoAddresses(logs[0], TreasuryRecord.LegalBodyAccepted.selector, safe, body);
        assertEq(record.treasuryOf(body), safe);
        assertEq(record.recordNonce(body), nonce);
    }

    function test_twoBodiesOneTreasury() public {
        address bodyA = _bodyOf(guardianPk);
        address bodyB = _bodyOf(guardianPk);
        _nameBy(guardianPk, bodyA, safe);
        _nameBy(guardianPk, bodyB, safe);
        _accept(safe, bodyA);
        assertEq(record.treasuryOf(bodyA), safe);
        assertEq(record.treasuryOf(bodyB), address(0), "each acceptance is for one legal body");
        _accept(safe, bodyB);
        assertEq(record.treasuryOf(bodyB), safe);

        vm.prank(safe);
        record.withdrawAcceptance(bodyA);
        assertEq(record.treasuryOf(bodyA), address(0));
        assertEq(record.treasuryOf(bodyB), safe);
    }

    function test_twoBodiesTwoTreasuries() public {
        address bodyA = _bodyOf(guardianPk);
        address bodyB = _bodyOf(guardianPk);
        _nameBy(guardianPk, bodyA, safe);
        _nameBy(guardianPk, bodyB, otherSafe);
        _accept(safe, bodyA);
        _accept(otherSafe, bodyB);
        assertEq(record.treasuryOf(bodyA), safe);
        assertEq(record.treasuryOf(bodyB), otherSafe);

        // Each body reads only the treasury its guardian named.
        _accept(safe, bodyB);
        _accept(otherSafe, bodyA);
        assertEq(record.treasuryOf(bodyA), safe);
        assertEq(record.treasuryOf(bodyB), otherSafe);

        vm.prank(otherSafe);
        record.withdrawAcceptance(bodyB);
        assertEq(record.treasuryOf(bodyB), address(0));
        assertEq(record.treasuryOf(bodyA), safe);
    }

    function test_acceptance_doesNotTouchTheThread() public {
        address body = _bodyOf(guardianPk);
        vm.roll(10);
        _nameBy(guardianPk, body, safe);

        vm.recordLogs();
        for (uint256 i; i < 50; ++i) {
            // Safe: 0x5000 + i stays below 0x5032, far inside 160 bits.
            // forge-lint: disable-next-line(unsafe-typecast)
            address someone = address(uint160(0x5000 + i));
            vm.roll(11 + i);
            vm.prank(someone);
            record.acceptLegalBody(body);
            vm.prank(someone);
            record.withdrawAcceptance(body);
        }
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 100);
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(logs[i].topics[0] != TreasuryRecord.Recorded.selector, "no acceptance is recorded");
        }

        (uint64 count, uint64 lastBlock) = _thread(body);
        assertEq(count, 1);
        assertEq(lastBlock, 10);
        assertEq(record.recordNonce(body), 1);
        assertEq(record.namedTreasuryOf(body), safe);
        assertEq(record.treasuryOf(body), address(0));
    }

    // ------------------------------------------------------------------
    // setAgentKey
    // ------------------------------------------------------------------

    function test_setAgentKey_bySignature_sentByStranger() public {
        address body = _bodyOf(guardianPk);
        vm.roll(100);
        uint256 d = _deadline();
        bytes memory sig = _signAgentKey(guardianPk, body, agentKey, d);

        vm.recordLogs();
        vm.prank(stranger);
        record.setAgentKey(body, agentKey, d, sig);

        _assertWriteLogs(vm.getRecordedLogs(), TreasuryRecord.AgentKeySet.selector, body, address(0), agentKey, 1, 0);
        assertEq(record.agentKeyOf(body), agentKey);
        assertEq(record.recordNonce(body), 1);
        (uint64 count, uint64 lastBlock) = _thread(body);
        assertEq(count, 1);
        assertEq(lastBlock, 100);
    }

    function test_setAgentKey_byDirectCallOfGuardian() public {
        address body = _bodyOf(guardianPk);
        uint256 d = _deadline();

        vm.recordLogs();
        vm.prank(guardian);
        record.setAgentKey(body, agentKey, d, "");

        _assertWriteLogs(vm.getRecordedLogs(), TreasuryRecord.AgentKeySet.selector, body, address(0), agentKey, 1, 0);
        assertEq(record.agentKeyOf(body), agentKey);
        assertEq(record.recordNonce(body), 1);
    }

    function test_setAgentKey_byDirectCallOfContractGuardian() public {
        (address body, MockForwarder wallet) = _bodyOfContractGuardian();
        uint256 d = _deadline();

        bytes memory sig = _sign(guardianPk, record.agentKeyDigest(body, agentKey, 0, d));
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setAgentKey(body, agentKey, d, sig);

        vm.recordLogs();
        wallet.forward(address(record), abi.encodeCall(TreasuryRecord.setAgentKey, (body, agentKey, d, "")));
        _assertWriteLogs(vm.getRecordedLogs(), TreasuryRecord.AgentKeySet.selector, body, address(0), agentKey, 1, 0);
        assertEq(record.agentKeyOf(body), agentKey);
        assertEq(record.recordNonce(body), 1);
    }

    function test_setAgentKey_by7702Guardian() public {
        address body = _bodyOf(guardianPk);
        // After the body's creation the guardian's account is delegated (EIP-7702).
        _delegate7702(guardian);
        uint256 d = _deadline();

        // Its own key's signature still approves, sent by anyone.
        bytes memory sig = _signAgentKey(guardianPk, body, agentKey, d);
        vm.prank(stranger);
        record.setAgentKey(body, agentKey, d, sig);
        assertEq(record.agentKeyOf(body), agentKey);
        assertEq(record.recordNonce(body), 1);

        // Another key's signature goes to the account's ERC-1271, which it does not answer.
        bytes memory wrong = _signAgentKey(0xBAD, body, otherKey, d);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setAgentKey(body, otherKey, d, wrong);
        assertEq(record.agentKeyOf(body), agentKey);
    }

    function test_setAgentKey_strangerAndWrongKeyRefused() public {
        address body = _bodyOf(guardianPk);
        uint256 d = _deadline();

        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setAgentKey(body, agentKey, d, "");

        // The agent's own key cannot name itself.
        bytes memory sig = _signAgentKey(agentKeyPk, body, agentKey, d);
        vm.prank(agentKey);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setAgentKey(body, agentKey, d, sig);
        vm.prank(agentKey);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setAgentKey(body, agentKey, d, "");

        _assertUntouched(body);
    }

    function test_setAgentKey_refusals() public {
        address body = _bodyOf(guardianPk);
        uint256 d = _deadline();
        address[3] memory refused = [guardian, body, address(record)];
        for (uint256 i; i < refused.length; ++i) {
            bytes memory sig = _signAgentKey(guardianPk, body, refused[i], d);
            vm.prank(stranger);
            vm.expectRevert(TreasuryRecord.BadAgentKey.selector);
            record.setAgentKey(body, refused[i], d, sig);

            vm.prank(guardian);
            vm.expectRevert(TreasuryRecord.BadAgentKey.selector);
            record.setAgentKey(body, refused[i], d, "");
        }
        _assertUntouched(body);
    }

    function test_setAgentKey_deadlineEdges() public {
        address body = _bodyOf(guardianPk);
        uint256 t = _now();

        // At the time of the block: passes.
        bytes memory sig = _signAgentKey(guardianPk, body, agentKey, t);
        vm.prank(stranger);
        record.setAgentKey(body, agentKey, t, sig);
        assertEq(record.agentKeyOf(body), agentKey);

        // At the far end of the window: passes.
        sig = _signAgentKey(guardianPk, body, otherKey, t + 24 hours);
        vm.prank(stranger);
        record.setAgentKey(body, otherKey, t + 24 hours, sig);
        assertEq(record.agentKeyOf(body), otherKey);

        // One second past.
        sig = _signAgentKey(guardianPk, body, agentKey, t - 1);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadDeadline.selector);
        record.setAgentKey(body, agentKey, t - 1, sig);

        // One second beyond the window.
        sig = _signAgentKey(guardianPk, body, agentKey, t + 24 hours + 1);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadDeadline.selector);
        record.setAgentKey(body, agentKey, t + 24 hours + 1, sig);

        // The deadline binds the guardian's own call too.
        vm.prank(guardian);
        vm.expectRevert(TreasuryRecord.BadDeadline.selector);
        record.setAgentKey(body, agentKey, t - 1, "");

        assertEq(record.agentKeyOf(body), otherKey);
        assertEq(record.recordNonce(body), 2);
    }

    function test_setAgentKey_zeroClears() public {
        address body = _bodyOf(guardianPk);
        vm.roll(10);
        _setKeyBy(guardianPk, body, agentKey);
        assertEq(record.agentKeyOf(body), agentKey);

        vm.roll(20);
        uint256 d = _deadline();
        bytes memory sig = _signAgentKey(guardianPk, body, address(0), d);
        vm.recordLogs();
        vm.prank(stranger);
        record.setAgentKey(body, address(0), d, sig);

        _assertWriteLogs(vm.getRecordedLogs(), TreasuryRecord.AgentKeySet.selector, body, agentKey, address(0), 2, 10);
        assertEq(record.agentKeyOf(body), address(0));
        assertEq(record.recordNonce(body), 2);
        (uint64 count, uint64 lastBlock) = _thread(body);
        assertEq(count, 2);
        assertEq(lastBlock, 20);
    }

    function test_setAgentKey_replace() public {
        address body = _bodyOf(guardianPk);
        vm.roll(10);
        _setKeyBy(guardianPk, body, agentKey);

        vm.roll(15);
        uint256 d = _deadline();
        vm.recordLogs();
        vm.prank(guardian);
        record.setAgentKey(body, otherKey, d, "");

        _assertWriteLogs(vm.getRecordedLogs(), TreasuryRecord.AgentKeySet.selector, body, agentKey, otherKey, 2, 10);
        assertEq(record.agentKeyOf(body), otherKey);
        assertEq(record.recordNonce(body), 2);
    }

    function test_setAgentKey_replayRefused() public {
        address body = _bodyOf(guardianPk);
        uint256 d = _deadline();
        bytes memory sig = _signAgentKey(guardianPk, body, agentKey, d);
        vm.prank(stranger);
        record.setAgentKey(body, agentKey, d, sig);

        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setAgentKey(body, agentKey, d, sig);
        assertEq(record.recordNonce(body), 1);
        (uint64 count,) = _thread(body);
        assertEq(count, 1);

        // Replayed after the key was replaced, it would bring the old key back: refused.
        _setKeyBy(guardianPk, body, otherKey);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setAgentKey(body, agentKey, d, sig);
        assertEq(record.agentKeyOf(body), otherKey);
    }

    function test_setAgentKey_signatureForAnotherBodyRefused() public {
        address bodyA = _bodyOf(guardianPk);
        address bodyB = _bodyOf(guardianPk);
        uint256 d = _deadline();
        bytes memory sig = _signAgentKey(guardianPk, bodyA, agentKey, d);

        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setAgentKey(bodyB, agentKey, d, sig);
        _assertUntouched(bodyB);

        vm.prank(stranger);
        record.setAgentKey(bodyA, agentKey, d, sig);
        assertEq(record.agentKeyOf(bodyA), agentKey);
    }

    function test_setAgentKey_contractKeyAccepted() public {
        address body = _bodyOf(guardianPk);
        MockERC1271Wallet agentWallet = new MockERC1271Wallet(agentKey);
        uint256 d = _deadline();
        bytes memory sig = _signAgentKey(guardianPk, body, address(agentWallet), d);

        vm.recordLogs();
        vm.prank(stranger);
        record.setAgentKey(body, address(agentWallet), d, sig);
        _assertWriteLogs(
            vm.getRecordedLogs(), TreasuryRecord.AgentKeySet.selector, body, address(0), address(agentWallet), 1, 0
        );
        assertEq(record.agentKeyOf(body), address(agentWallet));
    }

    // ------------------------------------------------------------------
    // One nonce, two messages, and the thread
    // ------------------------------------------------------------------

    function test_namingAndKeyApprovalsNeverStandForEachOther() public {
        address body = _bodyOf(guardianPk);
        uint256 d = _deadline();
        bytes memory naming = _signNaming(guardianPk, body, safe, d);
        bytes memory keying = _signAgentKey(guardianPk, body, safe, d);

        // A naming of an address is not an approval of it as the agent's key, nor the other way.
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setAgentKey(body, safe, d, naming);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setTreasury(body, safe, d, keying);
        _assertUntouched(body);

        // Both use up the legal body's one nonce: once one is sent, the other, made over the same
        // nonce, is void.
        vm.prank(stranger);
        record.setTreasury(body, safe, d, naming);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setAgentKey(body, safe, d, keying);
        assertEq(record.recordNonce(body), 1);
        assertEq(record.agentKeyOf(body), address(0));
    }

    function test_thread_linksEachWriteToTheBlockOfThePrevious() public {
        address body = _bodyOf(guardianPk);
        uint256 d = _deadline();

        vm.roll(10);
        vm.recordLogs();
        vm.prank(guardian);
        record.setTreasury(body, safe, d, "");
        _assertWriteLogs(vm.getRecordedLogs(), TreasuryRecord.TreasuryNamed.selector, body, address(0), safe, 1, 0);

        vm.roll(25);
        vm.recordLogs();
        vm.prank(guardian);
        record.setAgentKey(body, agentKey, d, "");
        _assertWriteLogs(vm.getRecordedLogs(), TreasuryRecord.AgentKeySet.selector, body, address(0), agentKey, 2, 10);

        // Two writes in one block: the second points to the block of the first, which is its own.
        vm.roll(40);
        vm.prank(guardian);
        record.setTreasury(body, otherSafe, d, "");
        vm.recordLogs();
        vm.prank(guardian);
        record.setTreasury(body, address(0), d, "");
        _assertWriteLogs(
            vm.getRecordedLogs(), TreasuryRecord.TreasuryNamed.selector, body, otherSafe, address(0), 4, 40
        );

        (uint64 count, uint64 lastBlock) = _thread(body);
        assertEq(count, 4);
        assertEq(lastBlock, 40);
        assertEq(record.recordNonce(body), 4);
    }

    // ------------------------------------------------------------------
    // The guardian is the factory's, at the moment of the write
    // ------------------------------------------------------------------

    function test_guardianChange_oldRefusedNewAccepted() public {
        address body = _bodyOf(guardianPk);
        uint256 executableAt = _scheduleGuardianChange(body, guardianPk, newGuardianPk);

        // An approval the old guardian signs during the wait, never sent, whose deadline is still
        // ahead when the change completes.
        vm.warp(executableAt - 1 hours);
        uint256 unsentDeadline = executableAt + 1 hours;
        bytes memory unsent = _signNaming(guardianPk, body, safe, unsentDeadline);

        _completeGuardianChange(body);
        assertEq(_guardianInFactory(body), newGuardian);
        assertEq(record.recordNonce(body), 0, "the change does not move the record's nonce");

        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setTreasury(body, safe, unsentDeadline, unsent);

        // The old guardian's fresh signature and its own call are refused.
        uint256 d = _deadline();
        bytes memory fresh = _signNaming(guardianPk, body, safe, d);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setTreasury(body, safe, d, fresh);
        vm.prank(guardian);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setTreasury(body, safe, d, "");
        bytes memory freshKey = _signAgentKey(guardianPk, body, agentKey, d);
        vm.prank(stranger);
        vm.expectRevert(TreasuryRecord.BadSignature.selector);
        record.setAgentKey(body, agentKey, d, freshKey);
        _assertUntouched(body);

        // The new guardian's signature passes, and so does its own call.
        bytes memory byNew = _signNaming(newGuardianPk, body, safe, d);
        vm.prank(stranger);
        record.setTreasury(body, safe, d, byNew);
        assertEq(record.namedTreasuryOf(body), safe);
        vm.prank(newGuardian);
        record.setAgentKey(body, agentKey, d, "");
        assertEq(record.agentKeyOf(body), agentKey);
        assertEq(record.recordNonce(body), 2);

        // The old guardian is a stranger now, and may be named like one.
        _nameBy(newGuardianPk, body, guardian);
        assertEq(record.namedTreasuryOf(body), guardian);
    }

    function test_disavowedBody_stillWrites() public {
        address body = _bodyOf(guardianPk);
        vm.prank(novi);
        factory.disavowLegalBody(body, "created with a stolen key");
        assertFalse(factory.isLegalBody(body));
        assertEq(_guardianInFactory(body), guardian);

        // No write asks the factory whether it created the body.
        vm.expectCall(address(factory), abi.encodeCall(ILegalBodyFactoryReads.isLegalBody, (body)), 0);

        _nameBy(guardianPk, body, safe);
        _setKeyBy(guardianPk, body, agentKey);
        vm.prank(guardian);
        record.setTreasury(body, otherSafe, _deadline(), "");
        vm.prank(guardian);
        record.setAgentKey(body, otherKey, _deadline(), "");

        assertEq(record.namedTreasuryOf(body), otherSafe);
        assertEq(record.agentKeyOf(body), otherKey);
        assertEq(record.recordNonce(body), 4);
        (uint64 count,) = _thread(body);
        assertEq(count, 4);
    }
}
