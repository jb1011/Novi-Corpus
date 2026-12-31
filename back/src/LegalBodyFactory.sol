// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IERC1822Proxiable} from "@openzeppelin/contracts/interfaces/draft-IERC1822.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ERC1967Utils} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Utils.sol";
import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {ILegalBody} from "./interfaces/ILegalBody.sol";
import {ILegalBodyVersion} from "./interfaces/ILegalBodyVersion.sol";
import {IIdentityRegistry} from "./interfaces/IIdentityRegistry.sol";

/// @title LegalBodyFactory
/// @notice Creates a legal body for an ERC-8004 identity that its customer owns and keeps.
///         Each body is an ERC-1967 proxy of the LegalBody logic contract, with no treasury.
///         It keeps one address for life. Two signatures create it: the identity owner's
///         EIP-712 `LegalBodyLink`, and the guardian's `LegalBodyAdoption`, which carries the
///         words of adoption, the agent's key and the version of the code the body starts on.
///         The identity owner later writes a pointer to the body in their own identity's
///         metadata. This contract never holds, moves or is approved for any identity.
/// @dev    This factory is the `registrar` of every body it creates, on purpose. A body gives
///         its registrar no right to dissolve it or to move what it holds: those belong to its
///         guardian alone. This contract uses three powers over a body and no other: to carry
///         out an operating-agreement amendment the body's guardian has approved, an upgrade of
///         the body's code the body's guardian has approved, and a change of the body's
///         guardian that both the guardian and the wallet taking over have approved, or that the
///         recovery wallet the guardian named started and the guardian did not cancel. A wallet
///         approves by a signature anyone may send, or by its own call. So no key held by the
///         platform (the owner of this factory, or any key granted roles on it) can amend,
///         dissolve, sweep, upgrade or re-link a body, or change its guardian, on its own. Only
///         the guardian can dissolve.
///         Bodies are deterministic proxies salted by the link digest: one signature can
///         create at most one body. Several bodies may exist for one identity over time. The
///         live one is the body the identity owner's pointer names (see `linkedLegalBody`).
///         The link can follow the identity, by a re-link both sides approve. When the identity
///         moves to another wallet, the body is no longer linked and the pointer stays. The
///         identity's new owner and the guardian then approve a re-link together, which records
///         the new owner and links the same body again. A re-link never changes the agent a
///         body names.
///         An amendment needs its guardian and no one else: the platform's relay only sends
///         what the guardian approved. Only the amendment scheduled last may execute, only
///         once, and only within `EXECUTION_WINDOW` after its recorded delay: a new schedule
///         supersedes any older pending one, and the guardian can cancel the pending one. The
///         body itself never forgets a scheduled hash, so without this rule anyone could
///         execute a superseded amendment later and roll the anchored agreement back.
///         Upgrades take two keys. The owner publishes a version of the body's code, which
///         changes no body. A body moves to a published version only when its guardian
///         approves that body and that version, the body's own delay has passed without the
///         guardian cancelling, and the version has not been withdrawn. The owner cannot move
///         a body without its guardian, and a guardian cannot move a body to code the owner
///         did not publish. A body starts on the version its guardian adopted: it is created as
///         a proxy of version 1, the `implementation` this factory was deployed with, and, when
///         the adoption names a later version, moved to it in the same transaction. A later
///         start version must have been published at least `MIN_VERSION_AGE` before, so a
///         faulty release can be withdrawn before it reaches new bodies. A body may stay on its
///         start version for life.
///         The guardian wallet can change. The guardian and the wallet taking over approve one
///         message, which carries the words by which the new wallet takes the body over and the
///         fingerprint of the operating agreement in force. The change waits the body's delay or
///         `GUARDIAN_CHANGE_MIN_DELAY`, whichever is longer, and the guardian can cancel it until
///         it completes: someone who holds the guardian's key too gains the body only if the
///         real guardian lets the whole wait pass. Completing it voids everything the old wallet
///         approved through this factory and that was not finished; what the old wallet did on
///         the body itself, such as a dissolution under way or a veto, stays. The body must then
///         name the new guardian, so a completed change leaves this factory's record and the
///         body naming the same guardian.
///         A guardian may name a recovery wallet, for a lost key; a body has none until its
///         guardian names one. That wallet can do one thing: start a change of guardian to
///         itself, which waits `GUARDIAN_RECOVERY_DELAY` whatever the body's delay and which the
///         guardian can cancel until it completes. It cannot start one while another change is
///         pending that can still complete: one that has not lapsed and whose fingerprint is
///         still the body's. A change the guardian schedules replaces a pending recovery.
///         Naming, replacing or removing the wallet cancels a pending recovery in the
///         same step. It is never a second approval: nothing the guardian does waits for it. It
///         does nothing against a stolen guardian key, whose holder can remove it at once.
///         In a body's first `DISAVOWAL_WINDOW` the owner can take it back, for good and with a
///         public reason: this factory then no longer names it, in `isLegalBody` or in
///         `linkedLegalBody`. That is all a take-back does: the body and every right of its
///         guardian stay. After the window the owner can never again change what this factory
///         says about the body.
contract LegalBodyFactory is Ownable2Step, EIP712 {
    bytes32 public constant LINK_TYPEHASH = keccak256(
        "LegalBodyLink(uint256 agentId,address guardian,uint256 amendmentDelay,bytes32 operatingAgreementHash,uint256 deadline)"
    );

    bytes32 public constant AMENDMENT_TYPEHASH =
        keccak256("OperatingAgreementUpdate(address legalBody,bytes32 newHash,uint256 nonce,uint256 deadline)");

    bytes32 public constant AMENDMENT_CANCEL_TYPEHASH =
        keccak256("OperatingAgreementUpdateCancel(address legalBody,bytes32 newHash,uint256 nonce,uint256 deadline)");

    bytes32 public constant UPGRADE_TYPEHASH = keccak256(
        "LegalBodyUpgrade(address legalBody,uint256 version,address implementation,uint256 nonce,uint256 deadline)"
    );

    bytes32 public constant UPGRADE_CANCEL_TYPEHASH =
        keccak256("LegalBodyUpgradeCancel(address legalBody,uint256 version,uint256 nonce,uint256 deadline)");

    bytes32 public constant ADOPTION_TYPEHASH = keccak256(
        "LegalBodyAdoption(string statement,uint256 agentId,address agentKey,address guardian,uint256 amendmentDelay,bytes32 operatingAgreementHash,uint256 version,address implementation,uint256 issuedAt)"
    );

    bytes32 public constant GUARDIAN_CHANGE_TYPEHASH = keccak256(
        "GuardianChange(string statement,address legalBody,address currentGuardian,address newGuardian,bytes32 operatingAgreementHash,uint256 nonce,uint256 deadline)"
    );

    bytes32 public constant GUARDIAN_CHANGE_CANCEL_TYPEHASH =
        keccak256("GuardianChangeCancel(address legalBody,address newGuardian,uint256 nonce,uint256 deadline)");

    bytes32 public constant RECOVERY_WALLET_TYPEHASH =
        keccak256("RecoveryWallet(address legalBody,address recoveryWallet,uint256 nonce,uint256 deadline)");

    bytes32 public constant GUARDIAN_RECOVERY_TYPEHASH = keccak256(
        "GuardianRecovery(string statement,address legalBody,address currentGuardian,address recoveryWallet,bytes32 operatingAgreementHash,uint256 nonce,uint256 deadline)"
    );

    bytes32 public constant RELINK_TYPEHASH = keccak256(
        "LegalBodyRelink(address legalBody,uint256 agentId,address identityOwner,uint256 nonce,uint256 deadline)"
    );

    /// @notice Amendments wait at least this long, so the guardian always has two days to veto
    ///         one. The same delay sets how long a dissolution waits before it can be finalized.
    uint256 public constant MIN_AMENDMENT_DELAY = 48 hours;
    /// @notice Upper bound: a very large delay would overflow the dissolution timestamp inside
    ///         the body and leave the guardian unable to ever dissolve.
    uint256 public constant MAX_AMENDMENT_DELAY = 30 days;
    /// @notice A signature may be used at most this long before its deadline.
    uint256 public constant MAX_SIGNATURE_WINDOW = 24 hours;
    /// @notice A scheduled amendment, upgrade or change of guardian may be carried out until this
    ///         long after the end of its wait. After that it lapses and must be approved again.
    uint256 public constant EXECUTION_WINDOW = 30 days;
    /// @notice A change of guardian waits the body's delay or this, whichever is longer. Someone
    ///         who holds the guardian's key too can schedule a change to a wallet of their own,
    ///         again and again; this is how long the real guardian has to see each one and
    ///         cancel it.
    uint256 public constant GUARDIAN_CHANGE_MIN_DELAY = 14 days;
    /// @notice A recovery waits this long, whatever the body's delay. The recovery wallet starts
    ///         it alone, so this is how long the guardian has to see it and cancel it when that
    ///         wallet's key, and not the guardian's, is in the wrong hands.
    uint256 public constant GUARDIAN_RECOVERY_DELAY = 30 days;
    /// @notice An adoption creates a body at most this long after it was signed.
    uint256 public constant MAX_ADOPTION_AGE = 7 days;
    /// @notice A body starts on a version other than 1 only once that version has been
    ///         published this long. A body that starts on a later version gets no upgrade
    ///         delay, so this is the time in which a faulty release can be withdrawn.
    uint256 public constant MIN_VERSION_AGE = 7 days;
    /// @notice The longest words of adoption, of a change of guardian or of a recovery, in bytes of
    ///         their UTF-8 encoding.
    uint256 public constant MAX_STATEMENT_BYTES = 2048;
    /// @notice How long after a body's creation the owner can take it back with
    ///         `disavowLegalBody`. After that the owner can never again change what this factory
    ///         says about it.
    uint256 public constant DISAVOWAL_WINDOW = 14 days;
    /// @notice The longest reason for a take-back, in bytes of its UTF-8 encoding.
    uint256 public constant MAX_REASON_BYTES = 512;

    /// @notice The identity-metadata key the owner writes the pointer under.
    string public constant POINTER_KEY = "legalBody";
    uint8 public constant POINTER_VERSION = 1;
    uint256 private constant POINTER_LENGTH = 96;

    /// @notice What the identity owner signs as a `LegalBodyLink`: the body's identity,
    ///         guardian, amendment delay and starting operating agreement, and the deadline
    ///         after which the signature can no longer be used.
    struct Link {
        uint256 agentId;
        address guardian;
        uint256 amendmentDelay;
        bytes32 operatingAgreementHash;
        uint256 deadline;
    }

    /// @notice The guardian's adoption. With the link's identity, guardian, delay and
    ///         fingerprint, these are the fields of the `LegalBodyAdoption` the guardian signs,
    ///         plus the signature. `statement` is the words of adoption, `agentKey` the key the
    ///         agent signs with, `version` the version of the code the body starts on, and
    ///         `issuedAt` the time of signing.
    struct Adoption {
        string statement;
        address agentKey;
        uint256 version;
        uint256 issuedAt;
        bytes signature;
    }

    /// @notice What this factory remembers about a body's link, in one storage slot: the
    ///         identity owner, the one who signed the link or the one the last re-link recorded,
    ///         when the body was created, and whether the owner took the body back. `disavowed`
    ///         is set by `disavowLegalBody`, in the body's first `DISAVOWAL_WINDOW`, and never
    ///         cleared: `isLegalBody` and `linkedLegalBody` then no longer name the body.
    struct LinkRecord {
        address identityOwner;
        uint64 createdAt;
        bool disavowed;
    }

    /// @notice One published version of the body's code. Ordered to take two storage slots.
    struct Version {
        address implementation;
        uint64 publishedAt;
        bool withdrawn;
        bytes32 codehash; // the implementation's code hash when it was published
    }

    /// @notice What this factory itself remembers about a body, in one storage slot. The delay
    ///         is written at creation and never changes. The guardian is written at creation and
    ///         changes only by a completed change of guardian, which tells the body in the same
    ///         step. The upgrade rules read this record and never the body, so no version of the
    ///         body's code, faulty or not, can change who approves its next upgrade or how long
    ///         it waits. The amendment and guardian-change rules read the guardian here too, so
    ///         no version can change who approves those either. An amendment can execute only
    ///         once the recorded delay has passed: this factory refuses it before then, and its
    ///         execution window starts then. The body's own wait is a second lock.
    struct BodyRecord {
        address guardian;
        uint64 delay;
        uint32 version; // the version the body runs
    }

    struct PendingAmendment {
        bytes32 newHash;
        uint64 executableAt;
    }

    struct PendingUpgrade {
        uint64 version;
        uint64 executableAt;
    }

    /// @notice A change of guardian waiting to complete: the wallet taking over, the time from
    ///         which it can complete, whether a recovery wallet started it, and the fingerprint
    ///         of the operating agreement the wallet taking over accepted. `byRecovery` is false
    ///         for a change `scheduleGuardianChange` records, which both wallets approved, and
    ///         true for one `scheduleGuardianRecovery` records, which the recovery wallet alone
    ///         started.
    struct PendingGuardian {
        address newGuardian;
        uint64 executableAt;
        bool byRecovery;
        bytes32 operatingAgreementHash;
    }

    /// @notice Version 1 of the body's code: the logic contract every body is created on.
    address public immutable implementation;
    IIdentityRegistry public immutable identityRegistry;
    /// @notice The hash of a body's creation code, the same for every body of this factory.
    ///         With the link digest as salt it gives the body's address.
    bytes32 public immutable proxyInitCodeHash;

    /// @notice body => the record of its link. A non-zero identity owner means this factory
    ///         created the body. A re-link changes the owner and never sets it to zero.
    mapping(address => LinkRecord) public linkRecord;

    /// @notice body => the nonce the guardian's next amendment or amendment cancel must carry.
    ///         Every approval uses it up, a direct call as much as a signature, and so does a
    ///         completed change of guardian.
    mapping(address => uint256) public amendmentNonce;

    /// @notice body => the only amendment that may execute: the one scheduled last, and its
    ///         `executableAt` (the time it was scheduled plus the recorded delay), where its
    ///         execution window starts. A new schedule supersedes any older pending one;
    ///         executing or cancelling it, or a completed change of guardian, clears this slot.
    /// @dev    An amendment whose execution window has passed stays here with no event until a
    ///         new schedule or a cancel. To know whether it can still execute, a reader also
    ///         checks `executableAt + EXECUTION_WINDOW`.
    mapping(address => PendingAmendment) public pendingAmendment;

    /// @dev Version n is `_versions[n - 1]`. Version 1 is `implementation`.
    Version[] private _versions;

    /// @notice implementation => its version number, or 0 when it was never published.
    mapping(address => uint256) public versionOfImplementation;

    /// @notice body => this factory's own record of it.
    mapping(address => BodyRecord) public bodyRecord;

    /// @notice body => the nonce its guardian's next upgrade or cancel signature must carry. A
    ///         completed change of guardian moves it on.
    mapping(address => uint256) public upgradeNonce;

    /// @notice body => the only upgrade that may execute: the one scheduled last. A new
    ///         schedule supersedes it; executing or cancelling it, or a completed change of
    ///         guardian, clears this slot.
    /// @dev    An upgrade whose execution window has passed, or whose version was withdrawn,
    ///         stays here with no event until a new schedule or a cancel. To know whether it
    ///         can still execute, a reader also checks `executableAt + EXECUTION_WINDOW`
    ///         and `versionInfo(version).withdrawn`.
    mapping(address => PendingUpgrade) public pendingUpgrade;

    /// @notice adoption digest => whether it created a body. One adoption creates at most one
    ///         body: it does not name the link's deadline, so it would fit several links.
    mapping(bytes32 => bool) public adoptionUsed;

    /// @notice body => the nonce the next change of guardian, recovery, cancel of either, or
    ///         naming of a recovery wallet must carry. Every approval uses it up, a direct call as
    ///         much as a signature, and so does a completed change.
    mapping(address => uint256) public guardianNonce;

    /// @notice body => the change of guardian waiting to complete, a recovery included. A change
    ///         the guardian schedules replaces it and restarts the wait. A recovery replaces it
    ///         only once it can no longer complete: it has lapsed, or the body's fingerprint is no
    ///         longer the one recorded here. A cancel or a completion clears it, and so does
    ///         every `setRecoveryWallet` when it is a recovery.
    /// @dev    A change whose window has passed stays here with no event until a new schedule
    ///         or a cancel. A recovery whose window has passed is also cleared by any
    ///         `setRecoveryWallet`, which emits `GuardianChangeCancelled` for it. To know whether
    ///         the change here can still complete, a reader also checks
    ///         `executableAt + EXECUTION_WINDOW`, and that the body's fingerprint still equals
    ///         the one recorded here.
    mapping(address => PendingGuardian) public pendingGuardianChange;

    /// @notice body => the wallet its guardian named to take it over if the guardian's key is
    ///         lost, or address(0), which is the default. The guardian names, replaces or removes
    ///         it at once with `setRecoveryWallet`; a completed change of guardian clears it.
    ///         Naming, replacing or removing it, or naming the same wallet again, also cancels a
    ///         pending recovery, in the same call, so one answer of the guardian ends both.
    mapping(address => address) public recoveryWallet;

    /// @notice body => the nonce the next re-link must carry. Every re-link uses it up, and so does
    ///         a completed change of guardian, so no re-link approved before the change can be
    ///         sent after it.
    mapping(address => uint256) public relinkNonce;

    /// @notice How many bodies this factory created, and the block of the last creation. Each
    ///         `LegalBodyCreated` carries its number and the block of the creation before it, so
    ///         anyone can walk back from the last one and list every body, one block at a time.
    uint64 public creationCount;
    uint64 public lastCreationBlock;

    event LegalBodyCreated(
        uint256 indexed agentId,
        address indexed legalBody,
        address indexed identityOwner,
        address guardian,
        bytes32 linkDigest,
        uint256 amendmentDelay,
        bytes32 operatingAgreementHash,
        uint256 deadline,
        bytes linkSignature,
        uint64 number,
        uint64 previousCreationBlock
    );
    event LegalBodyAdopted(
        address indexed legalBody,
        address indexed guardian,
        address indexed agentKey,
        bytes32 adoptionDigest,
        string statement,
        uint256 version,
        address implementation,
        uint256 issuedAt,
        bytes signature
    );
    event OperatingAgreementUpdateRecorded(
        address indexed legalBody,
        bytes32 indexed newHash,
        address indexed recordedBy,
        uint256 nonce,
        uint256 executableAt
    );
    event OperatingAgreementUpdateCancelled(address indexed legalBody, bytes32 indexed newHash);
    event LegalBodyUpgradeCancelled(address indexed legalBody, uint256 indexed version);
    event LegalBodyUpgradeScheduled(
        address indexed legalBody, uint256 indexed version, address indexed implementation, uint256 executableAt
    );
    event LegalBodyUpgraded(address indexed legalBody, uint256 indexed version, address indexed implementation);
    event VersionPublished(uint256 indexed version, address indexed implementation, bytes32 codehash);
    event VersionWithdrawn(uint256 indexed version, address indexed implementation);
    event GuardianChangeScheduled(
        address indexed legalBody,
        address indexed currentGuardian,
        address indexed newGuardian,
        uint256 executableAt,
        bytes32 operatingAgreementHash,
        string statement,
        bytes currentGuardianSignature,
        bytes newGuardianSignature
    );
    event GuardianRecoveryScheduled(
        address indexed legalBody,
        address indexed currentGuardian,
        address indexed recoveryWallet,
        uint256 executableAt,
        bytes32 operatingAgreementHash,
        string statement,
        bytes recoverySignature
    );
    event GuardianChangeCancelled(address indexed legalBody, address indexed newGuardian);
    event GuardianChanged(
        address indexed legalBody, address indexed previousGuardian, address indexed newGuardian, bool byRecovery
    );
    event RecoveryWalletSet(address indexed legalBody, address indexed previousWallet, address indexed wallet);
    event LegalBodyRelinked(
        address indexed legalBody, uint256 indexed agentId, address indexed previousOwner, address newOwner
    );
    event LegalBodyDisavowed(address indexed legalBody, string reason);

    error AdoptionAlreadyUsed();
    error AgreementChanged();
    error AlreadyDisavowed();
    error AmendmentExpired();
    error AmendmentTooEarly();
    error BadAdoptionSignature();
    error BadAdoptionTime();
    error BadAgentKey();
    error BadDeadline();
    error BadDelay();
    error BadGuardian();
    error BadReason();
    error BadSignature();
    error BadStatement();
    error DisavowalWindowClosed();
    error FirstVersionCannotBeWithdrawn();
    error GuardianChangeExpired();
    error GuardianChangePending();
    error GuardianChangeTooEarly();
    error GuardianNotSet();
    error LegalBodyExists(address legalBody);
    error MigrationNumberMismatch(uint256 version, uint256 initialized);
    error NoPendingAmendment();
    error NoPendingGuardianChange();
    error NoPendingUpgrade();
    error NoRecoveryWallet();
    error NotContract(address account);
    error NotGuardian();
    error NotImplementation(address account);
    error NotLegalBody(address account);
    error NotNewerVersion(uint256 version);
    error NotPendingAmendment(bytes32 newHash);
    error OwnershipRenounceDisabled();
    error SameIdentityOwner();
    error UnknownVersion(uint256 version);
    error UnreadableBody(address legalBody);
    error UpgradeExpired();
    error UpgradeTooEarly();
    error VersionBrokeBody(uint256 version);
    error VersionCodeChanged(uint256 version);
    error VersionExists(address implementation);
    error VersionIsWithdrawn(uint256 version);
    error VersionTooYoung(uint256 version);
    error ZeroHash();

    /// @param implementation_   the deployed, locked LegalBody logic contract every body is
    ///                          created on; it becomes version 1
    /// @param identityRegistry_ the ERC-8004 identity registry
    /// @param owner_            the platform controller; the only caller of the owner functions
    constructor(address implementation_, address identityRegistry_, address owner_)
        Ownable(owner_)
        EIP712("Novi LegalBodyFactory", "1")
    {
        if (implementation_.code.length == 0) revert NotContract(implementation_);
        if (identityRegistry_.code.length == 0) revert NotContract(identityRegistry_);
        _requireLockedImplementation(implementation_);
        implementation = implementation_;
        identityRegistry = IIdentityRegistry(identityRegistry_);
        // Empty init data, so the creation code is the same for every body and the address
        // depends on this factory, the link digest and version 1 only.
        proxyInitCodeHash =
            keccak256(abi.encodePacked(type(ERC1967Proxy).creationCode, abi.encode(implementation_, bytes(""))));
        _addVersion(implementation_);
    }

    // ------------------------------------------------------------------
    // Creation
    // ------------------------------------------------------------------

    /// @notice Create a legal body for `link.agentId`, authorised by its current owner's link
    ///         signature and by its guardian's adoption, on the version the guardian adopted.
    /// @dev    The link is checked first, then the adoption. The identity owner is read from the
    ///         registry, never passed in, so a link signed before an identity transfer stops
    ///         working after it. The body is a deterministic proxy salted by the link digest;
    ///         the collision check before creating it turns a replay into a cheap, explicit
    ///         revert instead of a CREATE2 failure that burns the gas.
    ///         The adoption must name the link's identity, guardian, delay and fingerprint. It
    ///         is checked as a signature only, never as the caller, since the caller is this
    ///         factory's owner, and it is used up so it creates one body. The agent's key is
    ///         taken as signed: the factory does not ask the registry for it.
    ///         The proxy is created on version 1 with no init data and initialised in the next
    ///         line, so the address never depends on the version. The records are written next.
    ///         When the adoption names a later version, the body then moves to it through the
    ///         same step an upgrade uses, with no wait. That step checks that the body still
    ///         names its guardian, its agent, its fingerprint and its status (see
    ///         `_applyVersion`). The creation then checks what an upgrade does not: the body is
    ///         Active and names this factory as its registrar. Otherwise the whole creation
    ///         reverts.
    function createLegalBody(Link calldata link, bytes calldata linkSignature, Adoption calldata adoption)
        external
        onlyOwner
        returns (address legalBody)
    {
        _checkDeadline(link.deadline);
        if (link.amendmentDelay < MIN_AMENDMENT_DELAY || link.amendmentDelay > MAX_AMENDMENT_DELAY) {
            revert BadDelay();
        }
        address guardian = link.guardian;
        // A guardian that is the caller or this factory could never veto or dissolve.
        if (guardian == address(0) || guardian == msg.sender || guardian == address(this)) revert BadGuardian();

        address identityOwner = identityRegistry.ownerOf(link.agentId);
        bytes32 digest =
            linkDigest(link.agentId, guardian, link.amendmentDelay, link.operatingAgreementHash, link.deadline);
        if (!_isValidSignature(identityOwner, digest, linkSignature)) revert BadSignature();

        address predicted = predictLegalBody(digest);
        if (predicted.code.length != 0) revert LegalBodyExists(predicted);

        (bytes32 adopted, address startImplementation) = _useAdoption(link, adoption);

        legalBody = address(new ERC1967Proxy{salt: digest}(implementation, ""));
        ILegalBody(legalBody)
            .initialize(address(this), guardian, link.amendmentDelay, link.agentId, link.operatingAgreementHash);

        linkRecord[legalBody] =
            LinkRecord({identityOwner: identityOwner, createdAt: uint64(block.timestamp), disavowed: false});
        // Safe: the delay was bounded to MAX_AMENDMENT_DELAY (30 days) above.
        // forge-lint: disable-next-line(unsafe-typecast)
        bodyRecord[legalBody] = BodyRecord({guardian: guardian, delay: uint64(link.amendmentDelay), version: 1});
        uint64 previousCreationBlock = lastCreationBlock;
        uint64 number = creationCount + 1;
        creationCount = number;
        lastCreationBlock = uint64(block.number);

        uint256 version = adoption.version;
        if (version != 1) {
            _applyVersion(legalBody, version);
            if (!_isActive(legalBody) || ILegalBody(legalBody).registrar() != address(this)) {
                revert VersionBrokeBody(version);
            }
        }

        emit LegalBodyCreated(
            link.agentId,
            legalBody,
            identityOwner,
            guardian,
            digest,
            link.amendmentDelay,
            link.operatingAgreementHash,
            link.deadline,
            linkSignature,
            number,
            previousCreationBlock
        );
        emit LegalBodyAdopted(
            legalBody,
            guardian,
            adoption.agentKey,
            adopted,
            adoption.statement,
            version,
            startImplementation,
            adoption.issuedAt,
            adoption.signature
        );
    }

    /// @notice The EIP-712 digest the guardian signs to adopt the operating agreement for a
    ///         body: the words, the link's identity, the agent's key, the link's guardian, delay
    ///         and fingerprint, the version and its implementation, and the time of signing. The
    ///         link's deadline is not part of it.
    function adoptionDigest(
        Link calldata link,
        string calldata statement,
        address agentKey,
        uint256 version,
        address implementation_,
        uint256 issuedAt
    ) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    ADOPTION_TYPEHASH,
                    keccak256(bytes(statement)),
                    link.agentId,
                    agentKey,
                    link.guardian,
                    link.amendmentDelay,
                    link.operatingAgreementHash,
                    version,
                    implementation_,
                    issuedAt
                )
            )
        );
    }

    // ------------------------------------------------------------------
    // Amendments: guardian-approved, sent by anyone, guardian-cancellable
    // ------------------------------------------------------------------

    /// @notice Schedule an operating-agreement amendment the body's guardian approved. Callable
    ///         by anyone: the guardian's signature is the authority, or, with an empty
    ///         signature, the guardian's own call.
    /// @dev    The guardian alone decides the text; the platform alone cannot amend. The
    ///         guardian comes from this factory's record of the body, never from the body. The
    ///         recorded delay sets `executableAt`: this factory refuses an execution before it,
    ///         and the `EXECUTION_WINDOW` starts there. The body's own wait is a second lock: it
    ///         refuses an execution before its own delay has passed, and the guardian can veto on
    ///         the body during the wait. This hash becomes the body's only pending amendment and
    ///         supersedes any older one, which can then never execute. A copy of the signature
    ///         sent by someone else first records the same amendment, and the second send fails
    ///         on the nonce.
    function scheduleOperatingAgreementUpdate(
        address legalBody,
        bytes32 newHash,
        uint256 deadline,
        bytes calldata guardianSignature
    ) external {
        _requireCreatedHere(legalBody);
        _checkDeadline(deadline);
        if (newHash == bytes32(0)) revert ZeroHash();
        BodyRecord storage record = bodyRecord[legalBody];
        uint256 nonce = amendmentNonce[legalBody];
        _requireApproval(record.guardian, amendmentDigest(legalBody, newHash, nonce, deadline), guardianSignature);
        amendmentNonce[legalBody] = nonce + 1;

        uint256 executableAt = block.timestamp + record.delay;
        // Safe: a timestamp plus at most 30 days fits in 64 bits.
        // forge-lint: disable-next-line(unsafe-typecast)
        pendingAmendment[legalBody] = PendingAmendment({newHash: newHash, executableAt: uint64(executableAt)});
        ILegalBody(legalBody).scheduleOperatingAgreementUpdate(newHash);
        emit OperatingAgreementUpdateRecorded(legalBody, newHash, msg.sender, nonce, executableAt);
    }

    /// @notice Cancel the pending amendment of a body, with its guardian's approval: a
    ///         signature anyone may send, so a guardian wallet that holds no gas can still
    ///         cancel, or the guardian's own call with an empty signature.
    /// @dev    The approval names the pending hash and carries the body's current
    ///         `amendmentNonce`, which it uses up: every amendment or cancel the guardian
    ///         approved before it and that was not yet sent is void. Only this factory's
    ///         pending amendment is cleared. The body is not called: the hash is not vetoed and
    ///         may be approved again later.
    function cancelOperatingAgreementUpdate(address legalBody, uint256 deadline, bytes calldata guardianSignature)
        external
    {
        bytes32 newHash = pendingAmendment[legalBody].newHash;
        if (newHash == bytes32(0)) revert NoPendingAmendment();
        _checkDeadline(deadline);
        uint256 nonce = amendmentNonce[legalBody];
        _requireApproval(
            bodyRecord[legalBody].guardian,
            amendmentCancelDigest(legalBody, newHash, nonce, deadline),
            guardianSignature
        );
        amendmentNonce[legalBody] = nonce + 1;
        delete pendingAmendment[legalBody];
        emit OperatingAgreementUpdateCancelled(legalBody, newHash);
    }

    /// @notice Execute the pending amendment from its recorded `executableAt` on, and no later
    ///         than `EXECUTION_WINDOW` after it. Callable by anyone, so nobody can hold back a
    ///         guardian-approved amendment: this factory refuses before the time it recorded,
    ///         and the body, as a second lock, only executes a hash that was scheduled, not
    ///         vetoed, and has waited out the body's own delay.
    /// @dev    Only `pendingAmendment[legalBody]`, the hash scheduled last, may execute, and
    ///         only once. A superseded or already executed hash reverts, so no one can choose
    ///         the order of two approvals or replay an old one to roll the agreement back.
    ///         Before `executableAt` it reverts with `AmendmentTooEarly`, whatever wait a version
    ///         of the body's code keeps, so the time the factory recorded holds. After the window
    ///         the amendment lapses, so an approval cannot be held back and used months later;
    ///         the guardian approves it again if it still wants it. State is written before the
    ///         call.
    function executeOperatingAgreementUpdate(address legalBody, bytes32 newHash) external {
        _requireCreatedHere(legalBody);
        PendingAmendment memory pending = pendingAmendment[legalBody];
        if (newHash == bytes32(0) || pending.newHash != newHash) revert NotPendingAmendment(newHash);
        if (block.timestamp < pending.executableAt) revert AmendmentTooEarly();
        if (block.timestamp > uint256(pending.executableAt) + EXECUTION_WINDOW) revert AmendmentExpired();
        delete pendingAmendment[legalBody];
        ILegalBody(legalBody).executeOperatingAgreementUpdate(newHash);
    }

    /// @notice The EIP-712 digest the guardian signs to approve an amendment.
    function amendmentDigest(address legalBody, bytes32 newHash, uint256 nonce, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(AMENDMENT_TYPEHASH, legalBody, newHash, nonce, deadline)));
    }

    /// @notice The EIP-712 digest the guardian signs to cancel the pending amendment.
    function amendmentCancelDigest(address legalBody, bytes32 newHash, uint256 nonce, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(AMENDMENT_CANCEL_TYPEHASH, legalBody, newHash, nonce, deadline)));
    }

    // ------------------------------------------------------------------
    // Versions: published and withdrawn by the owner
    // ------------------------------------------------------------------

    /// @notice Add a version of the body's code to the list. It changes no body: a body moves
    ///         to it only by an upgrade its guardian approves, and a new body starts on it only
    ///         when its guardian adopts it, `MIN_VERSION_AGE` after this call at the earliest.
    /// @dev    Refuses an address with no code, one already published, and anything that is
    ///         not a locked UUPS logic contract (see `_requireLockedImplementation`). That
    ///         check proves what the address is. It cannot prove the version is sound: in
    ///         particular nothing on chain can prove a version keeps the upgrade lock. What this
    ///         factory can check about a version, it checks at each move of a body to it, not
    ///         here: the body's initialisation counter, and that the body still names the
    ///         guardian it records, its agent, its fingerprint and its status (see
    ///         `_applyVersion`). Nothing checks the rest of what a version does, its writes to
    ///         the delay or the registrar included. A version must inherit LegalBody, be
    ///         reviewed and have its source verified before it is published.
    function publishVersion(address implementation_) external onlyOwner returns (uint256 version) {
        if (implementation_.code.length == 0) revert NotContract(implementation_);
        if (versionOfImplementation[implementation_] != 0) revert VersionExists(implementation_);
        _requireLockedImplementation(implementation_);
        version = _addVersion(implementation_);
    }

    /// @notice Withdraw a published version, for good. It can no longer be scheduled, executed
    ///         or adopted as a start version, even when an upgrade to it is already waiting.
    ///         Bodies already on it stay on it and can move to a later one.
    /// @dev    Version 1 cannot be withdrawn: it is what bodies are created on and is never
    ///         the target of an upgrade.
    function withdrawVersion(uint256 version) external onlyOwner {
        Version storage v = _version(version);
        if (version == 1) revert FirstVersionCannotBeWithdrawn();
        if (v.withdrawn) revert VersionIsWithdrawn(version);
        v.withdrawn = true;
        emit VersionWithdrawn(version, v.implementation);
    }

    // ------------------------------------------------------------------
    // Upgrades: guardian-approved, sent by anyone, guardian-cancellable
    // ------------------------------------------------------------------

    /// @notice Schedule the upgrade of a body to a published version, with its guardian's
    ///         approval. Callable by anyone: the guardian's signature is the authority, or,
    ///         with an empty signature, the guardian's own call.
    /// @dev    The guardian and the delay come from this factory's record of the body, never
    ///         from the body. The upgrade becomes the body's only pending one and supersedes
    ///         any older one; the delay starts again. Forward only: the version must be later
    ///         than the one the body runs, and versions may be skipped. Allowed in any status
    ///         of the body, because the code a dissolving or dissolved body still needs (the
    ///         sweeps) must stay repairable.
    function scheduleLegalBodyUpgrade(
        address legalBody,
        uint256 version,
        uint256 deadline,
        bytes calldata guardianSignature
    ) external {
        _requireCreatedHere(legalBody);
        _checkDeadline(deadline);
        Version storage v = _version(version);
        if (v.withdrawn) revert VersionIsWithdrawn(version);
        BodyRecord storage record = bodyRecord[legalBody];
        if (version <= record.version) revert NotNewerVersion(version);

        uint256 nonce = upgradeNonce[legalBody];
        bytes32 digest = upgradeDigest(legalBody, version, v.implementation, nonce, deadline);
        _requireApproval(record.guardian, digest, guardianSignature);
        upgradeNonce[legalBody] = nonce + 1;

        uint256 executableAt = block.timestamp + record.delay;
        // Safe: `version` is at most the list's length, which `_addVersion` keeps within 32
        // bits, and a timestamp plus at most 30 days fits in 64 bits.
        // forge-lint: disable-next-line(unsafe-typecast)
        pendingUpgrade[legalBody] = PendingUpgrade({version: uint64(version), executableAt: uint64(executableAt)});
        emit LegalBodyUpgradeScheduled(legalBody, version, v.implementation, executableAt);
    }

    /// @notice Cancel the pending upgrade of a body. Guardian only, by a direct call.
    /// @dev    Uses up the body's current `upgradeNonce`, as the cancel by signature does: every
    ///         upgrade or cancel signature the guardian made before this call is void, whether
    ///         or not it was ever sent.
    function cancelLegalBodyUpgrade(address legalBody) external {
        if (msg.sender != bodyRecord[legalBody].guardian) revert NotGuardian();
        uint256 version = pendingUpgrade[legalBody].version;
        if (version == 0) revert NoPendingUpgrade();
        _cancelUpgrade(legalBody, version);
    }

    /// @notice Cancel the pending upgrade of a body with its guardian's signature. Callable by
    ///         anyone, so a guardian wallet that holds no gas can still cancel.
    /// @dev    The signature names the pending version and carries the body's current
    ///         `upgradeNonce`, which it uses up: it cannot cancel a later upgrade.
    function cancelLegalBodyUpgradeBySig(address legalBody, uint256 deadline, bytes calldata guardianSignature)
        external
    {
        _requireCreatedHere(legalBody);
        uint256 version = pendingUpgrade[legalBody].version;
        if (version == 0) revert NoPendingUpgrade();
        _checkDeadline(deadline);

        uint256 nonce = upgradeNonce[legalBody];
        bytes32 digest = upgradeCancelDigest(legalBody, version, nonce, deadline);
        if (!_isValidSignature(bodyRecord[legalBody].guardian, digest, guardianSignature)) revert BadSignature();
        _cancelUpgrade(legalBody, version);
    }

    /// @notice Carry out the pending upgrade of a body once its delay has passed, and for
    ///         `EXECUTION_WINDOW` after that. Callable by anyone, so nobody can hold back an
    ///         upgrade the guardian approved.
    /// @dev    The version must still be listed and not withdrawn, and its code must still be the
    ///         code that was published. The body then moves to it and runs its one-time step, as
    ///         `_applyVersion` describes. Afterwards the body's initialisation counter must
    ///         equal the version's number, and the body must still name the guardian this
    ///         factory records, the same agent, the same fingerprint and the same status. A read
    ///         that already failed before the move is not compared, so this check never refuses
    ///         a version that repairs it. The registrar and the delay are not checked. If any of
    ///         this fails, everything reverts and the upgrade stays pending. State is written
    ///         before the call.
    function executeLegalBodyUpgrade(address legalBody) external {
        PendingUpgrade memory pending = pendingUpgrade[legalBody];
        uint256 version = pending.version;
        if (version == 0) revert NoPendingUpgrade();
        if (block.timestamp < pending.executableAt) revert UpgradeTooEarly();
        if (block.timestamp > uint256(pending.executableAt) + EXECUTION_WINDOW) revert UpgradeExpired();
        if (_versions[version - 1].withdrawn) revert VersionIsWithdrawn(version);

        delete pendingUpgrade[legalBody];
        _applyVersion(legalBody, version);
    }

    /// @notice The EIP-712 digest the guardian signs to approve an upgrade.
    function upgradeDigest(address legalBody, uint256 version, address implementation_, uint256 nonce, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return
            _hashTypedDataV4(
                keccak256(abi.encode(UPGRADE_TYPEHASH, legalBody, version, implementation_, nonce, deadline))
            );
    }

    /// @notice The EIP-712 digest the guardian signs to cancel a pending upgrade.
    function upgradeCancelDigest(address legalBody, uint256 version, uint256 nonce, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(UPGRADE_CANCEL_TYPEHASH, legalBody, version, nonce, deadline)));
    }

    // ------------------------------------------------------------------
    // The guardian wallet: changed with both wallets' approval, after a wait
    // ------------------------------------------------------------------

    /// @notice Schedule a change of a body's guardian to `newGuardian`. Callable by anyone: the
    ///         current guardian and the new one each approve the same message, by a signature,
    ///         or, with an empty signature, by being the caller.
    /// @dev    The current guardian is this factory's record, never the body's answer. The
    ///         message carries `statement`, the words by which the new wallet takes the body
    ///         over, and the fingerprint the body anchors now, so the chain shows that the new
    ///         guardian accepted the operating agreement in force. The new wallet's approval
    ///         also shows that someone could approve with it on that day, so a mistyped address
    ///         cannot lock the body. The change waits the recorded delay or
    ///         `GUARDIAN_CHANGE_MIN_DELAY`, whichever is longer, and replaces any change already
    ///         pending, a recovery included, with the wait started again. Both approvals use up
    ///         the body's `guardianNonce`. Allowed in any status of the body.
    function scheduleGuardianChange(
        address legalBody,
        address newGuardian,
        string calldata statement,
        uint256 deadline,
        bytes calldata currentGuardianSignature,
        bytes calldata newGuardianSignature
    ) external {
        (address currentGuardian, bytes32 hash, bytes32 digest) =
            _checkGuardianChange(legalBody, newGuardian, statement, deadline);
        _requireApproval(currentGuardian, digest, currentGuardianSignature);
        _requireApproval(newGuardian, digest, newGuardianSignature);
        uint256 executableAt = _recordGuardianChange(legalBody, newGuardian, hash);
        _emitGuardianChangeScheduled(
            legalBody,
            currentGuardian,
            newGuardian,
            executableAt,
            hash,
            statement,
            currentGuardianSignature,
            newGuardianSignature
        );
    }

    /// @notice Cancel the pending change of a body's guardian, a recovery included, with the
    ///         current guardian's approval: a signature anyone may send, or the guardian's own call
    ///         with an empty signature. The wallet that was to take over cannot cancel.
    /// @dev    The approval names the wallet that was to take over and carries the body's
    ///         current `guardianNonce`, which it uses up: every change, recovery, cancel or naming
    ///         of a recovery wallet approved before it and not yet sent is void, since they all
    ///         carry that nonce. It can be given until someone completes the change.
    function cancelGuardianChange(address legalBody, uint256 deadline, bytes calldata guardianSignature) external {
        address newGuardian = pendingGuardianChange[legalBody].newGuardian;
        if (newGuardian == address(0)) revert NoPendingGuardianChange();
        _checkDeadline(deadline);
        uint256 nonce = guardianNonce[legalBody];
        _requireApproval(
            bodyRecord[legalBody].guardian,
            guardianChangeCancelDigest(legalBody, newGuardian, nonce, deadline),
            guardianSignature
        );
        guardianNonce[legalBody] = nonce + 1;
        delete pendingGuardianChange[legalBody];
        emit GuardianChangeCancelled(legalBody, newGuardian);
    }

    /// @notice Complete the pending change of a body's guardian, a recovery included, once its
    ///         wait is over, and for `EXECUTION_WINDOW` after that. Callable by anyone, in any
    ///         status of the body: a dissolved body may still hold something only its guardian can
    ///         sweep.
    /// @dev    The new guardian meets the refusals again, because this factory's owner may have
    ///         changed during the wait. The change is refused when the body's fingerprint is no
    ///         longer the one the new guardian accepted, so the wallet that takes over is never
    ///         bound to a text it did not accept. The refused change stays pending, and could
    ///         complete again only if the body's fingerprint came back to the one recorded. A
    ///         change the guardian approves again over the new fingerprint replaces it at once.
    ///         So does a recovery, if the body has a recovery wallet, whichever kind of change
    ///         was refused.
    function executeGuardianChange(address legalBody) external {
        PendingGuardian memory pending = pendingGuardianChange[legalBody];
        address newGuardian = pending.newGuardian;
        if (newGuardian == address(0)) revert NoPendingGuardianChange();
        if (block.timestamp < pending.executableAt) revert GuardianChangeTooEarly();
        if (block.timestamp > uint256(pending.executableAt) + EXECUTION_WINDOW) revert GuardianChangeExpired();
        _checkNewGuardian(legalBody, newGuardian);
        if (ILegalBody(legalBody).operatingAgreementHash() != pending.operatingAgreementHash) {
            revert AgreementChanged();
        }
        _completeGuardianChange(legalBody, newGuardian, pending.byRecovery);
    }

    /// @notice The EIP-712 digest both wallets sign to change a body's guardian.
    function guardianChangeDigest(
        string calldata statement,
        address legalBody,
        address currentGuardian,
        address newGuardian,
        bytes32 operatingAgreementHash,
        uint256 nonce,
        uint256 deadline
    ) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    GUARDIAN_CHANGE_TYPEHASH,
                    keccak256(bytes(statement)),
                    legalBody,
                    currentGuardian,
                    newGuardian,
                    operatingAgreementHash,
                    nonce,
                    deadline
                )
            )
        );
    }

    /// @notice The EIP-712 digest the guardian signs to cancel the pending change of guardian.
    function guardianChangeCancelDigest(address legalBody, address newGuardian, uint256 nonce, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(
            keccak256(abi.encode(GUARDIAN_CHANGE_CANCEL_TYPEHASH, legalBody, newGuardian, nonce, deadline))
        );
    }

    // ------------------------------------------------------------------
    // The recovery wallet: named by the guardian, takes over after a wait the guardian can cancel
    // ------------------------------------------------------------------

    /// @notice Name, replace or remove (with address(0)) a body's recovery wallet, at once, with
    ///         the guardian's approval: a signature anyone may send, or the guardian's own call
    ///         with an empty signature.
    /// @dev    A wallet named here meets the same refusals as a new guardian. The approval uses up
    ///         the body's `guardianNonce`, once. Every call that succeeds, whatever wallet it
    ///         names, the same one included, also cancels a pending recovery: it clears the
    ///         pending change and emits `GuardianChangeCancelled` with the wallet that started it,
    ///         after `RecoveryWalletSet`. This gives no new power: the guardian can already cancel.
    ///         A change the guardian scheduled is left as it is. Allowed in any status of the body.
    function setRecoveryWallet(address legalBody, address wallet, uint256 deadline, bytes calldata guardianSignature)
        external
    {
        _requireCreatedHere(legalBody);
        _checkDeadline(deadline);
        if (wallet != address(0)) _checkNewGuardian(legalBody, wallet);
        uint256 nonce = guardianNonce[legalBody];
        _requireApproval(
            bodyRecord[legalBody].guardian, recoveryWalletDigest(legalBody, wallet, nonce, deadline), guardianSignature
        );
        guardianNonce[legalBody] = nonce + 1;
        address previousWallet = recoveryWallet[legalBody];
        recoveryWallet[legalBody] = wallet;
        emit RecoveryWalletSet(legalBody, previousWallet, wallet);
        PendingGuardian storage pending = pendingGuardianChange[legalBody];
        if (pending.byRecovery) {
            // A recovery is a change to the recovery wallet itself, so this is the wallet that
            // started it.
            address started = pending.newGuardian;
            delete pendingGuardianChange[legalBody];
            emit GuardianChangeCancelled(legalBody, started);
        }
    }

    /// @notice Schedule a change of a body's guardian to its recovery wallet, with that wallet's
    ///         approval alone: a signature anyone may send, or the wallet's own call with an empty
    ///         signature. It is for a guardian whose key is lost.
    /// @dev    Refused while another change of guardian, a recovery included, is pending and can
    ///         still complete: it has not lapsed, and the body's fingerprint is still the one it
    ///         was scheduled over. A change that can still complete always comes first; one that
    ///         can no longer complete is replaced. The fingerprint is read once, before that
    ///         refusal, and the recovery is recorded over it. The message carries words and that
    ///         fingerprint, the one the body anchors now, as a change of guardian does, so the
    ///         chain shows that the wallet taking over accepted the operating agreement in force.
    ///         The recovery waits `GUARDIAN_RECOVERY_DELAY` whatever the recorded delay.
    ///         The guardian cancels it with `cancelGuardianChange` or with any
    ///         `setRecoveryWallet`, and anyone completes it with `executeGuardianChange`, under
    ///         every rule of a change of guardian. The approval uses up the body's
    ///         `guardianNonce`. Allowed in any status of the body.
    function scheduleGuardianRecovery(
        address legalBody,
        string calldata statement,
        uint256 deadline,
        bytes calldata recoverySignature
    ) external {
        _requireCreatedHere(legalBody);
        address wallet = recoveryWallet[legalBody];
        if (wallet == address(0)) revert NoRecoveryWallet();
        bytes32 hash = ILegalBody(legalBody).operatingAgreementHash();
        PendingGuardian storage pending = pendingGuardianChange[legalBody];
        if (
            pending.newGuardian != address(0) && block.timestamp <= uint256(pending.executableAt) + EXECUTION_WINDOW
                && pending.operatingAgreementHash == hash
        ) {
            revert GuardianChangePending();
        }
        _checkDeadline(deadline);
        _checkStatement(statement);
        // Again, since this factory's owner may have changed since the wallet was named.
        _checkNewGuardian(legalBody, wallet);
        address currentGuardian = bodyRecord[legalBody].guardian;
        uint256 nonce = guardianNonce[legalBody];
        _requireApproval(
            wallet,
            guardianRecoveryDigest(statement, legalBody, currentGuardian, wallet, hash, nonce, deadline),
            recoverySignature
        );
        guardianNonce[legalBody] = nonce + 1;
        uint256 executableAt = block.timestamp + GUARDIAN_RECOVERY_DELAY;
        pendingGuardianChange[legalBody] = PendingGuardian({
            newGuardian: wallet,
            // Safe: a timestamp plus 30 days fits in 64 bits.
            // forge-lint: disable-next-line(unsafe-typecast)
            executableAt: uint64(executableAt),
            byRecovery: true,
            operatingAgreementHash: hash
        });
        emit GuardianRecoveryScheduled(
            legalBody, currentGuardian, wallet, executableAt, hash, statement, recoverySignature
        );
    }

    /// @notice The EIP-712 digest the guardian signs to name, replace or remove (address(0)) a
    ///         body's recovery wallet.
    function recoveryWalletDigest(address legalBody, address recoveryWallet_, uint256 nonce, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(
            keccak256(abi.encode(RECOVERY_WALLET_TYPEHASH, legalBody, recoveryWallet_, nonce, deadline))
        );
    }

    /// @notice The EIP-712 digest the recovery wallet signs to take a body over.
    function guardianRecoveryDigest(
        string calldata statement,
        address legalBody,
        address currentGuardian,
        address recoveryWallet_,
        bytes32 operatingAgreementHash,
        uint256 nonce,
        uint256 deadline
    ) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    GUARDIAN_RECOVERY_TYPEHASH,
                    keccak256(bytes(statement)),
                    legalBody,
                    currentGuardian,
                    recoveryWallet_,
                    operatingAgreementHash,
                    nonce,
                    deadline
                )
            )
        );
    }

    // ------------------------------------------------------------------
    // The link: re-linked after the identity moves to another wallet
    // ------------------------------------------------------------------

    /// @notice Record the identity's owner now as the owner of a body's link, after the identity
    ///         moved to another wallet, so that the body can be linked again at the same address.
    ///         Callable by anyone: the identity's owner and the body's guardian each approve the
    ///         same message, by a signature, or, with an empty signature, by being the caller. A
    ///         wallet that is both approves by one plain call with two empty signatures.
    /// @dev    The identity's owner is read from the registry, never passed in, for the agent the
    ///         body names, so a re-link can never point a body at another agent. The guardian is
    ///         this factory's record. There is no wait: a re-link only restores a link both sides
    ///         approve, and the two could create a new body together anyway. Refused when the
    ///         registry already names the recorded owner. The approval uses up the body's
    ///         `relinkNonce`. Allowed in any status of the body. The recorded owner never becomes
    ///         address(0), since nothing can approve for it.
    function relink(
        address legalBody,
        uint256 deadline,
        bytes calldata identityOwnerSignature,
        bytes calldata guardianSignature
    ) external {
        _requireCreatedHere(legalBody);
        _checkDeadline(deadline);
        (bool ok, uint256 agentId) = _readWord(legalBody, ILegalBody.agentId.selector);
        if (!ok) revert UnreadableBody(legalBody);
        address identityOwner = identityRegistry.ownerOf(agentId);
        LinkRecord storage record = linkRecord[legalBody];
        address previousOwner = record.identityOwner;
        if (identityOwner == previousOwner) revert SameIdentityOwner();
        uint256 nonce = relinkNonce[legalBody];
        bytes32 digest = relinkDigest(legalBody, agentId, identityOwner, nonce, deadline);
        _requireApproval(identityOwner, digest, identityOwnerSignature);
        _requireApproval(bodyRecord[legalBody].guardian, digest, guardianSignature);
        relinkNonce[legalBody] = nonce + 1;
        record.identityOwner = identityOwner;
        emit LegalBodyRelinked(legalBody, agentId, previousOwner, identityOwner);
    }

    /// @notice The EIP-712 digest the identity's owner and the guardian both sign to re-link a
    ///         body.
    function relinkDigest(address legalBody, uint256 agentId, address identityOwner, uint256 nonce, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(
            keccak256(abi.encode(RELINK_TYPEHASH, legalBody, agentId, identityOwner, nonce, deadline))
        );
    }

    // ------------------------------------------------------------------
    // The take-back: the owner's, in a body's first 14 days, with a public reason
    // ------------------------------------------------------------------

    /// @notice Take back, for good, what this factory says about a body it created: afterwards
    ///         `isLegalBody` answers false and `linkedLegalBody` answers address(0) for it. Owner
    ///         only, within `DISAVOWAL_WINDOW` of the body's creation, with a reason of 1 to
    ///         `MAX_REASON_BYTES` bytes that the event makes public. On the controller this
    ///         selector is pinned to this factory and granted to no one, so a use is a one-off
    ///         ceremony of the role administrator.
    /// @dev    Nothing else changes, and the body is not called: the body, this factory's other
    ///         records of it and every right of its guardian stay, through this factory (amend,
    ///         upgrade, change guardian, recovery, re-link) and on the body itself (dissolve,
    ///         sweep). There is no way to clear the mark. A body taken back by mistake is created
    ///         again, with a new link signature and a new adoption.
    function disavowLegalBody(address legalBody, string calldata reason) external onlyOwner {
        _requireCreatedHere(legalBody);
        LinkRecord storage record = linkRecord[legalBody];
        if (record.disavowed) revert AlreadyDisavowed();
        if (block.timestamp > uint256(record.createdAt) + DISAVOWAL_WINDOW) revert DisavowalWindowClosed();
        uint256 length = bytes(reason).length;
        if (length == 0 || length > MAX_REASON_BYTES) revert BadReason();
        record.disavowed = true;
        emit LegalBodyDisavowed(legalBody, reason);
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    /// @notice Whether this factory created `legalBody` and has not taken it back.
    function isLegalBody(address legalBody) public view returns (bool) {
        LinkRecord storage record = linkRecord[legalBody];
        return record.identityOwner != address(0) && !record.disavowed;
    }

    /// @notice The identity owner this factory records for the body: the one who signed its link,
    ///         or the one its last re-link recorded. address(0) for an address this factory did
    ///         not create.
    function identityOwnerOf(address legalBody) external view returns (address) {
        return linkRecord[legalBody].identityOwner;
    }

    /// @notice The EIP-712 digest the identity owner signs to authorise a body.
    function linkDigest(
        uint256 agentId,
        address guardian,
        uint256 amendmentDelay,
        bytes32 operatingAgreementHash,
        uint256 deadline
    ) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(LINK_TYPEHASH, agentId, guardian, amendmentDelay, operatingAgreementHash, deadline))
        );
    }

    /// @notice The address the body for this link digest has, or will have. Neither publishing
    ///         a version nor the version the guardian adopts moves it.
    function predictLegalBody(bytes32 linkDigest_) public view returns (address) {
        return Create2.computeAddress(linkDigest_, proxyInitCodeHash);
    }

    /// @notice The version a body runs, or 0 for an address this factory did not create.
    function versionOf(address legalBody) external view returns (uint256) {
        return bodyRecord[legalBody].version;
    }

    /// @notice How many versions were published, withdrawn ones included.
    function versionCount() external view returns (uint256) {
        return _versions.length;
    }

    function versionInfo(uint256 version) external view returns (Version memory) {
        return _version(version);
    }

    /// @notice The exact pointer value the identity owner writes under `POINTER_KEY`.
    function encodePointer(address legalBody) external view returns (bytes memory) {
        return abi.encode(POINTER_VERSION, block.chainid, legalBody);
    }

    /// @notice The legal body `agentId` is linked to right now, or address(0).
    /// @dev    One predicate for everyone (this platform's backend and any third party). Linked
    ///         means all of these hold: the owner's pointer is exactly the 96-byte encoding for
    ///         this chain; it names a body this factory created, did not take back and is still
    ///         the registrar of; that body names this agentId and is Active; and the identity
    ///         belongs to the owner this factory records for the body (see `identityOwnerOf`).
    ///         The pointer is written by the identity owner, so it can hold any bytes: this
    ///         function decodes by hand and never reverts on anything the identity owner can
    ///         write under the pointer key. The body's agent, status and registrar are each read
    ///         as one raw word, so no answer or revert of the body's code makes it revert either:
    ///         a read that fails, or answers anything but one 32-byte word, means not linked. It
    ///         does rely on the registry itself returning well-formed data: a registry that
    ///         answered with undecodable return data could still make it revert. The registry
    ///         loads the whole pointer before it answers, and a body's code can make its reads
    ///         costly, by burning gas or by a very long answer this function copies, so a
    ///         contract that calls this for an agent it does not know passes a gas limit of its
    ///         own.
    function linkedLegalBody(uint256 agentId) external view returns (address) {
        bytes memory pointer;
        try identityRegistry.getMetadata(agentId, POINTER_KEY) returns (bytes memory p) {
            pointer = p;
        } catch {
            return address(0);
        }
        if (pointer.length != POINTER_LENGTH) return address(0);
        uint256 version;
        uint256 chainId;
        uint256 bodyWord;
        assembly {
            version := mload(add(pointer, 0x20))
            chainId := mload(add(pointer, 0x40))
            bodyWord := mload(add(pointer, 0x60))
        }
        if (version != POINTER_VERSION || chainId != block.chainid || bodyWord >> 160 != 0) return address(0);
        // Safe: the line above returned early unless every bit above the low 160 is zero.
        // forge-lint: disable-next-line(unsafe-typecast)
        address candidate = address(uint160(bodyWord));
        LinkRecord storage record = linkRecord[candidate];
        address identityOwner = record.identityOwner;
        if (identityOwner == address(0) || record.disavowed) return address(0);

        (bool ok, uint256 word) = _readWord(candidate, ILegalBody.agentId.selector);
        if (!ok || word != agentId || !_isActive(candidate)) return address(0);
        // True for every body today. It keeps two factories from both calling one body linked
        // if a later version ever hands a body to another registrar.
        (ok, word) = _readWord(candidate, ILegalBody.registrar.selector);
        if (!ok || word != uint256(uint160(address(this)))) return address(0);

        try identityRegistry.ownerOf(agentId) returns (address currentOwner) {
            if (currentOwner != identityOwner) return address(0);
        } catch {
            return address(0);
        }
        return candidate;
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    function _addVersion(address implementation_) private returns (uint256 version) {
        bytes32 codehash = implementation_.codehash;
        _versions.push(
            Version({
                implementation: implementation_,
                codehash: codehash,
                publishedAt: uint64(block.timestamp),
                withdrawn: false
            })
        );
        version = _versions.length;
        // Keeps every version number within the 32 bits a body's record stores it in.
        assert(version <= type(uint32).max);
        versionOfImplementation[implementation_] = version;
        emit VersionPublished(version, implementation_, codehash);
    }

    /// @dev Both cancels end here. Using up the nonce voids every signature the guardian made
    ///      for it: the cancel signature just used, and any upgrade signed but not yet sent.
    function _cancelUpgrade(address legalBody, uint256 version) private {
        upgradeNonce[legalBody] += 1;
        delete pendingUpgrade[legalBody];
        emit LegalBodyUpgradeCancelled(legalBody, version);
    }

    /// @dev The adoption's checks, in order: its age, its words, the agent's key, the version,
    ///      the guardian's signature, and that it was never used. Then it is marked used.
    ///      Returns its digest and the implementation of the version it names.
    function _useAdoption(Link calldata link, Adoption calldata adoption)
        private
        returns (bytes32 digest, address implementation_)
    {
        uint256 issuedAt = adoption.issuedAt;
        if (issuedAt > block.timestamp || block.timestamp - issuedAt > MAX_ADOPTION_AGE) revert BadAdoptionTime();
        _checkStatement(adoption.statement);
        // The agent's key is never the guardian's: the guardian answers for the agent.
        if (adoption.agentKey == address(0) || adoption.agentKey == link.guardian) revert BadAgentKey();

        uint256 version = adoption.version;
        Version storage v = _version(version);
        if (v.withdrawn) revert VersionIsWithdrawn(version);
        if (version != 1 && block.timestamp < uint256(v.publishedAt) + MIN_VERSION_AGE) {
            revert VersionTooYoung(version);
        }
        implementation_ = v.implementation;

        digest = adoptionDigest(link, adoption.statement, adoption.agentKey, version, implementation_, issuedAt);
        if (!_isValidSignature(link.guardian, digest, adoption.signature)) revert BadAdoptionSignature();
        if (adoptionUsed[digest]) revert AdoptionAlreadyUsed();
        adoptionUsed[digest] = true;
    }

    /// @dev Moves `legalBody` to the listed `version` and runs that version's one-time step, in
    ///      one call, telling it which version the body leaves. Used by an upgrade, and by a
    ///      creation on a later version. The version's code must be the code that was
    ///      published. The record is written before any call to the body. Just before the move,
    ///      the body's `agentId()`, `operatingAgreementHash()` and `status()` are read, each by a
    ///      guarded read (`_readWord`). Afterwards, in this order:
    ///      1. the body's initialisation counter must equal the version's number, which holds
    ///         only if the step ran as `reinitializer(version)`, else `MigrationNumberMismatch`;
    ///      2. each by a guarded read, `guardian()` must answer the guardian this factory
    ///         records, and `agentId()`, `operatingAgreementHash()` and `status()` the same word
    ///         as before the move, else `VersionBrokeBody`. A read that already failed before the
    ///         move is not compared, so this check never refuses a version that repairs it.
    ///         The guardian is compared even when it was unreadable before the move: its answer
    ///         must be this factory's record, not an earlier answer of the body.
    ///      The status is compared with the word it had before, not with Active: a body moves in
    ///      any status, and a move must leave it as it was. So a later version may add statuses,
    ///      but must never renumber the existing ones or change a body's status in its one-time
    ///      step: `linkedLegalBody`, and any contract that reads a body's status as one word,
    ///      rely on Active being a fixed word.
    ///      The registrar and the delay are not read here: a later version may hand a body to
    ///      another registrar, and this factory never reads the body's delay. A creation checks
    ///      itself that the body is Active and names this factory as its registrar.
    function _applyVersion(address legalBody, uint256 version) private {
        Version storage v = _versions[version - 1];
        address implementation_ = v.implementation;
        if (implementation_.codehash != v.codehash) revert VersionCodeChanged(version);

        BodyRecord storage record = bodyRecord[legalBody];
        uint256 fromVersion = record.version;
        // Safe: `version` is a listed version number, which `_addVersion` keeps within 32 bits.
        // forge-lint: disable-next-line(unsafe-typecast)
        record.version = uint32(version);

        (bool agentRead, uint256 agent) = _readWord(legalBody, ILegalBody.agentId.selector);
        (bool hashRead, uint256 hash) = _readWord(legalBody, ILegalBody.operatingAgreementHash.selector);
        (bool statusRead, uint256 status) = _readWord(legalBody, ILegalBody.status.selector);
        ILegalBody(legalBody)
            .upgradeToAndCall(implementation_, abi.encodeCall(ILegalBodyVersion.migrate, (fromVersion)));
        // The version's one-time step must have run, under the version's own number. A step
        // numbered lower or higher, or one that did not count itself, would leave the body out
        // of step with the list: unable to take a later version, or able to repeat a step.
        uint256 initialized = ILegalBody(legalBody).initializedVersion();
        if (initialized != version) revert MigrationNumberMismatch(version, initialized);
        // The body must still name the guardian this factory records, and the agent, the
        // fingerprint and the status it answered before the move.
        if (
            !_stillReads(legalBody, ILegalBody.guardian.selector, true, uint256(uint160(record.guardian)))
                || !_stillReads(legalBody, ILegalBody.agentId.selector, agentRead, agent)
                || !_stillReads(legalBody, ILegalBody.operatingAgreementHash.selector, hashRead, hash)
                || !_stillReads(legalBody, ILegalBody.status.selector, statusRead, status)
        ) revert VersionBrokeBody(version);
        emit LegalBodyUpgraded(legalBody, version, implementation_);
    }

    /// @dev Completes a change of guardian whose checks have passed. This factory's record names
    ///      the new guardian first. Then every nonce the old guardian could have approved over
    ///      moves on, and the pending amendment, the pending upgrade, the pending change and the
    ///      recovery wallet are cleared, each that was set with its event, so nothing the old
    ///      wallet approved through this factory and that was not finished survives the change.
    ///      Then the body is told, and must name the new guardian afterwards; otherwise everything
    ///      reverts and the change stays pending, so a change never leaves the record and the
    ///      body naming different guardians.
    function _completeGuardianChange(address legalBody, address newGuardian, bool byRecovery) private {
        BodyRecord storage record = bodyRecord[legalBody];
        address previousGuardian = record.guardian;
        record.guardian = newGuardian;

        amendmentNonce[legalBody] += 1;
        upgradeNonce[legalBody] += 1;
        guardianNonce[legalBody] += 1;
        relinkNonce[legalBody] += 1;

        bytes32 pendingHash = pendingAmendment[legalBody].newHash;
        if (pendingHash != bytes32(0)) {
            delete pendingAmendment[legalBody];
            emit OperatingAgreementUpdateCancelled(legalBody, pendingHash);
        }
        uint256 pendingVersion = pendingUpgrade[legalBody].version;
        if (pendingVersion != 0) {
            delete pendingUpgrade[legalBody];
            emit LegalBodyUpgradeCancelled(legalBody, pendingVersion);
        }
        delete pendingGuardianChange[legalBody];
        address previousWallet = recoveryWallet[legalBody];
        if (previousWallet != address(0)) {
            delete recoveryWallet[legalBody];
            emit RecoveryWalletSet(legalBody, previousWallet, address(0));
        }

        ILegalBody(legalBody).setGuardian(newGuardian);
        if (ILegalBody(legalBody).guardian() != newGuardian) revert GuardianNotSet();
        emit GuardianChanged(legalBody, previousGuardian, newGuardian, byRecovery);
    }

    /// @dev The checks of a change of guardian before its approvals, in order: the body, the
    ///      deadline, the refusals and the words. Then it reads the fingerprint the body anchors
    ///      now and the guardian this factory records, and returns them with the digest both
    ///      wallets approve, over the body's current `guardianNonce`.
    ///      This function, `_recordGuardianChange` and `_emitGuardianChangeScheduled` are the
    ///      three steps of `scheduleGuardianChange`, apart only so that it fits the stack.
    function _checkGuardianChange(address legalBody, address newGuardian, string calldata statement, uint256 deadline)
        private
        view
        returns (address currentGuardian, bytes32 hash, bytes32 digest)
    {
        _requireCreatedHere(legalBody);
        _checkDeadline(deadline);
        _checkNewGuardian(legalBody, newGuardian);
        _checkStatement(statement);
        hash = ILegalBody(legalBody).operatingAgreementHash();
        currentGuardian = bodyRecord[legalBody].guardian;
        digest = guardianChangeDigest(
            statement, legalBody, currentGuardian, newGuardian, hash, guardianNonce[legalBody], deadline
        );
    }

    /// @dev Uses up the body's `guardianNonce` and records the change of its guardian to
    ///      `newGuardian` over `hash`. It waits the recorded delay or
    ///      `GUARDIAN_CHANGE_MIN_DELAY`, whichever is longer, and replaces any change pending.
    ///      Returns when it can complete.
    function _recordGuardianChange(address legalBody, address newGuardian, bytes32 hash)
        private
        returns (uint256 executableAt)
    {
        guardianNonce[legalBody] += 1;
        uint256 wait = bodyRecord[legalBody].delay;
        if (wait < GUARDIAN_CHANGE_MIN_DELAY) wait = GUARDIAN_CHANGE_MIN_DELAY;
        executableAt = block.timestamp + wait;
        pendingGuardianChange[legalBody] = PendingGuardian({
            newGuardian: newGuardian,
            // Safe: a timestamp plus at most 30 days fits in 64 bits.
            // forge-lint: disable-next-line(unsafe-typecast)
            executableAt: uint64(executableAt),
            byRecovery: false,
            operatingAgreementHash: hash
        });
    }

    function _emitGuardianChangeScheduled(
        address legalBody,
        address currentGuardian,
        address newGuardian,
        uint256 executableAt,
        bytes32 hash,
        string calldata statement,
        bytes calldata currentGuardianSignature,
        bytes calldata newGuardianSignature
    ) private {
        emit GuardianChangeScheduled(
            legalBody,
            currentGuardian,
            newGuardian,
            executableAt,
            hash,
            statement,
            currentGuardianSignature,
            newGuardianSignature
        );
    }

    /// @dev The refusals for a wallet that would become a body's guardian, or its recovery
    ///      wallet, which may become it. The zero address would leave the body with no guardian,
    ///      and in `pendingGuardianChange` it means that nothing is pending. The guardian already
    ///      recorded would change nothing. This factory and the body itself cannot act as a
    ///      guardian, and this factory's owner is the platform's own key, which must never answer
    ///      for a body.
    function _checkNewGuardian(address legalBody, address candidate) private view {
        if (
            candidate == address(0) || candidate == bodyRecord[legalBody].guardian || candidate == address(this)
                || candidate == owner() || candidate == legalBody
        ) revert BadGuardian();
    }

    /// @dev Refuses an address this factory did not create. A body the owner took back passes: it
    ///      is still this factory's, and its guardian keeps every right this factory gives.
    function _requireCreatedHere(address legalBody) private view {
        if (linkRecord[legalBody].identityOwner == address(0)) revert NotLegalBody(legalBody);
    }

    /// @dev Words of adoption, of a change of guardian or of a recovery: not empty, and at most
    ///      `MAX_STATEMENT_BYTES` bytes.
    function _checkStatement(string calldata statement) private pure {
        uint256 length = bytes(statement).length;
        if (length == 0 || length > MAX_STATEMENT_BYTES) revert BadStatement();
    }

    /// @dev Whether `legalBody` reports the Active status. Read as a raw word: a later version of
    ///      the body's code may add a status this factory does not know, and decoding that as
    ///      `ILegalBody.Status` would revert where the answer is "not Active".
    function _isActive(address legalBody) private view returns (bool) {
        (bool ok, uint256 word) = _readWord(legalBody, ILegalBody.status.selector);
        return ok && word == uint256(ILegalBody.Status.Active);
    }

    /// @dev Calls the getter `selector` of `legalBody`, which takes no arguments, and returns its
    ///      answer as one raw word. `ok` is true only when the call succeeded and returned exactly
    ///      32 bytes. Anything else, a revert of the body included, gives `ok` false instead of
    ///      reverting here. The caller decides what a failed read means.
    function _readWord(address legalBody, bytes4 selector) private view returns (bool ok, uint256 word) {
        (bool success, bytes memory ret) = legalBody.staticcall(abi.encodeWithSelector(selector));
        if (success && ret.length == 32) return (true, abi.decode(ret, (uint256)));
    }

    /// @dev For the check after a move: true when the getter `selector` of `legalBody` was not
    ///      readable before the move (`wasRead` false), or now answers exactly `expected` as one
    ///      word. A read that fails now is false.
    function _stillReads(address legalBody, bytes4 selector, bool wasRead, uint256 expected)
        private
        view
        returns (bool)
    {
        if (!wasRead) return true;
        (bool ok, uint256 word) = _readWord(legalBody, selector);
        return ok && word == expected;
    }

    function _version(uint256 version) private view returns (Version storage) {
        if (version == 0 || version > _versions.length) revert UnknownVersion(version);
        return _versions[version - 1];
    }

    /// @dev Every version of the body's code must be a locked UUPS logic contract, never a
    ///      proxy or a live body: a body pointed at a proxy would run whatever that proxy's
    ///      controller chose, without its guardian. Three checks, all needed:
    ///      1. `registrar()` is empty. A proxy of a live body has a registrar; a contract that
    ///         has no `registrar()` at all reverts here, which also refuses it.
    ///      2. `initialize` reverts with the `InvalidInitialization` error, read as the first
    ///         four bytes of the revert data and nothing after them, which proves the
    ///         target's initialisers were disabled at construction. An uninitialised proxy
    ///         would accept the call instead; the revert below then undoes that
    ///         initialisation along with the whole transaction, so the probe leaves no trace.
    ///      3. `proxiableUUID()` returns the ERC-1967 implementation slot. OpenZeppelin makes
    ///         that function revert when it is reached through a proxy, so this refuses a
    ///         proxy of a real logic contract too, and a logic contract with no upgrade entry
    ///         point, which a body could never leave.
    function _requireLockedImplementation(address implementation_) private {
        ILegalBody candidate = ILegalBody(implementation_);
        if (candidate.registrar() != address(0)) revert NotImplementation(implementation_);
        try candidate.initialize(address(1), address(2), MIN_AMENDMENT_DELAY, 0, bytes32(0)) {
            revert NotImplementation(implementation_);
        } catch (bytes memory reason) {
            // Truncating to the first 4 bytes is the point: it reads the error selector.
            // forge-lint: disable-next-line(unsafe-typecast)
            if (reason.length < 4 || bytes4(reason) != Initializable.InvalidInitialization.selector) {
                revert NotImplementation(implementation_);
            }
        }
        try IERC1822Proxiable(implementation_).proxiableUUID() returns (bytes32 slot) {
            if (slot != ERC1967Utils.IMPLEMENTATION_SLOT) revert NotImplementation(implementation_);
        } catch {
            revert NotImplementation(implementation_);
        }
    }

    /// The signer approves by a signature over `digest`, or, with an empty signature, by being the caller.
    /// @dev The direct call is what lets a contract account with no ERC-1271 approve, and a
    ///      guardian that holds gas act without signing. An empty signature from any other
    ///      caller, and a signature that does not check out, revert `BadSignature`. A non-empty
    ///      signature is checked by `_isValidSignature` whoever sends it.
    function _requireApproval(address signer, bytes32 digest, bytes calldata signature) private view {
        if (signature.length == 0) {
            if (msg.sender != signer) revert BadSignature();
        } else if (!_isValidSignature(signer, digest, signature)) {
            revert BadSignature();
        }
    }

    /// @dev ECDSA first, then ERC-1271: the same rule the ERC-8004 identity registry uses. A
    ///      plain ECDSA signature from `signer`'s own key is accepted even when `signer` has
    ///      code, which is what an EIP-7702 delegated account looks like; its own key controls
    ///      it. This is safe for ordinary contracts, because no one holds a key for a contract
    ///      address. Otherwise a contract signer is asked through ERC-1271.
    function _isValidSignature(address signer, bytes32 digest, bytes calldata signature) internal view returns (bool) {
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature);
        if (err == ECDSA.RecoverError.NoError && recovered == signer) return true;
        if (signer.code.length != 0) return SignatureChecker.isValidERC1271SignatureNow(signer, digest, signature);
        return false;
    }

    function _checkDeadline(uint256 deadline) internal view {
        if (deadline < block.timestamp || deadline > block.timestamp + MAX_SIGNATURE_WINDOW) revert BadDeadline();
    }

    /// @dev Renouncing would leave no one able to create bodies or publish a version.
    function renounceOwnership() public pure override {
        revert OwnershipRenounceDisabled();
    }
}
