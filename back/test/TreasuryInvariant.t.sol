// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AgentReceiver} from "../src/AgentReceiver.sol";
import {LegalBody} from "../src/LegalBody.sol";
import {LegalBodyFactory} from "../src/LegalBodyFactory.sol";
import {TreasuryRecord} from "../src/TreasuryRecord.sol";
import {MockForwarder} from "./mocks/MockForwarder.sol";
import {MockGatewayWallet} from "./mocks/MockGatewayWallet.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";
import {AgentReceiverTestBase} from "./AgentReceiverFactory.t.sol";

/// @dev A treasury that also takes the chain's own coin: a `MockForwarder`, owned by the account
///      that deploys it, with a `receive`. A plain `MockForwarder` has none, so a sweep's coin
///      step to it fails and the coin stays in the receiving contract.
contract CoinTreasury is MockForwarder {
    receive() external payable {}
}

/// @dev Drives random sequences over three legal bodies of two guardians, two treasuries (one of
///      which takes the chain's coin), one receiving contract per legal body, the mock Gateway,
///      four strangers and two agent keys. Inputs are bounded so most calls can succeed; a call
///      that reverts is swallowed, so the engine keeps exploring, and only a call that passed is
///      counted.
///      The guardian's four writes on the record go through `_send`, by the guardian's own call
///      or by its signature a stranger sends; each one counted is one approval and one entry in
///      the legal body's thread. Every action snapshots each legal body's naming, agent key and
///      grants, every text of every grant included, before and after: a guardian write may change
///      its own legal body only, and every other action none. Each sweep checks that what left
///      the receiving contract arrived at the treasury the record named at that moment.
///      A change of guardian is completed in the factory, and the handler follows it, so the
///      writes after it sign with the new key and the old key is a stranger to that legal body.
contract TreasuryHandler is Test {
    /// @dev What the test contract hands the handler.
    struct Setup {
        TreasuryRecord record;
        LegalBodyFactory factory;
        MockUSDC usdc;
        MockGatewayWallet gatewayWallet;
        address[] bodies;
        uint256[] guardianPks;
        AgentReceiver[] receivers;
        bytes32[] texts;
        uint256[] strangerPks;
        uint256[] agentKeyPks;
        uint256[] newGuardianPks;
    }

    /// @dev A receiving contract's and its treasury's balances, read before and after a sweep.
    struct Balances {
        address treasury;
        uint256 receiverUsdc;
        uint256 receiverOther;
        uint256 receiverCoin;
        uint256 treasuryUsdc;
        uint256 treasuryOther;
        uint256 treasuryCoin;
    }

    TreasuryRecord public record;
    LegalBodyFactory public factory;
    MockUSDC public usdc;
    /// @dev A token other than USDC, which only `sweepToken` moves.
    MockUSDC public otherToken;
    MockGatewayWallet public gatewayWallet;

    /// @dev The most grants a legal body gets, and the most texts a grant gets, in one run: they
    ///      bound the cost of the snapshot every action takes.
    uint256 internal constant MAX_GRANTS = 4;
    uint256 internal constant MAX_VERSIONS = 8;
    /// @dev The words the guardian's wallet shows for every grant, and for every change of
    ///      guardian, this handler signs.
    string internal constant STATEMENT =
        "I approve this grant for the agent of this legal body. Its words are published in the record.";
    string internal constant CHANGE_STATEMENT =
        "The guardian of this legal body changes to the new wallet, which takes it under the Charter now in force.";

    address[] public bodies;
    /// @dev Treasury 0 is a plain `MockForwarder`; treasury 1 is a `CoinTreasury`.
    MockForwarder[] public treasuries;
    bytes32[] internal texts;
    uint256[] internal strangerPks;
    uint256[] internal agentKeyPks;
    uint256[] internal newGuardianPks;
    /// @dev Every key of the run: the strangers, the guardians of both lists and the agent keys.
    ///      None of their accounts may ever hold more money than at the start.
    uint256[] internal everyPk;

    mapping(address body => AgentReceiver) public receiverOf;
    /// @dev The key of each legal body's guardian now, following every completed change.
    mapping(address body => uint256) public guardianPkOf;
    /// @dev The guardian writes on each legal body that passed, and the block of the last.
    mapping(address body => uint256) public guardianWrites;
    mapping(address body => uint64) public lastWriteBlock;
    /// @dev Every grant removed, when, and how many texts it had then.
    bytes12[] public removedIds;
    mapping(bytes12 id => uint48) public removedAtOf;
    mapping(bytes12 id => uint256) public versionsAtRemoval;
    /// @dev Each watched account's balances at the start.
    mapping(address account => uint256) public startUsdc;
    mapping(address account => uint256) public startOther;
    mapping(address account => uint256) public startCoin;

    /// @dev Everything ever sent to a receiving contract or credited to it at the Gateway.
    uint256 public fundedUsdc;
    uint256 public fundedOther;
    uint256 public fundedCoin;

    // Ghost flags.
    bool public changedOutsideAGuardianWrite;
    bool public changedAnotherBody;
    bool public sweptElsewhere;
    /// @dev A removal passed on a grant already removed.
    bool public removedAgain;

    /// @dev The last guardian write that passed by a signature: the call a stranger replays.
    bytes internal lastSignedCall;

    // Successful calls per action.
    uint256 public setTreasurySignedOk;
    uint256 public setTreasuryDirectOk;
    uint256 public acceptOk;
    uint256 public withdrawAcceptanceOk;
    uint256 public setAgentKeyOk;
    uint256 public grantNowOk;
    uint256 public grantLaterOk;
    uint256 public grantPauseOk;
    uint256 public removeGrantOk;
    uint256 public fundUsdcOk;
    uint256 public fundOtherOk;
    uint256 public fundCoinOk;
    uint256 public fundGatewayOk;
    uint256 public sweepOk;
    /// @dev Sweeps whose coin step moved coin to the treasury.
    uint256 public coinSweptOk;
    uint256 public sweepTokenOk;
    uint256 public startExitOk;
    uint256 public finishExitOk;
    uint256 public warpOk;
    uint256 public changeGuardianOk;
    /// @dev A stranger's attempts, and those that passed, which must stay none.
    uint256 public strangerWriteTried;
    uint256 public strangerWriteOk;

    constructor(Setup memory s) {
        record = s.record;
        factory = s.factory;
        usdc = s.usdc;
        gatewayWallet = s.gatewayWallet;
        otherToken = new MockUSDC();
        treasuries.push(new MockForwarder());
        treasuries.push(new CoinTreasury());
        texts = s.texts;
        strangerPks = s.strangerPks;
        agentKeyPks = s.agentKeyPks;
        newGuardianPks = s.newGuardianPks;
        for (uint256 i; i < s.bodies.length; ++i) {
            bodies.push(s.bodies[i]);
            receiverOf[s.bodies[i]] = s.receivers[i];
            guardianPkOf[s.bodies[i]] = s.guardianPks[i];
        }
        for (uint256 i; i < s.strangerPks.length; ++i) {
            _watch(s.strangerPks[i]);
        }
        for (uint256 i; i < s.guardianPks.length; ++i) {
            _watch(s.guardianPks[i]);
        }
        for (uint256 i; i < s.newGuardianPks.length; ++i) {
            _watch(s.newGuardianPks[i]);
        }
        for (uint256 i; i < s.agentKeyPks.length; ++i) {
            _watch(s.agentKeyPks[i]);
        }
    }

    /// @dev Adds `pk` to the run's keys, once, and keeps its account's balances at the start.
    function _watch(uint256 pk) internal {
        for (uint256 i; i < everyPk.length; ++i) {
            if (everyPk[i] == pk) return;
        }
        everyPk.push(pk);
        address account = vm.addr(pk);
        startUsdc[account] = usdc.balanceOf(account);
        startOther[account] = otherToken.balanceOf(account);
        startCoin[account] = account.balance;
    }

    function bodyCount() external view returns (uint256) {
        return bodies.length;
    }

    function removedCount() external view returns (uint256) {
        return removedIds.length;
    }

    function watchedCount() external view returns (uint256) {
        return everyPk.length;
    }

    /// @dev Watched account `i`.
    function watched(uint256 i) external view returns (address) {
        return vm.addr(everyPk[i]);
    }

    // ------------------------------------------------------------------
    // The snapshot
    // ------------------------------------------------------------------

    /// @dev A hash of what only `b`'s guardian may change on the record: its naming, its agent's
    ///      key, how many grants it has, and for each grant its removal and every text it has,
    ///      with each text's start, end and approver.
    function _stateOf(address b) internal view returns (bytes32 h) {
        uint32 count = record.grantCount(b);
        h = keccak256(abi.encode(record.namedTreasuryOf(b), record.agentKeyOf(b), count));
        for (uint256 n; n < count; ++n) {
            bytes12 id = record.grantId(b, n);
            (,, uint48 removedAt,,,,,,,) = record.grantOf(id);
            uint256 versions = record.grantVersionCount(id);
            h = keccak256(abi.encode(h, removedAt, versions));
            for (uint256 i; i < versions; ++i) {
                TreasuryRecord.Version memory v = record.grantVersion(id, i);
                h = keccak256(abi.encode(h, v.text, v.from, v.until, v.approvedBy));
            }
        }
    }

    function _states() internal view returns (bytes32[] memory s) {
        s = new bytes32[](bodies.length);
        for (uint256 i; i < bodies.length; ++i) {
            s[i] = _stateOf(bodies[i]);
        }
    }

    /// @dev Snapshots every legal body before the action; afterwards flags a change on any legal
    ///      body but `mayChange`: a change across an action that is no guardian write when
    ///      `mayChange` is zero, and a guardian write that changed another legal body otherwise.
    modifier tracked(address mayChange) {
        bytes32[] memory before = _states();
        _;
        bytes32[] memory afterwards = _states();
        for (uint256 i; i < bodies.length; ++i) {
            if (before[i] == afterwards[i] || bodies[i] == mayChange) continue;
            if (mayChange == address(0)) changedOutsideAGuardianWrite = true;
            else changedAnotherBody = true;
        }
    }

    // ------------------------------------------------------------------
    // Picking
    // ------------------------------------------------------------------

    function _body(uint256 seed) internal view returns (address) {
        return bodies[seed % bodies.length];
    }

    function _guardian(address b) internal view returns (address) {
        return vm.addr(guardianPkOf[b]);
    }

    function _stranger(uint256 seed) internal view returns (address) {
        return vm.addr(strangerPks[seed % strangerPks.length]);
    }

    /// @dev Any watched account: a stranger, a guardian or an agent key.
    function _someone(uint256 seed) internal view returns (address) {
        return vm.addr(everyPk[seed % everyPk.length]);
    }

    /// @dev A key of the run that is not `b`'s guardian now. The keys differ, so the next one in
    ///      the list differs from the guardian's.
    function _notTheGuardian(uint256 seed, address b) internal view returns (uint256 pk) {
        pk = everyPk[seed % everyPk.length];
        if (pk == guardianPkOf[b]) pk = everyPk[(seed % everyPk.length + 1) % everyPk.length];
    }

    /// @dev The time now, read through the cheatcode: under the IR pipeline the optimizer may
    ///      reuse a `block.timestamp` read from before a `vm.warp`.
    function _now() internal view returns (uint256) {
        return vm.getBlockTimestamp();
    }

    function _deadline() internal view returns (uint256) {
        return _now() + 1 hours;
    }

    function _u64(uint256 t) internal pure returns (uint64) {
        // Safe: every time this handler builds is far below 2^48.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(t);
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    // ------------------------------------------------------------------
    // The guardian's writes on the record
    // ------------------------------------------------------------------

    /// @dev Sends `call_` to the record from `sender`; whether it passed.
    function _send(address sender, bytes memory call_) internal returns (bool ok) {
        vm.prank(sender);
        (ok,) = address(record).call(call_);
    }

    /// @dev The sender of a guardian write on `b`: the guardian itself for a direct call, else a
    ///      stranger that carries the guardian's signature.
    function _sender(address b, bool signed, uint256 seed) internal view returns (address) {
        return signed ? _stranger(seed) : _guardian(b);
    }

    /// @dev After a guardian write on `b` passed: one more in its count, at this block; and, when
    ///      it was signed, the call a stranger may replay.
    function _guardianWrote(address b, bool signed, bytes memory call_) internal {
        guardianWrites[b] += 1;
        // Safe: block numbers in a test run are far below 2^64.
        // forge-lint: disable-next-line(unsafe-typecast)
        lastWriteBlock[b] = uint64(vm.getBlockNumber());
        if (signed) lastSignedCall = call_;
    }

    /// The guardian names treasury 0 or 1, or clears the naming for one seed in three: by its own
    /// call for an even mode seed, by its signature a stranger sends for an odd one.
    function setTreasury(uint256 bodySeed, uint256 treasurySeed, uint256 modeSeed) external tracked(_body(bodySeed)) {
        address b = _body(bodySeed);
        address t = treasurySeed % 3 == 2 ? address(0) : address(treasuries[treasurySeed % 3]);
        uint256 d = _deadline();
        bool signed = modeSeed % 2 == 1;
        bytes memory sig =
            signed ? _sign(guardianPkOf[b], record.treasuryNamingDigest(b, t, record.recordNonce(b), d)) : bytes("");
        bytes memory call_ = abi.encodeCall(TreasuryRecord.setTreasury, (b, t, d, sig));
        if (_send(_sender(b, signed, modeSeed / 2), call_)) {
            _guardianWrote(b, signed, call_);
            if (signed) setTreasurySignedOk++;
            else setTreasuryDirectOk++;
        }
    }

    /// The guardian names agent key 0 or 1, or clears it for one seed in three, by call or by
    /// signature as `setTreasury`.
    function setAgentKey(uint256 bodySeed, uint256 keySeed, uint256 modeSeed) external tracked(_body(bodySeed)) {
        address b = _body(bodySeed);
        address key = keySeed % 3 == 2 ? address(0) : vm.addr(agentKeyPks[keySeed % 3]);
        uint256 d = _deadline();
        bool signed = modeSeed % 2 == 1;
        bytes memory sig =
            signed ? _sign(guardianPkOf[b], record.agentKeyDigest(b, key, record.recordNonce(b), d)) : bytes("");
        bytes memory call_ = abi.encodeCall(TreasuryRecord.setAgentKey, (b, key, d, sig));
        if (_send(_sender(b, signed, modeSeed / 2), call_)) {
            _guardianWrote(b, signed, call_);
            setAgentKeyOk++;
        }
    }

    /// The guardian records a text as a new grant (an even number seed, while the legal body has
    /// fewer than `MAX_GRANTS`) or as a change of one it has: in force now, waiting to start
    /// later, or a pause that ends it on arrival, by the kind seed. By call or by signature as
    /// `setTreasury`.
    function setGrant(uint256 bodySeed, uint256 numberSeed, uint256 kindSeed, uint256 timeSeed, uint256 modeSeed)
        external
        tracked(_body(bodySeed))
    {
        address b = _body(bodySeed);
        uint256 count = record.grantCount(b);
        uint256 number =
            count == 0 || (numberSeed % 2 == 0 && count < MAX_GRANTS) ? count : (numberSeed / 2) % count;
        if (number < count && record.grantVersionCount(record.grantId(b, number)) >= MAX_VERSIONS) return;
        uint256 t = _now();
        uint256 kind = kindSeed % 3;
        uint64 from;
        uint64 until;
        if (kind == 0) {
            until = _u64(t + _bound(timeSeed, 1, 60 days));
        } else if (kind == 1) {
            from = _u64(t + _bound(timeSeed, 1, 30 days));
            until = _u64(uint256(from) + _bound(timeSeed >> 128, 1, 60 days));
        }
        bytes32 text = texts[(kindSeed / 3) % texts.length];
        uint256 d = _deadline();
        bool signed = modeSeed % 2 == 1;
        bytes memory sig = signed
            ? _sign(
                guardianPkOf[b], record.grantDigest(STATEMENT, b, number, text, from, until, record.recordNonce(b), d)
            )
            : bytes("");
        bytes memory call_ = abi.encodeCall(TreasuryRecord.setGrant, (b, number, text, from, until, STATEMENT, d, sig));
        if (_send(_sender(b, signed, modeSeed / 2), call_)) {
            _guardianWrote(b, signed, call_);
            if (kind == 0) grantNowOk++;
            else if (kind == 1) grantLaterOk++;
            else grantPauseOk++;
        }
    }

    function _isRemoved(address b, uint256 number) internal view returns (bool) {
        (,, uint48 removedAt,,,,,,,) = record.grantOf(record.grantId(b, number));
        return removedAt != 0;
    }

    /// The guardian removes the first grant of the legal body, from the number seed on, that is
    /// not removed yet. By call or by signature as `setTreasury`.
    function removeGrant(uint256 bodySeed, uint256 numberSeed, uint256 modeSeed) external tracked(_body(bodySeed)) {
        address b = _body(bodySeed);
        uint256 count = record.grantCount(b);
        if (count == 0) return;
        uint256 number = numberSeed % count;
        for (uint256 i; i < count; ++i) {
            uint256 candidate = (numberSeed % count + i) % count;
            if (!_isRemoved(b, candidate)) {
                number = candidate;
                break;
            }
        }
        uint256 d = _deadline();
        bool signed = modeSeed % 2 == 1;
        bytes memory sig =
            signed ? _sign(guardianPkOf[b], record.grantRemovalDigest(b, number, record.recordNonce(b), d)) : bytes("");
        bytes memory call_ = abi.encodeCall(TreasuryRecord.removeGrant, (b, number, d, sig));
        if (_send(_sender(b, signed, modeSeed / 2), call_)) {
            _guardianWrote(b, signed, call_);
            removeGrantOk++;
            bytes12 id = record.grantId(b, number);
            // Every id in `removedIds` has a time of removal, and no block's time is zero. A
            // second removal that passes is flagged, and the first removal's time and text count
            // stay the ones the invariant checks.
            if (removedAtOf[id] != 0) {
                removedAgain = true;
                return;
            }
            removedIds.push(id);
            // Safe: a block's time fits in 48 bits.
            // forge-lint: disable-next-line(unsafe-typecast)
            removedAtOf[id] = uint48(_now());
            versionsAtRemoval[id] = record.grantVersionCount(id);
        }
    }

    // ------------------------------------------------------------------
    // The treasuries' own calls
    // ------------------------------------------------------------------

    /// Treasury 0 or 1 accepts a legal body by its own call.
    function accept(uint256 treasurySeed, uint256 bodySeed) external tracked(address(0)) {
        treasuries[treasurySeed % 2].forward(
            address(record), abi.encodeCall(TreasuryRecord.acceptLegalBody, (_body(bodySeed)))
        );
        acceptOk++;
    }

    /// Treasury 0 or 1 withdraws its acceptance of a legal body by its own call.
    function withdrawAcceptance(uint256 treasurySeed, uint256 bodySeed) external tracked(address(0)) {
        treasuries[treasurySeed % 2].forward(
            address(record), abi.encodeCall(TreasuryRecord.withdrawAcceptance, (_body(bodySeed)))
        );
        withdrawAcceptanceOk++;
    }

    // ------------------------------------------------------------------
    // Money in, and money out
    // ------------------------------------------------------------------

    /// Sends a legal body's receiving contract USDC, the other token or coin, or credits it USDC
    /// at the Gateway, by the kind seed.
    function fundReceiver(uint256 bodySeed, uint256 kindSeed, uint256 amountSeed) external tracked(address(0)) {
        address receiver = address(receiverOf[_body(bodySeed)]);
        uint256 amount = _bound(amountSeed, 1, 1_000_000 * 1e6);
        uint256 kind = kindSeed % 4;
        if (kind == 0) {
            usdc.mint(receiver, amount);
            fundedUsdc += amount;
            fundUsdcOk++;
        } else if (kind == 1) {
            otherToken.mint(receiver, amount);
            fundedOther += amount;
            fundOtherOk++;
        } else if (kind == 2) {
            vm.deal(address(this), amount);
            (bool sent,) = receiver.call{value: amount}("");
            require(sent, "the receiving contract takes coin");
            fundedCoin += amount;
            fundCoinOk++;
        } else {
            usdc.mint(address(this), amount);
            usdc.approve(address(gatewayWallet), amount);
            gatewayWallet.credit(receiver, amount);
            fundedUsdc += amount;
            fundGatewayOk++;
        }
    }

    function _balances(address b) internal view returns (Balances memory x) {
        address receiver = address(receiverOf[b]);
        x.treasury = record.treasuryOf(b);
        x.receiverUsdc = usdc.balanceOf(receiver);
        x.receiverOther = otherToken.balanceOf(receiver);
        x.receiverCoin = receiver.balance;
        if (x.treasury != address(0)) {
            x.treasuryUsdc = usdc.balanceOf(x.treasury);
            x.treasuryOther = otherToken.balanceOf(x.treasury);
            x.treasuryCoin = x.treasury.balance;
        }
    }

    /// @dev After a sweep of `b` that passed and returned `value`: flags it unless the treasury
    ///      the record named before it gained exactly `usdcMoved` USDC and `otherMoved` of the
    ///      other token, `value` is what moved, and the coin either all moved to that treasury
    ///      (only when the sweep has a coin step) or all stayed.
    function _checkMoved(
        address b,
        Balances memory b0,
        uint256 value,
        uint256 usdcMoved,
        uint256 otherMoved,
        bool coinStep
    ) internal {
        Balances memory b1 = _balances(b);
        if (b0.treasury == address(0) || b1.treasury != b0.treasury) {
            sweptElsewhere = true;
            return;
        }
        if (value != usdcMoved + otherMoved) sweptElsewhere = true;
        if (b1.treasuryUsdc != b0.treasuryUsdc + usdcMoved) sweptElsewhere = true;
        if (b1.treasuryOther != b0.treasuryOther + otherMoved) sweptElsewhere = true;
        bool coinStayed = b1.receiverCoin == b0.receiverCoin && b1.treasuryCoin == b0.treasuryCoin;
        bool coinMoved = b1.receiverCoin == 0 && b1.treasuryCoin == b0.treasuryCoin + b0.receiverCoin;
        if (coinStep && coinMoved && b0.receiverCoin != 0) coinSweptOk++;
        else if (!coinStayed) sweptElsewhere = true;
    }

    /// Anyone watched sweeps a legal body's receiving contract.
    function sweep(uint256 bodySeed, uint256 callerSeed) external tracked(address(0)) {
        address b = _body(bodySeed);
        Balances memory b0 = _balances(b);
        vm.prank(_someone(callerSeed));
        try receiverOf[b].sweep() returns (uint256 value) {
            sweepOk++;
            _checkMoved(b, b0, value, b0.receiverUsdc, 0, true);
        } catch {}
    }

    /// Anyone watched sweeps USDC or the other token from a legal body's receiving contract.
    function sweepToken(uint256 bodySeed, uint256 tokenSeed, uint256 callerSeed) external tracked(address(0)) {
        address b = _body(bodySeed);
        bool isUsdc = tokenSeed % 2 == 0;
        Balances memory b0 = _balances(b);
        vm.prank(_someone(callerSeed));
        try receiverOf[b].sweepToken(isUsdc ? address(usdc) : address(otherToken)) returns (uint256 value) {
            sweepTokenOk++;
            _checkMoved(b, b0, value, isUsdc ? b0.receiverUsdc : 0, isUsdc ? 0 : b0.receiverOther, false);
        } catch {}
    }

    /// The legal body's agent key (an even caller seed, when it has one) or its guardian starts
    /// the Gateway's slow exit.
    function startExit(uint256 bodySeed, uint256 callerSeed) external tracked(address(0)) {
        address b = _body(bodySeed);
        address key = record.agentKeyOf(b);
        vm.prank(callerSeed % 2 == 0 && key != address(0) ? key : _guardian(b));
        try receiverOf[b].startExit() returns (uint256) {
            startExitOk++;
        } catch {}
    }

    /// Waits out the Gateway's exit of a legal body's receiving contract, if one is under way,
    /// and anyone watched finishes it.
    function finishExit(uint256 bodySeed, uint256 callerSeed) external tracked(address(0)) {
        address b = _body(bodySeed);
        address receiver = address(receiverOf[b]);
        uint256 waiting = gatewayWallet.withdrawingBalance(address(usdc), receiver);
        if (waiting == 0) return;
        uint256 at = gatewayWallet.withdrawalBlock(address(usdc), receiver);
        if (at > vm.getBlockNumber()) vm.roll(at);
        Balances memory b0 = _balances(b);
        vm.prank(_someone(callerSeed));
        try receiverOf[b].finishExit() returns (uint256 value) {
            finishExitOk++;
            _checkMoved(b, b0, value, b0.receiverUsdc + waiting, 0, true);
        } catch {}
    }

    // ------------------------------------------------------------------
    // Time and the factory
    // ------------------------------------------------------------------

    function warp(uint256 dt, uint256 blocks) external tracked(address(0)) {
        vm.warp(_now() + _bound(dt, 0, 10 days));
        vm.roll(vm.getBlockNumber() + _bound(blocks, 0, 2_000));
        warpOk++;
    }

    /// The guardian and a wallet of the second list both sign a change of the guardian to that
    /// wallet; a stranger schedules it, the wait goes by, and a stranger completes it in the
    /// factory. The record is not called: the new guardian holds there at once.
    function changeGuardian(uint256 bodySeed, uint256 newSeed) external tracked(address(0)) {
        address b = _body(bodySeed);
        uint256 currentPk = guardianPkOf[b];
        uint256 nextPk = newGuardianPks[newSeed % newGuardianPks.length];
        if (nextPk == currentPk) {
            nextPk = newGuardianPks[(newSeed % newGuardianPks.length + 1) % newGuardianPks.length];
        }
        address next = vm.addr(nextPk);
        uint256 d = _deadline();
        bytes32 digest = factory.guardianChangeDigest(
            CHANGE_STATEMENT,
            b,
            vm.addr(currentPk),
            next,
            LegalBody(b).operatingAgreementHash(),
            factory.guardianNonce(b),
            d
        );
        bytes memory currentSig = _sign(currentPk, digest);
        bytes memory nextSig = _sign(nextPk, digest);
        vm.prank(_stranger(newSeed));
        try factory.scheduleGuardianChange(b, next, CHANGE_STATEMENT, d, currentSig, nextSig) {}
        catch {
            return;
        }
        (, uint64 executableAt,,) = factory.pendingGuardianChange(b);
        if (executableAt > _now()) vm.warp(executableAt);
        vm.prank(_stranger(newSeed / 4));
        try factory.executeGuardianChange(b) {
            guardianPkOf[b] = nextPk;
            changeGuardianOk++;
        } catch {}
    }

    // ------------------------------------------------------------------
    // A stranger's writes
    // ------------------------------------------------------------------

    /// @dev `call_` with its first argument, the legal body of every guardian write, replaced by
    ///      `b`.
    function _onBody(bytes memory call_, address b) internal pure returns (bytes memory out) {
        bytes32 word = bytes32(uint256(uint160(b)));
        out = new bytes(call_.length);
        for (uint256 i; i < call_.length; ++i) {
            out[i] = i >= 4 && i < 36 ? word[i - 4] : call_[i];
        }
    }

    /// @dev One of the guardian's four writes on `b`, by the write seed, approved by `pk`'s
    ///      signature, or with an empty signature when `pk` is zero.
    function _strangerCall(uint256 writeSeed, address b, uint256 pk) internal view returns (bytes memory) {
        uint256 d = _deadline();
        uint256 nonce = record.recordNonce(b);
        uint256 write = writeSeed % 4;
        uint256 pick = writeSeed / 4;
        if (write == 0) {
            address t = address(treasuries[pick % 2]);
            bytes memory sig = pk == 0 ? bytes("") : _sign(pk, record.treasuryNamingDigest(b, t, nonce, d));
            return abi.encodeCall(TreasuryRecord.setTreasury, (b, t, d, sig));
        }
        if (write == 1) {
            address key = vm.addr(agentKeyPks[pick % agentKeyPks.length]);
            bytes memory sig = pk == 0 ? bytes("") : _sign(pk, record.agentKeyDigest(b, key, nonce, d));
            return abi.encodeCall(TreasuryRecord.setAgentKey, (b, key, d, sig));
        }
        uint256 count = record.grantCount(b);
        if (write == 2) {
            uint256 number = count == 0 ? 0 : pick % (count + 1);
            bytes32 text = texts[pick % texts.length];
            uint64 until = _u64(_now() + 30 days);
            bytes memory sig =
                pk == 0 ? bytes("") : _sign(pk, record.grantDigest(STATEMENT, b, number, text, 0, until, nonce, d));
            return abi.encodeCall(TreasuryRecord.setGrant, (b, number, text, 0, until, STATEMENT, d, sig));
        }
        uint256 removal = count == 0 ? 0 : pick % count;
        bytes memory removalSig = pk == 0 ? bytes("") : _sign(pk, record.grantRemovalDigest(b, removal, nonce, d));
        return abi.encodeCall(TreasuryRecord.removeGrant, (b, removal, d, removalSig));
    }

    /// A key that is not the legal body's guardian now (a stranger, an agent key, a former
    /// guardian or the guardian of another legal body) tries a guardian write on it: by its own
    /// call with an empty signature, with its own signature, by replaying the last guardian write
    /// sent by signature as it was, or by replaying it on this legal body. For one write seed in
    /// five it also tries to start the Gateway exit, unless it is the legal body's agent key.
    function strangerWrite(uint256 signerSeed, uint256 bodySeed, uint256 writeSeed, uint256 modeSeed)
        external
        tracked(address(0))
    {
        address b = _body(bodySeed);
        uint256 pk = _notTheGuardian(signerSeed, b);
        address who = vm.addr(pk);
        uint256 mode = modeSeed % 4;
        bytes memory call_;
        if (mode < 2) call_ = _strangerCall(writeSeed, b, mode == 1 ? pk : 0);
        else if (lastSignedCall.length != 0) call_ = mode == 2 ? lastSignedCall : _onBody(lastSignedCall, b);
        if (call_.length != 0) {
            strangerWriteTried++;
            if (_send(who, call_)) strangerWriteOk++;
        }
        if (writeSeed % 5 == 4 && who != record.agentKeyOf(b)) {
            strangerWriteTried++;
            vm.prank(who);
            try receiverOf[b].startExit() returns (uint256) {
                strangerWriteOk++;
            } catch {}
        }
    }
}

/// @dev The treasury contracts under random sequences of every write, every money movement, the
///      passing of time and changes of guardian. A run is capped at 100 calls, as the legal
///      body's own invariant suite caps its runs.
/// forge-config: default.invariant.depth = 100
contract TreasuryInvariantTest is AgentReceiverTestBase {
    TreasuryHandler internal handler;
    AgentReceiver[] internal collectors;

    /// @dev The words of a second grant text.
    string internal constant OTHER_GRANT_TEXT =
        "The agent may pay its suppliers up to 200 USDC a month from the treasury, for the work of this company.";

    function setUp() public override {
        super.setUp();
        // Three legal bodies of two guardians: the fixture's guardian holds two, a second key the
        // third. Each guardian creates its legal body's receiving contract.
        uint256[] memory guardianPks = new uint256[](3);
        guardianPks[0] = guardianPk;
        guardianPks[1] = guardianPk;
        guardianPks[2] = 0xB0B2;
        address[] memory bodies = new address[](3);
        AgentReceiver[] memory receivers_ = new AgentReceiver[](3);
        for (uint256 i; i < 3; ++i) {
            bodies[i] = _bodyOf(guardianPks[i]);
            receivers_[i] = _createBy(vm.addr(guardianPks[i]), bodies[i]);
            collectors.push(receivers_[i]);
        }
        bytes32[] memory texts = new bytes32[](2);
        texts[0] = _publish(GRANT_TEXT);
        texts[1] = _publish(OTHER_GRANT_TEXT);
        uint256[] memory strangerPks = new uint256[](4);
        strangerPks[0] = 0x5701;
        strangerPks[1] = 0x5702;
        strangerPks[2] = 0x5703;
        strangerPks[3] = 0x5704;
        uint256[] memory agentKeyPks = new uint256[](2);
        agentKeyPks[0] = agentKeyPk;
        agentKeyPks[1] = 0xA6E8;
        // The wallets a change of guardian moves to.
        uint256[] memory newGuardianPks = new uint256[](3);
        newGuardianPks[0] = 0xC1A1;
        newGuardianPks[1] = 0xC1A2;
        newGuardianPks[2] = 0xC1A3;

        handler = new TreasuryHandler(
            TreasuryHandler.Setup({
                record: record,
                factory: factory,
                usdc: usdc,
                gatewayWallet: gatewayWallet,
                bodies: bodies,
                guardianPks: guardianPks,
                receivers: receivers_,
                texts: texts,
                strangerPks: strangerPks,
                agentKeyPks: agentKeyPks,
                newGuardianPks: newGuardianPks
            })
        );

        // A start where money can move: legal body 0's guardian names the plain treasury by its
        // own call and legal body 1's the treasury that takes coin by signature, each treasury
        // accepts, and each names an agent key. Legal body 2 has neither, so its money waits.
        handler.setTreasury(0, 0, 0);
        handler.accept(0, 0);
        handler.setTreasury(1, 1, 1);
        handler.accept(1, 1);
        handler.setAgentKey(0, 0, 0);
        handler.setAgentKey(1, 1, 1);
        assertEq(record.treasuryOf(bodies[0]), address(handler.treasuries(0)));
        assertEq(record.treasuryOf(bodies[1]), address(handler.treasuries(1)));
        assertEq(record.treasuryOf(bodies[2]), address(0));

        bytes4[] memory selectors = new bytes4[](14);
        selectors[0] = TreasuryHandler.setTreasury.selector;
        selectors[1] = TreasuryHandler.accept.selector;
        selectors[2] = TreasuryHandler.withdrawAcceptance.selector;
        selectors[3] = TreasuryHandler.setAgentKey.selector;
        selectors[4] = TreasuryHandler.setGrant.selector;
        selectors[5] = TreasuryHandler.removeGrant.selector;
        selectors[6] = TreasuryHandler.fundReceiver.selector;
        selectors[7] = TreasuryHandler.sweep.selector;
        selectors[8] = TreasuryHandler.sweepToken.selector;
        selectors[9] = TreasuryHandler.startExit.selector;
        selectors[10] = TreasuryHandler.finishExit.selector;
        selectors[11] = TreasuryHandler.warp.selector;
        selectors[12] = TreasuryHandler.changeGuardian.selector;
        selectors[13] = TreasuryHandler.strangerWrite.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    // ------------------------------------------------------------------
    // Sanity: the handler really moves money, removes grants and changes guardians
    // ------------------------------------------------------------------

    /// After a fixed sequence the handler has swept, swept a token, moved coin, started and
    /// finished a Gateway exit, and left the money of a legal body with no treasury where it was,
    /// so the money invariant cannot pass with no money ever moved.
    function test_handlerMovesMoneyNonVacuous() public {
        address body0 = handler.bodies(0);
        address treasury0 = address(handler.treasuries(0));
        address treasury1 = address(handler.treasuries(1));

        // USDC and the other token reach body 0's treasury, swept by watched accounts.
        handler.fundReceiver(0, 0, 5e6);
        handler.sweep(0, 0);
        assertEq(handler.sweepOk(), 1);
        assertEq(usdc.balanceOf(treasury0), 5e6);
        handler.fundReceiver(0, 1, 7e6);
        handler.sweepToken(0, 1, 1);
        assertEq(handler.sweepTokenOk(), 1);
        assertEq(handler.otherToken().balanceOf(treasury0), 7e6);

        // Coin reaches the treasury that takes it, and stays with the one that does not.
        handler.fundReceiver(1, 2, 3e6);
        handler.sweep(1, 2);
        assertEq(handler.coinSweptOk(), 1);
        assertEq(treasury1.balance, 3e6);
        handler.fundReceiver(0, 2, 4e6);
        handler.sweep(0, 3);
        assertEq(address(collectors[0]).balance, 4e6, "the plain treasury takes no coin");

        // The Gateway's slow road: a credit, the agent key starts the exit, a watched account
        // finishes it after the wait, and the USDC reaches the treasury.
        handler.fundReceiver(0, 3, 9e6);
        handler.startExit(0, 0);
        assertEq(handler.startExitOk(), 1);
        handler.finishExit(0, 5);
        assertEq(handler.finishExitOk(), 1);
        assertEq(usdc.balanceOf(treasury0), 14e6);

        // Body 2 has no treasury: its sweep reverts and its USDC waits.
        uint256 sweeps = handler.sweepOk();
        handler.fundReceiver(2, 0, 1e6);
        handler.sweep(2, 0);
        assertEq(handler.sweepOk(), sweeps);
        assertEq(usdc.balanceOf(address(collectors[2])), 1e6);

        // The treasury withdraws its acceptance: body 0's next sweep waits too.
        handler.withdrawAcceptance(0, 0);
        assertEq(record.treasuryOf(body0), address(0));
        handler.fundReceiver(0, 0, 2e6);
        handler.sweep(0, 1);
        assertEq(handler.sweepOk(), sweeps);

        assertFalse(handler.sweptElsewhere());
        assertFalse(handler.changedOutsideAGuardianWrite());
        invariant_receiverMoneyOnlyReachesAnAgreedTreasury();
    }

    /// After a fixed sequence the handler has recorded a grant of each kind, removed one, had
    /// every kind of stranger's write refused, and completed a change of guardian, after which
    /// the new key's writes pass and the old key's do not, so the grant, thread and guardian
    /// invariants cannot pass with none of these ever done.
    function test_handlerRemovesAGrantAndChangesAGuardianNonVacuous() public {
        address body0 = handler.bodies(0);
        uint256 writes = handler.guardianWrites(body0);

        // A new grant in force now by the guardian's call; a change to it that waits, by
        // signature; a pause, by call; then its removal, by signature.
        handler.setGrant(0, 0, 0, 1 days, 0);
        assertEq(handler.grantNowOk(), 1);
        handler.setGrant(0, 1, 1, 2 days, 1);
        assertEq(handler.grantLaterOk(), 1);
        bytes12 id = record.grantId(body0, 0);
        assertEq(record.grantVersionCount(id), 2);
        handler.setGrant(0, 1, 2, 0, 0);
        assertEq(handler.grantPauseOk(), 1);
        assertEq(record.grantVersionCount(id), 2, "the pause took the waiting text's place");
        handler.removeGrant(0, 0, 1);
        assertEq(handler.removeGrantOk(), 1);
        (bool inForce, bytes32 reason) = record.grantInForce(id);
        assertFalse(inForce);
        assertEq(reason, record.REMOVED());

        // Every key that is not the guardian, in every mode, on every write: none passes.
        for (uint256 mode; mode < 4; ++mode) {
            for (uint256 write; write < 5; ++write) {
                handler.strangerWrite(mode + write, 0, write, mode);
                handler.strangerWrite(mode + write, 1, write, mode);
            }
        }
        assertGt(handler.strangerWriteTried(), 40);
        assertEq(handler.strangerWriteOk(), 0);

        // The guardian of body 0 changes. The new key's write passes; the old key, which still
        // holds body 1, is a stranger to body 0.
        handler.changeGuardian(0, 0);
        assertEq(handler.changeGuardianOk(), 1);
        assertEq(handler.guardianPkOf(body0), 0xC1A1);
        assertEq(_guardianInFactory(body0), vm.addr(0xC1A1));
        handler.setTreasury(0, 1, 1);
        assertEq(handler.setTreasurySignedOk(), 2);
        assertEq(record.namedTreasuryOf(body0), address(handler.treasuries(1)));
        // Index 4 of the run's keys is the fixture's guardian, body 0's guardian before.
        handler.strangerWrite(4, 0, 0, 1);
        handler.strangerWrite(4, 0, 1, 0);
        assertEq(handler.strangerWriteOk(), 0);
        handler.setAgentKey(1, 0, 1);
        assertEq(handler.setAgentKeyOk(), 3, "the old key still writes on body 1");

        assertEq(handler.guardianWrites(body0), writes + 5);
        assertFalse(handler.changedOutsideAGuardianWrite());
        assertFalse(handler.changedAnotherBody());
        invariant_onlyTheGuardianChangesNamingKeyAndGrants();
        invariant_versionStartsNeverDecrease();
        invariant_onlyLastVersionWaits_fromNeverDecreases();
        invariant_removedIsForever();
        invariant_threadCountsEveryGuardianWrite();
    }

    // ------------------------------------------------------------------
    // Invariants
    // ------------------------------------------------------------------

    /// Money that reaches a receiving contract leaves it only for the treasury the record names
    /// at that moment. The strangers, every guardian and the agent keys never hold more USDC,
    /// other token or coin than at the start, and every unit sent or credited is in a receiving
    /// contract, at the Gateway or in a treasury.
    function invariant_receiverMoneyOnlyReachesAnAgreedTreasury() public view {
        assertFalse(handler.sweptElsewhere(), "a sweep sent money elsewhere than the agreed treasury");
        MockUSDC other = handler.otherToken();
        uint256 n = handler.watchedCount();
        for (uint256 i; i < n; ++i) {
            address account = handler.watched(i);
            assertLe(usdc.balanceOf(account), handler.startUsdc(account), "a watched account gained USDC");
            assertLe(other.balanceOf(account), handler.startOther(account), "a watched account gained a token");
            assertLe(account.balance, handler.startCoin(account), "a watched account gained coin");
        }
        uint256 usdcHeld = usdc.balanceOf(address(gatewayWallet));
        uint256 otherHeld;
        uint256 coinHeld;
        for (uint256 i; i < collectors.length; ++i) {
            address c = address(collectors[i]);
            usdcHeld += usdc.balanceOf(c);
            otherHeld += other.balanceOf(c);
            coinHeld += c.balance;
        }
        for (uint256 i; i < 2; ++i) {
            address t = address(handler.treasuries(i));
            usdcHeld += usdc.balanceOf(t);
            otherHeld += other.balanceOf(t);
            coinHeld += t.balance;
        }
        assertEq(usdcHeld, handler.fundedUsdc(), "every USDC is in a receiving contract, the Gateway or a treasury");
        assertEq(otherHeld, handler.fundedOther(), "every token is in a receiving contract or a treasury");
        assertEq(coinHeld, handler.fundedCoin(), "every coin is in a receiving contract or a treasury");
    }

    /// A legal body's naming, agent key and grants change only by its own guardian's write: no
    /// stranger's action, no treasury's call, no sweep, no passing of time and no change of
    /// guardian in the factory changes them, and a guardian's write changes no other legal body.
    function invariant_onlyTheGuardianChangesNamingKeyAndGrants() public view {
        assertFalse(handler.changedOutsideAGuardianWrite(), "changed outside a guardian write");
        assertFalse(handler.changedAnotherBody(), "a guardian write changed another legal body");
        assertEq(handler.strangerWriteOk(), 0, "a stranger's write passed");
    }

    /// @dev Calls `visit` with every grant of every legal body: its id, and how many texts it
    ///      has.
    function _forEachGrant(function(bytes12, uint256) internal view visit) internal view {
        for (uint256 i; i < handler.bodyCount(); ++i) {
            address b = handler.bodies(i);
            uint32 count = record.grantCount(b);
            for (uint256 n; n < count; ++n) {
                bytes12 id = record.grantId(b, n);
                visit(id, record.grantVersionCount(id));
            }
        }
    }

    function _startsInOrder(bytes12 id, uint256 versions) internal view {
        for (uint256 i = 1; i < versions; ++i) {
            assertLe(record.grantVersion(id, i - 1).from, record.grantVersion(id, i).from, "a start went down");
        }
    }

    /// For every grant, the start of each text is no later than the start of the next.
    function invariant_versionStartsNeverDecrease() public view {
        _forEachGrant(_startsInOrder);
    }

    function _onlyLastWaits(bytes12 id, uint256 versions) internal view {
        uint256 time = vm.getBlockTimestamp();
        for (uint256 i = 1; i < versions; ++i) {
            uint48 from = record.grantVersion(id, i - 1).from;
            assertLe(from, time, "a text before the last still waits");
            assertLe(from, record.grantVersion(id, i).from, "a start went down");
        }
    }

    /// For every grant, only its last text may still wait to start, and the starts never go down
    /// along its list.
    function invariant_onlyLastVersionWaits_fromNeverDecreases() public view {
        _forEachGrant(_onlyLastWaits);
    }

    /// A grant once removed never reads in force again, is never removed again, keeps the time of
    /// its removal, and gets no new text.
    function invariant_removedIsForever() public view {
        assertFalse(handler.removedAgain(), "a removed grant was removed again");
        for (uint256 i; i < handler.removedCount(); ++i) {
            bytes12 id = handler.removedIds(i);
            (bool inForce, bytes32 reason) = record.grantInForce(id);
            assertFalse(inForce, "a removed grant is in force");
            assertEq(reason, record.REMOVED());
            (,, uint48 removedAt,,,,,,,) = record.grantOf(id);
            assertEq(removedAt, handler.removedAtOf(id), "the time of the removal moved");
            assertEq(record.grantVersionCount(id), handler.versionsAtRemoval(id), "a removed grant got a text");
        }
    }

    /// Each legal body's thread counts exactly the guardian writes on it that passed, names the
    /// block of the last, and each of them used up one approval. So the record's two counters of
    /// a legal body, `recordNonce` and the thread's `count`, are always equal: both go up by one
    /// in the same four writes and nowhere else. The last line of this invariant pins that.
    function invariant_threadCountsEveryGuardianWrite() public view {
        for (uint256 i; i < handler.bodyCount(); ++i) {
            address b = handler.bodies(i);
            (uint64 count, uint64 lastBlock) = record.thread(b);
            assertEq(count, handler.guardianWrites(b), "the thread's count");
            assertEq(lastBlock, handler.lastWriteBlock(b), "the thread's last block");
            assertEq(record.recordNonce(b), count, "one approval per write");
        }
    }
}
