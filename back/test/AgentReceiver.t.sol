// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AgentReceiver} from "../src/AgentReceiver.sol";
import {AgentReceiverFactory} from "../src/AgentReceiverFactory.sol";
import {LegalBody} from "../src/LegalBody.sol";
import {TreasuryRecord} from "../src/TreasuryRecord.sol";
import {ILegalBody} from "../src/interfaces/ILegalBody.sol";
import {ILegalBodyFactoryReads} from "../src/interfaces/ILegalBodyFactoryReads.sol";
import {GatewayBurnIntent} from "../src/libraries/GatewayBurnIntent.sol";
import {MockERC1271Wallet} from "./mocks/MockERC1271Wallet.sol";
import {MockForwarder} from "./mocks/MockForwarder.sol";
import {MockGatewayWallet} from "./mocks/MockGatewayWallet.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";
import {AgentReceiverTestBase} from "./AgentReceiverFactory.t.sol";

/// @dev A token whose transfer out of the receiving contract calls back into that contract once,
///      from inside the transfer: `sweep`, `sweepToken` of itself, and `startExit`, in that order.
///      Each call's answer or revert is kept, so the test reads what each call did.
contract CallbackToken is ERC20 {
    AgentReceiver public receiver;
    bool private _armed;

    bool public sweepPassed;
    bool public sweepTokenPassed;
    bool public startExitPassed;
    bytes public sweepError;
    bytes public sweepTokenError;
    bytes public startExitError;

    constructor() ERC20("Callback Token", "CALL") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    /// @dev The next transfer out of `receiver_` calls back into it.
    function arm(AgentReceiver receiver_) external {
        receiver = receiver_;
        _armed = true;
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (_armed && from == address(receiver)) {
            _armed = false;
            try receiver.sweep() returns (uint256) {
                sweepPassed = true;
            } catch (bytes memory err) {
                sweepError = err;
            }
            try receiver.sweepToken(address(this)) returns (uint256) {
                sweepTokenPassed = true;
            } catch (bytes memory err) {
                sweepTokenError = err;
            }
            try receiver.startExit() returns (uint256) {
                startExitPassed = true;
            } catch (bytes memory err) {
                startExitError = err;
            }
        }
    }
}

/// @dev A USDC whose `transfer` answers false, and moves nothing, when the sender is the one
///      account it is told to refuse; every other transfer is a plain ERC-20 transfer. So the
///      Gateway stand-in can still pay the receiving contract, and the receiving contract's own
///      transfers answer false.
contract FalseAnsweringUsdc is ERC20 {
    address public refused;

    constructor() ERC20("USD Coin", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    /// @dev From now on, a transfer sent by `account` answers false and moves nothing.
    function refuse(address account) external {
        refused = account;
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        if (msg.sender == refused) return false;
        return super.transfer(to, value);
    }
}

/// @dev The receiving contract: everything that arrives, by a plain token send, a plain coin send
///      or Circle's Gateway, reaches only the treasury the record names for its legal body, and
///      waits when there is none. The Gateway's fast road needs the agent key's or the guardian's
///      signature over the Gateway's own request, in one shape only; its slow road is started only
///      by the agent's key or the guardian and finished by anyone.
contract AgentReceiverTest is AgentReceiverTestBase {
    /// @dev The reasons the receiving contract gives, with their numbers.
    uint8 internal constant OK = 0;
    uint8 internal constant BAD_HASH = 1;
    uint8 internal constant BAD_VERSION = 2;
    uint8 internal constant BAD_SOURCE_DOMAIN = 3;
    uint8 internal constant BAD_DESTINATION_DOMAIN = 4;
    uint8 internal constant BAD_SOURCE_CONTRACT = 5;
    uint8 internal constant BAD_DESTINATION_CONTRACT = 6;
    uint8 internal constant BAD_SOURCE_TOKEN = 7;
    uint8 internal constant BAD_DESTINATION_TOKEN = 8;
    uint8 internal constant BAD_DEPOSITOR = 9;
    uint8 internal constant BAD_RECIPIENT = 10;
    uint8 internal constant BAD_SIGNER = 11;
    uint8 internal constant BAD_CALLER = 12;
    uint8 internal constant BAD_HOOK_DATA = 13;
    uint8 internal constant FEE_ABOVE_CAP = 14;
    uint8 internal constant VALUE_UNDER_MINIMUM = 15;
    uint8 internal constant NO_TREASURY = 16;
    uint8 internal constant BAD_APPROVAL = 17;

    bytes4 internal constant YES = 0x1626ba7e;
    bytes4 internal constant NO = 0xffffffff;

    /// @dev The amount and the fee ceiling of the default collection: 1 USDC, 0.0077 USDC.
    uint256 internal constant VALUE = 1_000_000;
    uint256 internal constant FEE = 7_700;
    bytes32 internal constant SALT = keccak256("a collection");

    uint256 internal strangerPk = 0x5757;
    address internal treasury2 = makeAddr("treasury2");

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    /// @dev A same-chain Gateway exit request from `receiver`'s balance to `recipient`.
    function _intent(AgentReceiver receiver, address recipient, uint256 value, uint256 maxFee)
        internal
        view
        returns (GatewayBurnIntent.BurnIntent memory)
    {
        return GatewayBurnIntent.BurnIntent({
            maxBlockHeight: _blockNow() + 1_000,
            maxFee: maxFee,
            spec: GatewayBurnIntent.TransferSpec({
                version: 1,
                sourceDomain: DOMAIN,
                destinationDomain: DOMAIN,
                sourceContract: _b32(address(gatewayWallet)),
                destinationContract: _b32(gatewayMinter),
                sourceToken: _b32(address(usdc)),
                destinationToken: _b32(address(usdc)),
                sourceDepositor: _b32(address(receiver)),
                destinationRecipient: _b32(recipient),
                sourceSigner: _b32(address(receiver)),
                destinationCaller: bytes32(0),
                value: value,
                salt: SALT,
                hookData: ""
            })
        });
    }

    /// @dev The default collection from `receiver` to the fixture's treasury.
    function _good(AgentReceiver receiver) internal view returns (GatewayBurnIntent.BurnIntent memory) {
        return _intent(receiver, treasury, VALUE, FEE);
    }

    function _digest(GatewayBurnIntent.BurnIntent memory intent) internal pure returns (bytes32) {
        return GatewayBurnIntent.digest(intent);
    }

    /// @dev `pk`'s signature over the request's own digest.
    function _approve(uint256 pk, GatewayBurnIntent.BurnIntent memory intent) internal pure returns (bytes memory) {
        return _sign(pk, _digest(intent));
    }

    /// @dev The reason `check` gives for `intent` under its own digest, approved by `pk`.
    function _reasonOf(AgentReceiver receiver, GatewayBurnIntent.BurnIntent memory intent, uint256 pk)
        internal
        view
        returns (uint8)
    {
        bytes32 hash = _digest(intent);
        return receiver.check(hash, intent, _sign(pk, hash));
    }

    /// @dev `check` gives `expected` for `intent` and `approval` under `hash`, and
    ///      `isValidSignature` answers yes exactly when that is `OK`.
    function _assertAnswer(
        AgentReceiver receiver,
        bytes32 hash,
        GatewayBurnIntent.BurnIntent memory intent,
        bytes memory approval,
        uint8 expected
    ) internal view {
        assertEq(receiver.check(hash, intent, approval), expected, "check: reason");
        bytes4 answer = receiver.isValidSignature(hash, abi.encode(intent, approval));
        assertEq(answer, expected == OK ? YES : NO, "isValidSignature: answer");
    }

    /// @dev The same, under the request's own digest.
    function _assertReason(
        AgentReceiver receiver,
        GatewayBurnIntent.BurnIntent memory intent,
        bytes memory approval,
        uint8 expected
    ) internal view {
        _assertAnswer(receiver, _digest(intent), intent, approval, expected);
    }

    /// @dev `log` is `Swept(treasury_, token, value)` from `receiver`.
    function _assertSwept(Vm.Log memory log, address receiver, address treasury_, address token, uint256 value)
        internal
        pure
    {
        assertEq(log.emitter, receiver, "Swept: emitter");
        assertEq(log.topics.length, 3, "Swept: topics");
        assertEq(log.topics[0], AgentReceiver.Swept.selector, "Swept: selector");
        assertEq(log.topics[1], _topic(treasury_), "Swept: treasury");
        assertEq(log.topics[2], _topic(token), "Swept: token");
        assertEq(log.data, abi.encode(value), "Swept: value");
    }

    /// @dev The logs `receiver` itself emitted among `logs`.
    function _logsOf(Vm.Log[] memory logs, address receiver) internal pure returns (Vm.Log[] memory own) {
        uint256 count;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == receiver) ++count;
        }
        own = new Vm.Log[](count);
        count = 0;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == receiver) own[count++] = logs[i];
        }
    }

    /// @dev `treasury_`, which has accepted `body`, becomes its treasury by the guardian's signature.
    function _renameTo(address body, address treasury_) internal {
        _accept(treasury_, body);
        _nameBy(guardianPk, body, treasury_);
        assertEq(record.treasuryOf(body), treasury_, "renamed");
    }

    /// @dev A body of the fixture's guardian with `treasury` agreed and no agent key, and its
    ///      receiving contract.
    function _collectingWithoutKey() internal returns (address body, AgentReceiver receiver) {
        body = _bodyOf(guardianPk);
        _nameBy(guardianPk, body, treasury);
        _accept(treasury, body);
        receiver = _createBy(guardian, body);
        assertEq(record.agentKeyOf(body), address(0));
    }

    /// @dev A body whose guardian is a contract account with no signing feature, set up by that
    ///      guardian's own calls: `treasury` named, agreed, and the receiving contract created.
    function _collectingForContractGuardian()
        internal
        returns (address body, MockForwarder wallet, AgentReceiver receiver)
    {
        (body, wallet) = _bodyOfContractGuardian();
        uint256 d = _deadline();
        wallet.forward(address(record), abi.encodeCall(TreasuryRecord.setTreasury, (body, treasury, d, "")));
        _accept(treasury, body);
        bytes memory answer = wallet.forward(address(receivers), abi.encodeCall(AgentReceiverFactory.create, (body)));
        receiver = AgentReceiver(payable(abi.decode(answer, (address))));
        assertEq(record.treasuryOf(body), treasury);
    }

    // ------------------------------------------------------------------
    // The Gateway's digest
    // ------------------------------------------------------------------

    function test_digest_matchesCirclesAcceptedRequest() public pure {
        GatewayBurnIntent.BurnIntent memory intent = GatewayBurnIntent.BurnIntent({
            maxBlockHeight: 79215889,
            maxFee: 7700,
            spec: GatewayBurnIntent.TransferSpec({
                version: 1,
                sourceDomain: 26,
                destinationDomain: 26,
                sourceContract: 0x0000000000000000000000000077777d7eba4688bdef3e311b846f25870a19b9,
                destinationContract: 0x0000000000000000000000000022222abe238cc2c7bb1f21003f0a260052475b,
                sourceToken: 0x0000000000000000000000003600000000000000000000000000000000000000,
                destinationToken: 0x0000000000000000000000003600000000000000000000000000000000000000,
                sourceDepositor: 0x000000000000000000000000d3e955b16ffd873b8162fba96cfb564376e9b218,
                destinationRecipient: 0x000000000000000000000000ac0710c672f30fed75e6c07dfa0e77cf05db102f,
                sourceSigner: 0x000000000000000000000000d3e955b16ffd873b8162fba96cfb564376e9b218,
                destinationCaller: bytes32(0),
                value: 50000,
                salt: 0xdd4c17c02349e7092d8071d30a0ce787f0ca8fe6a5a3879eadd22c08a0748fd2,
                hookData: ""
            })
        });
        assertEq(
            GatewayBurnIntent.digest(intent),
            0x437651a57035ef608a04424f1dbf5fbde864f20de9515e1b8c4256f5835676e9,
            "the digest of the request Circle accepted on Arc testnet"
        );
    }

    // ------------------------------------------------------------------
    // Who approves a collection
    // ------------------------------------------------------------------

    function test_isValid_approvedByAgentKey() public {
        (, AgentReceiver receiver) = _collecting();
        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        _assertReason(receiver, intent, _approve(agentKeyPk, intent), OK);
    }

    function test_isValid_byGuardianKey() public {
        (, AgentReceiver receiver) = _collecting();
        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        _assertReason(receiver, intent, _approve(guardianPk, intent), OK);
    }

    function test_isValid_byGuardianContractAccount() public {
        (address body, MockERC1271Wallet wallet) = _bodyOf1271Guardian();
        _nameBy(walletSignerPk, body, treasury);
        _accept(treasury, body);
        AgentReceiver receiver = _createBy(address(wallet), body);
        assertEq(record.agentKeyOf(body), address(0), "no agent key: only the guardian can approve");

        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        // The wallet answers for its signer's signatures through ERC-1271.
        _assertReason(receiver, intent, _approve(walletSignerPk, intent), OK);
        // When the wallet refuses, the same signature is no approval.
        vm.prank(vm.addr(walletSignerPk));
        wallet.setRefuseAll(true);
        _assertReason(receiver, intent, _approve(walletSignerPk, intent), BAD_APPROVAL);
    }

    function test_isValid_byAgentKeyThatIsAContractAccount() public {
        uint256 keyOwnerPk = 0xA6E8;
        MockERC1271Wallet keyWallet = new MockERC1271Wallet(vm.addr(keyOwnerPk));
        address body = _bodyOf(guardianPk);
        _nameBy(guardianPk, body, treasury);
        _accept(treasury, body);
        _setKeyBy(guardianPk, body, address(keyWallet));
        AgentReceiver receiver = _createBy(guardian, body);

        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        _assertReason(receiver, intent, _approve(keyOwnerPk, intent), OK);
    }

    function test_isValid_strangerApprovalRefused() public {
        (, AgentReceiver receiver) = _collecting();
        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        _assertReason(receiver, intent, _approve(strangerPk, intent), BAD_APPROVAL);
        // The key of the identity's owner approves nothing either.
        _assertReason(receiver, intent, _approve(ownerPk, intent), BAD_APPROVAL);
    }

    function test_isValid_emptyApprovalRefused() public {
        (, AgentReceiver receiver) = _collecting();
        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        _assertReason(receiver, intent, "", BAD_APPROVAL);

        // A signature with no request in it does not decode: the ERC-1271 call reverts.
        bytes32 hash = _digest(intent);
        vm.expectRevert();
        receiver.isValidSignature(hash, "");

        // The same with a guardian that is an ERC-1271 wallet, asked with nothing to check.
        (address body, MockERC1271Wallet wallet) = _bodyOf1271Guardian();
        _nameBy(walletSignerPk, body, treasury);
        _accept(treasury, body);
        AgentReceiver walletReceiver = _createBy(address(wallet), body);
        _assertReason(walletReceiver, _good(walletReceiver), "", BAD_APPROVAL);
    }

    function test_isValid_noAgentKeyAndStrangerRefused() public {
        (, AgentReceiver receiver) = _collectingWithoutKey();
        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        _assertReason(receiver, intent, _approve(strangerPk, intent), BAD_APPROVAL);
        // The fixture's agent key, not named for this body, approves nothing.
        _assertReason(receiver, intent, _approve(agentKeyPk, intent), BAD_APPROVAL);
        // The guardian still approves.
        _assertReason(receiver, intent, _approve(guardianPk, intent), OK);
    }

    // ------------------------------------------------------------------
    // The shape of a collection
    // ------------------------------------------------------------------

    function test_check_eachFieldWrong() public {
        (, AgentReceiver receiver) = _collecting();
        MockUSDC otherToken = new MockUSDC();

        // The receiving contract's reasons are the test contract's fifteen, then its own two.
        assertEq(receiver.OK(), OK);
        assertEq(receiver.BAD_HASH(), BAD_HASH);
        assertEq(receiver.BAD_VERSION(), BAD_VERSION);
        assertEq(receiver.BAD_SOURCE_DOMAIN(), BAD_SOURCE_DOMAIN);
        assertEq(receiver.BAD_DESTINATION_DOMAIN(), BAD_DESTINATION_DOMAIN);
        assertEq(receiver.BAD_SOURCE_CONTRACT(), BAD_SOURCE_CONTRACT);
        assertEq(receiver.BAD_DESTINATION_CONTRACT(), BAD_DESTINATION_CONTRACT);
        assertEq(receiver.BAD_SOURCE_TOKEN(), BAD_SOURCE_TOKEN);
        assertEq(receiver.BAD_DESTINATION_TOKEN(), BAD_DESTINATION_TOKEN);
        assertEq(receiver.BAD_DEPOSITOR(), BAD_DEPOSITOR);
        assertEq(receiver.BAD_RECIPIENT(), BAD_RECIPIENT);
        assertEq(receiver.BAD_SIGNER(), BAD_SIGNER);
        assertEq(receiver.BAD_CALLER(), BAD_CALLER);
        assertEq(receiver.BAD_HOOK_DATA(), BAD_HOOK_DATA);
        assertEq(receiver.FEE_ABOVE_CAP(), FEE_ABOVE_CAP);
        assertEq(receiver.VALUE_UNDER_MINIMUM(), VALUE_UNDER_MINIMUM);
        assertEq(receiver.NO_TREASURY(), NO_TREASURY);
        assertEq(receiver.BAD_APPROVAL(), BAD_APPROVAL);

        // The good request passes. Each request below changes one field of it, and the agent's
        // key signs that request's own digest, so the one field is all that is wrong.
        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        assertEq(_reasonOf(receiver, intent, agentKeyPk), OK, "the good request");

        // 1. The hash is not the request's digest.
        bytes32 otherHash = keccak256(abi.encode(_digest(intent)));
        assertEq(receiver.check(otherHash, intent, _sign(agentKeyPk, otherHash)), BAD_HASH, "1");

        intent = _good(receiver);
        intent.spec.version = 2;
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_VERSION, "2");

        intent = _good(receiver);
        intent.spec.sourceDomain = 6;
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_SOURCE_DOMAIN, "3");

        intent = _good(receiver);
        intent.spec.destinationDomain = 0;
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_DESTINATION_DOMAIN, "4");

        intent = _good(receiver);
        intent.spec.sourceContract = _b32(gatewayMinter);
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_SOURCE_CONTRACT, "5");

        intent = _good(receiver);
        intent.spec.destinationContract = _b32(address(gatewayWallet));
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_DESTINATION_CONTRACT, "6");

        intent = _good(receiver);
        intent.spec.sourceToken = _b32(address(otherToken));
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_SOURCE_TOKEN, "7");

        intent = _good(receiver);
        intent.spec.destinationToken = _b32(address(otherToken));
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_DESTINATION_TOKEN, "8");

        intent = _good(receiver);
        intent.spec.sourceDepositor = _b32(stranger);
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_DEPOSITOR, "9");

        intent = _good(receiver);
        intent.spec.destinationRecipient = _b32(stranger);
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_RECIPIENT, "10");

        intent = _good(receiver);
        intent.spec.sourceSigner = _b32(agentKey);
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_SIGNER, "11");

        intent = _good(receiver);
        intent.spec.destinationCaller = _b32(stranger);
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_CALLER, "12");

        intent = _good(receiver);
        intent.spec.hookData = hex"00";
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_HOOK_DATA, "13");

        intent = _good(receiver);
        intent.maxFee = VALUE / 10 + 1;
        assertEq(_reasonOf(receiver, intent, agentKeyPk), FEE_ABOVE_CAP, "14");

        // Under the minimum, with a fee ceiling that passes the fee rule.
        intent = _intent(receiver, treasury, 499_999, FEE);
        assertEq(_reasonOf(receiver, intent, agentKeyPk), VALUE_UNDER_MINIMUM, "15");

        // The order: every field wrong at once, and a stranger's approval. Each step puts one
        // field right, and the answer is the next reason, until only the approval is wrong.
        intent = _intent(receiver, stranger, 499_999, 50_000);
        intent.spec.version = 2;
        intent.spec.sourceDomain = 6;
        intent.spec.destinationDomain = 0;
        intent.spec.sourceContract = _b32(gatewayMinter);
        intent.spec.destinationContract = _b32(address(gatewayWallet));
        intent.spec.sourceToken = _b32(address(otherToken));
        intent.spec.destinationToken = _b32(address(otherToken));
        intent.spec.sourceDepositor = _b32(stranger);
        intent.spec.sourceSigner = _b32(agentKey);
        intent.spec.destinationCaller = _b32(stranger);
        intent.spec.hookData = hex"00";
        otherHash = keccak256(abi.encode(_digest(intent)));
        assertEq(receiver.check(otherHash, intent, _sign(strangerPk, otherHash)), BAD_HASH, "all wrong: 1");
        assertEq(_reasonOf(receiver, intent, strangerPk), BAD_VERSION, "then 2");
        intent.spec.version = 1;
        assertEq(_reasonOf(receiver, intent, strangerPk), BAD_SOURCE_DOMAIN, "then 3");
        intent.spec.sourceDomain = DOMAIN;
        assertEq(_reasonOf(receiver, intent, strangerPk), BAD_DESTINATION_DOMAIN, "then 4");
        intent.spec.destinationDomain = DOMAIN;
        assertEq(_reasonOf(receiver, intent, strangerPk), BAD_SOURCE_CONTRACT, "then 5");
        intent.spec.sourceContract = _b32(address(gatewayWallet));
        assertEq(_reasonOf(receiver, intent, strangerPk), BAD_DESTINATION_CONTRACT, "then 6");
        intent.spec.destinationContract = _b32(gatewayMinter);
        assertEq(_reasonOf(receiver, intent, strangerPk), BAD_SOURCE_TOKEN, "then 7");
        intent.spec.sourceToken = _b32(address(usdc));
        assertEq(_reasonOf(receiver, intent, strangerPk), BAD_DESTINATION_TOKEN, "then 8");
        intent.spec.destinationToken = _b32(address(usdc));
        assertEq(_reasonOf(receiver, intent, strangerPk), BAD_DEPOSITOR, "then 9");
        intent.spec.sourceDepositor = _b32(address(receiver));
        assertEq(_reasonOf(receiver, intent, strangerPk), BAD_RECIPIENT, "then 10");
        intent.spec.destinationRecipient = _b32(treasury);
        assertEq(_reasonOf(receiver, intent, strangerPk), BAD_SIGNER, "then 11");
        intent.spec.sourceSigner = _b32(address(receiver));
        assertEq(_reasonOf(receiver, intent, strangerPk), BAD_CALLER, "then 12");
        intent.spec.destinationCaller = bytes32(0);
        assertEq(_reasonOf(receiver, intent, strangerPk), BAD_HOOK_DATA, "then 13");
        intent.spec.hookData = "";
        assertEq(_reasonOf(receiver, intent, strangerPk), FEE_ABOVE_CAP, "then 14");
        intent.maxFee = FEE;
        assertEq(_reasonOf(receiver, intent, strangerPk), VALUE_UNDER_MINIMUM, "then 15");
        intent.spec.value = VALUE;
        assertEq(_reasonOf(receiver, intent, strangerPk), BAD_APPROVAL, "then the approval, last");
        assertEq(_reasonOf(receiver, intent, agentKeyPk), OK, "and with the agent's approval, yes");
    }

    /// @dev The default collection from `receiver` with one of its seven address fields set to
    ///      `word`: 0 the source contract, 1 the destination contract, 2 the source token, 3 the
    ///      destination token, 4 the balance drawn on, 5 the recipient, 6 the signer.
    function _withAddressField(AgentReceiver receiver, uint256 field, bytes32 word)
        internal
        view
        returns (GatewayBurnIntent.BurnIntent memory intent)
    {
        intent = _good(receiver);
        if (field == 0) intent.spec.sourceContract = word;
        else if (field == 1) intent.spec.destinationContract = word;
        else if (field == 2) intent.spec.sourceToken = word;
        else if (field == 3) intent.spec.destinationToken = word;
        else if (field == 4) intent.spec.sourceDepositor = word;
        else if (field == 5) intent.spec.destinationRecipient = word;
        else intent.spec.sourceSigner = word;
    }

    /// Each field that must hold one right value is refused one below it and one above it, and
    /// each wrong value is built from the right one. A check that refused on one side only would
    /// let the other side through, and one fixed wrong value does not say which side it tried:
    /// the receiving contract's own address, the right balance and signer, is a CREATE2 address
    /// over its code, so it moves with every build.
    function test_check_eachFieldOneBelowAndOneAbove() public {
        (, AgentReceiver receiver) = _collecting();
        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        assertEq(_reasonOf(receiver, intent, agentKeyPk), OK, "the good request");

        // The version, 1: 0 and 2.
        intent.spec.version = 0;
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_VERSION, "version 0");
        intent.spec.version = 2;
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_VERSION, "version 2");

        // The two domains, this chain's: one below and one above.
        intent = _good(receiver);
        intent.spec.sourceDomain = DOMAIN - 1;
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_SOURCE_DOMAIN, "source domain: one below");
        intent.spec.sourceDomain = DOMAIN + 1;
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_SOURCE_DOMAIN, "source domain: one above");
        intent = _good(receiver);
        intent.spec.destinationDomain = DOMAIN - 1;
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_DESTINATION_DOMAIN, "destination domain: one below");
        intent.spec.destinationDomain = DOMAIN + 1;
        assertEq(_reasonOf(receiver, intent, agentKeyPk), BAD_DESTINATION_DOMAIN, "destination domain: one above");

        // The seven address fields, as words: the right address minus 1 and plus 1.
        bytes32[7] memory right = [
            _b32(address(gatewayWallet)),
            _b32(gatewayMinter),
            _b32(address(usdc)),
            _b32(address(usdc)),
            _b32(address(receiver)),
            _b32(treasury),
            _b32(address(receiver))
        ];
        uint8[7] memory reasons = [
            BAD_SOURCE_CONTRACT,
            BAD_DESTINATION_CONTRACT,
            BAD_SOURCE_TOKEN,
            BAD_DESTINATION_TOKEN,
            BAD_DEPOSITOR,
            BAD_RECIPIENT,
            BAD_SIGNER
        ];
        string[7] memory names = [
            string("source contract"),
            "destination contract",
            "source token",
            "destination token",
            "balance drawn on",
            "recipient",
            "signer"
        ];
        for (uint256 field; field < 7; ++field) {
            // The right word in the field passes, so the helper sets the field it names.
            intent = _withAddressField(receiver, field, right[field]);
            assertEq(_reasonOf(receiver, intent, agentKeyPk), OK, string.concat(names[field], ": right"));

            intent = _withAddressField(receiver, field, bytes32(uint256(right[field]) - 1));
            assertEq(
                _reasonOf(receiver, intent, agentKeyPk), reasons[field], string.concat(names[field], ": one below")
            );
            intent = _withAddressField(receiver, field, bytes32(uint256(right[field]) + 1));
            assertEq(
                _reasonOf(receiver, intent, agentKeyPk), reasons[field], string.concat(names[field], ": one above")
            );
        }
    }

    function test_check_recipientIsNotTheTreasury() public {
        (address body, AgentReceiver receiver) = _collecting();
        address[5] memory others = [stranger, address(receiver), body, agentKey, address(record)];
        for (uint256 i; i < others.length; ++i) {
            GatewayBurnIntent.BurnIntent memory intent = _intent(receiver, others[i], VALUE, FEE);
            _assertReason(receiver, intent, _approve(agentKeyPk, intent), BAD_RECIPIENT);
        }
        // Zero is not the treasury either.
        GatewayBurnIntent.BurnIntent memory toZero = _intent(receiver, address(0), VALUE, FEE);
        _assertReason(receiver, toZero, _approve(agentKeyPk, toZero), BAD_RECIPIENT);
    }

    function test_check_noTreasuryNamed() public {
        address body = _bodyOf(guardianPk);
        _setKeyBy(guardianPk, body, agentKey);
        _accept(treasury, body);
        AgentReceiver receiver = _createBy(guardian, body);
        assertEq(record.namedTreasuryOf(body), address(0));

        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        _assertReason(receiver, intent, _approve(agentKeyPk, intent), NO_TREASURY);
        // A request to zero does not match a treasury of zero.
        GatewayBurnIntent.BurnIntent memory toZero = _intent(receiver, address(0), VALUE, FEE);
        _assertReason(receiver, toZero, _approve(agentKeyPk, toZero), NO_TREASURY);
        _assertReason(receiver, toZero, _approve(guardianPk, toZero), NO_TREASURY);

        // It is checked in the recipient's place: after the balance drawn on, before the signer.
        GatewayBurnIntent.BurnIntent memory wrongDepositor = _good(receiver);
        wrongDepositor.spec.sourceDepositor = _b32(stranger);
        _assertReason(receiver, wrongDepositor, _approve(agentKeyPk, wrongDepositor), BAD_DEPOSITOR);
        GatewayBurnIntent.BurnIntent memory wrongSigner = _good(receiver);
        wrongSigner.spec.sourceSigner = _b32(agentKey);
        _assertReason(receiver, wrongSigner, _approve(agentKeyPk, wrongSigner), NO_TREASURY);
    }

    function test_check_treasuryNamedButNotAccepted() public {
        address body = _bodyOf(guardianPk);
        _setKeyBy(guardianPk, body, agentKey);
        _nameBy(guardianPk, body, treasury);
        AgentReceiver receiver = _createBy(guardian, body);
        assertEq(record.namedTreasuryOf(body), treasury);
        assertEq(record.treasuryOf(body), address(0));

        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        _assertReason(receiver, intent, _approve(agentKeyPk, intent), NO_TREASURY);

        // Once the treasury accepts, the same request passes.
        _accept(treasury, body);
        _assertReason(receiver, intent, _approve(agentKeyPk, intent), OK);
    }

    function test_check_acceptanceWithdrawn() public {
        (address body, AgentReceiver receiver) = _collecting();
        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        _assertReason(receiver, intent, _approve(agentKeyPk, intent), OK);

        vm.prank(treasury);
        record.withdrawAcceptance(body);
        _assertReason(receiver, intent, _approve(agentKeyPk, intent), NO_TREASURY);
    }

    function test_check_feeCeiling() public {
        (, AgentReceiver receiver) = _collecting();

        // A fee ceiling of exactly a tenth passes; one unit more does not.
        GatewayBurnIntent.BurnIntent memory intent = _intent(receiver, treasury, VALUE, VALUE / 10);
        _assertReason(receiver, intent, _approve(agentKeyPk, intent), OK);
        intent = _intent(receiver, treasury, VALUE, VALUE / 10 + 1);
        _assertReason(receiver, intent, _approve(agentKeyPk, intent), FEE_ABOVE_CAP);

        // Exactly the minimum passes; one unit less does not.
        intent = _intent(receiver, treasury, 500_000, 50_000);
        _assertReason(receiver, intent, _approve(agentKeyPk, intent), OK);
        intent = _intent(receiver, treasury, 499_999, 49_999);
        _assertReason(receiver, intent, _approve(agentKeyPk, intent), VALUE_UNDER_MINIMUM);
    }

    // ------------------------------------------------------------------
    // One key, several meanings
    // ------------------------------------------------------------------

    function test_isValid_anotherSystemsFingerprintRefused() public {
        (address body, AgentReceiver receiver) = _collecting();
        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        bytes memory goodApproval = _approve(agentKeyPk, intent);

        // The digest USDC asks a contract account about for a transfer by authorization from it.
        bytes32 usdcDomain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("USDC"),
                keccak256("2"),
                block.chainid,
                address(usdc)
            )
        );
        bytes32 authorization = keccak256(
            abi.encode(
                keccak256(
                    "TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
                ),
                address(receiver),
                stranger,
                VALUE,
                0,
                _now() + 1 hours,
                keccak256("nonce")
            )
        );
        bytes32 usdcDigest = keccak256(abi.encodePacked(hex"1901", usdcDomain, authorization));
        // Presented with a good request and its approval, and with the agent's signature of the
        // foreign digest itself.
        _assertAnswer(receiver, usdcDigest, intent, goodApproval, BAD_HASH);
        _assertAnswer(receiver, usdcDigest, intent, _sign(agentKeyPk, usdcDigest), BAD_HASH);
        _assertAnswer(receiver, usdcDigest, intent, _sign(guardianPk, usdcDigest), BAD_HASH);

        // The same with the digest of an act under one of the body's grants.
        bytes12 id = _grantOn(guardianPk, body);
        bytes32 actDigest = record.actDigest(id, keccak256("an act"));
        _assertAnswer(receiver, actDigest, intent, goodApproval, BAD_HASH);
        _assertAnswer(receiver, actDigest, intent, _sign(agentKeyPk, actDigest), BAD_HASH);

        // The good request under its own digest still passes.
        _assertReason(receiver, intent, goodApproval, OK);
    }

    function test_isValid_actSignaturePresentedAsApprovalRefused() public {
        (address body, AgentReceiver receiver) = _collecting();
        bytes12 id = _grantOn(guardianPk, body);
        bytes memory actSignature = _signAct(agentKeyPk, id, keccak256("an act"));

        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        _assertReason(receiver, intent, actSignature, BAD_APPROVAL);
    }

    function test_isValid_keyReplaced() public {
        (address body, AgentReceiver receiver) = _collecting();
        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        bytes memory oldApproval = _approve(agentKeyPk, intent);
        _assertReason(receiver, intent, oldApproval, OK);

        uint256 newKeyPk = 0xA6E9;
        _setKeyBy(guardianPk, body, vm.addr(newKeyPk));

        _assertReason(receiver, intent, oldApproval, BAD_APPROVAL);
        _assertReason(receiver, intent, _approve(newKeyPk, intent), OK);
    }

    function test_isValid_treasuryRenamed() public {
        (address body, AgentReceiver receiver) = _collecting();
        GatewayBurnIntent.BurnIntent memory toFirst = _good(receiver);
        bytes memory approval = _approve(agentKeyPk, toFirst);
        _assertReason(receiver, toFirst, approval, OK);

        _renameTo(body, treasury2);

        _assertReason(receiver, toFirst, approval, BAD_RECIPIENT);
        GatewayBurnIntent.BurnIntent memory toSecond = _intent(receiver, treasury2, VALUE, FEE);
        _assertReason(receiver, toSecond, _approve(agentKeyPk, toSecond), OK);
    }

    function test_guardianIsNotARedirect() public {
        (, AgentReceiver receiver) = _collecting();
        GatewayBurnIntent.BurnIntent memory toGuardian = _intent(receiver, guardian, VALUE, FEE);
        _assertReason(receiver, toGuardian, _approve(guardianPk, toGuardian), BAD_RECIPIENT);
        _assertReason(receiver, toGuardian, _approve(agentKeyPk, toGuardian), BAD_RECIPIENT);
    }

    // ------------------------------------------------------------------
    // Sweeps
    // ------------------------------------------------------------------

    function test_sweep_toTheTreasury() public {
        (, AgentReceiver receiver) = _collecting();
        usdc.mint(address(receiver), 2_500_000);

        vm.recordLogs();
        uint256 moved = receiver.sweep();
        Vm.Log[] memory own = _logsOf(vm.getRecordedLogs(), address(receiver));

        assertEq(moved, 2_500_000);
        assertEq(usdc.balanceOf(treasury), 2_500_000, "the treasury holds it");
        assertEq(usdc.balanceOf(address(receiver)), 0, "nothing stays");
        assertEq(own.length, 1, "one event of the receiving contract, and no coin event");
        _assertSwept(own[0], address(receiver), treasury, address(usdc), 2_500_000);
    }

    function test_sweep_anyoneCanCall() public {
        (address body, AgentReceiver receiver) = _collecting();
        address[6] memory callers = [stranger, agentKey, guardian, idOwner, novi, body];
        for (uint256 i; i < callers.length; ++i) {
            usdc.mint(address(receiver), 1_000_000);
            vm.prank(callers[i]);
            assertEq(receiver.sweep(), 1_000_000);
        }
        assertEq(usdc.balanceOf(treasury), 6_000_000, "every sweep went to the treasury");
        for (uint256 i; i < callers.length; ++i) {
            assertEq(usdc.balanceOf(callers[i]), 0, "and nowhere else");
        }

        // A sweep with nothing to move succeeds, moves nothing and says so.
        vm.recordLogs();
        vm.prank(stranger);
        assertEq(receiver.sweep(), 0);
        Vm.Log[] memory own = _logsOf(vm.getRecordedLogs(), address(receiver));
        assertEq(own.length, 1);
        _assertSwept(own[0], address(receiver), treasury, address(usdc), 0);
    }

    /// With no USDC here, `sweep` and `sweepToken` of USDC make no transfer call, as the NatSpec
    /// says (a zero balance moves nothing), and each still emits `Swept` with zero. So a USDC
    /// that refused a transfer of 0 would not make an empty sweep revert.
    function test_sweep_withNoUsdcCallsNoTransfer() public {
        (, AgentReceiver receiver) = _collecting();
        assertEq(usdc.balanceOf(address(receiver)), 0);
        bytes memory zeroTransfer = abi.encodeCall(IERC20.transfer, (treasury, 0));
        // USDC stands for a token that refuses a transfer of 0.
        vm.mockCallRevert(address(usdc), zeroTransfer, "no transfer of 0");
        vm.expectCall(address(usdc), zeroTransfer, 0);

        vm.recordLogs();
        vm.prank(stranger);
        assertEq(receiver.sweep(), 0, "sweep: nothing sent");
        vm.prank(stranger);
        assertEq(receiver.sweepToken(address(usdc)), 0, "sweepToken of USDC: nothing sent");
        Vm.Log[] memory own = _logsOf(vm.getRecordedLogs(), address(receiver));
        assertEq(own.length, 2, "one Swept each");
        _assertSwept(own[0], address(receiver), treasury, address(usdc), 0);
        _assertSwept(own[1], address(receiver), treasury, address(usdc), 0);
    }

    function test_sweep_noTreasuryReverts_moneyStays() public {
        address body = _bodyOf(guardianPk);
        AgentReceiver receiver = _createBy(guardian, body);
        usdc.mint(address(receiver), 1_000_000);
        vm.deal(address(receiver), 1 ether);
        MockUSDC otherToken = new MockUSDC();
        otherToken.mint(address(receiver), 3);

        vm.prank(stranger);
        vm.expectRevert(AgentReceiver.NoTreasury.selector);
        receiver.sweep();
        vm.prank(stranger);
        vm.expectRevert(AgentReceiver.NoTreasury.selector);
        receiver.sweepToken(address(otherToken));
        vm.prank(stranger);
        vm.expectRevert(AgentReceiver.NoTreasury.selector);
        receiver.sweepToken(address(usdc));

        assertEq(usdc.balanceOf(address(receiver)), 1_000_000, "the USDC waits");
        assertEq(address(receiver).balance, 1 ether, "the coin waits");
        assertEq(otherToken.balanceOf(address(receiver)), 3, "the other token waits");
    }

    /// A creator built on a USDC whose `transfer` answers false: `sweep`, `sweepToken` of USDC
    /// and `finishExit` revert `TransferFailed`, and the money stays where it was, in the
    /// receiving contract and at the Gateway.
    function test_sweep_usdcThatAnswersFalse_revertsAndMoneyStays() public {
        FalseAnsweringUsdc falseUsdc = new FalseAnsweringUsdc();
        MockGatewayWallet wallet = new MockGatewayWallet(address(falseUsdc), EXIT_DELAY);
        AgentReceiverFactory creator =
            new AgentReceiverFactory(address(record), address(falseUsdc), address(wallet), gatewayMinter, DOMAIN);
        address body = _bodyOf(guardianPk);
        _nameBy(guardianPk, body, treasury);
        _accept(treasury, body);
        _setKeyBy(guardianPk, body, agentKey);
        vm.prank(guardian);
        AgentReceiver receiver = AgentReceiver(payable(creator.create(body)));

        // 1 USDC sent to the receiving contract, and 3 USDC at the Gateway whose exit has waited.
        falseUsdc.mint(address(receiver), 1_000_000);
        falseUsdc.mint(address(this), 3_000_000);
        falseUsdc.approve(address(wallet), 3_000_000);
        wallet.credit(address(receiver), 3_000_000);
        vm.prank(agentKey);
        receiver.startExit();
        vm.roll(_blockNow() + EXIT_DELAY);

        falseUsdc.refuse(address(receiver));
        vm.prank(stranger);
        vm.expectRevert(AgentReceiver.TransferFailed.selector);
        receiver.sweep();
        vm.prank(stranger);
        vm.expectRevert(AgentReceiver.TransferFailed.selector);
        receiver.sweepToken(address(falseUsdc));
        vm.prank(stranger);
        vm.expectRevert(AgentReceiver.TransferFailed.selector);
        receiver.finishExit();

        assertEq(falseUsdc.balanceOf(address(receiver)), 1_000_000, "the USDC sent here stays here");
        assertEq(wallet.withdrawingBalance(address(falseUsdc), address(receiver)), 3_000_000, "the exit still waits");
        assertEq(falseUsdc.balanceOf(address(wallet)), 3_000_000, "the Gateway still holds it");
        assertEq(falseUsdc.balanceOf(treasury), 0, "nothing reached the treasury");
        assertEq(falseUsdc.balanceOf(stranger), 0, "nor the caller");

        // The same contract sweeps once the token answers true again: the money was never lost.
        falseUsdc.refuse(address(0));
        vm.prank(stranger);
        assertEq(receiver.finishExit(), 4_000_000);
        assertEq(falseUsdc.balanceOf(treasury), 4_000_000, "all of it reached the treasury");
    }

    function test_sweep_namedButNotAcceptedReverts_moneyStays() public {
        address body = _bodyOf(guardianPk);
        _nameBy(guardianPk, body, treasury);
        AgentReceiver receiver = _createBy(guardian, body);
        usdc.mint(address(receiver), 1_000_000);

        vm.prank(stranger);
        vm.expectRevert(AgentReceiver.NoTreasury.selector);
        receiver.sweep();
        assertEq(usdc.balanceOf(address(receiver)), 1_000_000, "the money waits");
        assertEq(usdc.balanceOf(treasury), 0);

        // Nothing was lost: once the treasury accepts, the sweep goes through.
        _accept(treasury, body);
        vm.prank(stranger);
        assertEq(receiver.sweep(), 1_000_000);
        assertEq(usdc.balanceOf(treasury), 1_000_000);
    }

    function test_sweep_followsARename() public {
        (address body, AgentReceiver receiver) = _collecting();
        usdc.mint(address(receiver), 1_000_000);
        receiver.sweep();
        assertEq(usdc.balanceOf(treasury), 1_000_000);

        // The second treasury has accepted, and the guardian names it: both sides agree.
        _renameTo(body, treasury2);
        usdc.mint(address(receiver), 4_000_000);
        vm.recordLogs();
        receiver.sweep();
        Vm.Log[] memory own = _logsOf(vm.getRecordedLogs(), address(receiver));

        assertEq(usdc.balanceOf(treasury2), 4_000_000, "the new treasury receives");
        assertEq(usdc.balanceOf(treasury), 1_000_000, "the old one gets nothing more");
        _assertSwept(own[0], address(receiver), treasury2, address(usdc), 4_000_000);
    }

    function test_sweep_nativeToo() public {
        (address body, AgentReceiver receiver) = _collecting();
        usdc.mint(address(receiver), 1_000_000);
        vm.deal(address(receiver), 3 ether);

        vm.recordLogs();
        vm.prank(stranger);
        receiver.sweep();
        Vm.Log[] memory own = _logsOf(vm.getRecordedLogs(), address(receiver));

        assertEq(treasury.balance, 3 ether, "the treasury holds the coin");
        assertEq(address(receiver).balance, 0);
        assertEq(usdc.balanceOf(treasury), 1_000_000, "and the USDC");
        assertEq(own.length, 2, "Swept, then NativeSwept");
        _assertSwept(own[0], address(receiver), treasury, address(usdc), 1_000_000);
        assertEq(own[1].topics.length, 2, "NativeSwept: topics");
        assertEq(own[1].topics[0], AgentReceiver.NativeSwept.selector, "NativeSwept: selector");
        assertEq(own[1].topics[1], _topic(treasury), "NativeSwept: treasury");
        assertEq(own[1].data, abi.encode(3 ether), "NativeSwept: value");

        // A treasury that refuses plain sends: the token still moves, the coin stays.
        MockForwarder refusing = new MockForwarder();
        refusing.forward(address(record), abi.encodeCall(TreasuryRecord.acceptLegalBody, (body)));
        _nameBy(guardianPk, body, address(refusing));
        assertEq(record.treasuryOf(body), address(refusing));
        usdc.mint(address(receiver), 2_000_000);
        vm.deal(address(receiver), 1 ether);

        vm.recordLogs();
        vm.prank(stranger);
        assertEq(receiver.sweep(), 2_000_000, "the sweep succeeds");
        own = _logsOf(vm.getRecordedLogs(), address(receiver));

        assertEq(usdc.balanceOf(address(refusing)), 2_000_000, "the token moved");
        assertEq(address(receiver).balance, 1 ether, "the coin stays");
        assertEq(address(refusing).balance, 0);
        assertEq(own.length, 1, "no NativeSwept");
        _assertSwept(own[0], address(receiver), address(refusing), address(usdc), 2_000_000);
    }

    function test_plainSendAccepted() public {
        (, AgentReceiver receiver) = _collecting();
        vm.deal(stranger, 2 ether);
        vm.prank(stranger);
        (bool ok,) = address(receiver).call{value: 2 ether}("");
        assertTrue(ok, "a plain send does not bounce");
        assertEq(address(receiver).balance, 2 ether);

        receiver.sweep();
        assertEq(treasury.balance, 2 ether, "and the sweep passes it on");
    }

    function test_sweepToken_otherToken() public {
        (, AgentReceiver receiver) = _collecting();
        MockUSDC otherToken = new MockUSDC();
        otherToken.mint(address(receiver), 777);

        vm.recordLogs();
        vm.prank(stranger);
        uint256 moved = receiver.sweepToken(address(otherToken));
        Vm.Log[] memory own = _logsOf(vm.getRecordedLogs(), address(receiver));

        assertEq(moved, 777);
        assertEq(otherToken.balanceOf(treasury), 777, "the treasury holds it");
        assertEq(otherToken.balanceOf(address(receiver)), 0);
        assertEq(own.length, 1);
        _assertSwept(own[0], address(receiver), treasury, address(otherToken), 777);

        // For USDC it is the token half of `sweep`: the USDC moves, the coin stays.
        usdc.mint(address(receiver), 1_000_000);
        vm.deal(address(receiver), 1 ether);
        vm.recordLogs();
        vm.prank(stranger);
        assertEq(receiver.sweepToken(address(usdc)), 1_000_000);
        own = _logsOf(vm.getRecordedLogs(), address(receiver));
        assertEq(usdc.balanceOf(treasury), 1_000_000);
        assertEq(address(receiver).balance, 1 ether, "the coin stays");
        assertEq(own.length, 1);
        _assertSwept(own[0], address(receiver), treasury, address(usdc), 1_000_000);
    }

    /// A token other than USDC that the contract holds none of: `sweepToken` makes no transfer
    /// call on it, returns 0 and emits one `Swept` with zero. So a token that refused a transfer
    /// of 0 would not make the call revert.
    function test_sweepToken_tokenWithNoBalance() public {
        (, AgentReceiver receiver) = _collecting();
        MockUSDC otherToken = new MockUSDC();
        assertEq(otherToken.balanceOf(address(receiver)), 0);
        bytes memory zeroTransfer = abi.encodeCall(IERC20.transfer, (treasury, 0));
        // The token stands for one that refuses a transfer of 0.
        vm.mockCallRevert(address(otherToken), zeroTransfer, "no transfer of 0");
        vm.expectCall(address(otherToken), zeroTransfer, 0);

        vm.recordLogs();
        vm.prank(stranger);
        assertEq(receiver.sweepToken(address(otherToken)), 0, "nothing sent");
        Vm.Log[] memory own = _logsOf(vm.getRecordedLogs(), address(receiver));
        assertEq(own.length, 1, "one Swept");
        _assertSwept(own[0], address(receiver), treasury, address(otherToken), 0);
    }

    function test_sweepToken_tokenThatCallsBack() public {
        (, AgentReceiver receiver) = _collecting();
        CallbackToken token = new CallbackToken();
        token.mint(address(receiver), 5_000);
        usdc.mint(address(receiver), 1_000_000);
        vm.deal(address(receiver), 1 ether);
        // A balance at the Gateway, so that an exit, were it allowed, would start.
        _credit(address(receiver), 2_000_000);
        token.arm(receiver);

        vm.prank(stranger);
        uint256 moved = receiver.sweepToken(address(token));
        assertEq(moved, 5_000);

        // The calls back ran inside the transfer. The sweeps sent only to the treasury.
        assertTrue(token.sweepPassed(), "the sweep from inside the transfer ran");
        assertTrue(token.sweepTokenPassed(), "the token's own sweep from inside the transfer ran");
        assertEq(token.balanceOf(treasury), 5_000, "the token reached the treasury");
        assertEq(usdc.balanceOf(treasury), 1_000_000, "the USDC reached the treasury");
        assertEq(treasury.balance, 1 ether, "the coin reached the treasury");
        assertEq(token.balanceOf(address(receiver)), 0);
        assertEq(token.balanceOf(address(token)), 0, "the token kept none");
        assertEq(token.balanceOf(stranger), 0);
        assertEq(usdc.balanceOf(address(token)), 0);
        assertEq(address(token).balance, 0);

        // The restricted call still refused the token as a caller, and no exit started.
        assertFalse(token.startExitPassed(), "the token could not start an exit");
        assertEq(token.startExitError(), abi.encodeWithSelector(AgentReceiver.NotAgentOrGuardian.selector));
        assertEq(gatewayWallet.availableBalance(address(usdc), address(receiver)), 2_000_000);
        assertEq(gatewayWallet.withdrawingBalance(address(usdc), address(receiver)), 0);
    }

    // ------------------------------------------------------------------
    // The Gateway's slow road
    // ------------------------------------------------------------------

    /// @dev The Gateway's state for `receiver`, and `ExitStarted(by, value)` as its only event.
    function _assertExitStarted(Vm.Log[] memory logs, AgentReceiver receiver, address by, uint256 value)
        internal
        view
    {
        Vm.Log[] memory own = _logsOf(logs, address(receiver));
        assertEq(own.length, 1, "one event");
        assertEq(own[0].topics.length, 2, "ExitStarted: topics");
        assertEq(own[0].topics[0], AgentReceiver.ExitStarted.selector, "ExitStarted: selector");
        assertEq(own[0].topics[1], _topic(by), "ExitStarted: by");
        assertEq(own[0].data, abi.encode(value), "ExitStarted: value");
        assertEq(gatewayWallet.availableBalance(address(usdc), address(receiver)), 0, "nothing left available");
        assertEq(gatewayWallet.withdrawingBalance(address(usdc), address(receiver)), value, "all of it waits");
        assertEq(
            gatewayWallet.withdrawalBlock(address(usdc), address(receiver)), _blockNow() + EXIT_DELAY, "until then"
        );
    }

    function test_startExit_byAgentKey() public {
        (, AgentReceiver receiver) = _collecting();
        _credit(address(receiver), 3_000_000);

        vm.recordLogs();
        vm.prank(agentKey);
        assertEq(receiver.startExit(), 3_000_000);
        _assertExitStarted(vm.getRecordedLogs(), receiver, agentKey, 3_000_000);
    }

    function test_startExit_byGuardian() public {
        (, AgentReceiver receiver) = _collecting();
        _credit(address(receiver), 3_000_000);

        vm.recordLogs();
        vm.prank(guardian);
        assertEq(receiver.startExit(), 3_000_000);
        _assertExitStarted(vm.getRecordedLogs(), receiver, guardian, 3_000_000);
    }

    function test_startExit_byContractGuardian() public {
        (, MockForwarder wallet, AgentReceiver receiver) = _collectingForContractGuardian();
        _credit(address(receiver), 3_000_000);

        vm.recordLogs();
        bytes memory answer = wallet.forward(address(receiver), abi.encodeCall(AgentReceiver.startExit, ()));
        assertEq(abi.decode(answer, (uint256)), 3_000_000);
        _assertExitStarted(vm.getRecordedLogs(), receiver, address(wallet), 3_000_000);

        // The rest of the road needs nobody's key.
        vm.roll(_blockNow() + EXIT_DELAY);
        vm.prank(stranger);
        assertEq(receiver.finishExit(), 3_000_000);
        assertEq(usdc.balanceOf(treasury), 3_000_000);
    }

    function test_startExit_strangerRefused() public {
        (address body, AgentReceiver receiver) = _collecting();
        _credit(address(receiver), 3_000_000);

        address[6] memory callers = [stranger, treasury, idOwner, novi, body, address(0)];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(AgentReceiver.NotAgentOrGuardian.selector);
            receiver.startExit();
        }

        // With no agent key named, the fixture's agent key and the zero address are refused too.
        (, AgentReceiver keyless) = _collectingWithoutKey();
        _credit(address(keyless), 1_000_000);
        vm.prank(agentKey);
        vm.expectRevert(AgentReceiver.NotAgentOrGuardian.selector);
        keyless.startExit();
        vm.prank(address(0));
        vm.expectRevert(AgentReceiver.NotAgentOrGuardian.selector);
        keyless.startExit();

        assertEq(gatewayWallet.withdrawingBalance(address(usdc), address(receiver)), 0, "no exit started");
        assertEq(gatewayWallet.withdrawingBalance(address(usdc), address(keyless)), 0, "no exit started");
    }

    function test_startExit_nothingToExit() public {
        (, AgentReceiver receiver) = _collecting();
        vm.prank(agentKey);
        vm.expectRevert(AgentReceiver.NothingToExit.selector);
        receiver.startExit();

        // Money held by the contract itself is no Gateway balance.
        usdc.mint(address(receiver), 1_000_000);
        vm.prank(guardian);
        vm.expectRevert(AgentReceiver.NothingToExit.selector);
        receiver.startExit();
    }

    function test_startExit_twiceAddsAndRestarts() public {
        (, AgentReceiver receiver) = _collecting();
        _credit(address(receiver), 1_000_000);
        vm.prank(agentKey);
        receiver.startExit();
        uint256 firstEnd = _blockNow() + EXIT_DELAY;
        assertEq(gatewayWallet.withdrawalBlock(address(usdc), address(receiver)), firstEnd);

        // Later, more arrives and the exit is started again: the amounts add up and the wait
        // starts over.
        vm.roll(_blockNow() + EXIT_DELAY / 2);
        _credit(address(receiver), 500_000);
        vm.prank(guardian);
        assertEq(receiver.startExit(), 500_000);
        uint256 secondEnd = _blockNow() + EXIT_DELAY;
        assertEq(gatewayWallet.withdrawingBalance(address(usdc), address(receiver)), 1_500_000, "added");
        assertEq(gatewayWallet.withdrawalBlock(address(usdc), address(receiver)), secondEnd, "restarted");
        assertGt(secondEnd, firstEnd);

        // At the end of the first wait nothing can be finished.
        vm.roll(firstEnd);
        vm.expectRevert(MockGatewayWallet.WithdrawalNotYetAvailable.selector);
        receiver.finishExit();

        vm.roll(secondEnd);
        assertEq(receiver.finishExit(), 1_500_000);
        assertEq(usdc.balanceOf(treasury), 1_500_000);
    }

    function test_finishExit_byAnyone_afterTheDelay() public {
        (, AgentReceiver receiver) = _collecting();
        _credit(address(receiver), 3_000_000);
        // A plain payment waits in the contract too; the finish sweeps both.
        usdc.mint(address(receiver), 250_000);
        vm.prank(agentKey);
        receiver.startExit();

        vm.roll(_blockNow() + EXIT_DELAY);
        vm.recordLogs();
        vm.prank(stranger);
        uint256 moved = receiver.finishExit();
        Vm.Log[] memory own = _logsOf(vm.getRecordedLogs(), address(receiver));

        assertEq(moved, 3_250_000);
        assertEq(usdc.balanceOf(treasury), 3_250_000, "the money is in the treasury");
        assertEq(usdc.balanceOf(address(receiver)), 0);
        assertEq(usdc.balanceOf(stranger), 0);
        assertEq(gatewayWallet.withdrawingBalance(address(usdc), address(receiver)), 0);
        assertEq(own.length, 1);
        _assertSwept(own[0], address(receiver), treasury, address(usdc), 3_250_000);
    }

    function test_finishExit_beforeTheDelayReverts() public {
        (, AgentReceiver receiver) = _collecting();
        _credit(address(receiver), 3_000_000);
        vm.prank(agentKey);
        receiver.startExit();
        uint256 end = _blockNow() + EXIT_DELAY;

        vm.roll(end - 1);
        vm.prank(stranger);
        vm.expectRevert(MockGatewayWallet.WithdrawalNotYetAvailable.selector);
        receiver.finishExit();
        assertEq(gatewayWallet.withdrawingBalance(address(usdc), address(receiver)), 3_000_000, "still waiting");

        vm.roll(end);
        vm.prank(stranger);
        assertEq(receiver.finishExit(), 3_000_000);
        assertEq(usdc.balanceOf(treasury), 3_000_000, "the money is in the treasury");
    }

    // ------------------------------------------------------------------
    // What the receiving contract does not read
    // ------------------------------------------------------------------

    function test_neverReadsStatusOrLink() public {
        (address body, AgentReceiver receiver) = _collecting();
        _point(agentId, body);
        assertEq(factory.linkedLegalBody(agentId), body, "linked at first");

        // The factory's owner takes the body back.
        vm.prank(novi);
        factory.disavowLegalBody(body, "created with a stolen key");
        assertFalse(factory.isLegalBody(body));

        // The identity moves to another owner: no longer linked.
        vm.prank(idOwner);
        registry.transferFrom(idOwner, makeAddr("newOwner"), agentId);
        assertEq(factory.linkedLegalBody(agentId), address(0));

        // The guardian dissolves the body for good.
        vm.prank(guardian);
        LegalBody(body).initiateDissolution();
        vm.warp(LegalBody(body).dissolutionExecutableAt());
        vm.prank(guardian);
        LegalBody(body).finalizeDissolution();
        assertEq(uint256(LegalBody(body).status()), uint256(ILegalBody.Status.Dissolved));

        // From here on: no call to the body or the registry, and no read of the factory's
        // judgement of the body or of the link.
        vm.expectCall(body, bytes(""), 0);
        vm.expectCall(address(registry), bytes(""), 0);
        vm.expectCall(address(factory), abi.encodeWithSelector(ILegalBodyFactoryReads.isLegalBody.selector), 0);
        vm.expectCall(address(factory), abi.encodeWithSelector(ILegalBodyFactoryReads.linkedLegalBody.selector), 0);

        // A sweep still works.
        usdc.mint(address(receiver), 1_000_000);
        vm.prank(stranger);
        assertEq(receiver.sweep(), 1_000_000);
        assertEq(usdc.balanceOf(treasury), 1_000_000);

        // A collection is still approved, by the agent's key and by the guardian.
        GatewayBurnIntent.BurnIntent memory intent = _good(receiver);
        _assertReason(receiver, intent, _approve(agentKeyPk, intent), OK);
        _assertReason(receiver, intent, _approve(guardianPk, intent), OK);

        // The slow road still works.
        _credit(address(receiver), 2_000_000);
        vm.prank(agentKey);
        receiver.startExit();
        vm.roll(_blockNow() + EXIT_DELAY);
        vm.prank(stranger);
        assertEq(receiver.finishExit(), 2_000_000);
        assertEq(usdc.balanceOf(treasury), 3_000_000);
    }
}
