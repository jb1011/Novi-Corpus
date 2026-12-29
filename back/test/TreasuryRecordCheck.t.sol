// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LegalBody} from "../src/LegalBody.sol";
import {ILegalBody} from "../src/interfaces/ILegalBody.sol";
import {MockForwarder} from "./mocks/MockForwarder.sol";
import {MockMisbehaving} from "./mocks/MockMisbehaving.sol";
import {ICustomCondition, MockRolesCaller} from "./mocks/MockRolesCaller.sol";
import {TreasuryTestBase} from "./helpers/TreasuryTestBase.sol";

/// @dev The getter of a rule layer that names its Safe. Solidity copies only the 32 bytes it decodes
///      of a call made through it, however long the answer.
interface IAvatar {
    function avatar() external view returns (address);
}

/// @dev The answer to the rule layer of a Safe before each payment. The rule layer asks the
///      record with the grant's id; the record answers yes only when the grant is in force, the
///      legal body is Active, the Safe the rule layer pays from is the treasury both sides agreed
///      on, the guardian of now is not that Safe and the agent's key is not the guardian of now.
///      Every no comes with its reason, and no caller and no answer of another contract makes the
///      record revert in place of answering.
contract TreasuryRecordCheckTest is TreasuryTestBase {
    /// @dev The reasons the record gives, as the surface names them.
    bytes32 internal constant NO_GRANT = "no grant";
    bytes32 internal constant REMOVED = "removed";
    bytes32 internal constant NOT_STARTED = "not started";
    bytes32 internal constant ENDED = "ended";
    bytes32 internal constant BODY_NOT_ACTIVE = "body not active";
    bytes32 internal constant TREASURY_NOT_NAMED = "treasury not named";
    bytes32 internal constant GUARDIAN_IS_TREASURY = "guardian is treasury";
    bytes32 internal constant AGENT_IS_GUARDIAN = "agent is guardian";

    /// @dev The gas a call is given when the contract it reads burns all the gas it gets.
    uint256 internal constant BURN_GAS = 1_000_000;

    /// @dev The key behind the Safe, so that a test can make the Safe a guardian.
    uint256 internal safePk = 0x5AFE;
    address internal safe = vm.addr(safePk);
    address internal otherSafe = makeAddr("otherSafe");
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

    /// @dev A body of the fixture's guardian that pays: its default grant 0 in force, `safe` named
    ///      by the guardian and accepted by itself, and a rule layer whose Safe is `safe`.
    function _paying() internal returns (address body, bytes12 id, MockRolesCaller rules) {
        body = _bodyOf(guardianPk);
        id = _grantOn(guardianPk, body);
        _nameBy(guardianPk, body, safe);
        _accept(safe, body);
        rules = new MockRolesCaller(safe);
    }

    /// @dev The rule layer `rules` asks about grant `id`, passing on `gas`. Its call must not
    ///      revert.
    function _ask(MockRolesCaller rules, bytes12 id, uint256 gas) internal view returns (bool ok, bytes32 reason) {
        (bool success, bytes memory answer) =
            address(rules).staticcall{gas: gas}(abi.encodeCall(MockRolesCaller.ask, (address(record), id)));
        assertTrue(success, "check never reverts");
        (ok, reason) = abi.decode(answer, (bool, bytes32));
    }

    function _assertPasses(MockRolesCaller rules, bytes12 id) internal view {
        (bool ok, bytes32 reason) = _ask(rules, id, gasleft());
        assertTrue(ok, "check: yes");
        assertEq(reason, bytes32(0), "check: no reason with a yes");
    }

    function _assertRefuses(MockRolesCaller rules, bytes12 id, bytes32 expected) internal view {
        _assertRefusesWith(rules, id, expected, gasleft());
    }

    function _assertRefusesWith(MockRolesCaller rules, bytes12 id, bytes32 expected, uint256 gas) internal view {
        (bool ok, bytes32 reason) = _ask(rules, id, gas);
        assertFalse(ok, "check: no");
        assertEq(reason, expected, "check: reason");
    }

    /// @dev The call of `check` for grant `id` with every other argument zero.
    function _checkCall(bytes12 id) internal pure returns (bytes memory) {
        return abi.encodeCall(ICustomCondition.check, (address(0), 0, bytes(""), uint8(0), 0, 0, id));
    }

    /// @dev `caller` calls `check` itself with `callData`, passing on `gas`. The call must not
    ///      revert, and must answer two words.
    function _checkFrom(address caller, bytes memory callData, uint256 gas)
        internal
        returns (bool ok, bytes32 reason)
    {
        vm.prank(caller);
        (bool success, bytes memory answer) = address(record).staticcall{gas: gas}(callData);
        assertTrue(success, "check never reverts");
        assertEq(answer.length, 64, "check answers two words");
        (ok, reason) = abi.decode(answer, (bool, bytes32));
    }

    function _assertPassesFrom(address caller, bytes12 id) internal {
        (bool ok, bytes32 reason) = _checkFrom(caller, _checkCall(id), gasleft());
        assertTrue(ok, "check: yes");
        assertEq(reason, bytes32(0), "check: no reason with a yes");
    }

    function _assertRefusesFrom(address caller, bytes12 id, bytes32 expected) internal {
        _assertRefusesFromWith(caller, id, expected, gasleft());
    }

    function _assertRefusesFromWith(address caller, bytes12 id, bytes32 expected, uint256 gas) internal {
        (bool ok, bytes32 reason) = _checkFrom(caller, _checkCall(id), gas);
        assertFalse(ok, "check: no");
        assertEq(reason, expected, "check: reason");
    }

    /// @dev The word a well-formed `avatar()` answers for `safe`.
    function _avatarWord() internal view returns (uint256) {
        return uint256(uint160(safe));
    }

    /// @dev A caller whose `avatar()` answers the word naming `safe` in `mode` gets "treasury not
    ///      named", and does not make the record revert. The same word answered well-formed passes,
    ///      so the refusal comes from the way it is answered alone.
    function _assertMisbehavingAvatarRefused(MockMisbehaving.Mode mode) internal {
        (, bytes12 id,) = _paying();
        _assertPassesFrom(address(new MockMisbehaving(MockMisbehaving.Mode.Word, _avatarWord())), id);
        _assertRefusesFrom(address(new MockMisbehaving(mode, _avatarWord())), id, TREASURY_NOT_NAMED);
    }

    /// @dev For every gas amount from 100,000 to 8,000,000 in steps of 50,000, `caller` asks
    ///      `check` about grant `id` and gets `expected`, never a revert. Each failure names its
    ///      gas amount.
    function _assertRefusedAtEveryGasAmount(address caller, bytes12 id, bytes32 expected) internal {
        bytes memory callData = _checkCall(id);
        for (uint256 gas = 100_000; gas <= 8_000_000; gas += 50_000) {
            string memory at = string.concat(", at gas ", vm.toString(gas));
            vm.prank(caller);
            (bool success, bytes memory answer) = address(record).staticcall{gas: gas}(callData);
            assertTrue(success, string.concat("check never reverts", at));
            (bool ok, bytes32 reason) = abi.decode(answer, (bool, bytes32));
            assertFalse(ok, string.concat("check: no", at));
            assertEq(reason, expected, string.concat("check: reason", at));
        }
    }

    /// @dev The line of the low-gas sweep: below it a step may run out of gas, from it up every
    ///      step must answer.
    uint256 internal constant LOW_GAS_LINE = 20_000;

    /// @dev For every gas amount from 10,000 to 100,000 in steps of 500, `caller` asks `check`
    ///      about grant `id`. Below `LOW_GAS_LINE` each answer is a revert with no data, the
    ///      record running out of gas, or `expected`; from it up each is `expected`, never a
    ///      revert. A yes, another reason or a revert that carries data fails the test, at its gas
    ///      amount.
    function _assertRefusedOrOutOfGasAtLowGas(address caller, bytes12 id, bytes32 expected) internal {
        bytes memory callData = _checkCall(id);
        for (uint256 gas = 10_000; gas <= 100_000; gas += 500) {
            string memory at = string.concat(", at gas ", vm.toString(gas));
            vm.prank(caller);
            (bool success, bytes memory answer) = address(record).staticcall{gas: gas}(callData);
            if (!success && gas < LOW_GAS_LINE) {
                assertEq(answer.length, 0, string.concat("below the line, a revert is out of gas, with no data", at));
                continue;
            }
            assertTrue(success, string.concat("from the line up, check does not revert", at));
            (bool ok, bytes32 reason) = abi.decode(answer, (bool, bytes32));
            assertFalse(ok, string.concat("check: no", at));
            assertEq(reason, expected, string.concat("check: reason", at));
        }
    }

    /// @dev Plants on `body` the code of a `MockMisbehaving` in `mode` that answers `word`.
    function _plantStatus(address body, MockMisbehaving.Mode mode, uint256 word) internal {
        vm.etch(body, address(new MockMisbehaving(mode, word)).code);
    }

    // ------------------------------------------------------------------
    // Yes
    // ------------------------------------------------------------------

    function test_check_passes() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();

        (bool inForce,) = record.grantInForce(id);
        assertTrue(inForce, "the grant is in force");
        assertEq(uint256(LegalBody(body).status()), uint256(ILegalBody.Status.Active), "the body is active");
        assertEq(record.treasuryOf(body), safe, "the Safe is the treasury");
        assertEq(rules.avatar(), safe, "the rule layer pays from the Safe");
        _assertPasses(rules, id);
    }

    // ------------------------------------------------------------------
    // One test per reason
    // ------------------------------------------------------------------

    function test_check_noGrant() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();
        _assertPasses(rules, id);

        // The body's next grant, not recorded yet, and an id no body holds.
        _assertRefuses(rules, record.grantId(body, 1), NO_GRANT);
        _assertRefuses(rules, bytes12(0), NO_GRANT);
    }

    function test_check_removed() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();
        _assertPasses(rules, id);

        _removeGrantBy(guardianPk, body, 0);
        _assertRefuses(rules, id, REMOVED);
    }

    function test_check_notStarted() public {
        address body = _bodyOf(guardianPk);
        _nameBy(guardianPk, body, safe);
        _accept(safe, body);
        MockRolesCaller rules = new MockRolesCaller(safe);
        uint256 t0 = _now();
        bytes12 id = _setGrantBy(guardianPk, body, 0, _publish(GRANT_TEXT), _at(t0 + 1 days), _at(t0 + 30 days));

        _assertRefuses(rules, id, NOT_STARTED);
    }

    function test_check_ended() public {
        (, bytes12 id, MockRolesCaller rules) = _paying();
        uint256 end = _now() + GRANT_TERM;

        // In force during its last second, and not one second later.
        vm.warp(end);
        _assertPasses(rules, id);
        vm.warp(end + 1);
        _assertRefuses(rules, id, ENDED);
    }

    function test_check_bodyNotActive() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();
        _assertPasses(rules, id);

        // The guardian starts a dissolution: the body winds down, and its grants stop paying.
        vm.prank(guardian);
        LegalBody(body).initiateDissolution();
        assertEq(uint256(LegalBody(body).status()), uint256(ILegalBody.Status.WindingDown));
        _assertRefuses(rules, id, BODY_NOT_ACTIVE);

        // The status is read at each payment: cancelled, the body pays again.
        vm.prank(guardian);
        LegalBody(body).cancelDissolution();
        _assertPasses(rules, id);

        // Dissolved for good.
        vm.prank(guardian);
        LegalBody(body).initiateDissolution();
        vm.warp(LegalBody(body).dissolutionExecutableAt());
        vm.prank(guardian);
        LegalBody(body).finalizeDissolution();
        assertEq(uint256(LegalBody(body).status()), uint256(ILegalBody.Status.Dissolved));
        _assertRefuses(rules, id, BODY_NOT_ACTIVE);
    }

    function test_check_treasuryNotNamed() public {
        MockRolesCaller rules = new MockRolesCaller(safe);

        // Never named: the Safe accepted the body, and the guardian named no treasury.
        address body = _bodyOf(guardianPk);
        bytes12 id = _grantOn(guardianPk, body);
        _accept(safe, body);
        assertEq(record.namedTreasuryOf(body), address(0));
        _assertRefuses(rules, id, TREASURY_NOT_NAMED);

        // Named but not accepted: the guardian named the Safe, and the Safe did not accept.
        address other = _bodyOf(guardianPk);
        bytes12 otherId = _grantOn(guardianPk, other);
        _nameBy(guardianPk, other, safe);
        assertFalse(record.hasAccepted(safe, other));
        _assertRefuses(rules, otherId, TREASURY_NOT_NAMED);

        // Accepted, it pays; the acceptance withdrawn, it stops at once.
        _accept(safe, other);
        _assertPasses(rules, otherId);
        vm.prank(safe);
        record.withdrawAcceptance(other);
        _assertRefuses(rules, otherId, TREASURY_NOT_NAMED);
    }

    function test_check_guardianIsTreasury() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();

        // A change of guardian to the Safe's own address: pending, the body still pays.
        _scheduleGuardianChange(body, guardianPk, safePk);
        _assertPasses(rules, id);

        // Completed in the factory, the Safe is the guardian: the wallet that approves the rules
        // would hold the money too. The treasury is still named and accepted.
        _completeGuardianChange(body);
        assertEq(_guardianInFactory(body), safe);
        assertEq(record.treasuryOf(body), safe);
        _assertRefuses(rules, id, GUARDIAN_IS_TREASURY);

        // Read at each payment: once the guardian moves on, the body pays again.
        _scheduleGuardianChange(body, safePk, otherGuardianPk);
        _completeGuardianChange(body);
        _assertPasses(rules, id);
    }

    function test_check_agentIsGuardian() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();
        _setKeyBy(guardianPk, body, agentKey);
        _assertPasses(rules, id);

        // A change of guardian to the agent's own key, completed in the factory: the agent would
        // hold its own guardian's powers.
        _scheduleGuardianChange(body, guardianPk, agentKeyPk);
        _completeGuardianChange(body);
        assertEq(_guardianInFactory(body), agentKey);
        assertEq(record.agentKeyOf(body), agentKey);
        _assertRefuses(rules, id, AGENT_IS_GUARDIAN);

        // Read at each payment: once the new guardian names another key, the body pays again.
        _setKeyBy(agentKeyPk, body, makeAddr("anotherAgentKey"));
        _assertPasses(rules, id);
    }

    /// The rule is that the agent's key is not the guardian, whichever side of the guardian's
    /// address the key is on: keys just below and just above the guardian's address both pass.
    function test_check_keyBesideTheGuardianPasses() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();
        address g = _guardianInFactory(body);
        assertEq(g, guardian);
        address[2] memory keys = [address(uint160(g) - 1), address(uint160(g) + 1)];
        for (uint256 i; i < keys.length; ++i) {
            _setKeyBy(guardianPk, body, keys[i]);
            assertEq(record.agentKeyOf(body), keys[i]);
            _assertPasses(rules, id);
        }
    }

    /// @dev Each rule is checked only once every rule before it holds. Every condition is stacked
    ///      on one body, from the last rule to the first, and each one added changes the answer to
    ///      its own reason.
    function test_check_reasonsComeInTheirOrder() public {
        // The agent's key is also the Safe's address here, so that one change of guardian makes
        // both rule 4 and rule 5 hold.
        address body = _bodyOf(guardianPk);
        bytes12 id = _grantOn(guardianPk, body);
        _setKeyBy(guardianPk, body, agentKey);
        _nameBy(guardianPk, body, agentKey);
        _accept(agentKey, body);
        MockRolesCaller rules = new MockRolesCaller(agentKey);
        _assertPasses(rules, id);

        // Rules 4 and 5: the guardian is the treasury, and the agent's key is the guardian.
        _scheduleGuardianChange(body, guardianPk, agentKeyPk);
        _completeGuardianChange(body);
        _assertRefuses(rules, id, GUARDIAN_IS_TREASURY);

        // Rule 3: the treasury withdraws its acceptance.
        vm.prank(agentKey);
        record.withdrawAcceptance(body);
        _assertRefuses(rules, id, TREASURY_NOT_NAMED);

        // Rule 2: the guardian starts a dissolution.
        vm.prank(agentKey);
        LegalBody(body).initiateDissolution();
        _assertRefuses(rules, id, BODY_NOT_ACTIVE);

        // Rule 1: the guardian removes the grant.
        _removeGrantBy(agentKeyPk, body, 0);
        _assertRefuses(rules, id, REMOVED);
    }

    function test_check_secondSafeCannotUseAnothersGrant() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();
        // Another legal body, with a grant and a treasury of its own, named and accepted.
        address otherBody = _bodyOf(otherGuardianPk);
        bytes12 otherId = _grantOn(otherGuardianPk, otherBody);
        _nameBy(otherGuardianPk, otherBody, otherSafe);
        _accept(otherSafe, otherBody);
        MockRolesCaller otherRules = new MockRolesCaller(otherSafe);
        _assertPasses(rules, id);
        _assertPasses(otherRules, otherId);

        // Each Safe's rule layer presents the other legal body's grant id: refused both ways.
        _assertRefuses(otherRules, id, TREASURY_NOT_NAMED);
        _assertRefuses(rules, otherId, TREASURY_NOT_NAMED);

        // The other Safe's own acceptance of the first body changes nothing: its guardian did not
        // name it.
        _accept(otherSafe, body);
        _assertRefuses(otherRules, id, TREASURY_NOT_NAMED);
    }

    // ------------------------------------------------------------------
    // A caller that is not a rule layer
    // ------------------------------------------------------------------

    function test_check_callerIsAPlainKey() public {
        (, bytes12 id,) = _paying();

        // A stranger, and the Safe's own key calling by itself: neither has an `avatar()`.
        _assertRefusesFrom(stranger, id, TREASURY_NOT_NAMED);
        _assertRefusesFrom(safe, id, TREASURY_NOT_NAMED);
    }

    function test_check_callerHasNoAvatar() public {
        (, bytes12 id,) = _paying();

        // Contracts with no `avatar()` and no fallback: the read reverts.
        _assertRefusesFrom(address(new MockForwarder()), id, TREASURY_NOT_NAMED);
        _assertRefusesFrom(address(record), id, TREASURY_NOT_NAMED);
    }

    function test_check_avatarReverts() public {
        _assertMisbehavingAvatarRefused(MockMisbehaving.Mode.Reverts);
    }

    function test_check_avatarReturns31Bytes() public {
        _assertMisbehavingAvatarRefused(MockMisbehaving.Mode.Returns31Bytes);
    }

    function test_check_avatarReturns64Bytes() public {
        _assertMisbehavingAvatarRefused(MockMisbehaving.Mode.Returns64Bytes);
    }

    function test_check_avatarReturnsAMegabyte() public {
        _assertMisbehavingAvatarRefused(MockMisbehaving.Mode.ReturnsAMegabyte);
    }

    function test_check_avatarWithDirtyHighBits() public {
        (, bytes12 id,) = _paying();
        _assertPassesFrom(address(new MockMisbehaving(MockMisbehaving.Mode.Word, _avatarWord())), id);

        // Exactly 32 bytes whose low 160 bits name the Safe, with a bit above them set.
        uint256 justAbove = _avatarWord() | (1 << 160);
        uint256 topBit = _avatarWord() | (1 << 255);
        _assertRefusesFrom(address(new MockMisbehaving(MockMisbehaving.Mode.Word, justAbove)), id, TREASURY_NOT_NAMED);
        _assertRefusesFrom(address(new MockMisbehaving(MockMisbehaving.Mode.Word, topBit)), id, TREASURY_NOT_NAMED);
    }

    /// @dev The call to `avatar()` takes all but 1/64 of the gas the record has, and burns it. The
    ///      record answers no with what is left.
    function test_check_avatarBurnsAllGas() public {
        (, bytes12 id,) = _paying();
        address burner = address(new MockMisbehaving(MockMisbehaving.Mode.BurnsAllGas, _avatarWord()));

        uint256 start = gasleft();
        _assertRefusesFromWith(burner, id, TREASURY_NOT_NAMED, BURN_GAS);
        assertGt(start - gasleft(), BURN_GAS * 9 / 10, "the avatar burnt nearly all the gas the record had");
    }

    /// @dev A megabyte `avatar()` never makes the record revert, at every gas amount from 100,000
    ///      to 8,000,000 in steps of 50,000: with too little the answer cannot be made and the read
    ///      fails, and with enough the answer is refused without being copied.
    function test_check_megabyteAvatarAtEveryGasAmount() public {
        (, bytes12 id,) = _paying();
        address caller = address(new MockMisbehaving(MockMisbehaving.Mode.ReturnsAMegabyte, _avatarWord()));
        _assertRefusedAtEveryGasAmount(caller, id, TREASURY_NOT_NAMED);
    }

    /// @dev An `avatar()` that burns all the gas it is given never makes the record answer
    ///      anything but the no. The read takes all but a 64th of the gas there is, and what is
    ///      left pays for the no once there is enough of it. Measured with solc 0.8.38 and slots
    ///      warm, as in this suite, the largest amount at which the record runs out of gas is
    ///      18,352; accounts the record finds cold raise that edge. A record that runs out of gas
    ///      fails closed: the payment does not pass. From 10,000 to 100,000 in steps of 500, each
    ///      step below 20,000 is the no or a revert with no data, and each from 20,000 up is the
    ///      no; from 100,000 to 8,000,000 in steps of 50,000, each is the no.
    function test_check_burningAvatarAtEveryGasAmount() public {
        (, bytes12 id,) = _paying();
        address caller = address(new MockMisbehaving(MockMisbehaving.Mode.BurnsAllGas, _avatarWord()));
        _assertRefusedOrOutOfGasAtLowGas(caller, id, TREASURY_NOT_NAMED);
        _assertRefusedAtEveryGasAmount(caller, id, TREASURY_NOT_NAMED);
    }

    /// @dev The record pays for the megabyte the caller makes, and not for a copy of it. `bare` is
    ///      the gas of the caller's megabyte `avatar()` read by the test with no copy of the answer:
    ///      through a getter that returns an address, Solidity copies the first 32 bytes alone. A
    ///      low-level call with its answer dropped would not do: Solidity copies the whole answer
    ///      even then. `used` is the gas of `check` asked by that same caller with full gas, and
    ///      a copy of the megabyte would make it about twice `bare`.
    function test_check_megabyteAnswerIsNotCopied() public {
        (, bytes12 id,) = _paying();
        address caller = address(new MockMisbehaving(MockMisbehaving.Mode.ReturnsAMegabyte, _avatarWord()));

        uint256 start = gasleft();
        address named = IAvatar(caller).avatar();
        uint256 bare = start - gasleft();
        assertEq(named, safe, "the megabyte starts with the word naming the Safe");

        bytes memory callData = _checkCall(id);
        vm.prank(caller);
        start = gasleft();
        (bool success, bytes memory answer) = address(record).staticcall(callData);
        uint256 used = start - gasleft();

        assertTrue(success, "check never reverts");
        (bool ok, bytes32 reason) = abi.decode(answer, (bool, bytes32));
        assertFalse(ok, "check: no");
        assertEq(reason, TREASURY_NOT_NAMED, "check: reason");
        emit log_named_uint("gas of the megabyte avatar() alone, answer not copied", bare);
        emit log_named_uint("gas of check asked by that caller", used);
        assertLt(used, bare + bare / 4, "the record does not copy the megabyte");
    }

    // ------------------------------------------------------------------
    // A legal body whose status() misbehaves
    // ------------------------------------------------------------------

    function test_check_statusMisbehaves() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();

        // Planted after the grant is recorded. A well-formed Active (word 0) still pays, so each
        // refusal below comes from the way the status is answered alone.
        _plantStatus(body, MockMisbehaving.Mode.Word, uint256(ILegalBody.Status.Active));
        _assertPasses(rules, id);

        _plantStatus(body, MockMisbehaving.Mode.Reverts, 0);
        _assertRefuses(rules, id, BODY_NOT_ACTIVE);
        _plantStatus(body, MockMisbehaving.Mode.Returns31Bytes, 0);
        _assertRefuses(rules, id, BODY_NOT_ACTIVE);
        _plantStatus(body, MockMisbehaving.Mode.Returns64Bytes, 0);
        _assertRefuses(rules, id, BODY_NOT_ACTIVE);
        _plantStatus(body, MockMisbehaving.Mode.ReturnsAMegabyte, 0);
        _assertRefuses(rules, id, BODY_NOT_ACTIVE);

        // The call to `status()` takes all but 1/64 of the gas the record has, and burns it.
        _plantStatus(body, MockMisbehaving.Mode.BurnsAllGas, 0);
        uint256 start = gasleft();
        _assertRefusesWith(rules, id, BODY_NOT_ACTIVE, BURN_GAS);
        assertGt(start - gasleft(), BURN_GAS * 9 / 10, "the status burnt nearly all the gas the record had");

        // A status a later version could add, after the three known ones, is not Active.
        _plantStatus(body, MockMisbehaving.Mode.Word, 3);
        _assertRefuses(rules, id, BODY_NOT_ACTIVE);
    }

    /// @dev A megabyte `status()` never makes the record revert, at every gas amount from 100,000
    ///      to 8,000,000 in steps of 50,000.
    function test_check_megabyteStatusAtEveryGasAmount() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();
        _plantStatus(body, MockMisbehaving.Mode.ReturnsAMegabyte, uint256(ILegalBody.Status.Active));
        _assertRefusedAtEveryGasAmount(address(rules), id, BODY_NOT_ACTIVE);
    }

    /// @dev A `status()` that burns all the gas it is given never makes the record answer
    ///      anything but the no. Measured once with slots warm, as in this suite, the largest
    ///      amount at which the record runs out of gas is 12,788; accounts the record finds cold
    ///      raise that edge. A record that runs out of gas fails closed: the payment does not pass.
    ///      From 10,000 to 100,000 in steps of 500, each step below 20,000 is the no or a revert
    ///      with no data, and each from 20,000 up is the no; from 100,000 to 8,000,000 in steps of
    ///      50,000, each is the no.
    function test_check_burningStatusAtEveryGasAmount() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();
        _plantStatus(body, MockMisbehaving.Mode.BurnsAllGas, uint256(ILegalBody.Status.Active));
        _assertRefusedOrOutOfGasAtLowGas(address(rules), id, BODY_NOT_ACTIVE);
        _assertRefusedAtEveryGasAmount(address(rules), id, BODY_NOT_ACTIVE);
    }

    /// @dev A call that reverts is no answer, even when its revert data is one word that would
    ///      read as the right answer.
    function test_check_revertWithAWordIsNotAnAnswer() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();
        _assertPasses(rules, id);

        // The body's `status()` reverts with the 32 bytes of zero, which would read as Active.
        vm.mockCallRevert(body, abi.encodeWithSelector(ILegalBody.status.selector), abi.encode(uint256(0)));
        _assertRefuses(rules, id, BODY_NOT_ACTIVE);
        vm.clearMockedCalls();
        _assertPasses(rules, id);

        // The rule layer's `avatar()` reverts with the 32 bytes naming the Safe.
        vm.mockCallRevert(address(rules), abi.encodeWithSelector(IAvatar.avatar.selector), abi.encode(safe));
        _assertRefuses(rules, id, TREASURY_NOT_NAMED);
    }

    // ------------------------------------------------------------------
    // What the record does not read
    // ------------------------------------------------------------------

    function test_check_disavowedBodyStillPays() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();
        _assertPasses(rules, id);

        vm.prank(novi);
        factory.disavowLegalBody(body, "created with a stolen key");
        assertFalse(factory.isLegalBody(body), "the factory's owner took the body back");
        _assertPasses(rules, id);
    }

    function test_check_ignoresTheIdentityLink() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();

        // The identity's owner points the identity at the body: linked.
        bytes memory pointer = factory.encodePointer(body);
        vm.prank(idOwner);
        registry.setMetadata(agentId, "legalBody", pointer);
        assertEq(factory.linkedLegalBody(agentId), body, "linked");
        _assertPasses(rules, id);

        // The identity moves to another owner: no longer linked, and the body still pays.
        address newOwner = makeAddr("newOwner");
        vm.prank(idOwner);
        registry.transferFrom(idOwner, newOwner, agentId);
        assertEq(factory.linkedLegalBody(agentId), address(0), "not linked once the identity moved");
        _assertPasses(rules, id);
    }

    // ------------------------------------------------------------------
    // Time edges, with no transaction in between
    // ------------------------------------------------------------------

    function test_check_waitingTextAtItsStartSecond() public {
        address body = _bodyOf(guardianPk);
        _nameBy(guardianPk, body, safe);
        _accept(safe, body);
        MockRolesCaller rules = new MockRolesCaller(safe);
        uint256 t0 = _now();
        uint256 start = t0 + 7 days;
        uint256 end = start + 30 days;
        bytes12 id = _setGrantBy(guardianPk, body, 0, _publish(GRANT_TEXT), _at(start), _at(end));

        // Only the clock moves.
        _assertRefuses(rules, id, NOT_STARTED);
        vm.warp(start - 1);
        _assertRefuses(rules, id, NOT_STARTED);
        vm.warp(start);
        _assertPasses(rules, id);
        vm.warp(end);
        _assertPasses(rules, id);
        vm.warp(end + 1);
        _assertRefuses(rules, id, ENDED);
    }

    /// @dev The text of grant `id` that has started now, and whether another one waits.
    function _textNow(bytes12 id) internal view returns (bytes32 text, bool waiting) {
        (,,, text,,, waiting,,,) = record.grantOf(id);
    }

    /// @dev A text that waits to replace the one in force takes its place at its exact start
    ///      second, with no transaction in between: one second before, the text in force still
    ///      answers; from that second the waiting text does, and its own end applies, though the
    ///      text it replaced ran longer.
    function test_check_replacementTextAtItsStartSecond() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();
        bytes32 first = _publish(GRANT_TEXT);
        bytes32 replacement = _publish(NARROWER_TEXT);
        uint256 t0 = _now();
        uint256 start = t0 + 7 days;
        uint256 end = start + 1 days;
        assertLt(end, t0 + GRANT_TERM, "the text in force runs past the replacement's end");
        _setGrantBy(guardianPk, body, 0, replacement, _at(start), _at(end));

        // Only the clock moves.
        _assertPasses(rules, id);
        (bytes32 text, bool waiting) = _textNow(id);
        assertEq(text, first, "now: the first text");
        assertTrue(waiting, "now: the replacement waits");

        vm.warp(start - 1);
        _assertPasses(rules, id);
        (text, waiting) = _textNow(id);
        assertEq(text, first, "one second before: the first text");
        assertTrue(waiting, "one second before: the replacement still waits");

        vm.warp(start);
        _assertPasses(rules, id);
        (text, waiting) = _textNow(id);
        assertEq(text, replacement, "at its start second: the replacement");
        assertFalse(waiting, "at its start second: nothing waits");

        vm.warp(end);
        _assertPasses(rules, id);
        vm.warp(end + 1);
        _assertRefuses(rules, id, ENDED);
    }

    function test_check_pausedInTheSameBlock() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();
        vm.warp(_now() + 1 days);
        vm.roll(vm.getBlockNumber() + 1);
        uint256 blockNumber = vm.getBlockNumber();
        uint256 second = _now();
        _assertPasses(rules, id);

        // The guardian pauses the grant: the same text, no start, an end of zero.
        _setGrantBy(guardianPk, body, 0, _publish(GRANT_TEXT), 0, 0);

        // The same block and the same second: the next payment is refused.
        assertEq(vm.getBlockNumber(), blockNumber, "same block");
        assertEq(_now(), second, "same second");
        _assertRefuses(rules, id, ENDED);
    }

    // ------------------------------------------------------------------
    // The payment's own arguments
    // ------------------------------------------------------------------

    /// @dev The six arguments before `extra` describe the payment, which the Safe's own rules
    ///      judge. Whatever they are, the answer is the one given with all of them zero: a yes for
    ///      a grant in force, and the same no for a removed one.
    function test_check_ignoresItsOtherArguments(
        address to,
        uint256 value,
        bytes memory data,
        uint8 operation,
        uint256 location,
        uint256 size
    ) public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();
        bytes12 removed = _grantOn(guardianPk, body);
        _removeGrantBy(guardianPk, body, 1);

        (bool ok, bytes32 reason) = _checkFrom(
            address(rules), abi.encodeCall(ICustomCondition.check, (to, value, data, operation, location, size, id)), gasleft()
        );
        (bool zeroOk, bytes32 zeroReason) = _ask(rules, id, gasleft());
        assertTrue(ok && zeroOk, "a yes either way");
        assertEq(reason, zeroReason);

        (ok, reason) = _checkFrom(
            address(rules),
            abi.encodeCall(ICustomCondition.check, (to, value, data, operation, location, size, removed)),
            gasleft()
        );
        assertFalse(ok);
        assertEq(reason, REMOVED);
    }

    // ------------------------------------------------------------------
    // Gas
    // ------------------------------------------------------------------

    /// @dev Logs the gas of a passing check, called by the rule layer as Zodiac Roles calls it, and
    ///      bounds it. `vm.cool` before the call makes the storage slots of the record, the
    ///      factory, the legal body, its code and the rule layer cold again. It leaves those five
    ///      accounts warm, so the number logged is about 12,500 gas below a call that finds them
    ///      all cold (2,500 more each). Measured with `--isolate`: the four accounts the record
    ///      calls are then cold, and the record, the call's destination, is warm.
    function test_check_gas() public {
        (address body, bytes12 id, MockRolesCaller rules) = _paying();
        _setKeyBy(guardianPk, body, agentKey);
        bytes memory callData = _checkCall(id);

        vm.cool(address(record));
        vm.cool(address(factory));
        vm.cool(body);
        vm.cool(address(impl));
        vm.cool(address(rules));
        vm.prank(address(rules));
        uint256 start = gasleft();
        (bool success, bytes memory answer) = address(record).staticcall(callData);
        uint256 used = start - gasleft();

        assertTrue(success);
        (bool ok, bytes32 reason) = abi.decode(answer, (bool, bytes32));
        assertTrue(ok, "check: yes");
        assertEq(reason, bytes32(0));
        emit log_named_uint(
            "gas of a passing check (slots cold, accounts warm; under --isolate the accounts it calls are cold)", used
        );
        assertLt(used, 60_000, "a passing check costs under 60,000 gas");
    }
}
