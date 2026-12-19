// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {AgentReceiverFactory} from "./AgentReceiverFactory.sol";
import {IGatewayWallet} from "./interfaces/IGatewayWallet.sol";
import {ILegalBodyFactoryReads} from "./interfaces/ILegalBodyFactoryReads.sol";
import {ITreasuryRecord} from "./interfaces/ITreasuryRecord.sol";
import {GatewayBurnIntent} from "./libraries/GatewayBurnIntent.sol";
import {SignatureRule} from "./libraries/SignatureRule.sol";

/// @title AgentReceiver
/// @notice The address a legal body's agent is paid at. Whatever arrives can go only to the
///         treasury the treasury record names for the legal body (`treasuryOf`), by four roads:
///         - USDC sent here: `sweep()`, which anyone may call, sends all of it to the treasury,
///           then the chain's own coin held here;
///         - any other token sent here: `sweepToken(token)`, which anyone may call, sends all of
///           it to the treasury;
///         - a balance at Circle's Gateway, the fast road: this contract approves a Gateway exit
///           request, by ERC-1271, only in one shape, whose recipient is the treasury, and only
///           with the signature of the agent's key or of the guardian (`check`);
///         - the same balance, the slow road with no Circle service: the agent's key or the
///           guardian calls `startExit()`, and once the Gateway's wait is over anyone calls
///           `finishExit()`, which ends in `sweep()`.
///         The one amount that goes elsewhere is the Gateway's own fee on the fast road, to
///         Circle, which `check` caps at a tenth of each collection.
///         When the record names no treasury, nothing leaves: the sweeps and the end of the exit
///         revert, the fast road is refused, and the money waits.
/// @dev    It keeps one fact of its own, its legal body, and six it copies from its creator when it
///         is created. Everything else it reads at the moment of use: the treasury and the agent's
///         key from the treasury record, the guardian from the legal body factory's record, never
///         from a stored copy. It has no storage, no owner, no admin, no setting, no pause, no fee
///         and no upgrade. It never reads the legal body's status, whether the factory still counts
///         it as a legal body, or its agent's identity link: money that belongs to the company
///         reaches the company in every state. It has no function that names a delegate at the
///         Gateway, and the only address given by a caller that it calls is `sweepToken`'s token.
///         This code is a legal body's receiving contract only at the address
///         `AgentReceiverFactory.receiverOf(legalBody)` gives. A copy created by any other account
///         reads whatever that account names, and proves nothing.
contract AgentReceiver {
    using SafeERC20 for IERC20;

    /// The smallest Gateway collection it approves: 0.50 USDC, in USDC's six decimals.
    uint256 public constant MIN_COLLECTION = 500_000;
    /// A collection's fee ceiling is at most its amount divided by this, rounded down: a tenth.
    uint256 public constant FEE_DIVISOR = 10;

    // What `check` answers: zero for a yes, else why it refuses. Fifteen reasons come in the
    // order they are checked; `NO_TREASURY` is checked in the place of `BAD_RECIPIENT`, just
    // before it, and `BAD_APPROVAL` last.

    /// The request is approved.
    uint8 public constant OK = 0;
    /// `hash` is not the Gateway's digest of the request.
    uint8 public constant BAD_HASH = 1;
    /// The request's version is not 1.
    uint8 public constant BAD_VERSION = 2;
    /// The request does not leave from this chain's Gateway domain.
    uint8 public constant BAD_SOURCE_DOMAIN = 3;
    /// The request does not arrive on this chain's Gateway domain.
    uint8 public constant BAD_DESTINATION_DOMAIN = 4;
    /// The request's source contract is not the Gateway wallet.
    uint8 public constant BAD_SOURCE_CONTRACT = 5;
    /// The request's destination contract is not the Gateway minter.
    uint8 public constant BAD_DESTINATION_CONTRACT = 6;
    /// The request's source token is not USDC.
    uint8 public constant BAD_SOURCE_TOKEN = 7;
    /// The request's destination token is not USDC.
    uint8 public constant BAD_DESTINATION_TOKEN = 8;
    /// The balance the request draws on is not this contract's.
    uint8 public constant BAD_DEPOSITOR = 9;
    /// The request's recipient is not the treasury the record names for the legal body.
    uint8 public constant BAD_RECIPIENT = 10;
    /// The signer the request names is not this contract.
    uint8 public constant BAD_SIGNER = 11;
    /// The request names a caller who alone may finish it.
    uint8 public constant BAD_CALLER = 12;
    /// The request carries hook data.
    uint8 public constant BAD_HOOK_DATA = 13;
    /// The request's fee ceiling is above its amount divided by `FEE_DIVISOR`.
    uint8 public constant FEE_ABOVE_CAP = 14;
    /// The request's amount is under `MIN_COLLECTION`.
    uint8 public constant VALUE_UNDER_MINIMUM = 15;
    /// The record names no treasury for the legal body: none is named, or the one named has not
    /// accepted it.
    uint8 public constant NO_TREASURY = 16;
    /// The approval is neither the signature of `hash` by the agent's key in the record nor by
    /// the guardian in the factory's record.
    uint8 public constant BAD_APPROVAL = 17;

    /// ERC-1271's yes.
    bytes4 private constant MAGIC = 0x1626ba7e;
    /// ERC-1271's no.
    bytes4 private constant INVALID = 0xffffffff;

    // The immutables are named as the surface reads them, not in the immutables' case.

    /// The legal body whose treasury receives everything that arrives here. Set for life.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    address public immutable legalBody;
    /// The treasury record, which names the legal body's treasury and its agent's key. Copied
    /// from the creator.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    ITreasuryRecord public immutable record;
    /// The legal body factory, whose record names the legal body's guardian. Copied from the
    /// creator.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    ILegalBodyFactoryReads public immutable legalBodyFactory;
    /// USDC. Copied from the creator.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    address public immutable usdc;
    /// Circle Gateway's wallet contract, which holds Gateway balances. Copied from the creator.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    address public immutable gatewayWallet;
    /// Circle Gateway's minter contract, which pays out an exit request. Copied from the creator.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    address public immutable gatewayMinter;
    /// This chain's number at the Gateway. Copied from the creator.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    uint32 public immutable gatewayDomain;

    /// This contract asked `token` to send `value`, its whole balance as `token` reported it, to
    /// `treasury`. Zero when there was none to send. For USDC that is money moved. For any other
    /// `token` anyone may name any contract, so the event shows only what that contract answered.
    event Swept(address indexed treasury, address indexed token, uint256 value);
    /// `value` of the chain's own coin went from here to `treasury`.
    event NativeSwept(address indexed treasury, uint256 value);
    /// `by`, the agent's key or the guardian, started the Gateway's exit of `value` of USDC.
    event ExitStarted(address indexed by, uint256 value);

    /// The record names no treasury for the legal body.
    error NoTreasury();
    /// This contract has no available USDC balance at the Gateway.
    error NothingToExit();
    /// The caller is neither the agent's key in the record nor the guardian in the factory's
    /// record.
    error NotAgentOrGuardian();
    /// USDC's `transfer` answered false.
    error TransferFailed();

    /// @param legalBody_ The legal body whose treasury receives everything that arrives here.
    /// @dev   Reads the six shared facts from its creator, `msg.sender`, so that the address of a
    ///        receiving contract made by CREATE2 depends only on its creator and its legal body.
    constructor(address legalBody_) {
        AgentReceiverFactory creator = AgentReceiverFactory(msg.sender);
        legalBody = legalBody_;
        record = creator.record();
        legalBodyFactory = creator.legalBodyFactory();
        usdc = creator.usdc();
        gatewayWallet = creator.gatewayWallet();
        gatewayMinter = creator.gatewayMinter();
        gatewayDomain = creator.gatewayDomain();
    }

    // ------------------------------------------------------------------
    // The Gateway's fast road
    // ------------------------------------------------------------------

    /// @notice ERC-1271: whether this contract approves the Gateway exit request whose digest is
    ///         `hash`. `signature` is `abi.encode(request, approval)`: the request itself, and the
    ///         agent key's or the guardian's signature of `hash`. Answers `0x1626ba7e` when `check`
    ///         gives `OK`, and `0xffffffff` for every other reason.
    /// @dev    It only reads. A `signature` that does not decode as a request and an approval
    ///         reverts.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        (GatewayBurnIntent.BurnIntent memory intent, bytes memory approval) =
            abi.decode(signature, (GatewayBurnIntent.BurnIntent, bytes));
        return check(hash, intent, approval) == OK ? MAGIC : INVALID;
    }

    /// @notice Why this contract refuses the Gateway exit request `intent` with `approval` under
    ///         `hash`, or `OK` when it approves it. The first reason that applies, checked in this
    ///         order: `hash` is the Gateway's digest of the request; version 1; both domains are
    ///         this chain's Gateway domain; the source contract is the Gateway wallet and the
    ///         destination contract the Gateway minter; USDC in and out; the balance drawn on is
    ///         this contract's; the recipient is the treasury the record names for the legal body
    ///         (`NO_TREASURY` when it names none, `BAD_RECIPIENT` when the recipient is another
    ///         address); the signer is this contract; no caller is named to finish it; no hook
    ///         data; a fee ceiling of at most the amount divided by `FEE_DIVISOR`; an amount of at
    ///         least `MIN_COLLECTION`; and last, `approval` is a signature of `hash` by the agent's
    ///         key the record names, or else by the guardian the factory records.
    /// @dev    The treasury, the agent's key and the guardian are read at the moment of the call.
    ///         A zero agent key or guardian approves nothing. Each signature is checked under the
    ///         legal body factory's rule (`SignatureRule.isValid`): the account's own key first,
    ///         then ERC-1271 when the account has code. The request's `maxBlockHeight` enters the
    ///         digest only: this contract checks no block height.
    function check(bytes32 hash, GatewayBurnIntent.BurnIntent memory intent, bytes memory approval)
        public
        view
        returns (uint8 reason)
    {
        if (GatewayBurnIntent.digest(intent) != hash) return BAD_HASH;
        GatewayBurnIntent.TransferSpec memory spec = intent.spec;
        if (spec.version != 1) return BAD_VERSION;
        if (spec.sourceDomain != gatewayDomain) return BAD_SOURCE_DOMAIN;
        if (spec.destinationDomain != gatewayDomain) return BAD_DESTINATION_DOMAIN;
        if (spec.sourceContract != _word(gatewayWallet)) return BAD_SOURCE_CONTRACT;
        if (spec.destinationContract != _word(gatewayMinter)) return BAD_DESTINATION_CONTRACT;
        if (spec.sourceToken != _word(usdc)) return BAD_SOURCE_TOKEN;
        if (spec.destinationToken != _word(usdc)) return BAD_DESTINATION_TOKEN;
        if (spec.sourceDepositor != _word(address(this))) return BAD_DEPOSITOR;
        address treasury = record.treasuryOf(legalBody);
        if (treasury == address(0)) return NO_TREASURY;
        if (spec.destinationRecipient != _word(treasury)) return BAD_RECIPIENT;
        if (spec.sourceSigner != _word(address(this))) return BAD_SIGNER;
        if (spec.destinationCaller != bytes32(0)) return BAD_CALLER;
        if (spec.hookData.length != 0) return BAD_HOOK_DATA;
        if (intent.maxFee > spec.value / FEE_DIVISOR) return FEE_ABOVE_CAP;
        if (spec.value < MIN_COLLECTION) return VALUE_UNDER_MINIMUM;
        if (_signedBy(record.agentKeyOf(legalBody), hash, approval)) return OK;
        if (_signedBy(_guardian(), hash, approval)) return OK;
        return BAD_APPROVAL;
    }

    // ------------------------------------------------------------------
    // Sweeps: anyone, to the treasury only
    // ------------------------------------------------------------------

    /// @notice Send this contract's whole USDC balance to the legal body's treasury, then the
    ///         chain's own coin held here, if any. Anyone may call it. Returns the USDC sent.
    /// @dev    Reverts `NoTreasury` when the record names no treasury: the money stays here until
    ///         one is agreed. USDC moves by its own `transfer`, `TransferFailed` when it answers
    ///         false; a zero balance moves nothing and still emits `Swept` with zero. The coin then
    ///         goes by a plain call to the treasury, which passes on the gas the chain allows. When
    ///         that call fails the coin stays here and the sweep still succeeds, given the gas to
    ///         finish: a treasury that burns the gas it is passed, or answers with a very long
    ///         reply, which is copied, can make its own `sweep` run out of gas. `sweepToken` for
    ///         USDC makes no call to the treasury and still moves the USDC. `NativeSwept` is
    ///         emitted only when the coin went. On Arc the chain's coin and USDC are one balance,
    ///         so this second step moves at most dust; on a chain where they are separate, it
    ///         moves the plain sends.
    function sweep() public returns (uint256 value) {
        address treasury = _treasury();
        value = _sweepUsdc(treasury);
        uint256 coin = address(this).balance;
        if (coin != 0) {
            (bool sent,) = treasury.call{value: coin}("");
            if (sent) emit NativeSwept(treasury, coin);
        }
    }

    /// @notice Send this contract's whole balance of `token` to the legal body's treasury. Anyone
    ///         may call it. For USDC it does what the token half of `sweep` does and makes no
    ///         plain send of the chain's coin. On Arc the coin and USDC are one balance, so that
    ///         leaves at most dust under one unit of USDC; on a chain where they are separate it
    ///         leaves the coin here. Returns the amount sent.
    /// @dev    Reverts `NoTreasury` when the record names no treasury. A token other than USDC
    ///         moves by OpenZeppelin's `SafeERC20`; a zero balance moves nothing and still emits
    ///         `Swept` with zero. `token` is the one address given by a caller that this contract
    ///         calls. Its code may call back into this contract; every function it reaches there
    ///         still sends only to the treasury, and `startExit` refuses it as it refuses every
    ///         caller that is neither the agent's key nor the guardian.
    function sweepToken(address token) external returns (uint256 value) {
        address treasury = _treasury();
        if (token == usdc) return _sweepUsdc(treasury);
        value = IERC20(token).balanceOf(address(this));
        if (value != 0) IERC20(token).safeTransfer(treasury, value);
        emit Swept(treasury, token, value);
    }

    // ------------------------------------------------------------------
    // The Gateway's slow road
    // ------------------------------------------------------------------

    /// @notice Start the Gateway's exit that needs no Circle service, for this contract's whole
    ///         available USDC balance at the Gateway. Only the agent's key the record names, or
    ///         the guardian the factory records, by its own call. Returns the amount.
    /// @dev    Reverts `NotAgentOrGuardian` for any other caller, and `NothingToExit` when the
    ///         available balance is zero. Each start adds to what already waits at the Gateway and
    ///         starts the Gateway's wait over again, with no cancel, so a stranger who could call
    ///         it could hold the money back for as long as it kept calling.
    function startExit() external returns (uint256 value) {
        if (!_isAgentOrGuardian(msg.sender)) revert NotAgentOrGuardian();
        value = IGatewayWallet(gatewayWallet).availableBalance(usdc, address(this));
        if (value == 0) revert NothingToExit();
        IGatewayWallet(gatewayWallet).initiateWithdrawal(usdc, value);
        emit ExitStarted(msg.sender, value);
    }

    /// @notice Finish the Gateway's exit once its wait is over, then `sweep`. Anyone may call it.
    ///         Returns the USDC the sweep sent to the treasury.
    /// @dev    The Gateway wallet pays what waited to this contract, and the sweep sends this
    ///         contract's whole USDC balance on to the treasury, then the coin. Reverts when the
    ///         Gateway wallet's `withdraw` reverts, and `NoTreasury` when the record names no
    ///         treasury, so the money stays at the Gateway.
    function finishExit() external returns (uint256 value) {
        IGatewayWallet(gatewayWallet).withdraw(usdc);
        value = sweep();
    }

    /// @notice Accepts plain sends of the chain's own coin; `sweep` passes them on to the treasury.
    receive() external payable {}

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    /// @dev The treasury the record names for the legal body now. Reverts `NoTreasury` when it
    ///      names none.
    function _treasury() private view returns (address treasury) {
        treasury = record.treasuryOf(legalBody);
        if (treasury == address(0)) revert NoTreasury();
    }

    /// @dev Sends this contract's whole USDC balance to `treasury` by USDC's own `transfer`, and
    ///      emits `Swept`. Reverts `TransferFailed` when USDC answers false.
    function _sweepUsdc(address treasury) private returns (uint256 value) {
        value = IERC20(usdc).balanceOf(address(this));
        if (value != 0 && !IERC20(usdc).transfer(treasury, value)) revert TransferFailed();
        emit Swept(treasury, usdc, value);
    }

    /// @dev The guardian the legal body factory records for the legal body now; zero when none.
    function _guardian() private view returns (address guardian) {
        (guardian,,) = legalBodyFactory.bodyRecord(legalBody);
    }

    /// @dev Whether `account` is the agent's key the record names, when it names one, or the
    ///      guardian the factory records, when it records one.
    function _isAgentOrGuardian(address account) private view returns (bool) {
        address agentKey = record.agentKeyOf(legalBody);
        if (agentKey != address(0) && account == agentKey) return true;
        address guardian = _guardian();
        return guardian != address(0) && account == guardian;
    }

    /// @dev Whether `signer` is not zero and `approval` is its signature of `hash` under the legal
    ///      body factory's rule.
    function _signedBy(address signer, bytes32 hash, bytes memory approval) private view returns (bool) {
        return signer != address(0) && SignatureRule.isValid(signer, hash, approval);
    }

    /// @dev `account` as the 32-byte word the Gateway's requests carry addresses in.
    function _word(address account) private pure returns (bytes32) {
        return bytes32(uint256(uint160(account)));
    }
}
