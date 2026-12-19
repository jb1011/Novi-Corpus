// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {LegalBody} from "../src/LegalBody.sol";
import {LegalBodyFactory} from "../src/LegalBodyFactory.sol";
import {TreasuryRecord} from "../src/TreasuryRecord.sol";
import {ILegalBody} from "../src/interfaces/ILegalBody.sol";
import {ILegalBodyFactoryReads} from "../src/interfaces/ILegalBodyFactoryReads.sol";
import {MockERC1271Wallet} from "./mocks/MockERC1271Wallet.sol";
import {MockForwarder} from "./mocks/MockForwarder.sol";
import {MockMisbehaving} from "./mocks/MockMisbehaving.sol";
import {TreasuryTestBase} from "./helpers/TreasuryTestBase.sol";

/// @dev The public check of an agent's act. Anyone asks whether a signature is the agent's over
///      an act, under a grant in force, for a legal body the factory links to that agent. What
///      the agent's key signs is a typed message the record builds from the grant it finds, so a
///      signature speaks for one legal body, one of its grants and one text of that grant alone.
///      Anything but a yes means "not proven". Too little gas gives no answer, never a no of the
///      record's own: its two reads revert `InsufficientGas` when they may have been starved, and
///      an agent key that is a contract and fails to answer makes it revert `AgentKeyDidNotAnswer`.
contract TreasuryRecordActTest is TreasuryTestBase {
    /// @dev The reasons the record gives, as the surface names them.
    bytes32 internal constant NO_GRANT = "no grant";
    bytes32 internal constant REMOVED = "removed";
    bytes32 internal constant NOT_STARTED = "not started";
    bytes32 internal constant ENDED = "ended";
    bytes32 internal constant NOT_LINKED = "not linked";
    bytes32 internal constant NO_AGENT_KEY = "no agent key";
    bytes32 internal constant AGENT_IS_GUARDIAN = "agent is guardian";
    bytes32 internal constant BAD_SIGNATURE = "bad signature";

    /// @dev The act these tests present: the asker's own fingerprint of an order.
    bytes32 internal constant ACT = keccak256("order 42: ten hours of translation for 300 USDC");
    /// @dev Another act of the same agent.
    bytes32 internal constant OTHER_ACT = keccak256("order 43: twenty hours of translation for 600 USDC");

    /// @dev The public reason of the take-back in this suite.
    string internal constant TAKE_BACK_REASON = "created with a stolen key";

    /// @dev The gas a call is given when the contract it reads burns all the gas it gets.
    uint256 internal constant BURN_GAS = 1_000_000;

    /// @dev The gas amounts the EOA key's sweep in steps of 1 runs, slots cold.
    uint256 internal constant STEP_ONE_FROM = 3_000;
    uint256 internal constant STEP_ONE_TO = 25_000;
    /// @dev The room the steps of 1 keep above the first read's window as this suite measures it.
    ///      `vm.cool` cools storage slots and leaves accounts warm in this forge, so the legal
    ///      body's proxy and the code behind it are warm accounts here. On a chain both can be
    ///      cold: 2,500 gas more for the proxy, paid by the record, and 2,500 more for its code,
    ///      paid from the 63/64 the proxy is passed, so about 2,540 of the record's gas. The window
    ///      can move up by about 5,040 gas; this keeps 6,000.
    uint256 internal constant COLD_ACCOUNTS_ROOM = 6_000;

    /// @dev The wallet the fixture's identity moves to.
    uint256 internal newOwnerPk = 0x5E77;
    /// @dev The agent's key after a replacement.
    uint256 internal newKeyPk = 0xA6E8;
    /// @dev The owner of a second identity, and the guardian of its legal body.
    uint256 internal otherOwnerPk = 0x0A11CE;
    uint256 internal otherGuardianPk = 0xB0B2;

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    /// @dev `t` as the record's signed time type.
    function _at(uint256 t) internal pure returns (uint64) {
        // Safe: every time these tests build is below 2^64.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(t);
    }

    /// @dev `checkAct` answers yes, naming `body` and the fixture's agent.
    function _assertYes(bytes12 id, bytes32 act, bytes memory signature, address body) internal view {
        _assertYesFor(id, act, signature, body, agentId);
    }

    /// @dev `checkAct` answers yes, naming `body` and the agent `number`.
    function _assertYesFor(bytes12 id, bytes32 act, bytes memory signature, address body, uint256 number)
        internal
        view
    {
        (bool ok, bytes32 reason, address named, uint256 agent) = record.checkAct(id, act, signature);
        assertTrue(ok, "checkAct: yes");
        assertEq(reason, bytes32(0), "checkAct: no reason with a yes");
        assertEq(named, body, "checkAct: the legal body");
        assertEq(agent, number, "checkAct: the agent's number");
    }

    /// @dev `checkAct` answers no with `expected`, naming `body` and the agent `number`.
    function _assertNo(
        bytes12 id,
        bytes32 act,
        bytes memory signature,
        bytes32 expected,
        address body,
        uint256 number
    ) internal view {
        (bool ok, bytes32 reason, address named, uint256 agent) = record.checkAct(id, act, signature);
        assertFalse(ok, "checkAct: no");
        assertEq(reason, expected, "checkAct: reason");
        assertEq(named, body, "checkAct: the legal body named with the no");
        assertEq(agent, number, "checkAct: the agent's number named with the no");
    }

    /// @dev The call of `checkAct` for `act` under the grant `id` with `signature`.
    function _checkActCall(bytes12 id, bytes32 act, bytes memory signature) internal pure returns (bytes memory) {
        return abi.encodeCall(TreasuryRecord.checkAct, (id, act, signature));
    }

    /// @dev `vm.cool` makes the storage slots of every contract `checkAct` reads on `body` cold
    ///      again: the record, the factory, the body, its code, the identity registry, and
    ///      `wallet` when it is not zero. It leaves those accounts warm.
    function _coolSlots(address body, address wallet) internal {
        vm.cool(address(record));
        vm.cool(address(factory));
        vm.cool(body);
        vm.cool(address(impl));
        vm.cool(address(registry));
        if (wallet != address(0)) vm.cool(wallet);
    }

    /// @dev What a sweep of `checkAct` saw, by outcome.
    struct Sweep {
        uint256 tried;
        uint256 outOfGas;
        uint256 insufficientGas;
        uint256 didNotAnswer;
        uint256 yes;
        uint256 notLinked;
        uint256 firstYes;
    }

    /// @dev Asks `checkAct` with `callData`, a call that answers yes for `body` and the fixture's
    ///      agent with full gas, at every gas amount from `from` to `to` in steps of `step`. When
    ///      `cool` is set, the slots it reads are cold again before each call (see `_coolSlots`;
    ///      `key` is the agent key's contract, zero for an EOA key). Every result must be a
    ///      revert with no data, `InsufficientGas` or `AgentKeyDidNotAnswer`, or the full-gas
    ///      yes. Anything else, a `BAD_SIGNATURE` or a no with agent 0 among them, fails the test
    ///      at its gas amount. Logs the counts under `label`.
    ///      An answer of exactly `(false, NOT_LINKED, body, agentId)` could come from the
    ///      factory's `linkedLegalBody`, which catches a starved read of its own and answers
    ///      zero, or from a false no of the record's own second read: the two look the same here.
    ///      With this fixture neither comes, so each one is logged with its gas amount and the
    ///      sweep then fails. A registry whose read costs more can make the factory's catch fire.
    function _sweep(
        string memory label,
        address body,
        bytes memory callData,
        address key,
        bool cool,
        uint256 from,
        uint256 to,
        uint256 step
    ) internal returns (Sweep memory s) {
        (bool success, bytes memory yes) = address(record).staticcall(callData);
        assertTrue(success, "with full gas: an answer");
        assertEq(yes, abi.encode(true, bytes32(0), body, agentId), "with full gas: yes");
        bytes32 yesAnswer = keccak256(yes);
        bytes32 notLinked = keccak256(abi.encode(false, NOT_LINKED, body, agentId));
        bytes32 insufficientGas = keccak256(abi.encodeWithSelector(TreasuryRecord.InsufficientGas.selector));
        bytes32 didNotAnswer = keccak256(abi.encodeWithSelector(TreasuryRecord.AgentKeyDidNotAnswer.selector));

        for (uint256 gas = from; gas <= to; gas += step) {
            ++s.tried;
            if (cool) _coolSlots(body, key);
            (bool answered, bytes memory answer) = address(record).staticcall{gas: gas}(callData);
            bytes32 got = keccak256(answer);
            if (!answered) {
                if (answer.length == 0) {
                    ++s.outOfGas;
                } else if (got == insufficientGas) {
                    ++s.insufficientGas;
                } else if (got == didNotAnswer) {
                    ++s.didNotAnswer;
                } else {
                    _failAt("a revert other than out of gas, InsufficientGas or AgentKeyDidNotAnswer", gas, answer);
                }
            } else if (got == yesAnswer) {
                ++s.yes;
                if (s.firstYes == 0) s.firstYes = gas;
            } else if (got == notLinked) {
                emit log_named_uint("not linked, at gas", gas);
                ++s.notLinked;
            } else {
                _failAt("an answer other than the full-gas yes or not linked", gas, answer);
            }
        }
        emit log_string(label);
        emit log_named_uint("  gas amounts tried", s.tried);
        emit log_named_uint("  reverted out of gas", s.outOfGas);
        emit log_named_uint("  reverted InsufficientGas", s.insufficientGas);
        emit log_named_uint("  reverted AgentKeyDidNotAnswer", s.didNotAnswer);
        emit log_named_uint("  answered the same yes", s.yes);
        emit log_named_uint("  answered not linked", s.notLinked);
        emit log_named_uint("  lowest gas of a yes", s.firstYes);
        assertEq(s.notLinked, 0, string.concat(label, ": no gas amount answers not linked with this fixture"));
    }

    /// @dev Fails the test with `what` at the gas amount `gas`, logging the `answer` it got.
    function _failAt(string memory what, uint256 gas, bytes memory answer) internal {
        emit log_named_bytes("answer", answer);
        fail(string.concat(what, ", at gas ", vm.toString(gas)));
    }

    /// @dev A linked body with a grant in force, whose guardian named `key` as its agent's key.
    function _bodyWithKey(address key) internal returns (address body, bytes12 id) {
        (body, id) = _linkedBodyWithGrantAndKey();
        _setKeyBy(guardianPk, body, key);
    }

    /// @dev The guardian of `body` names as its agent's key a `MockMisbehaving` that answers
    ///      `word` in `mode` to every call. `checkAct` passes when `yes` is set and answers
    ///      `BAD_SIGNATURE` otherwise, and OpenZeppelin's own ERC-1271 check gives the same
    ///      verdict on that key.
    function _assertKeyAnswer(
        address body,
        bytes12 id,
        bytes memory signature,
        MockMisbehaving.Mode mode,
        uint256 word,
        bool yes
    ) internal {
        address key = address(new MockMisbehaving(mode, word));
        _setKeyBy(guardianPk, body, key);
        assertEq(
            SignatureChecker.isValidERC1271SignatureNow(key, record.actDigest(id, ACT), signature),
            yes,
            "OpenZeppelin's verdict"
        );
        if (yes) _assertYes(id, ACT, signature, body);
        else _assertNo(id, ACT, signature, BAD_SIGNATURE, body, agentId);
    }

    /// @dev The gas of a passing `checkAct` sent as `callData` on `body`, its storage slots cold
    ///      and its accounts warm (see `_coolSlots`).
    function _gasOfPassingAct(address body, bytes memory callData, address wallet) internal returns (uint256 used) {
        _coolSlots(body, wallet);
        uint256 start = gasleft();
        (bool success, bytes memory answer) = address(record).staticcall(callData);
        used = start - gasleft();
        assertTrue(success, "checkAct answers");
        (bool ok,,,) = abi.decode(answer, (bool, bytes32, address, uint256));
        assertTrue(ok, "checkAct: yes");
    }

    /// @dev The text of grant `id` that has started now, as `grantOf` shows it.
    function _textOf(bytes12 id) internal view returns (bytes32 text) {
        (,,, text,,,,,,) = record.grantOf(id);
    }

    /// @dev The guardian records `NARROWER_TEXT` as grant `number` of `body`, in force from now
    ///      for `GRANT_TERM`. Returns its fingerprint.
    function _narrow(address body, uint256 number) internal returns (bytes32 text) {
        text = _publish(NARROWER_TEXT);
        _setGrantBy(guardianPk, body, number, text, 0, _at(_now() + GRANT_TERM));
    }

    /// @dev The guardian records `text` as grant 0 of `body`, in force from now for `GRANT_TERM`.
    function _recordText(address body, bytes32 text) internal {
        _setGrantBy(guardianPk, body, 0, text, 0, _at(_now() + GRANT_TERM));
    }

    /// @dev The guardian pauses grant 0 of `body` with `text`: a text whose end is one second
    ///      before its start, from now.
    function _pause(address body, bytes32 text) internal {
        _setGrantBy(guardianPk, body, 0, text, 0, 0);
    }

    // ------------------------------------------------------------------
    // The message the agent's key signs
    // ------------------------------------------------------------------

    /// The digest is the typed message `Act(legalBody, grant, text, act)` under the record's
    /// signing name, with the legal body and the number of the grant the record finds under the
    /// id, and the fingerprint of its text in force. Another text of the same grant gives another
    /// digest.
    function test_actDigest_matchesIndependentEncoding() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes12 second = _grantOn(guardianPk, body);
        address otherBody = _bodyOf(guardianPk);
        bytes12 otherBodyGrant = _grantOn(guardianPk, otherBody);

        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Novi Corpus Treasury Record"),
                keccak256("1"),
                block.chainid,
                address(record)
            )
        );
        bytes32 typeHash = keccak256("Act(address legalBody,uint256 grant,bytes32 text,bytes32 act)");
        assertEq(
            typeHash, 0xc6e71fd5c2864d0ea5398b2334c1b2f192d7eede9e9642379cff2c86c3c53ebd, "the type hash, as a literal"
        );
        bytes32 text = keccak256(bytes(GRANT_TEXT));
        assertEq(_textOf(id), text, "grantOf shows the text in force");

        bytes32 message = keccak256(abi.encode(typeHash, body, uint256(0), text, ACT));
        bytes32 before = keccak256(abi.encodePacked("\x19\x01", domain, message));
        assertEq(record.actDigest(id, ACT), before, "grant 0");
        message = keccak256(abi.encode(typeHash, body, uint256(1), text, ACT));
        assertEq(record.actDigest(second, ACT), keccak256(abi.encodePacked("\x19\x01", domain, message)), "grant 1");
        message = keccak256(abi.encode(typeHash, body, uint256(0), text, OTHER_ACT));
        assertEq(record.actDigest(id, OTHER_ACT), keccak256(abi.encodePacked("\x19\x01", domain, message)), "an act");
        message = keccak256(abi.encode(typeHash, otherBody, uint256(0), text, ACT));
        assertEq(
            record.actDigest(otherBodyGrant, ACT),
            keccak256(abi.encodePacked("\x19\x01", domain, message)),
            "grant 0 of another legal body"
        );

        // Grant 0 takes narrower words: its digest is built from them, and is another digest.
        _narrow(body, 0);
        bytes32 narrower = keccak256(bytes(NARROWER_TEXT));
        assertEq(_textOf(id), narrower, "grantOf shows the narrower text");
        message = keccak256(abi.encode(typeHash, body, uint256(0), narrower, ACT));
        assertEq(
            record.actDigest(id, ACT), keccak256(abi.encodePacked("\x19\x01", domain, message)), "grant 0, narrower"
        );
        assertTrue(record.actDigest(id, ACT) != before, "other words, another digest");
    }

    /// An id no legal body holds has no message. A removed grant keeps its message: whether a
    /// grant is in force is the question of `checkAct`.
    function test_actDigest_unknownGrant() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes12 unrecorded = record.grantId(body, 1);

        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.UnknownGrant.selector, unrecorded));
        record.actDigest(unrecorded, ACT);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.UnknownGrant.selector, bytes12(0)));
        record.actDigest(bytes12(0), ACT);

        bytes32 digest = record.actDigest(id, ACT);
        _removeGrantBy(guardianPk, body, 0);
        assertEq(record.actDigest(id, ACT), digest, "a removed grant keeps its message");
    }

    // ------------------------------------------------------------------
    // Yes
    // ------------------------------------------------------------------

    function test_checkAct_passes() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        (bool inForce,) = record.grantInForce(id);
        assertTrue(inForce, "the grant is in force");
        assertEq(factory.linkedLegalBody(agentId), body, "the factory links the body to its agent");
        assertEq(record.agentKeyOf(body), agentKey, "the agent's key");
        bytes memory signature = _signAct(agentKeyPk, id, ACT);

        // Anyone may ask.
        vm.prank(stranger);
        (bool ok, bytes32 reason, address named, uint256 number) = record.checkAct(id, ACT, signature);
        assertTrue(ok, "checkAct: yes");
        assertEq(reason, bytes32(0), "checkAct: no reason with a yes");
        assertEq(named, body, "checkAct returns the legal body");
        assertEq(number, agentId, "checkAct returns its agent's number");
        assertEq(LegalBody(body).agentId(), number, "the number the legal body names");
    }

    /// The agent's key is a contract account that signs by ERC-1271: a signature its signer made
    /// passes, and the account itself is asked, so one it refuses is refused.
    function test_checkAct_keyIsAContractAccount() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        address walletSigner = vm.addr(walletSignerPk);
        MockERC1271Wallet wallet = new MockERC1271Wallet(walletSigner);
        _setKeyBy(guardianPk, body, address(wallet));
        bytes memory signature = _signAct(walletSignerPk, id, ACT);

        _assertYes(id, ACT, signature, body);
        _assertNo(id, ACT, _signAct(agentKeyPk, id, ACT), BAD_SIGNATURE, body, agentId);
        _assertNo(id, ACT, _signAct(0xBAD, id, ACT), BAD_SIGNATURE, body, agentId);

        vm.prank(walletSigner);
        wallet.setRefuseAll(true);
        _assertNo(id, ACT, signature, BAD_SIGNATURE, body, agentId);
    }

    // ------------------------------------------------------------------
    // One test per reason
    // ------------------------------------------------------------------

    function test_checkAct_noGrant() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory signature = _signAct(agentKeyPk, id, ACT);
        _assertYes(id, ACT, signature, body);

        // The body's next grant, not recorded yet, and an id no body holds: no legal body is known.
        _assertNo(record.grantId(body, 1), ACT, signature, NO_GRANT, address(0), 0);
        _assertNo(bytes12(0), ACT, signature, NO_GRANT, address(0), 0);
    }

    function test_checkAct_removed() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory signature = _signAct(agentKeyPk, id, ACT);
        _assertYes(id, ACT, signature, body);

        _removeGrantBy(guardianPk, body, 0);
        _assertNo(id, ACT, signature, REMOVED, body, 0);
    }

    /// The record has no digest before the grant's first text starts, so the signature is built
    /// off chain for the waiting text; it checks out from the text's start second.
    function test_checkAct_notStarted() public {
        address body = _bodyOf(guardianPk);
        _point(agentId, body);
        _setKeyBy(guardianPk, body, agentKey);
        uint256 start = _now() + 1 days;
        bytes32 text = _publish(GRANT_TEXT);
        bytes12 id = _setGrantBy(guardianPk, body, 0, text, _at(start), _at(start + 30 days));
        bytes memory signature = _signActUnder(agentKeyPk, body, 0, text, ACT);

        _assertNo(id, ACT, signature, NOT_STARTED, body, 0);
        // In force from its exact start second.
        vm.warp(start);
        _assertYes(id, ACT, signature, body);
    }

    function test_checkAct_ended() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory signature = _signAct(agentKeyPk, id, ACT);
        uint256 end = _now() + GRANT_TERM;

        // In force during its last second, and not one second later.
        vm.warp(end);
        _assertYes(id, ACT, signature, body);
        vm.warp(end + 1);
        _assertNo(id, ACT, signature, ENDED, body, 0);
        // `actDigest` still answers for a grant ended at its own until: the text that has ended.
        assertEq(
            record.actDigest(id, ACT), _actDigestOf(body, 0, _publish(GRANT_TEXT), ACT), "after the end: the ended text"
        );
    }

    /// The identity moves to another wallet: the body is no longer linked, and its agent's acts
    /// are not proven. Once the new owner and the guardian re-link it, they are again.
    function test_checkAct_notLinked_identityMoved() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory signature = _signAct(agentKeyPk, id, ACT);
        _assertYes(id, ACT, signature, body);

        address newOwner = vm.addr(newOwnerPk);
        vm.prank(idOwner);
        registry.transferFrom(idOwner, newOwner, agentId);
        assertEq(factory.linkedLegalBody(agentId), address(0), "the identity moved: not linked");
        _assertNo(id, ACT, signature, NOT_LINKED, body, agentId);

        // The new owner and the guardian each sign the re-link; a stranger sends both.
        uint256 d = _deadline();
        bytes32 digest = factory.relinkDigest(body, agentId, newOwner, factory.relinkNonce(body), d);
        bytes memory ownerSig = _sign(newOwnerPk, digest);
        bytes memory guardianSig = _sign(guardianPk, digest);
        vm.prank(stranger);
        factory.relink(body, d, ownerSig, guardianSig);
        assertEq(factory.linkedLegalBody(agentId), body, "linked again");
        _assertYes(id, ACT, signature, body);
    }

    /// The identity's pointer names another body of the same agent: the factory links that body,
    /// not this one, so only that body's acts pass.
    function test_checkAct_notLinked_pointerNamesAnotherBody() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory signature = _signAct(agentKeyPk, id, ACT);
        _assertYes(id, ACT, signature, body);

        (address later, bytes12 laterId) = _linkedBodyWithGrantAndKey();
        assertEq(factory.linkedLegalBody(agentId), later, "the pointer names the later body");
        _assertNo(id, ACT, signature, NOT_LINKED, body, agentId);
        _assertYes(laterId, ACT, _signAct(agentKeyPk, laterId, ACT), later);
    }

    /// The factory's owner takes the body back in its first 14 days: its agent's acts are not
    /// proven, although its grant is still in force.
    function test_checkAct_notLinked_bodyDisavowed() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory signature = _signAct(agentKeyPk, id, ACT);
        _assertYes(id, ACT, signature, body);

        vm.prank(novi);
        factory.disavowLegalBody(body, TAKE_BACK_REASON);
        assertEq(factory.linkedLegalBody(agentId), address(0), "taken back: not linked");
        (bool inForce,) = record.grantInForce(id);
        assertTrue(inForce, "the grant itself is still in force");
        _assertNo(id, ACT, signature, NOT_LINKED, body, agentId);
    }

    /// The guardian starts a dissolution: a body winding down is not linked, so its agent's acts
    /// are not proven, and once the dissolution is cancelled they are again. The record reads no
    /// status of its own: when the factory's link names the body, a status of winding down does
    /// not stop the act.
    function test_checkAct_notLinked_bodyWindingDown() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory signature = _signAct(agentKeyPk, id, ACT);
        _assertYes(id, ACT, signature, body);

        vm.prank(guardian);
        LegalBody(body).initiateDissolution();
        assertEq(uint256(LegalBody(body).status()), uint256(ILegalBody.Status.WindingDown));
        assertEq(factory.linkedLegalBody(agentId), address(0), "winding down: not linked");
        _assertNo(id, ACT, signature, NOT_LINKED, body, agentId);

        vm.mockCall(
            address(factory), abi.encodeCall(ILegalBodyFactoryReads.linkedLegalBody, (agentId)), abi.encode(body)
        );
        _assertYes(id, ACT, signature, body);
        vm.clearMockedCalls();

        vm.prank(guardian);
        LegalBody(body).cancelDissolution();
        _assertYes(id, ACT, signature, body);
    }

    function test_checkAct_noAgentKey() public {
        address body = _bodyOf(guardianPk);
        _point(agentId, body);
        bytes12 id = _grantOn(guardianPk, body);
        // The fixture key's signature, before the guardian names any key.
        bytes memory signature = _signAct(agentKeyPk, id, ACT);
        _assertNo(id, ACT, signature, NO_AGENT_KEY, body, agentId);

        _setKeyBy(guardianPk, body, agentKey);
        _assertYes(id, ACT, signature, body);

        // Cleared, the key no longer acts, at once.
        _setKeyBy(guardianPk, body, address(0));
        _assertNo(id, ACT, signature, NO_AGENT_KEY, body, agentId);
    }

    /// The guardian changes, in the factory, to the wallet of the agent's key: an agent never
    /// holds its own guardian's powers, so its acts are refused. When the new guardian names
    /// another key, that key's acts pass.
    function test_checkAct_agentIsGuardian() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory signature = _signAct(agentKeyPk, id, ACT);
        _assertYes(id, ACT, signature, body);

        _scheduleGuardianChange(body, guardianPk, agentKeyPk);
        _completeGuardianChange(body);
        assertEq(_guardianInFactory(body), agentKey, "the agent's key is the guardian now");
        assertEq(record.agentKeyOf(body), agentKey, "and still the agent's key in the record");
        assertEq(factory.linkedLegalBody(agentId), body, "a change of guardian leaves the link");
        (bool inForce,) = record.grantInForce(id);
        assertTrue(inForce, "the grant is still in force");
        _assertNo(id, ACT, signature, AGENT_IS_GUARDIAN, body, agentId);

        _setKeyBy(agentKeyPk, body, vm.addr(newKeyPk));
        _assertYes(id, ACT, _signAct(newKeyPk, id, ACT), body);
    }

    function test_checkAct_badSignature() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes32 digest = record.actDigest(id, ACT);
        bytes memory signature = _sign(agentKeyPk, digest);
        _assertYes(id, ACT, signature, body);

        // Another key's signature of the act: a stranger's, and the guardian's.
        _assertNo(id, ACT, _signAct(0xBAD, id, ACT), BAD_SIGNATURE, body, agentId);
        _assertNo(id, ACT, _signAct(guardianPk, id, ACT), BAD_SIGNATURE, body, agentId);
        // The key's signature of another act.
        _assertNo(id, ACT, _signAct(agentKeyPk, id, OTHER_ACT), BAD_SIGNATURE, body, agentId);
        // The key's signature with one byte changed.
        bytes memory altered = bytes.concat(signature);
        altered[10] ^= bytes1(0x01);
        _assertNo(id, ACT, altered, BAD_SIGNATURE, body, agentId);
        // The key's signature in the 64-byte compact form, and no signature at all.
        (, bytes32 r, bytes32 s) = vm.sign(agentKeyPk, digest);
        _assertNo(id, ACT, abi.encodePacked(r, s), BAD_SIGNATURE, body, agentId);
        _assertNo(id, ACT, "", BAD_SIGNATURE, body, agentId);

        // Asked by the key itself with no signature: being the caller proves nothing here.
        vm.prank(agentKey);
        (bool ok, bytes32 reason,,) = record.checkAct(id, ACT, "");
        assertFalse(ok, "checkAct: no");
        assertEq(reason, BAD_SIGNATURE, "checkAct: reason");
    }

    // ------------------------------------------------------------------
    // One key, several meanings
    // ------------------------------------------------------------------

    /// The key signs the act's fingerprint itself, not the typed message around it.
    function test_checkAct_signatureOverTheBareActRefused() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();

        _assertNo(id, ACT, _sign(agentKeyPk, ACT), BAD_SIGNATURE, body, agentId);
        _assertYes(id, ACT, _signAct(agentKeyPk, id, ACT), body);
    }

    /// Two grants of one body. An act signed under grant 0 never passes under grant 1, before or
    /// after the guardian removes grant 0 and keeps grant 1.
    function test_checkAct_sameActUnderAnotherGrantRefused() public {
        (address body, bytes12 first) = _linkedBodyWithGrantAndKey();
        bytes12 second = _grantOn(guardianPk, body);
        bytes memory underFirst = _signAct(agentKeyPk, first, ACT);

        _assertYes(first, ACT, underFirst, body);
        _assertYes(second, ACT, _signAct(agentKeyPk, second, ACT), body);
        _assertNo(second, ACT, underFirst, BAD_SIGNATURE, body, agentId);

        _removeGrantBy(guardianPk, body, 0);
        _assertNo(first, ACT, underFirst, REMOVED, body, 0);
        _assertNo(second, ACT, underFirst, BAD_SIGNATURE, body, agentId);
    }

    /// Body M, of another identity and another guardian, linked too, names body A's agent key
    /// as its own agent's. A's agent signs an act under A's grant: presented with M's grant it is
    /// refused, and presented with A's it passes and names A. An act the key signs under M's
    /// grant names M alone.
    function test_checkAct_anotherBodyNamingTheSameKeyRefused() public {
        (address a, bytes12 aGrant) = _linkedBodyWithGrantAndKey();

        address otherOwner = vm.addr(otherOwnerPk);
        vm.prank(otherOwner);
        uint256 otherAgent = registry.register("ipfs://another-agent");
        LegalBodyFactory.Link memory link =
            _linkOf(otherAgent, vm.addr(otherGuardianPk), DELAY, OA, _nextLinkDeadline());
        address m = _createFrom(link, _signLinkOf(otherOwnerPk, link), otherGuardianPk);
        _point(otherAgent, m);
        assertEq(factory.linkedLegalBody(otherAgent), m, "M is linked to its own agent");
        bytes12 mGrant = _grantOn(otherGuardianPk, m);
        _setKeyBy(otherGuardianPk, m, agentKey);
        assertEq(record.agentKeyOf(m), record.agentKeyOf(a), "M names A's key");

        bytes memory underA = _signAct(agentKeyPk, aGrant, ACT);
        _assertNo(mGrant, ACT, underA, BAD_SIGNATURE, m, otherAgent);
        _assertYes(aGrant, ACT, underA, a);

        bytes memory underM = _signAct(agentKeyPk, mGrant, ACT);
        _assertYesFor(mGrant, ACT, underM, m, otherAgent);
        _assertNo(aGrant, ACT, underM, BAD_SIGNATURE, a, agentId);
    }

    /// The agent's key signs a guardian's message, the naming of a treasury for its own legal
    /// body. That signature is no act, whatever fingerprint it is presented with.
    function test_checkAct_guardianMessageIsNotAnAct() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes32 naming = record.treasuryNamingDigest(body, makeAddr("safe"), record.recordNonce(body), _deadline());
        bytes memory signature = _sign(agentKeyPk, naming);

        _assertNo(id, naming, signature, BAD_SIGNATURE, body, agentId);
        _assertNo(id, ACT, signature, BAD_SIGNATURE, body, agentId);
        _assertYes(id, ACT, _signAct(agentKeyPk, id, ACT), body);
    }

    /// The guardian replaces the agent's key: the old key's signature is refused at once and in
    /// the block after, and the new key's passes.
    function test_checkAct_keyReplaced() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory oldSignature = _signAct(agentKeyPk, id, ACT);
        _assertYes(id, ACT, oldSignature, body);

        _setKeyBy(guardianPk, body, vm.addr(newKeyPk));
        _assertNo(id, ACT, oldSignature, BAD_SIGNATURE, body, agentId);
        vm.roll(vm.getBlockNumber() + 1);
        _assertNo(id, ACT, oldSignature, BAD_SIGNATURE, body, agentId);
        _assertYes(id, ACT, _signAct(newKeyPk, id, ACT), body);
    }

    // ------------------------------------------------------------------
    // The words inside the message
    // ------------------------------------------------------------------

    /// The guardian narrows the grant's words: the signature made under the earlier words gets
    /// "bad signature" in the block that carries the change and after it. It is still the agent
    /// key's own signature over the message with the earlier words, so it is refused for its
    /// words, not its form. A signature under the new words passes.
    function test_checkAct_refusedAfterANarrowing() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes32 first = _textOf(id);
        bytes memory old = _signAct(agentKeyPk, id, ACT);
        _assertYes(id, ACT, old, body);

        _narrow(body, 0);
        _assertNo(id, ACT, old, BAD_SIGNATURE, body, agentId);
        vm.roll(vm.getBlockNumber() + 1);
        vm.warp(_now() + 1);
        _assertNo(id, ACT, old, BAD_SIGNATURE, body, agentId);
        assertEq(
            ECDSA.recover(_actDigestOf(body, 0, first, ACT), old), agentKey, "the agent key's own, under the old words"
        );

        _assertYes(id, ACT, _signAct(agentKeyPk, id, ACT), body);
    }

    /// The same words with a later end, then with a shorter one: three texts recorded, one
    /// message, and the first signature still passes.
    function test_checkAct_survivesANewEndDateWithTheSameWords() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes32 first = _textOf(id);
        bytes memory signature = _signAct(agentKeyPk, id, ACT);
        bytes32 digest = record.actDigest(id, ACT);

        vm.warp(_now() + 1 days);
        _setGrantBy(guardianPk, body, 0, first, 0, _at(_now() + 2 * GRANT_TERM));
        _assertYes(id, ACT, signature, body);
        vm.warp(_now() + 1 days);
        _setGrantBy(guardianPk, body, 0, first, 0, _at(_now() + 7 days));

        assertEq(record.grantVersionCount(id), 3, "three texts recorded");
        assertEq(record.actDigest(id, ACT), digest, "the same words, the same message");
        _assertYes(id, ACT, signature, body);
    }

    /// Narrower words that wait one day: until their start the earlier words are the message;
    /// from their start second, with no transaction, the waiting words are. A signature made
    /// ahead for the waiting words, built off chain, checks out from that second.
    function test_checkAct_refusedFromTheSecondAWaitingTextStarts() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory old = _signAct(agentKeyPk, id, ACT);
        bytes32 oldDigest = record.actDigest(id, ACT);
        bytes32 narrower = _publish(NARROWER_TEXT);
        uint256 start = _now() + 1 days;
        _setGrantBy(guardianPk, body, 0, narrower, _at(start), _at(start + GRANT_TERM));
        bytes memory ahead = _signActUnder(agentKeyPk, body, 0, narrower, ACT);

        vm.warp(start - 1);
        _assertYes(id, ACT, old, body);
        _assertNo(id, ACT, ahead, BAD_SIGNATURE, body, agentId);
        assertEq(record.actDigest(id, ACT), oldDigest, "one second before: the words in force");

        // Only the clock moves.
        vm.warp(start);
        _assertNo(id, ACT, old, BAD_SIGNATURE, body, agentId);
        _assertYes(id, ACT, ahead, body);
        assertEq(
            record.actDigest(id, ACT), _actDigestOf(body, 0, narrower, ACT), "at its start second: the waiting words"
        );
    }

    /// Two texts recorded in one second both start at that second: the last one recorded is the
    /// one the message names.
    function test_checkAct_twoTextsInOneSecond_theLastOneIsSigned() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes32 first = _textOf(id);
        bytes32 narrower = _narrow(body, 0);
        assertEq(record.grantVersion(id, 0).from, record.grantVersion(id, 1).from, "one second, two texts");

        _assertNo(id, ACT, _signActUnder(agentKeyPk, body, 0, first, ACT), BAD_SIGNATURE, body, agentId);
        _assertYes(id, ACT, _signActUnder(agentKeyPk, body, 0, narrower, ACT), body);
        _assertYes(id, ACT, _signAct(agentKeyPk, id, ACT), body);
    }

    /// A pause with the same words: the signature made before it and one made during it are
    /// refused as "ended", and the message is the same. A resume with the same words lets both
    /// check out again, the limit the record states. After another pause, a resume with other
    /// words ends both.
    function test_checkAct_underAPause() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes32 first = _textOf(id);
        bytes memory old = _signAct(agentKeyPk, id, ACT);
        bytes32 digest = record.actDigest(id, ACT);

        vm.warp(_now() + 1 hours);
        _pause(body, first);
        bytes memory duringPause = _signAct(agentKeyPk, id, OTHER_ACT);
        assertEq(record.actDigest(id, ACT), digest, "paused: the same message");
        _assertNo(id, ACT, old, ENDED, body, 0);
        _assertNo(id, OTHER_ACT, duringPause, ENDED, body, 0);

        vm.warp(_now() + 1 hours);
        _recordText(body, first);
        _assertYes(id, ACT, old, body);
        _assertYes(id, OTHER_ACT, duringPause, body);

        vm.warp(_now() + 1 hours);
        _pause(body, first);
        vm.warp(_now() + 1 hours);
        _narrow(body, 0);
        _assertNo(id, ACT, old, BAD_SIGNATURE, body, agentId);
        _assertNo(id, OTHER_ACT, duringPause, BAD_SIGNATURE, body, agentId);
    }

    /// Narrowed, then removed: the signatures under both texts are refused as "removed", and the
    /// record still answers the message, with the last words.
    function test_checkAct_afterARemoval() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory underFirst = _signAct(agentKeyPk, id, ACT);
        vm.warp(_now() + 1 hours);
        bytes32 narrower = _narrow(body, 0);
        bytes memory underSecond = _signAct(agentKeyPk, id, ACT);
        _assertYes(id, ACT, underSecond, body);

        _removeGrantBy(guardianPk, body, 0);
        _assertNo(id, ACT, underFirst, REMOVED, body, 0);
        _assertNo(id, ACT, underSecond, REMOVED, body, 0);
        assertEq(record.actDigest(id, ACT), _actDigestOf(body, 0, narrower, ACT), "removed: the last words");
    }

    /// Three keys that are contracts, each with a signature made before a change of words. A
    /// wallet that answers no: "bad signature". A wallet that reverts on a signature it refuses:
    /// no answer, `AgentKeyDidNotAnswer`. A key whose contract answers yes to everything: still a
    /// yes, for a key's contract answers for itself. A new signature passes with the first two.
    function test_checkAct_contractKey_refusedAfterANarrowing() public {
        address walletSigner = vm.addr(walletSignerPk);
        (address body, bytes12 id) = _bodyWithKey(address(new MockERC1271Wallet(walletSigner)));
        bytes memory old = _signAct(walletSignerPk, id, ACT);
        _assertYes(id, ACT, old, body);
        _narrow(body, 0);
        _assertNo(id, ACT, old, BAD_SIGNATURE, body, agentId);
        _assertYes(id, ACT, _signAct(walletSignerPk, id, ACT), body);

        (body, id) = _bodyWithKey(address(new RevertsOnRefusalWallet(walletSigner)));
        old = _signAct(walletSignerPk, id, ACT);
        _assertYes(id, ACT, old, body);
        _narrow(body, 0);
        vm.expectRevert(TreasuryRecord.AgentKeyDidNotAnswer.selector);
        record.checkAct(id, ACT, old);
        _assertYes(id, ACT, _signAct(walletSignerPk, id, ACT), body);

        uint256 magic = uint256(bytes32(IERC1271.isValidSignature.selector));
        (body, id) = _bodyWithKey(address(new MockMisbehaving(MockMisbehaving.Mode.Word, magic)));
        old = _signAct(walletSignerPk, id, ACT);
        _assertYes(id, ACT, old, body);
        _narrow(body, 0);
        _assertYes(id, ACT, old, body);
    }

    /// The first words, other words, then the first words again: the first signature reads yes,
    /// "bad signature", and yes again.
    function test_checkAct_sameWordsAgain_checksOutAgain() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes32 first = _textOf(id);
        bytes memory signature = _signAct(agentKeyPk, id, ACT);
        _assertYes(id, ACT, signature, body);

        vm.warp(_now() + 1 hours);
        _narrow(body, 0);
        _assertNo(id, ACT, signature, BAD_SIGNATURE, body, agentId);

        vm.warp(_now() + 1 hours);
        _recordText(body, first);
        _assertYes(id, ACT, signature, body);
    }

    /// While a grant's first text waits there is no message to sign: `actDigest` reverts
    /// `GrantNotStarted`, up to the last second before the start. From the start second it
    /// answers the message with that text. A second grant, removed while its first text waited,
    /// reverts the same before that second. From that second on, it answers the message with
    /// that text, as `grantOf` shows it, though the text never comes into force.
    function test_actDigest_noTextStarted() public {
        address body = _bodyOf(guardianPk);
        bytes32 text = _publish(GRANT_TEXT);
        uint256 start = _now() + 1 days;
        bytes12 id = _setGrantBy(guardianPk, body, 0, text, _at(start), _at(start + 30 days));
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.GrantNotStarted.selector, id));
        record.actDigest(id, ACT);

        vm.warp(start - 1);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.GrantNotStarted.selector, id));
        record.actDigest(id, ACT);
        bytes12 removed = _setGrantBy(guardianPk, body, 1, text, _at(start), _at(start + 30 days));
        _removeGrantBy(guardianPk, body, 1);
        vm.expectRevert(abi.encodeWithSelector(TreasuryRecord.GrantNotStarted.selector, removed));
        record.actDigest(removed, ACT);

        vm.warp(start);
        assertEq(record.actDigest(id, ACT), _actDigestOf(body, 0, text, ACT), "from its start second");
        assertEq(_textOf(removed), text, "removed: grantOf shows the text from its start second");
        assertEq(record.actDigest(removed, ACT), _actDigestOf(body, 1, text, ACT), "removed: at its start second");
        vm.warp(start + 1 days);
        assertEq(_textOf(removed), text, "removed: grantOf shows the text after its start second");
        assertEq(record.actDigest(removed, ACT), _actDigestOf(body, 1, text, ACT), "removed: after its start second");
    }

    // ------------------------------------------------------------------
    // Reads that fail, and gas
    // ------------------------------------------------------------------

    /// For every gas amount from 5,000 to 400,000 in steps of 5,000, `checkAct` is asked about an
    /// act that passes with full gas, the storage slots it reads cold again before each call (see
    /// `_coolSlots`). Every answer is a revert or the same yes. A revert is `InsufficientGas` or
    /// a plain running out of gas. Any other answer fails the test, at its gas amount. An answer
    /// of exactly `(false, NOT_LINKED)` naming the body and its agent could come from the
    /// factory's own `linkedLegalBody`, which catches a starved read of its own and answers zero,
    /// or from a false no of the record's own second read: the two look the same here. With this
    /// fixture neither comes, so each one is logged with its gas amount and the test then fails.
    /// A registry whose read costs more can make the factory's catch fire. The agent's key is an
    /// EOA; the sweeps below cover keys that are contracts.
    function test_checkAct_tooLittleGasFailsAndNeverSaysNo() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory callData = _checkActCall(id, ACT, _signAct(agentKeyPk, id, ACT));
        (bool success, bytes memory yes) = address(record).staticcall(callData);
        assertTrue(success, "with full gas: an answer");
        assertEq(yes, abi.encode(true, bytes32(0), body, agentId), "with full gas: yes");
        bytes memory insufficientGas = abi.encodeWithSelector(TreasuryRecord.InsufficientGas.selector);
        bytes memory notLinked = abi.encode(false, NOT_LINKED, body, agentId);

        uint256 tried;
        uint256 outOfGas;
        uint256 refusedForGas;
        uint256 yeses;
        uint256 notLinkedCount;
        for (uint256 gas = 5_000; gas <= 400_000; gas += 5_000) {
            string memory at = string.concat(", at gas ", vm.toString(gas));
            ++tried;
            _coolSlots(body, address(0));
            (bool answered, bytes memory answer) = address(record).staticcall{gas: gas}(callData);
            if (!answered) {
                if (answer.length == 0) {
                    ++outOfGas;
                } else {
                    assertEq(answer, insufficientGas, string.concat("a revert is InsufficientGas or out of gas", at));
                    ++refusedForGas;
                }
            } else if (keccak256(answer) == keccak256(yes)) {
                ++yeses;
            } else {
                assertEq(answer, notLinked, string.concat("the only other answer is not linked", at));
                emit log_named_uint("not linked, at gas", gas);
                ++notLinkedCount;
            }
        }
        emit log_named_uint("gas amounts tried", tried);
        emit log_named_uint("reverted out of gas", outOfGas);
        emit log_named_uint("reverted InsufficientGas", refusedForGas);
        emit log_named_uint("answered the same yes", yeses);
        emit log_named_uint("answered not linked", notLinkedCount);
        assertEq(tried, 80, "80 gas amounts");
        assertGt(outOfGas + refusedForGas, 0, "the sweep reaches amounts too small to answer");
        assertGt(yeses, 0, "the sweep reaches amounts that answer yes");
        assertEq(notLinkedCount, 0, "no gas amount answers not linked with this fixture");
    }

    /// A read that fails with the gas there is answers "not linked", and never reverts: the
    /// factory's `linkedLegalBody` reverts, with no data or with a word that would read as this
    /// body; then the legal body's `agentId()` reverts, with a word that would read as its agent.
    function test_checkAct_failedLinkReadIsNotLinked() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory signature = _signAct(agentKeyPk, id, ACT);
        bytes memory linkRead = abi.encodeCall(ILegalBodyFactoryReads.linkedLegalBody, (agentId));

        vm.mockCallRevert(address(factory), linkRead, "");
        _assertNo(id, ACT, signature, NOT_LINKED, body, agentId);
        vm.mockCallRevert(address(factory), linkRead, abi.encode(body));
        _assertNo(id, ACT, signature, NOT_LINKED, body, agentId);
        vm.clearMockedCalls();
        _assertYes(id, ACT, signature, body);

        vm.mockCallRevert(body, abi.encodeWithSelector(ILegalBody.agentId.selector), abi.encode(agentId));
        _assertNo(id, ACT, signature, NOT_LINKED, body, 0);
        vm.clearMockedCalls();
        _assertYes(id, ACT, signature, body);
    }

    /// A read that takes all but a 64th of the gas there is, and burns it, leaves too little to
    /// tell a refusal from a starved read: `checkAct` reverts `InsufficientGas`, and never says
    /// no. First the legal body's `agentId()` burns it all, then the factory's `linkedLegalBody`.
    function test_checkAct_readThatBurnsAllGasReverts() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory signature = _signAct(agentKeyPk, id, ACT);
        bytes memory burner = address(new MockMisbehaving(MockMisbehaving.Mode.BurnsAllGas, 0)).code;

        bytes memory bodyCode = body.code;
        vm.etch(body, burner);
        vm.expectRevert(TreasuryRecord.InsufficientGas.selector);
        record.checkAct{gas: BURN_GAS}(id, ACT, signature);
        vm.etch(body, bodyCode);
        _assertYes(id, ACT, signature, body);

        vm.etch(address(factory), burner);
        vm.expectRevert(TreasuryRecord.InsufficientGas.selector);
        record.checkAct{gas: BURN_GAS}(id, ACT, signature);
    }

    /// @dev Logs the gas of a passing `checkAct`, with an EOA key and with an ERC-1271 key. No
    ///      bound: the plan sets none. Before each call `vm.cool` makes the storage slots of the
    ///      contracts it reads cold again and leaves the accounts warm (see `_coolSlots`). Measured
    ///      with `--isolate`: the accounts the record reaches are then cold, some of them through
    ///      the proxy and the factory, and the record, the call's destination, is warm.
    function test_checkAct_gas() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        uint256 eoaKey = _gasOfPassingAct(body, _checkActCall(id, ACT, _signAct(agentKeyPk, id, ACT)), address(0));

        MockERC1271Wallet wallet = new MockERC1271Wallet(vm.addr(walletSignerPk));
        _setKeyBy(guardianPk, body, address(wallet));
        uint256 walletKey =
            _gasOfPassingAct(body, _checkActCall(id, ACT, _signAct(walletSignerPk, id, ACT)), address(wallet));

        string memory how =
            " (slots cold, accounts warm; under --isolate the accounts the record reaches are cold, the record warm)";
        emit log_named_uint(string.concat("gas of a passing checkAct, EOA key", how), eoaKey);
        emit log_named_uint(string.concat("gas of a passing checkAct, ERC-1271 key", how), walletKey);
    }

    // ------------------------------------------------------------------
    // Agent keys, too little gas, and keys that do not answer
    // ------------------------------------------------------------------

    /// An EOA key, at every gas amount from 1,000 to 80,000 in steps of 7 with cold slots, and
    /// from 1,000 to 40,000 in steps of 3 warm. The legal body is a proxy whose `agentId()` is a
    /// plain stored value: no gas amount turns a starved read of it into a no (see `_sweep`).
    /// The steps of 1 over the window in which that read can run out of gas are in
    /// `test_checkAct_tooLittleGas_stepsOfOneEoaKey`.
    function test_checkAct_tooLittleGas_fineSweepEoaKey() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory callData = _checkActCall(id, ACT, _signAct(agentKeyPk, id, ACT));

        Sweep memory cold =
            _sweep("EOA key, cold slots, 1,000 to 80,000 in steps of 7", body, callData, address(0), true, 1_000, 80_000, 7);
        Sweep memory warm =
            _sweep("EOA key, warm, 1,000 to 40,000 in steps of 3", body, callData, address(0), false, 1_000, 40_000, 3);
        assertGt(cold.yes, 0, "cold: the sweep reaches amounts that answer yes");
        assertGt(cold.outOfGas + cold.insufficientGas, 0, "cold: the sweep reaches amounts too small to answer");
        assertGt(warm.yes, 0, "warm: the sweep reaches amounts that answer yes");
        assertGt(warm.outOfGas + warm.insufficientGas, 0, "warm: the sweep reaches amounts too small to answer");
    }

    /// An EOA key, slots cold, at every gas amount from `STEP_ONE_FROM` to `STEP_ONE_TO` in steps
    /// of 1: every answer is a revert or the full-gas yes, and none is "not linked" or a no with
    /// agent 0 (see `_sweep`). The two tests after this one measure the window in which the
    /// first read, the legal body's `agentId()` through its proxy, can run out of gas, and show
    /// that it lies inside these amounts with `COLD_ACCOUNTS_ROOM` to spare above it. What this
    /// proves is for slots cold and accounts warm, as `vm.cool` leaves them in this forge. A
    /// chain can charge the two accounts of the first read as cold, which moves its window up by
    /// about 5,040 gas; the room covers that, but the sweep itself runs with those accounts warm.
    function test_checkAct_tooLittleGas_stepsOfOneEoaKey() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory callData = _checkActCall(id, ACT, _signAct(agentKeyPk, id, ACT));

        Sweep memory s = _sweep(
            "EOA key, cold slots, 3,000 to 25,000 in steps of 1",
            body,
            callData,
            address(0),
            true,
            STEP_ONE_FROM,
            STEP_ONE_TO,
            1
        );
        assertEq(s.tried, STEP_ONE_TO - STEP_ONE_FROM + 1, "every gas amount, in steps of 1");
    }

    /// At the first amount of the steps of 1, slots cold, the record does not reach the legal
    /// body: the first read's window starts above it. The record's steps before that read do not
    /// depend on the gas left, so no smaller amount reaches it either.
    function test_checkAct_tooLittleGas_stepsOfOneStartBeforeTheBodyIsCalled() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory callData = _checkActCall(id, ACT, _signAct(agentKeyPk, id, ACT));

        _coolSlots(body, address(0));
        vm.expectCall(body, abi.encodeWithSelector(ILegalBody.agentId.selector), 0);
        (bool success, bytes memory answer) = address(record).staticcall{gas: STEP_ONE_FROM}(callData);
        assertFalse(success, "too little gas to answer");
        assertEq(answer.length, 0, "out of gas, with no data");
    }

    /// The first read's window, measured with slots cold and no recorder, each read in its turn
    /// made to answer at once with a revert:
    /// - with `agentId()` reverting, the smallest amount at which the record answers "not
    ///   linked" with agent 0 is the smallest at which it calls the body and can still answer:
    ///   the window starts at or below it;
    /// - with the factory's `linkedLegalBody` reverting, the smallest amount at which it answers
    ///   "not linked" with the agent's number is the smallest at which the first read has
    ///   completed and the record can still answer. From there up the first read never runs out
    ///   of gas, as more gas only passes it more, so the window ends below it.
    /// Every smaller amount must revert, with no data or `InsufficientGas`: below the end of the
    /// window, no answer of any kind, a false no among them. The end, plus `COLD_ACCOUNTS_ROOM`,
    /// is inside the steps of 1.
    function test_checkAct_tooLittleGas_firstReadWindowIsInsideTheStepsOfOne() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory callData = _checkActCall(id, ACT, _signAct(agentKeyPk, id, ACT));

        vm.mockCallRevert(body, abi.encodeWithSelector(ILegalBody.agentId.selector), "");
        uint256 bodyCalled = _firstAnswer(body, callData, abi.encode(false, NOT_LINKED, body, uint256(0)));
        vm.clearMockedCalls();

        vm.mockCallRevert(
            address(factory), abi.encodeCall(ILegalBodyFactoryReads.linkedLegalBody, (agentId)), ""
        );
        uint256 firstReadDone = _firstAnswer(body, callData, abi.encode(false, NOT_LINKED, body, agentId));
        vm.clearMockedCalls();

        emit log_named_uint("smallest gas that calls the body and answers (agentId() reverting)", bodyCalled);
        emit log_named_uint("smallest gas past the first read that answers (linkedLegalBody reverting)", firstReadDone);
        // That the body is not reached at the first amount is proven by
        // `test_checkAct_tooLittleGas_stepsOfOneStartBeforeTheBodyIsCalled`.
        assertGt(bodyCalled, STEP_ONE_FROM, "the record cannot answer at the first amount");
        assertGt(firstReadDone, bodyCalled, "the first read completes after the body is called");
        assertLe(firstReadDone + COLD_ACCOUNTS_ROOM, STEP_ONE_TO, "the window, with room, is inside the steps of 1");
        _assertYes(id, ACT, _signAct(agentKeyPk, id, ACT), body);
    }

    /// @dev The smallest gas amount from `STEP_ONE_FROM` to `STEP_ONE_TO`, in steps of 1 with
    ///      slots cold, at which `checkAct` sent as `callData` on `body` answers. That answer
    ///      must be `expected`, and every smaller amount must revert with no data or with
    ///      `InsufficientGas`: anything else fails the test at its gas amount. Zero when no
    ///      amount answers.
    function _firstAnswer(address body, bytes memory callData, bytes memory expected) internal returns (uint256) {
        bytes32 insufficient = keccak256(abi.encodeWithSelector(TreasuryRecord.InsufficientGas.selector));
        for (uint256 gas = STEP_ONE_FROM; gas <= STEP_ONE_TO; ++gas) {
            _coolSlots(body, address(0));
            (bool success, bytes memory answer) = address(record).staticcall{gas: gas}(callData);
            if (success) {
                if (keccak256(answer) != keccak256(expected)) _failAt("a first answer not expected", gas, answer);
                return gas;
            }
            if (answer.length != 0 && keccak256(answer) != insufficient) {
                _failAt("a revert other than out of gas or InsufficientGas", gas, answer);
            }
        }
        return 0;
    }

    /// The agent's key is a contract whose check costs about 70,000 gas, swept warm from 1,000 to
    /// 150,000 in steps of 13: a starved check gives no answer, never "bad signature".
    function test_checkAct_tooLittleGas_heavyContractKey() public {
        address key = address(new HeavyERC1271Wallet(vm.addr(walletSignerPk)));
        (address body, bytes12 id) = _bodyWithKey(key);
        Sweep memory s = _sweep(
            "heavy contract key, warm, 1,000 to 150,000 in steps of 13",
            body,
            _checkActCall(id, ACT, _signAct(walletSignerPk, id, ACT)),
            key,
            false,
            1_000,
            150_000,
            13
        );
        assertGt(s.didNotAnswer, 0, "a starved key gives no answer");
        assertGt(s.yes, 0, "the sweep reaches amounts that answer yes");
    }

    /// The same sweep as `test_checkAct_tooLittleGas_heavyContractKey`, with cold slots before
    /// each call. It is a test of its own because the two sweeps together need more gas than one
    /// test is given.
    function test_checkAct_tooLittleGas_heavyContractKeyColdSlots() public {
        address key = address(new HeavyERC1271Wallet(vm.addr(walletSignerPk)));
        (address body, bytes12 id) = _bodyWithKey(key);
        Sweep memory s = _sweep(
            "heavy contract key, cold slots, 1,000 to 150,000 in steps of 13",
            body,
            _checkActCall(id, ACT, _signAct(walletSignerPk, id, ACT)),
            key,
            true,
            1_000,
            150_000,
            13
        );
        assertGt(s.didNotAnswer, 0, "a starved key gives no answer");
        assertGt(s.yes, 0, "the sweep reaches amounts that answer yes");
    }

    /// The agent's key is OpenZeppelin's `ERC1967Proxy` in front of a `HeavyERC1271Wallet`, swept
    /// warm from 1,000 to 150,000 in steps of 13. When the code behind the proxy runs out of gas,
    /// the proxy passes the failure up and hands back gas of its own, so no measure of the gas
    /// left could tell it from a refusal; the failed call alone gives no answer.
    function test_checkAct_tooLittleGas_contractKeyBehindAProxy() public {
        address key = address(new ERC1967Proxy(address(new HeavyERC1271Wallet(vm.addr(walletSignerPk))), ""));
        (address body, bytes12 id) = _bodyWithKey(key);
        Sweep memory s = _sweep(
            "proxied heavy contract key, warm, 1,000 to 150,000 in steps of 13",
            body,
            _checkActCall(id, ACT, _signAct(walletSignerPk, id, ACT)),
            key,
            false,
            1_000,
            150_000,
            13
        );
        assertGt(s.didNotAnswer, 0, "a starved key gives no answer");
        assertGt(s.yes, 0, "the sweep reaches amounts that answer yes");
    }

    /// The same sweep as `test_checkAct_tooLittleGas_contractKeyBehindAProxy`, with cold slots
    /// before each call. It is a test of its own because the two sweeps together need more gas
    /// than one test is given.
    function test_checkAct_tooLittleGas_contractKeyBehindAProxyColdSlots() public {
        address key = address(new ERC1967Proxy(address(new HeavyERC1271Wallet(vm.addr(walletSignerPk))), ""));
        (address body, bytes12 id) = _bodyWithKey(key);
        Sweep memory s = _sweep(
            "proxied heavy contract key, cold slots, 1,000 to 150,000 in steps of 13",
            body,
            _checkActCall(id, ACT, _signAct(walletSignerPk, id, ACT)),
            key,
            true,
            1_000,
            150_000,
            13
        );
        assertGt(s.didNotAnswer, 0, "a starved key gives no answer");
        assertGt(s.yes, 0, "the sweep reaches amounts that answer yes");
    }

    /// With full gas, an agent key that is a contract and does not answer gives no answer: one
    /// that reverts, one that burns all the gas it is given, a contract account with no ERC-1271
    /// and no fallback, and an ERC-1271 wallet whose check reverts with a message. Once that
    /// wallet answers again, the same signature passes.
    function test_checkAct_contractKeyThatDoesNotAnswerReverts() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory signature = _signAct(walletSignerPk, id, ACT);

        _setKeyBy(guardianPk, body, address(new MockMisbehaving(MockMisbehaving.Mode.Reverts, 0)));
        vm.expectRevert(TreasuryRecord.AgentKeyDidNotAnswer.selector);
        record.checkAct(id, ACT, signature);

        _setKeyBy(guardianPk, body, address(new MockMisbehaving(MockMisbehaving.Mode.BurnsAllGas, 0)));
        vm.expectRevert(TreasuryRecord.AgentKeyDidNotAnswer.selector);
        record.checkAct{gas: BURN_GAS}(id, ACT, signature);

        _setKeyBy(guardianPk, body, address(new MockForwarder()));
        vm.expectRevert(TreasuryRecord.AgentKeyDidNotAnswer.selector);
        record.checkAct(id, ACT, signature);

        MockERC1271Wallet wallet = new MockERC1271Wallet(vm.addr(walletSignerPk));
        _setKeyBy(guardianPk, body, address(wallet));
        vm.mockCallRevert(
            address(wallet), abi.encodeWithSelector(IERC1271.isValidSignature.selector), bytes("the wallet is locked")
        );
        vm.expectRevert(TreasuryRecord.AgentKeyDidNotAnswer.selector);
        record.checkAct(id, ACT, signature);
        vm.clearMockedCalls();
        _assertYes(id, ACT, signature, body);
    }

    /// A key that is a contract and answers anything but the ERC-1271 magic value in its first
    /// 32 bytes has answered no: a zero word, `0xffffffff`, or 31 bytes of the magic value give
    /// "bad signature". The magic value in 32 bytes, or in the first word of 64, passes, as under
    /// OpenZeppelin's rule, which gives the same verdict each time.
    function test_checkAct_contractKeyAnswerThatIsNotYesIsBadSignature() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        bytes memory signature = _signAct(walletSignerPk, id, ACT);
        uint256 magic = uint256(bytes32(IERC1271.isValidSignature.selector));

        _assertKeyAnswer(body, id, signature, MockMisbehaving.Mode.Word, 0, false);
        _assertKeyAnswer(body, id, signature, MockMisbehaving.Mode.Word, uint256(bytes32(bytes4(0xffffffff))), false);
        _assertKeyAnswer(body, id, signature, MockMisbehaving.Mode.Returns31Bytes, magic, false);
        _assertKeyAnswer(body, id, signature, MockMisbehaving.Mode.Word, magic, true);
        _assertKeyAnswer(body, id, signature, MockMisbehaving.Mode.Returns64Bytes, magic, true);
    }

    /// The EOA key with the code an EIP-7702 delegation leaves passes with its own signature, and
    /// its code is never asked.
    function test_checkAct_keyWithDelegatedCodeSignsWithItsOwnKey() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        _delegate7702(agentKey);
        bytes memory signature = _signAct(agentKeyPk, id, ACT);

        vm.expectCall(agentKey, abi.encodeWithSelector(IERC1271.isValidSignature.selector), 0);
        _assertYes(id, ACT, signature, body);
    }
}

/// @dev A wallet whose signature check spends about 70,000 gas before it answers, as a smart
///      account with several owners can. It answers the ERC-1271 magic value for its signer's
///      signature, and 0xffffffff for any other.
contract HeavyERC1271Wallet {
    address public immutable signer;

    constructor(address signer_) {
        signer = signer_;
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        bytes32 x = hash;
        for (uint256 i; i < 300; ++i) {
            x = keccak256(abi.encode(x, i));
        }
        if (x == bytes32(0)) return 0xffffffff;
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(hash, signature);
        if (err == ECDSA.RecoverError.NoError && recovered == signer) return 0x1626ba7e;
        return 0xffffffff;
    }
}

/// @dev A wallet that answers the ERC-1271 magic value for its signer's signature and reverts
///      on any other, as some smart accounts refuse.
contract RevertsOnRefusalWallet is IERC1271 {
    address public immutable signer;

    constructor(address signer_) {
        signer = signer_;
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(hash, signature);
        require(err == ECDSA.RecoverError.NoError && recovered == signer, "refused");
        return IERC1271.isValidSignature.selector;
    }
}
