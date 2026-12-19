// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {LegalBody} from "../../src/LegalBody.sol";
import {LegalBodyFactory} from "../../src/LegalBodyFactory.sol";
import {TreasuryRecord} from "../../src/TreasuryRecord.sol";
import {LegalBodyFactoryTestBase} from "../LegalBodyFactory.t.sol";
import {MockERC1271Wallet} from "../mocks/MockERC1271Wallet.sol";
import {MockForwarder} from "../mocks/MockForwarder.sol";

/// @dev The shared fixture of the treasury record's suites: the legal body factory's fixture, and
///      the record deployed on that real factory. It makes bodies whose guardian is a plain key, a
///      contract account with no signing feature, or an ERC-1271 wallet; signs the guardian's
///      messages to the record; sends the usual writes; and completes a change of guardian in the
///      factory.
abstract contract TreasuryTestBase is LegalBodyFactoryTestBase {
    TreasuryRecord internal record;

    /// @dev The key behind the ERC-1271 guardian that `_bodyOf1271Guardian` makes.
    uint256 internal walletSignerPk = 0x1271;

    /// @dev The words of every change of guardian these suites complete.
    string internal constant GUARDIAN_CHANGE_STATEMENT =
        "The guardian of this legal body changes to the new wallet, which takes it under the Charter now in force.";

    /// @dev How many bodies the helpers below have made. Each body gets a link deadline of its
    ///      own, so two bodies made in one second never share a link digest, and so an address.
    uint256 internal bodiesMade;

    function setUp() public virtual override {
        super.setUp();
        record = new TreasuryRecord(address(factory));
    }

    // ------------------------------------------------------------------
    // Time
    // ------------------------------------------------------------------

    /// @dev The time now, read through the cheatcode: under the IR pipeline the optimizer may
    ///      reuse a `block.timestamp` read from before a `vm.warp`.
    function _now() internal view returns (uint256) {
        return vm.getBlockTimestamp();
    }

    function _deadline() internal view returns (uint256) {
        return _now() + 1 hours;
    }

    // ------------------------------------------------------------------
    // Bodies
    // ------------------------------------------------------------------

    /// @dev The next link deadline of a body these helpers make.
    function _nextLinkDeadline() internal returns (uint256) {
        return _now() + 1 hours + bodiesMade++;
    }

    /// @dev A new body of the fixture's identity whose guardian is `vm.addr(pk)`, which adopts it.
    function _bodyOf(uint256 pk) internal returns (address body) {
        LegalBodyFactory.Link memory link = _linkOf(agentId, vm.addr(pk), DELAY, OA, _nextLinkDeadline());
        body = _createFrom(link, _signLinkOf(ownerPk, link), pk);
    }

    /// @dev A new body whose guardian is a `MockForwarder`: a contract account with no ERC-1271,
    ///      which approves only by calling. The test contract owns the forwarder, so it calls
    ///      through it. Clears every mocked call (see `_createForCallOnlyGuardian`).
    function _bodyOfContractGuardian() internal returns (address body, MockForwarder wallet) {
        wallet = new MockForwarder();
        body = _createForCallOnlyGuardian(address(wallet), _nextLinkDeadline());
    }

    /// @dev A new body whose guardian is a `MockERC1271Wallet` that answers for
    ///      `walletSignerPk`'s signatures.
    function _bodyOf1271Guardian() internal returns (address body, MockERC1271Wallet wallet) {
        wallet = new MockERC1271Wallet(vm.addr(walletSignerPk));
        LegalBodyFactory.Link memory link = _linkOf(agentId, address(wallet), DELAY, OA, _nextLinkDeadline());
        body = _createFrom(link, _signLinkOf(ownerPk, link), walletSignerPk);
    }

    /// @dev The guardian the factory records for `body` now.
    function _guardianInFactory(address body) internal view returns (address g) {
        (g,,) = factory.bodyRecord(body);
    }

    // ------------------------------------------------------------------
    // The guardian's messages to the record
    // ------------------------------------------------------------------

    /// @dev `pk`'s signature naming `treasury` for `body`, over the body's record nonce now.
    function _signNaming(uint256 pk, address body, address treasury, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        return _sign(pk, record.treasuryNamingDigest(body, treasury, record.recordNonce(body), deadline));
    }

    /// @dev `pk`'s signature naming `key` as `body`'s agent key, over the body's record nonce now.
    function _signAgentKey(uint256 pk, address body, address key, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        return _sign(pk, record.agentKeyDigest(body, key, record.recordNonce(body), deadline));
    }

    /// @dev `pk` signs the naming of `treasury` for `body`; a stranger sends it.
    function _nameBy(uint256 pk, address body, address treasury) internal {
        uint256 d = _deadline();
        bytes memory sig = _signNaming(pk, body, treasury, d);
        vm.prank(stranger);
        record.setTreasury(body, treasury, d, sig);
    }

    /// @dev `pk` signs `key` as `body`'s agent key; a stranger sends it.
    function _setKeyBy(uint256 pk, address body, address key) internal {
        uint256 d = _deadline();
        bytes memory sig = _signAgentKey(pk, body, key, d);
        vm.prank(stranger);
        record.setAgentKey(body, key, d, sig);
    }

    /// @dev `treasury` accepts `body` by its own call.
    function _accept(address treasury, address body) internal {
        vm.prank(treasury);
        record.acceptLegalBody(body);
    }

    // ------------------------------------------------------------------
    // Grants
    // ------------------------------------------------------------------

    /// @dev The words of the default grant.
    string internal constant GRANT_TEXT =
        "The agent may pay its suppliers up to 500 USDC a month from the treasury, for the work of this company.";
    /// @dev Narrower words for the same grant: the default with 100 USDC.
    string internal constant NARROWER_TEXT =
        "The agent may pay its suppliers up to 100 USDC a month from the treasury, for the work of this company.";
    /// @dev The words the guardian's wallet shows for every grant these suites record.
    string internal constant GRANT_STATEMENT =
        "I approve this grant for the agent of this legal body. Its words are published in the record.";
    /// @dev How long the default grant runs from the moment it is recorded.
    uint256 internal constant GRANT_TERM = 90 days;

    /// @dev Publishes `words` in the record's store and returns their fingerprint. Words already
    ///      published return the same fingerprint.
    function _publish(string memory words) internal returns (bytes32 fingerprint) {
        fingerprint = record.publish(bytes(words));
    }

    /// @dev `pk`'s signature over grant `number` of `body` with these fields, over the body's
    ///      record nonce now.
    function _signGrant(
        uint256 pk,
        string memory statement,
        address body,
        uint256 number,
        bytes32 text,
        uint64 from,
        uint64 until,
        uint256 deadline
    ) internal view returns (bytes memory) {
        return _sign(
            pk, record.grantDigest(statement, body, number, text, from, until, record.recordNonce(body), deadline)
        );
    }

    /// @dev `pk`'s signature removing grant `number` of `body`, over the body's record nonce now.
    function _signRemoval(uint256 pk, address body, uint256 number, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        return _sign(pk, record.grantRemovalDigest(body, number, record.recordNonce(body), deadline));
    }

    /// @dev `pk` signs grant `number` of `body` with `text`, `from`, `until` and the default
    ///      statement; a stranger sends it. Returns the grant's id.
    function _setGrantBy(uint256 pk, address body, uint256 number, bytes32 text, uint64 from, uint64 until)
        internal
        returns (bytes12 id)
    {
        uint256 d = _deadline();
        bytes memory sig = _signGrant(pk, GRANT_STATEMENT, body, number, text, from, until, d);
        vm.prank(stranger);
        id = record.setGrant(body, number, text, from, until, GRANT_STATEMENT, d, sig);
    }

    /// @dev `pk` signs the removal of grant `number` of `body`; a stranger sends it.
    function _removeGrantBy(uint256 pk, address body, uint256 number) internal {
        uint256 d = _deadline();
        bytes memory sig = _signRemoval(pk, body, number, d);
        vm.prank(stranger);
        record.removeGrant(body, number, d, sig);
    }

    /// @dev `pk` records the default grant as the next grant of `body`, in force from now for
    ///      `GRANT_TERM`; a stranger sends it. Returns the grant's id.
    function _grantOn(uint256 pk, address body) internal returns (bytes12 id) {
        // Safe: the suites' clock is near 1.7e9 seconds, far inside 64 bits.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 until = uint64(_now() + GRANT_TERM);
        id = _setGrantBy(pk, body, record.grantCount(body), _publish(GRANT_TEXT), 0, until);
    }

    /// @dev A new body of the fixture's guardian, with the default grant recorded as its grant 0
    ///      by the guardian's signature. Returns the grant's id; `_bodyOfGrant` reads its body.
    function _grant() internal returns (bytes12 id) {
        id = _grantOn(guardianPk, _bodyOf(guardianPk));
    }

    /// @dev The legal body the record holds under the grant id `id`, zero when none.
    function _bodyOfGrant(bytes12 id) internal view returns (address body) {
        (body,,,,,,,,,) = record.grantOf(id);
    }

    // ------------------------------------------------------------------
    // The agent's acts
    // ------------------------------------------------------------------

    /// @dev The wallet holding the identity `identity` writes the pointer to `body` under it, as
    ///      `LegalBodyRelink.t.sol` does. The factory's `linkedLegalBody(identity)` then answers
    ///      `body` while every other condition of the link holds.
    function _point(uint256 identity, address body) internal {
        bytes memory pointer = factory.encodePointer(body);
        address holder = registry.ownerOf(identity);
        vm.prank(holder);
        registry.setMetadata(identity, "legalBody", pointer);
    }

    /// @dev `pk`'s signature of `act` under the grant `id`: its signature over the record's
    ///      `actDigest(id, act)`.
    function _signAct(uint256 pk, bytes12 id, bytes32 act) internal view returns (bytes memory) {
        return _sign(pk, record.actDigest(id, act));
    }

    /// @dev The digest of `act` under grant `number` of `body` and the text `text`, built here
    ///      and not asked of the record: the typed message
    ///      `Act(address legalBody,uint256 grant,bytes32 text,bytes32 act)` under the record's
    ///      signing name. For any text; the record's own `actDigest` gives only the last text
    ///      that has started.
    function _actDigestOf(address body, uint256 number, bytes32 text, bytes32 act) internal view returns (bytes32) {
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
        bytes32 message = keccak256(abi.encode(typeHash, body, number, text, act));
        return keccak256(abi.encodePacked("\x19\x01", domain, message));
    }

    /// @dev `pk`'s signature of `act` under grant `number` of `body` and the text `text`, over
    ///      `_actDigestOf`: for any text, where `actDigest` gives only the last that has started.
    function _signActUnder(uint256 pk, address body, uint256 number, bytes32 text, bytes32 act)
        internal
        view
        returns (bytes memory)
    {
        return _sign(pk, _actDigestOf(body, number, text, act));
    }

    /// @dev A new body of the fixture's guardian whose agent can act: the fixture's identity
    ///      points at it, so the factory's `linkedLegalBody` answers it; its guardian recorded
    ///      the default grant as its grant 0, by signature; and its guardian named the fixture's
    ///      `agentKey` as its agent's key, by signature. Returns the body and the grant's id. The
    ///      identity points at one body at a time, so a body it pointed at before is no longer
    ///      linked.
    function _linkedBodyWithGrantAndKey() internal returns (address body, bytes12 id) {
        body = _bodyOf(guardianPk);
        _point(agentId, body);
        assertEq(factory.linkedLegalBody(agentId), body, "the factory links the body");
        id = _grantOn(guardianPk, body);
        _setKeyBy(guardianPk, body, agentKey);
    }

    // ------------------------------------------------------------------
    // The record's thread and logs
    // ------------------------------------------------------------------

    /// @dev The topic an indexed `account` takes in a log.
    function _topic(address account) internal pure returns (bytes32) {
        return bytes32(uint256(uint160(account)));
    }

    /// @dev `body`'s thread in the record: its count of guardian writes and the block of the last.
    function _thread(address body) internal view returns (uint64 count, uint64 lastBlock) {
        return record.thread(body);
    }

    /// @dev `log` is `Recorded(body, number, previousBlock)` from the record.
    function _assertRecorded(Vm.Log memory log, address body, uint64 number, uint64 previousBlock) internal view {
        assertEq(log.emitter, address(record), "Recorded: emitter");
        assertEq(log.topics.length, 3, "Recorded: topics");
        assertEq(log.topics[0], TreasuryRecord.Recorded.selector, "Recorded: selector");
        assertEq(log.topics[1], _topic(body), "Recorded: legal body");
        assertEq(log.topics[2], bytes32(uint256(number)), "Recorded: number");
        assertEq(log.data, abi.encode(previousBlock), "Recorded: previous block");
    }

    /// @dev `log` is an event of the record with three indexed addresses and no data.
    function _assertThreeAddresses(Vm.Log memory log, bytes32 selector, address a, address b, address c)
        internal
        view
    {
        assertEq(log.emitter, address(record), "event: emitter");
        assertEq(log.topics.length, 4, "event: topics");
        assertEq(log.topics[0], selector, "event: selector");
        assertEq(log.topics[1], _topic(a), "event: first address");
        assertEq(log.topics[2], _topic(b), "event: second address");
        assertEq(log.topics[3], _topic(c), "event: third address");
        assertEq(log.data.length, 0, "event: no data");
    }

    /// @dev `log` is an event of the record with two indexed addresses and no data.
    function _assertTwoAddresses(Vm.Log memory log, bytes32 selector, address a, address b) internal view {
        assertEq(log.emitter, address(record), "event: emitter");
        assertEq(log.topics.length, 3, "event: topics");
        assertEq(log.topics[0], selector, "event: selector");
        assertEq(log.topics[1], _topic(a), "event: first address");
        assertEq(log.topics[2], _topic(b), "event: second address");
        assertEq(log.data.length, 0, "event: no data");
    }

    /// @dev The logs of one guardian write: exactly `Recorded(body, number, previousBlock)`, then
    ///      the write's own event `selector(body, previous, next)`.
    function _assertWriteLogs(
        Vm.Log[] memory logs,
        bytes32 selector,
        address body,
        address previous,
        address next,
        uint64 number,
        uint64 previousBlock
    ) internal view {
        assertEq(logs.length, 2, "one record and one event");
        _assertRecorded(logs[0], body, number, previousBlock);
        _assertThreeAddresses(logs[1], selector, body, previous, next);
    }

    // ------------------------------------------------------------------
    // A change of guardian in the factory
    // ------------------------------------------------------------------

    /// @dev `currentPk`'s key and `nextPk`'s key each sign the change of `body`'s guardian to
    ///      `vm.addr(nextPk)`; a stranger sends both. Returns when the change can complete.
    function _scheduleGuardianChange(address body, uint256 currentPk, uint256 nextPk)
        internal
        returns (uint256 executableAt)
    {
        address next = vm.addr(nextPk);
        uint256 d = _deadline();
        bytes32 digest = factory.guardianChangeDigest(
            GUARDIAN_CHANGE_STATEMENT,
            body,
            vm.addr(currentPk),
            next,
            LegalBody(body).operatingAgreementHash(),
            factory.guardianNonce(body),
            d
        );
        bytes memory currentSig = _sign(currentPk, digest);
        bytes memory nextSig = _sign(nextPk, digest);
        vm.prank(stranger);
        factory.scheduleGuardianChange(body, next, GUARDIAN_CHANGE_STATEMENT, d, currentSig, nextSig);
        (, uint64 at,,) = factory.pendingGuardianChange(body);
        executableAt = at;
    }

    /// @dev Waits until the change pending on `body` can complete, and a stranger completes it.
    function _completeGuardianChange(address body) internal {
        (, uint64 at,,) = factory.pendingGuardianChange(body);
        vm.warp(at);
        vm.prank(stranger);
        factory.executeGuardianChange(body);
    }
}
