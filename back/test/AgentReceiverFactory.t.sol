// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {AgentReceiver} from "../src/AgentReceiver.sol";
import {AgentReceiverFactory} from "../src/AgentReceiverFactory.sol";
import {MockForwarder} from "./mocks/MockForwarder.sol";
import {MockGatewayWallet} from "./mocks/MockGatewayWallet.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";
import {TreasuryTestBase} from "./helpers/TreasuryTestBase.sol";

/// @dev The shared fixture of the receiving contract's two suites: the treasury record's fixture,
///      a mock USDC, a mock Gateway wallet that holds it, and the creator of receiving contracts
///      on that record. It makes a body that collects: a treasury named by the guardian and
///      accepted by the treasury, the fixture's agent key named, and its receiving contract
///      created by its guardian.
abstract contract AgentReceiverTestBase is TreasuryTestBase {
    /// @dev Arc's number at the Gateway.
    uint32 internal constant DOMAIN = 26;
    /// @dev How many blocks the mock Gateway makes an exit wait.
    uint256 internal constant EXIT_DELAY = 1_000;

    MockUSDC internal usdc;
    MockGatewayWallet internal gatewayWallet;
    address internal gatewayMinter = makeAddr("gatewayMinter");
    AgentReceiverFactory internal receivers;
    /// @dev The treasury of the collecting bodies: an account that accepts plain sends.
    address internal treasury = makeAddr("treasury");

    function setUp() public virtual override {
        super.setUp();
        usdc = new MockUSDC();
        gatewayWallet = new MockGatewayWallet(address(usdc), EXIT_DELAY);
        receivers =
            new AgentReceiverFactory(address(record), address(usdc), address(gatewayWallet), gatewayMinter, DOMAIN);
    }

    /// @dev `account` as the 32-byte word the Gateway's requests carry addresses in.
    function _b32(address account) internal pure returns (bytes32) {
        return bytes32(uint256(uint160(account)));
    }

    /// @dev `caller` asks the creator for `body`'s receiving contract.
    function _createBy(address caller, address body) internal returns (AgentReceiver receiver) {
        vm.prank(caller);
        receiver = AgentReceiver(payable(receivers.create(body)));
    }

    /// @dev A new body of the fixture's guardian that collects: `treasury` named by the guardian's
    ///      signature and accepted by its own call, the fixture's `agentKey` named by the
    ///      guardian's signature, and its receiving contract created by the guardian.
    function _collecting() internal returns (address body, AgentReceiver receiver) {
        body = _bodyOf(guardianPk);
        _nameBy(guardianPk, body, treasury);
        _accept(treasury, body);
        _setKeyBy(guardianPk, body, agentKey);
        receiver = _createBy(guardian, body);
        assertEq(record.treasuryOf(body), treasury, "the treasury is agreed");
        assertEq(record.agentKeyOf(body), agentKey, "the agent key is named");
    }

    /// @dev Credits `value` of USDC to `depositor` at the mock Gateway.
    function _credit(address depositor, uint256 value) internal {
        usdc.mint(address(this), value);
        usdc.approve(address(gatewayWallet), value);
        gatewayWallet.credit(depositor, value);
    }

    /// @dev The block number now, read through the cheatcode: under the IR pipeline the optimizer
    ///      may reuse a `block.number` read from before a `vm.roll`.
    function _blockNow() internal view returns (uint256) {
        return vm.getBlockNumber();
    }
}

/// @dev The creator of receiving contracts: only the guardian of now creates a legal body's
///      receiving contract, once, by its own call, at the address `receiverOf` gives before and
///      after; each receiving contract copies the creator's shared facts.
contract AgentReceiverFactoryTest is AgentReceiverTestBase {
    /// @dev `log` is `ReceiverCreated(body, receiver, guardian_)` from the creator.
    function _assertCreated(Vm.Log memory log, address body, address receiver, address guardian_) internal view {
        assertEq(log.emitter, address(receivers), "ReceiverCreated: emitter");
        assertEq(log.topics.length, 4, "ReceiverCreated: topics");
        assertEq(log.topics[0], AgentReceiverFactory.ReceiverCreated.selector, "ReceiverCreated: selector");
        assertEq(log.topics[1], _topic(body), "ReceiverCreated: legal body");
        assertEq(log.topics[2], _topic(receiver), "ReceiverCreated: receiver");
        assertEq(log.topics[3], _topic(guardian_), "ReceiverCreated: guardian");
        assertEq(log.data.length, 0, "ReceiverCreated: no data");
    }

    // ------------------------------------------------------------------
    // The creator's own facts
    // ------------------------------------------------------------------

    function test_constructor_zeroAddressRefused() public {
        address wallet = address(gatewayWallet);
        vm.expectRevert(AgentReceiverFactory.ZeroAddress.selector);
        new AgentReceiverFactory(address(0), address(usdc), wallet, gatewayMinter, DOMAIN);
        vm.expectRevert(AgentReceiverFactory.ZeroAddress.selector);
        new AgentReceiverFactory(address(record), address(0), wallet, gatewayMinter, DOMAIN);
        vm.expectRevert(AgentReceiverFactory.ZeroAddress.selector);
        new AgentReceiverFactory(address(record), address(usdc), address(0), gatewayMinter, DOMAIN);
        vm.expectRevert(AgentReceiverFactory.ZeroAddress.selector);
        new AgentReceiverFactory(address(record), address(usdc), wallet, address(0), DOMAIN);

        // Domain zero is a real Gateway domain, so it is accepted.
        AgentReceiverFactory zeroDomain =
            new AgentReceiverFactory(address(record), address(usdc), wallet, gatewayMinter, 0);
        assertEq(zeroDomain.gatewayDomain(), 0);
    }

    // ------------------------------------------------------------------
    // Who creates
    // ------------------------------------------------------------------

    function test_create_byGuardian() public {
        address body = _bodyOf(guardianPk);
        (address predicted, bool created) = receivers.receiverOf(body);
        assertFalse(created, "not created yet");
        assertEq(predicted.code.length, 0);

        vm.recordLogs();
        vm.prank(guardian);
        address receiver = receivers.create(body);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(receiver, predicted, "created where predicted");
        assertGt(receiver.code.length, 0, "the receiving contract has code");
        assertEq(AgentReceiver(payable(receiver)).legalBody(), body, "for its legal body");
        assertEq(logs.length, 1, "one event");
        _assertCreated(logs[0], body, receiver, guardian);
    }

    function test_create_byContractGuardian() public {
        (address body, MockForwarder wallet) = _bodyOfContractGuardian();
        assertEq(_guardianInFactory(body), address(wallet));

        vm.recordLogs();
        bytes memory answer = wallet.forward(address(receivers), abi.encodeCall(AgentReceiverFactory.create, (body)));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        address receiver = abi.decode(answer, (address));

        (address predicted, bool created) = receivers.receiverOf(body);
        assertEq(receiver, predicted, "created where predicted");
        assertTrue(created, "created by the guardian's own call");
        assertEq(AgentReceiver(payable(receiver)).legalBody(), body);
        assertEq(logs.length, 1, "one event");
        _assertCreated(logs[0], body, receiver, address(wallet));
    }

    function test_create_strangerRefused() public {
        address body = _bodyOf(guardianPk);
        _setKeyBy(guardianPk, body, agentKey);

        // Nobody but the guardian: not a stranger, not the agent's key, not the identity's owner,
        // not the factory's owner, not the legal body itself.
        address[5] memory callers = [stranger, agentKey, idOwner, novi, body];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(AgentReceiverFactory.NotGuardian.selector);
            receivers.create(body);
        }
        (address predicted, bool created) = receivers.receiverOf(body);
        assertFalse(created, "nothing created");
        assertEq(predicted.code.length, 0);
    }

    function test_create_unknownBodyRefused() public {
        address notABody = makeAddr("notABody");

        vm.prank(stranger);
        vm.expectRevert(AgentReceiverFactory.NotGuardian.selector);
        receivers.create(notABody);

        // The zero address has no guardian either.
        vm.prank(stranger);
        vm.expectRevert(AgentReceiverFactory.NotGuardian.selector);
        receivers.create(address(0));

        // A guardian of zero matches no caller, not even a call from the zero address.
        vm.prank(address(0));
        vm.expectRevert(AgentReceiverFactory.NotGuardian.selector);
        receivers.create(notABody);

        // The guardian of a real body is not the guardian of an address the factory did not create.
        _bodyOf(guardianPk);
        vm.prank(guardian);
        vm.expectRevert(AgentReceiverFactory.NotGuardian.selector);
        receivers.create(notABody);

        (, bool created) = receivers.receiverOf(notABody);
        assertFalse(created);
    }

    function test_create_twiceRefused() public {
        address body = _bodyOf(guardianPk);
        address receiver = address(_createBy(guardian, body));

        vm.prank(guardian);
        vm.expectRevert(AgentReceiverFactory.AlreadyCreated.selector);
        receivers.create(body);

        (address predicted, bool created) = receivers.receiverOf(body);
        assertEq(predicted, receiver, "the first one stays");
        assertTrue(created);
    }

    function test_create_afterAChangeOfGuardian() public {
        address body = _bodyOf(guardianPk);
        uint256 nextPk = 0xB0B3;
        address next = vm.addr(nextPk);
        _scheduleGuardianChange(body, guardianPk, nextPk);

        // While the change waits, the guardian is still the old one.
        vm.prank(next);
        vm.expectRevert(AgentReceiverFactory.NotGuardian.selector);
        receivers.create(body);

        _completeGuardianChange(body);
        assertEq(_guardianInFactory(body), next, "the factory records the new guardian");

        // The old guardian is refused, the new one creates.
        vm.prank(guardian);
        vm.expectRevert(AgentReceiverFactory.NotGuardian.selector);
        receivers.create(body);

        vm.recordLogs();
        vm.prank(next);
        address receiver = receivers.create(body);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        _assertCreated(logs[0], body, receiver, next);
        (address predicted,) = receivers.receiverOf(body);
        assertEq(receiver, predicted, "the address does not depend on the guardian");
    }

    // ------------------------------------------------------------------
    // Where
    // ------------------------------------------------------------------

    function test_receiverOf_predictsBeforeAndAfter() public {
        address body = _bodyOf(guardianPk);
        (address before, bool createdBefore) = receivers.receiverOf(body);
        assertFalse(createdBefore, "before: not created");

        address receiver = address(_createBy(guardian, body));

        (address afterwards, bool createdAfter) = receivers.receiverOf(body);
        assertTrue(createdAfter, "after: created");
        assertEq(afterwards, before, "the same address before and after");
        assertEq(receiver, before, "the created contract is at that address");
    }

    /// The address follows the documented rule, computed here from EIP-1014 with no help from
    /// the creator: CREATE2 by the creator, with the legal body's address as a word for salt, over
    /// the receiving contract's creation code followed by the legal body as its one argument.
    /// `create` and `receiverOf` agreeing with each other is not enough, since both would follow
    /// a rule that drifted from the documented one.
    function test_receiverOf_isCreate2OverTheLegalBody() public {
        address body = _bodyOf(guardianPk);
        bytes32 salt = bytes32(uint256(uint160(body)));
        bytes32 initCodeHash = keccak256(abi.encodePacked(type(AgentReceiver).creationCode, abi.encode(body)));
        address expected = address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(receivers), salt, initCodeHash))))
        );
        assertEq(vm.computeCreate2Address(salt, initCodeHash, address(receivers)), expected, "the cheatcode agrees");

        (address predicted, bool created) = receivers.receiverOf(body);
        assertFalse(created);
        assertEq(predicted, expected, "receiverOf follows the rule");
        address receiver = address(_createBy(guardian, body));
        assertEq(receiver, expected, "create follows the rule");
        assertGt(receiver.code.length, 0, "the receiving contract is there");
    }

    function test_twoBodiesTwoReceivers() public {
        address first = _bodyOf(guardianPk);
        address second = _bodyOf(guardianPk);
        address third = _bodyOf(0xB0B4);

        address a = address(_createBy(guardian, first));
        address b = address(_createBy(guardian, second));
        address c = address(_createBy(vm.addr(0xB0B4), third));

        assertTrue(a != b && b != c && a != c, "one receiving contract per legal body");
        assertEq(AgentReceiver(payable(a)).legalBody(), first);
        assertEq(AgentReceiver(payable(b)).legalBody(), second);
        assertEq(AgentReceiver(payable(c)).legalBody(), third);
        (address predicted,) = receivers.receiverOf(second);
        assertEq(predicted, b);

        // Creating one does not create another.
        address fourth = _bodyOf(guardianPk);
        (, bool created) = receivers.receiverOf(fourth);
        assertFalse(created);
    }

    function test_receiver_copiesTheSharedFacts() public {
        assertEq(address(receivers.record()), address(record));
        assertEq(address(receivers.legalBodyFactory()), address(factory), "the legal body factory is the record's");
        assertEq(address(receivers.legalBodyFactory()), address(record.factory()));
        assertEq(receivers.usdc(), address(usdc));
        assertEq(receivers.gatewayWallet(), address(gatewayWallet));
        assertEq(receivers.gatewayMinter(), gatewayMinter);
        assertEq(receivers.gatewayDomain(), DOMAIN);

        address body = _bodyOf(guardianPk);
        AgentReceiver receiver = _createBy(guardian, body);
        assertEq(receiver.legalBody(), body);
        assertEq(address(receiver.record()), address(record));
        assertEq(address(receiver.legalBodyFactory()), address(factory));
        assertEq(receiver.usdc(), address(usdc));
        assertEq(receiver.gatewayWallet(), address(gatewayWallet));
        assertEq(receiver.gatewayMinter(), gatewayMinter);
        assertEq(receiver.gatewayDomain(), DOMAIN);
    }

    // ------------------------------------------------------------------
    // Money
    // ------------------------------------------------------------------

    function test_moneySentBeforeCreationIsSweptAfter() public {
        address body = _bodyOf(guardianPk);
        _nameBy(guardianPk, body, treasury);
        _accept(treasury, body);
        (address predicted, bool created) = receivers.receiverOf(body);
        assertFalse(created);

        // A buyer pays the address before the contract is there.
        usdc.mint(predicted, 2_000_000);
        assertEq(usdc.balanceOf(predicted), 2_000_000);

        AgentReceiver receiver = _createBy(guardian, body);
        assertEq(address(receiver), predicted);

        vm.prank(stranger);
        uint256 moved = receiver.sweep();
        assertEq(moved, 2_000_000);
        assertEq(usdc.balanceOf(treasury), 2_000_000, "the treasury holds it");
        assertEq(usdc.balanceOf(predicted), 0);
    }

    // ------------------------------------------------------------------
    // Gas
    // ------------------------------------------------------------------

    /// @dev Logs the gas of creating a receiving contract and of one sweep that moves USDC to the
    ///      treasury. Run as one test, `vm.cool` before each call makes the storage slots of the
    ///      accounts it names cold again; in this forge it leaves the accounts themselves warm,
    ///      and the receiving contract's USDC slot, written by the mint in this same test, is
    ///      priced as a slot changed earlier in the transaction. Run with `--isolate`, each call
    ///      is a transaction of its own, and the number includes its base cost and its calldata.
    function test_gas_createAndSweep() public {
        address body = _bodyOf(guardianPk);
        _nameBy(guardianPk, body, treasury);
        _accept(treasury, body);
        (address predicted,) = receivers.receiverOf(body);
        usdc.mint(predicted, 1_000_000);

        vm.cool(address(receivers));
        vm.cool(address(factory));
        vm.prank(guardian);
        uint256 start = gasleft();
        address receiver = receivers.create(body);
        uint256 createGas = start - gasleft();
        assertEq(receiver, predicted);

        vm.cool(receiver);
        vm.cool(address(record));
        vm.cool(address(usdc));
        vm.cool(treasury);
        start = gasleft();
        uint256 moved = AgentReceiver(payable(receiver)).sweep();
        uint256 sweepGas = start - gasleft();
        assertEq(moved, 1_000_000);
        assertEq(usdc.balanceOf(treasury), 1_000_000);

        emit log_named_uint("gas of create, a new receiving contract", createGas);
        emit log_named_uint("gas of sweep, USDC to the treasury", sweepGas);
    }
}
