// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {CompanyRecord} from "../src/CompanyRecord.sol";
import {TreasuryRecord} from "../src/TreasuryRecord.sol";
import {MockRolesCaller} from "./mocks/MockRolesCaller.sol";
import {AgentReceiverTestBase} from "./AgentReceiverFactory.t.sol";

/// @dev The surface of the four treasury contracts, read from the ABIs the compiler wrote in
///      `out/`, as `NoviController.t.sol` reads the controller's. A function that can change
///      state, added or removed, and a payable entry added, show up here at once, with no copy
///      of the compiled ABI to go stale. Functions are compared by name and by selector, from
///      the canonical signatures in `methodIdentifiers`: the names of their parameters play no
///      part.
contract TreasurySurfaceTest is AgentReceiverTestBase {
    /// @dev One entry of a built contract's ABI: a function, `receive` or `fallback`. Events,
    ///      errors and the constructor are left out.
    struct AbiEntry {
        /// "function", "receive" or "fallback".
        string kind;
        /// The function's name; empty for `receive` and `fallback`.
        string name;
        /// "pure", "view", "nonpayable" or "payable".
        string mutability;
    }

    CompanyRecord internal companies;
    /// @dev The Company record's owner, its confirmer, and the two that replace them here.
    address internal cold = makeAddr("cold");
    address internal hot = makeAddr("hot");
    address internal nextOwner = makeAddr("nextOwner");
    address internal nextConfirmer = makeAddr("nextConfirmer");
    /// @dev A company with a line on the Company record.
    address internal companyA = makeAddr("companyA");
    /// @dev The fingerprint of companyA's details, published in the record's store.
    bytes32 internal details;

    function setUp() public override {
        super.setUp();
        companies = new CompanyRecord(address(factory), address(record), cold, hot);
        details = _publish("Example Robotics DAO LLC, Wyoming, filing number 2026-000000001.");
        vm.prank(companyA);
        companies.setCompany(details);
    }

    // ------------------------------------------------------------------
    // Reading a built ABI
    // ------------------------------------------------------------------

    /// @dev The artifact the compiler wrote for contract `name` of `src/<name>.sol`.
    function _artifact(string memory name) internal view returns (string memory) {
        return vm.readFile(string.concat("out/", name, ".sol/", name, ".json"));
    }

    /// @dev The path of entry `i` of an artifact's ABI.
    function _abiAt(uint256 i) internal pure returns (string memory) {
        return string.concat(".abi[", vm.toString(i), "]");
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    /// @dev Every function, `receive` and `fallback` of the ABI in `json`, as the artifact lists
    ///      them.
    function _entries(string memory json) internal view returns (AbiEntry[] memory entries) {
        uint256 total;
        while (vm.keyExistsJson(json, _abiAt(total))) ++total;
        assertGt(total, 0, "the artifact carries an ABI");
        AbiEntry[] memory kept = new AbiEntry[](total);
        uint256 count;
        for (uint256 i; i < total; ++i) {
            string memory kind = vm.parseJsonString(json, string.concat(_abiAt(i), ".type"));
            if (!_eq(kind, "function") && !_eq(kind, "receive") && !_eq(kind, "fallback")) continue;
            kept[count].kind = kind;
            kept[count].mutability = vm.parseJsonString(json, string.concat(_abiAt(i), ".stateMutability"));
            if (_eq(kind, "function")) kept[count].name = vm.parseJsonString(json, string.concat(_abiAt(i), ".name"));
            ++count;
        }
        entries = new AbiEntry[](count);
        for (uint256 i; i < count; ++i) {
            entries[i] = kept[i];
        }
    }

    /// @dev The name of the function a canonical signature names: what comes before "(".
    function _nameOf(string memory signature) internal pure returns (string memory) {
        return vm.split(signature, "(")[0];
    }

    /// @dev The canonical signature of every function in `json`'s `methodIdentifiers`, the map
    ///      from signature to selector that solc emitted. A signature carries the function's name
    ///      and its types, never the names of its parameters. No two functions share a name, so
    ///      a name finds one signature.
    function _signatures(string memory json) internal pure returns (string[] memory signatures) {
        signatures = vm.parseJsonKeys(json, ".methodIdentifiers");
        assertGt(signatures.length, 0, "the artifact carries methodIdentifiers");
        for (uint256 i; i < signatures.length; ++i) {
            for (uint256 j = i + 1; j < signatures.length; ++j) {
                assertFalse(_eq(_nameOf(signatures[i]), _nameOf(signatures[j])), "no two functions share a name");
            }
        }
    }

    /// @dev The canonical signatures of the functions of `json`'s ABI that can change state: those
    ///      neither `view` nor `pure`. `receive` and `fallback` have no signature and are not here.
    function _stateChanging(string memory json) internal view returns (string[] memory found) {
        AbiEntry[] memory entries = _entries(json);
        string[] memory signatures = _signatures(json);
        string[] memory kept = new string[](entries.length);
        uint256 count;
        for (uint256 i; i < entries.length; ++i) {
            AbiEntry memory e = entries[i];
            if (!_eq(e.kind, "function") || _eq(e.mutability, "view") || _eq(e.mutability, "pure")) continue;
            uint256 matches;
            for (uint256 j; j < signatures.length; ++j) {
                if (_eq(_nameOf(signatures[j]), e.name)) {
                    kept[count] = signatures[j];
                    ++matches;
                }
            }
            assertEq(matches, 1, string.concat("one signature for ", e.name));
            ++count;
        }
        found = new string[](count);
        for (uint256 i; i < count; ++i) {
            found[i] = kept[i];
        }
    }

    /// @dev `found` and `expected` name the same functions, each with the same selector. With
    ///      as many of each, and no two of one name, every function found is expected.
    function _assertExactly(string[] memory found, string[] memory expected, string memory what) internal pure {
        assertEq(found.length, expected.length, string.concat(what, ": how many"));
        for (uint256 i; i < expected.length; ++i) {
            string memory name = _nameOf(expected[i]);
            bool seen;
            for (uint256 j; j < found.length; ++j) {
                if (!_eq(_nameOf(found[j]), name)) continue;
                assertEq(
                    bytes4(keccak256(bytes(found[j]))),
                    bytes4(keccak256(bytes(expected[i]))),
                    string.concat(what, ": selector of ", name)
                );
                seen = true;
            }
            assertTrue(seen, string.concat(what, ": missing ", expected[i]));
        }
    }

    /// @dev How many entries of `entries` are of `kind`, and how many of them are payable.
    function _count(AbiEntry[] memory entries, string memory kind) internal pure returns (uint256 n, uint256 payable_) {
        for (uint256 i; i < entries.length; ++i) {
            if (!_eq(entries[i].kind, kind)) continue;
            ++n;
            if (_eq(entries[i].mutability, "payable")) ++payable_;
        }
    }

    /// @dev The ABI in `json` has no payable function, no `receive` and no `fallback`: the
    ///      contract `what` accepts no coin.
    function _assertNoPayableEntry(string memory json, string memory what) internal view {
        AbiEntry[] memory entries = _entries(json);
        (, uint256 payableFunctions) = _count(entries, "function");
        (uint256 receives,) = _count(entries, "receive");
        (uint256 fallbacks,) = _count(entries, "fallback");
        assertEq(payableFunctions, 0, string.concat(what, ": no payable function"));
        assertEq(receives, 0, string.concat(what, ": no receive"));
        assertEq(fallbacks, 0, string.concat(what, ": no fallback"));
    }

    /// @dev The built contract `name` has none of the functions of an owner, a pause, an upgrade
    ///      or a token's movement, but `allowed`, a name of its own it may carry; an empty
    ///      `allowed` allows none. Every function of its ABI has a signature.
    function _assertNoOwnerAndNoTokenFunction(string memory name, string memory allowed) internal view {
        string memory json = _artifact(name);
        string[] memory signatures = _signatures(json);
        string[11] memory forbidden = [
            string("owner"),
            "transferOwnership",
            "pause",
            "unpause",
            "paused",
            "upgradeTo",
            "upgradeToAndCall",
            "transfer",
            "approve",
            "withdraw",
            "sweep"
        ];
        for (uint256 i; i < signatures.length; ++i) {
            string memory found = _nameOf(signatures[i]);
            if (_eq(found, allowed)) continue;
            for (uint256 j; j < forbidden.length; ++j) {
                assertFalse(_eq(found, forbidden[j]), string.concat(name, " has ", forbidden[j]));
            }
        }
        (uint256 functions,) = _count(_entries(json), "function");
        assertEq(functions, signatures.length, string.concat(name, ": every function has a signature"));
    }

    // ------------------------------------------------------------------
    // The treasury record
    // ------------------------------------------------------------------

    /// The record has no owner, no pause, no upgrade and no function that sends, approves or
    /// takes a token, and it accepts no coin: no payable function, no `receive`, no `fallback`.
    function test_treasuryRecord_hasNoOwnerAndNoTokenFunction() public view {
        _assertNoOwnerAndNoTokenFunction("TreasuryRecord", "");
        _assertNoPayableEntry(_artifact("TreasuryRecord"), "TreasuryRecord");
    }

    /// The record's writes are exactly the store's three, the treasury's naming and acceptance,
    /// the agent's key, and the grants' two. Every other function is a view.
    function test_treasuryRecord_stateChangingFunctionsAreExactlyThese() public view {
        string[] memory expected = new string[](9);
        expected[0] = "publish(bytes)";
        expected[1] = "stagePart(bytes32,bytes)";
        expected[2] = "publishStaged(bytes32)";
        expected[3] = "setTreasury(address,address,uint256,bytes)";
        expected[4] = "acceptLegalBody(address)";
        expected[5] = "withdrawAcceptance(address)";
        expected[6] = "setAgentKey(address,address,uint256,bytes)";
        expected[7] = "setGrant(address,uint256,bytes32,uint64,uint64,string,uint256,bytes)";
        expected[8] = "removeGrant(address,uint256,uint256,bytes)";
        _assertExactly(_stateChanging(_artifact("TreasuryRecord")), expected, "TreasuryRecord");
    }

    /// The rule layer of a Safe calls `check` by its selector, and the record asks the rule layer
    /// for its Safe by the selector of `avatar()`, so both are pinned here by literals. The
    /// first is the selector of `check(address,uint256,bytes,uint8,uint256,uint256,bytes12)`,
    /// the custom condition Zodiac Roles v2.1.1 declares in its `ICustomCondition`, whose
    /// `Enum.Operation` is a `uint8` in the ABI. The stand-in for the rule layer in these suites
    /// declares the same shapes as the record, so without a literal a wrong shape would pass
    /// every test. The second is tied to the code twice: the stand-in's own `avatar` has that
    /// selector, and during a passing `check` the record calls the rule layer with it.
    function test_treasuryRecord_ruleLayerSelectorsArePinned() public {
        assertEq(TreasuryRecord.check.selector, bytes4(0xb0acb980), "check, as Zodiac Roles v2.1.1's ICustomCondition");

        address body = _bodyOf(guardianPk);
        bytes12 id = _grantOn(guardianPk, body);
        _nameBy(guardianPk, body, treasury);
        _accept(treasury, body);
        MockRolesCaller rules = new MockRolesCaller(treasury);
        assertEq(rules.avatar.selector, bytes4(0x5aef7de6), "avatar(), as a Zodiac module names its Safe");
        vm.expectCall(address(rules), abi.encodeWithSelector(bytes4(0x5aef7de6)));
        (bool ok, bytes32 reason) = rules.ask(address(record), id);
        assertTrue(ok, "check: yes");
        assertEq(reason, bytes32(0), "check: no reason with a yes");
    }

    // ------------------------------------------------------------------
    // The receiving contract and its creator
    // ------------------------------------------------------------------

    /// The receiving contract's writes are its two sweeps and the two halves of the Gateway's
    /// slow road, and its one payable entry is `receive`, for plain sends of the coin. It has no
    /// owner, no pause and no upgrade, and of the names of a token's movement it carries only its
    /// own `sweep`.
    function test_receiver_stateChangingFunctionsAreExactlyThese() public view {
        string memory json = _artifact("AgentReceiver");
        string[] memory expected = new string[](4);
        expected[0] = "sweep()";
        expected[1] = "sweepToken(address)";
        expected[2] = "startExit()";
        expected[3] = "finishExit()";
        _assertExactly(_stateChanging(json), expected, "AgentReceiver");
        _assertNoOwnerAndNoTokenFunction("AgentReceiver", "sweep");

        AbiEntry[] memory entries = _entries(json);
        (, uint256 payableFunctions) = _count(entries, "function");
        (uint256 receives, uint256 payableReceives) = _count(entries, "receive");
        (uint256 fallbacks,) = _count(entries, "fallback");
        assertEq(payableFunctions, 0, "no payable function");
        assertEq(receives, 1, "one receive");
        assertEq(payableReceives, 1, "the receive is payable");
        assertEq(fallbacks, 0, "no fallback");
    }

    /// The creator's one write is `create`. It has no owner, no pause, no upgrade and no function
    /// that moves a token, and it accepts no coin.
    function test_receiverFactory_stateChangingFunctionsAreExactlyThese() public view {
        string memory json = _artifact("AgentReceiverFactory");
        string[] memory expected = new string[](1);
        expected[0] = "create(address)";
        _assertExactly(_stateChanging(json), expected, "AgentReceiverFactory");
        _assertNoOwnerAndNoTokenFunction("AgentReceiverFactory", "");
        _assertNoPayableEntry(json, "AgentReceiverFactory");
    }

    // ------------------------------------------------------------------
    // The Company record
    // ------------------------------------------------------------------

    /// @dev The call `name` of the Company record, with arguments it accepts from the caller it
    ///      is meant for.
    function _companyCall(string memory name) internal view returns (bytes memory) {
        bytes32 h = keccak256(bytes(name));
        // Safe: the suites' clock is near 1.7e9 seconds, far inside 64 bits.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 soon = uint64(_now() + 30 days);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 at = uint64(_now());
        if (h == keccak256("setCompany")) return abi.encodeCall(CompanyRecord.setCompany, (details));
        if (h == keccak256("confirmCompany")) return abi.encodeCall(CompanyRecord.confirmCompany, ());
        if (h == keccak256("setConfirmation")) {
            return abi.encodeCall(CompanyRecord.setConfirmation, (companyA, details, soon));
        }
        if (h == keccak256("setConfirmer")) return abi.encodeCall(CompanyRecord.setConfirmer, (nextConfirmer));
        if (h == keccak256("voidConfirmer")) return abi.encodeCall(CompanyRecord.voidConfirmer, (hot, at));
        if (h == keccak256("transferOwnership")) return abi.encodeCall(Ownable.transferOwnership, (nextOwner));
        if (h == keccak256("acceptOwnership")) return abi.encodeCall(Ownable2Step.acceptOwnership, ());
        revert(string.concat("no call for ", name));
    }

    /// @dev Whether `name` is one of the functions only the owner, or for `acceptOwnership` only
    ///      the pending owner, may call.
    function _ownerOnly(string memory name) internal pure returns (bool) {
        bytes32 h = keccak256(bytes(name));
        return h == keccak256("setConfirmer") || h == keccak256("voidConfirmer") || h == keccak256("transferOwnership")
            || h == keccak256("acceptOwnership");
    }

    /// The functions that refuse every caller but the owner are exactly `setConfirmer`,
    /// `voidConfirmer` and `transferOwnership`, and `acceptOwnership` refuses every caller but the
    /// pending owner. Every other write of the record is a company's on its own line or the
    /// confirmer's, `renounceOwnership` is refused to everyone, and no entry is payable.
    function test_companyRecord_ownerOnlyFunctionsAreExactlyThese() public {
        string memory json = _artifact("CompanyRecord");
        string[] memory changing = _stateChanging(json);
        string[] memory expected = new string[](7);
        expected[0] = "setCompany(bytes32)";
        expected[1] = "confirmCompany()";
        expected[2] = "setConfirmation(address,bytes32,uint64)";
        expected[3] = "setConfirmer(address)";
        expected[4] = "voidConfirmer(address,uint64)";
        expected[5] = "transferOwnership(address)";
        expected[6] = "acceptOwnership()";
        _assertExactly(changing, expected, "CompanyRecord");
        _assertNoPayableEntry(json, "CompanyRecord");

        // A stranger and the confirmer: each write the ABI lists refuses them as not the owner
        // exactly when it is one of the owner's.
        address[2] memory callers = [stranger, hot];
        for (uint256 c; c < callers.length; ++c) {
            bytes memory notOwner = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, callers[c]);
            for (uint256 i; i < changing.length; ++i) {
                string memory name = _nameOf(changing[i]);
                vm.prank(callers[c]);
                (bool ok, bytes memory answer) = address(companies).call(_companyCall(name));
                bool refusedAsNotOwner = !ok && keccak256(answer) == keccak256(notOwner);
                assertEq(refusedAsNotOwner, _ownerOnly(name), name);
            }
        }
        // The confirmer's own write passed for it: it confirmed companyA's line.
        assertEq(companies.companyOf(companyA).confirmedBy, hot, "the confirmer confirmed");

        // The owner's three functions pass for the owner.
        bytes memory call_ = _companyCall("setConfirmer");
        vm.prank(cold);
        (bool passed,) = address(companies).call(call_);
        assertTrue(passed, "setConfirmer passes for the owner");
        assertEq(companies.confirmer(), nextConfirmer);
        call_ = _companyCall("voidConfirmer");
        vm.prank(cold);
        (passed,) = address(companies).call(call_);
        assertTrue(passed, "voidConfirmer passes for the owner");
        assertEq(companies.voidedFrom(hot), _now());
        call_ = _companyCall("transferOwnership");
        vm.prank(cold);
        (passed,) = address(companies).call(call_);
        assertTrue(passed, "transferOwnership passes for the owner");
        assertEq(companies.pendingOwner(), nextOwner);

        // `acceptOwnership` refuses the owner itself, which is not the pending owner; the pending
        // owner accepts, and is from then on the only owner.
        vm.prank(cold);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, cold));
        companies.acceptOwnership();
        vm.prank(nextOwner);
        companies.acceptOwnership();
        assertEq(companies.owner(), nextOwner);
        assertEq(companies.pendingOwner(), address(0));
        vm.prank(cold);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, cold));
        companies.setConfirmer(hot);

        // Ownership is never renounced, not even by the owner.
        vm.prank(nextOwner);
        vm.expectRevert(CompanyRecord.CannotRenounce.selector);
        companies.renounceOwnership();
        assertEq(companies.owner(), nextOwner);
    }

    // ------------------------------------------------------------------
    // What the record holds plays no part in its answers
    // ------------------------------------------------------------------

    /// @dev The four answers `test_recordIgnoresWhatItHolds` compares.
    struct Answers {
        address treasury;
        bool inForce;
        bytes32 inForceReason;
        bool checkOk;
        bytes32 checkReason;
        bool actOk;
        bytes32 actReason;
        address actLegalBody;
        uint256 actAgentId;
    }

    function _answers(address body, bytes12 id, MockRolesCaller rules, bytes32 act, bytes memory signature)
        internal
        view
        returns (Answers memory a)
    {
        a.treasury = record.treasuryOf(body);
        (a.inForce, a.inForceReason) = record.grantInForce(id);
        (a.checkOk, a.checkReason) = rules.ask(address(record), id);
        (a.actOk, a.actReason, a.actLegalBody, a.actAgentId) = record.checkAct(id, act, signature);
    }

    /// USDC and coin sent to the record's own address change none of its answers: it reads no
    /// balance of its own, and has no function that could move them.
    function test_recordIgnoresWhatItHolds() public {
        (address body, bytes12 id) = _linkedBodyWithGrantAndKey();
        _nameBy(guardianPk, body, treasury);
        _accept(treasury, body);
        MockRolesCaller rules = new MockRolesCaller(treasury);
        bytes32 act = keccak256("an order of 40 USDC from a supplier");
        bytes memory signature = _signAct(agentKeyPk, id, act);

        Answers memory before = _answers(body, id, rules, act, signature);
        assertEq(before.treasury, treasury, "before: the treasury is agreed");
        assertTrue(before.inForce, "before: the grant is in force");
        assertTrue(before.checkOk, "before: check says yes");
        assertTrue(before.actOk, "before: checkAct says yes");
        assertEq(before.actLegalBody, body);
        assertEq(before.actAgentId, agentId);

        usdc.mint(address(record), 1_000_000 * 1e6);
        vm.deal(address(record), 1_000 ether);
        assertEq(usdc.balanceOf(address(record)), 1_000_000 * 1e6);
        assertEq(address(record).balance, 1_000 ether);

        Answers memory afterwards = _answers(body, id, rules, act, signature);
        assertEq(afterwards.treasury, before.treasury, "treasuryOf");
        assertEq(afterwards.inForce, before.inForce, "grantInForce");
        assertEq(afterwards.inForceReason, before.inForceReason, "grantInForce: reason");
        assertEq(afterwards.checkOk, before.checkOk, "check");
        assertEq(afterwards.checkReason, before.checkReason, "check: reason");
        assertEq(afterwards.actOk, before.actOk, "checkAct");
        assertEq(afterwards.actReason, before.actReason, "checkAct: reason");
        assertEq(afterwards.actLegalBody, before.actLegalBody, "checkAct: legal body");
        assertEq(afterwards.actAgentId, before.actAgentId, "checkAct: agent");
    }
}
