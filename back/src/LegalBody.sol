// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {ReentrancyGuardUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/ReentrancyGuardUpgradeable.sol";
import {ERC1967Utils} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Utils.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts/proxy/utils/UUPSUpgradeable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ILegalBody} from "./interfaces/ILegalBody.sol";

/// @title LegalBody
/// @notice The legal body of one ERC-8004 agent identity. It anchors the fingerprint of the
///         operating agreement, names the guardian wallet that answers for the body, and
///         carries the body from Active to Dissolved. Each body is an ERC-1967 proxy of this
///         logic contract and keeps one address for life.
/// @dev    Two roles, never the same address.
///         The registrar is set at creation, to the factory that created the body. It schedules
///         and executes amendments, replaces the guardian and moves the body to another version
///         of this code. It has no right to dissolve the body or to move what the body holds.
///         The guardian vetoes an amendment and lifts its own veto, dissolves the body, and
///         sweeps any asset the body holds, in any status and at any time.
///         An amendment waits `amendmentDelay`, during which the guardian can veto it; a veto
///         holds for that fingerprint until the guardian lifts it. A dissolution waits the same
///         delay before it can be finalized, and the guardian can cancel it at any time until
///         it is finalized.
///         Each change that shapes the body is recorded: its creation, an executed amendment, a
///         new guardian, each dissolution step and each move to another version. `recordCount`
///         counts them, and each `Recorded` event names the block of the record before it, so
///         anyone can walk the body's whole history back from the chain, one block at a time.
///         The body has no `receive` and no `fallback`, so a plain native transfer is refused.
///         Whatever arrives anyway, by a token transfer or a forced send, the guardian sweeps.
///         No function is `virtual`, and the checks OpenZeppelin leaves open (`proxiableUUID`,
///         `_checkProxy`, `_checkNotDelegated`) are restated here to close them, so a later
///         version that inherits this contract cannot replace the upgrade lock, the entry point
///         it guards, the proxy checks around it, the version counter it reports or the record
///         step. A later version must also never write the ERC-1967 implementation slot itself.
contract LegalBody is ILegalBody, Initializable, ReentrancyGuardUpgradeable, UUPSUpgradeable {
    using SafeERC20 for IERC20;

    /// @notice Lower bound on the delay, so a zero delay can never bypass the guardian's veto.
    uint256 public constant MIN_AMENDMENT_DELAY = 1 hours;
    /// @notice Upper bound, so `block.timestamp + amendmentDelay` can never overflow and a huge
    ///         delay can never put a dissolution out of reach for good. The factory caps lower.
    uint256 public constant MAX_AMENDMENT_DELAY = 365 days;

    address public registrar;
    address public guardian;
    /// @notice How long an amendment waits before it can execute, and a dissolution before it
    ///         can be finalized.
    uint256 public amendmentDelay;
    Status public status;
    bytes32 public operatingAgreementHash;
    uint256 public agentId;

    /// @notice newHash => the earliest time it can execute, or 0 when it is not scheduled.
    mapping(bytes32 => uint256) public scheduledAt;
    /// @notice newHash => blocked by the guardian until the guardian lifts it.
    mapping(bytes32 => bool) public vetoed;

    /// @notice The earliest time the pending dissolution can be finalized, or 0 when none is.
    uint256 public dissolutionExecutableAt;

    /// @notice How many changes were recorded, creation included.
    uint64 public recordCount;
    /// @notice The block of the last recorded change.
    uint64 public lastRecordBlock;

    error NotRegistrar();
    error NotGuardian();
    error NotActive();
    error NotWindingDown();
    error TooEarly();
    error NotScheduled();
    error ZeroAddress();
    error RolesMustDiffer();
    error DelayTooShort();
    error DelayTooLong();
    error Vetoed();
    error NotVetoed();
    error NativeSweepFailed();

    event AmendmentScheduled(bytes32 indexed newHash, uint256 executableAt);
    event AmendmentVetoed(bytes32 indexed newHash);
    event VetoLifted(bytes32 indexed newHash);
    event OperatingAgreementUpdated(bytes32 indexed newHash);
    event GuardianChanged(address indexed previousGuardian, address indexed newGuardian);
    event DissolutionInitiated(address indexed initiator, uint256 executableAt);
    event DissolutionCancelled(address indexed cancelledBy);
    event AssetsSwept(address indexed token, address indexed payoutTo, uint256 amount);
    event NativeSwept(address indexed payoutTo, uint256 amount);
    event Dissolved();
    /// @notice A recorded change: its number, and the block of the record before it (0 for the
    ///         first). Emitted in the same transaction as the change's own event.
    event Recorded(uint64 indexed number, uint64 previousBlock);

    modifier onlyRegistrar() {
        _checkRegistrar();
        _;
    }

    modifier onlyGuardian() {
        _checkGuardian();
        _;
    }

    modifier whenActive() {
        _checkActive();
        _;
    }

    modifier whenWindingDown() {
        _checkWindingDown();
        _;
    }

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Set up a new body, once, through its proxy. This is the body's first record.
    function initialize(
        address registrar_,
        address guardian_,
        uint256 amendmentDelay_,
        uint256 agentId_,
        bytes32 operatingAgreementHash_
    ) external initializer {
        if (registrar_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        if (registrar_ == guardian_) revert RolesMustDiffer();
        if (amendmentDelay_ < MIN_AMENDMENT_DELAY) revert DelayTooShort();
        if (amendmentDelay_ > MAX_AMENDMENT_DELAY) revert DelayTooLong();
        __ReentrancyGuard_init();
        registrar = registrar_;
        guardian = guardian_;
        amendmentDelay = amendmentDelay_;
        status = Status.Active;
        operatingAgreementHash = operatingAgreementHash_;
        agentId = agentId_;
        _record();
    }

    // ------------------------------------------------------------------
    // Amendments: scheduled by the registrar, vetoable by the guardian
    // ------------------------------------------------------------------

    /// @notice Schedule an amendment to `newHash`. It can execute once `amendmentDelay` has
    ///         passed, unless the guardian vetoes it first. Scheduling a hash again restarts its
    ///         wait. Registrar only, while Active.
    function scheduleOperatingAgreementUpdate(bytes32 newHash) external onlyRegistrar whenActive {
        if (vetoed[newHash]) revert Vetoed();
        uint256 executableAt = block.timestamp + amendmentDelay;
        scheduledAt[newHash] = executableAt;
        emit AmendmentScheduled(newHash, executableAt);
    }

    /// @notice The guardian's veto: clears the schedule of `newHash` and blocks the hash until
    ///         the guardian lifts the veto, so the registrar cannot simply schedule it again.
    ///         Allowed whether or not the hash is scheduled, so a guardian can refuse a text in
    ///         advance.
    function cancelOperatingAgreementUpdate(bytes32 newHash) external onlyGuardian {
        delete scheduledAt[newHash];
        vetoed[newHash] = true;
        emit AmendmentVetoed(newHash);
    }

    /// @notice The guardian lifts its veto of `newHash`, so the registrar may schedule it again.
    ///         Reverts for a hash that is not vetoed, so the event always means something.
    function liftVeto(bytes32 newHash) external onlyGuardian {
        if (!vetoed[newHash]) revert NotVetoed();
        vetoed[newHash] = false;
        emit VetoLifted(newHash);
    }

    /// @notice Execute the scheduled amendment to `newHash` once its wait is over: the body now
    ///         anchors `newHash`. Registrar only, while Active. Recorded.
    function executeOperatingAgreementUpdate(bytes32 newHash) external onlyRegistrar whenActive {
        uint256 executableAt = scheduledAt[newHash];
        if (executableAt == 0) revert NotScheduled();
        if (block.timestamp < executableAt) revert TooEarly();
        delete scheduledAt[newHash];
        operatingAgreementHash = newHash;
        emit OperatingAgreementUpdated(newHash);
        _record();
    }

    // ------------------------------------------------------------------
    // The guardian wallet
    // ------------------------------------------------------------------

    /// @notice Replace the guardian wallet. Registrar only, in any status, because a dissolving
    ///         or dissolved body still needs a guardian that can sweep. Recorded.
    /// @dev    The registrar decides when a change is due. The body refuses only what it refuses
    ///         at creation: the zero address, and the registrar itself.
    function setGuardian(address newGuardian) external onlyRegistrar {
        if (newGuardian == address(0)) revert ZeroAddress();
        if (newGuardian == registrar) revert RolesMustDiffer();
        address previousGuardian = guardian;
        guardian = newGuardian;
        emit GuardianChanged(previousGuardian, newGuardian);
        _record();
    }

    // ------------------------------------------------------------------
    // Dissolution: the guardian's alone
    // ------------------------------------------------------------------

    /// @notice Begin winding down. The dissolution can be finalized once `amendmentDelay` has
    ///         passed. Guardian only, while Active. Recorded.
    function initiateDissolution() external onlyGuardian whenActive {
        status = Status.WindingDown;
        uint256 executableAt = block.timestamp + amendmentDelay;
        dissolutionExecutableAt = executableAt;
        emit DissolutionInitiated(msg.sender, executableAt);
        _record();
    }

    /// @notice Cancel the pending dissolution and return the body to Active. Guardian only, at
    ///         any time before the dissolution is finalized. A sweep made meanwhile stays made.
    ///         Recorded.
    function cancelDissolution() external onlyGuardian whenWindingDown {
        status = Status.Active;
        dissolutionExecutableAt = 0;
        emit DissolutionCancelled(msg.sender);
        _record();
    }

    /// @notice Mark the body dissolved, for good, once the dissolution's wait is over. Guardian
    ///         only. The sweeps stay open afterwards, so nothing that arrives later is stranded.
    ///         Recorded.
    function finalizeDissolution() external onlyGuardian whenWindingDown {
        if (block.timestamp < dissolutionExecutableAt) revert TooEarly();
        status = Status.Dissolved;
        emit Dissolved();
        _record();
    }

    // ------------------------------------------------------------------
    // Sweeps: the guardian's, in any status, at any time
    // ------------------------------------------------------------------

    /// @notice Send this body's whole balance of each token in `tokens` to `payoutTo`. Guardian
    ///         only, in any status and at any time, so nothing sent to the body is ever
    ///         stranded. A token with no balance is passed over.
    function sweep(address[] calldata tokens, address payoutTo) external onlyGuardian nonReentrant {
        if (payoutTo == address(0)) revert ZeroAddress();
        for (uint256 i = 0; i < tokens.length; i++) {
            uint256 balance = IERC20(tokens[i]).balanceOf(address(this));
            if (balance > 0) {
                IERC20(tokens[i]).safeTransfer(payoutTo, balance);
                emit AssetsSwept(tokens[i], payoutTo, balance);
            }
        }
    }

    /// @notice Send this body's whole native balance to `payoutTo`. On Arc the native token is
    ///         USDC. Guardian only, in any status and at any time.
    function sweepNative(address payoutTo) external onlyGuardian nonReentrant {
        if (payoutTo == address(0)) revert ZeroAddress();
        uint256 balance = address(this).balance;
        if (balance > 0) {
            (bool ok,) = payoutTo.call{value: balance}("");
            if (!ok) revert NativeSweepFailed();
            emit NativeSwept(payoutTo, balance);
        }
    }

    // ------------------------------------------------------------------
    // Upgrades: through the registrar only
    // ------------------------------------------------------------------

    /// @notice Move this body to `newImplementation` and run `data` on it. Registrar only, and
    ///         only through a proxy. Recorded.
    /// @dev    The checks run first, so nothing is recorded for a call that is refused; the move
    ///         itself is OpenZeppelin's, which checks the same two things again. The record is
    ///         written before the new code runs.
    function upgradeToAndCall(address newImplementation, bytes memory data)
        public
        payable
        override(ILegalBody, UUPSUpgradeable)
        onlyProxy
        onlyRegistrar
    {
        _record();
        super.upgradeToAndCall(newImplementation, data);
    }

    /// @notice The number of the last initialisation step this body ran: 1 after creation, N
    ///         after the one-time step of version N.
    /// @dev    The factory reads it after every upgrade and refuses an upgrade that leaves it
    ///         different from the version's number. On the logic contract itself it is the
    ///         largest value, because the logic contract is locked.
    function initializedVersion() external view returns (uint64) {
        return _getInitializedVersion();
    }

    /// @notice The storage slot a UUPS logic contract keeps its implementation in. Answers only
    ///         on the logic contract itself, never through a body.
    /// @dev    Restated only to seal it: the behaviour is OpenZeppelin's.
    // The name is fixed by ERC-1822.
    // forge-lint: disable-next-line(mixed-case-function)
    function proxiableUUID() external view override notDelegated returns (bytes32) {
        return ERC1967Utils.IMPLEMENTATION_SLOT;
    }

    /// @dev Restated only to seal it: the behaviour is OpenZeppelin's.
    function _checkProxy() internal view override {
        super._checkProxy();
    }

    /// @dev Restated only to seal it: the behaviour is OpenZeppelin's.
    function _checkNotDelegated() internal view override {
        super._checkNotDelegated();
    }

    /// @dev The lock. `onlyRegistrar` is the whole check.
    function _authorizeUpgrade(address) internal view override onlyRegistrar {}

    /// @dev The check behind `onlyRegistrar`.
    function _checkRegistrar() private view {
        if (msg.sender != registrar) revert NotRegistrar();
    }

    /// @dev The check behind `onlyGuardian`.
    function _checkGuardian() private view {
        if (msg.sender != guardian) revert NotGuardian();
    }

    /// @dev The check behind `whenActive`.
    function _checkActive() private view {
        if (status != Status.Active) revert NotActive();
    }

    /// @dev The check behind `whenWindingDown`.
    function _checkWindingDown() private view {
        if (status != Status.WindingDown) revert NotWindingDown();
    }

    /// @dev One recorded change: the count moves on, and the event carries the block of the
    ///      record before, so a reader walks the history back one exact block at a time. The
    ///      count tells apart two changes recorded in the same block.
    function _record() private {
        uint64 number = recordCount + 1;
        recordCount = number;
        emit Recorded(number, lastRecordBlock);
        // Safe: a block number stays far below 2**64.
        // forge-lint: disable-next-line(unsafe-typecast)
        lastRecordBlock = uint64(block.number);
    }
}
