// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ILegalBody} from "./interfaces/ILegalBody.sol";
import {ILegalBodyFactoryReads} from "./interfaces/ILegalBodyFactoryReads.sol";
import {ITreasuryRecord} from "./interfaces/ITreasuryRecord.sol";
import {SignatureRule} from "./libraries/SignatureRule.sol";
import {TextStore} from "./TextStore.sol";

/// @title TreasuryRecord
/// @notice The public record a company's Safe consults before each payment its agent makes. For
///         each legal body it holds the treasury both sides agree on, named by the guardian and
///         accepted by the treasury itself, the key its agent signs with, and its grants: the
///         guardian's written permissions for its agent, each with every text that ever started
///         and the one waiting to start, if any. It is the public place where a grant is in
///         force, and anyone can ask it whether an agent signed an act under a grant in force
///         (`checkAct`). It has no owner, no admin, no setting and no upgrade.
/// @dev    The guardian of a legal body is the one the legal body factory records for it at the
///         moment of each write, `factory.bodyRecord(legalBody).guardian`. It is never stored
///         here, never read from the body and never cached, so a change of guardian completed in
///         the factory holds here at once. An address the factory did not create has no
///         guardian, so no write on it can pass. No write asks the factory whether it created the
///         body or took it back: a body the factory's owner took back keeps every write here.
///         The guardian approves each write by an EIP-712 signature anyone may send, or by its
///         own call with an empty signature, under the factory's own rule (`SignatureRule`).
///         Every approval uses up the legal body's one `recordNonce`, and every guardian write
///         adds one to the legal body's `thread`, through which anyone walks its history here
///         backwards, one exact block at a time.
///         This contract never calls the store it inherits on itself (see `TextStore`): it has no
///         generic call, no multicall and no delegatecall.
contract TreasuryRecord is ITreasuryRecord, TextStore, EIP712 {
    /// One text of a grant: its first second, the last second it was signed for, and the
    /// guardian that approved it. It applies from `from` until `until`, or until the next text
    /// of the grant starts, whichever comes first. A pause is a text whose `until` is one second
    /// before its `from`. Two storage slots.
    struct Version {
        bytes32 text;
        uint48 from;
        uint48 until;
        address approvedBy;
    }

    /// A grant of a legal body: the legal body, its number among the body's grants, when it was
    /// removed (zero while it is not), and its texts, in order: every one that ever started, and
    /// the one still waiting, if any. A text replaced while it waited is not kept (see
    /// `setGrant`).
    struct Grant {
        address legalBody;
        uint32 number;
        uint48 removedAt;
        Version[] versions;
    }

    /// A legal body's thread: how many guardian writes it has had here, and the block of the last.
    struct Thread {
        uint64 count;
        uint64 lastBlock;
    }

    /// The furthest ahead a guardian's approval may be dated: its deadline is at most this long
    /// after the block that carries it.
    uint256 public constant MAX_SIGNATURE_WINDOW = 24 hours;
    /// The most bytes a grant's statement holds: the words the guardian's wallet shows when it
    /// approves the grant. Counted in bytes, as the factory counts its own statements, not in
    /// characters.
    uint256 public constant MAX_STATEMENT_BYTES = 2048;

    // Why a grant is not in force, as `grantInForce` answers, in the order the reasons are
    // checked.

    /// No legal body is under the grant's id.
    bytes32 public constant NO_GRANT = "no grant";
    /// The guardian removed the grant.
    bytes32 public constant REMOVED = "removed";
    /// No text of the grant has started yet.
    bytes32 public constant NOT_STARTED = "not started";
    /// The grant's text that has started is past its last second.
    bytes32 public constant ENDED = "ended";

    // Why `check` refuses a payment once the grant is in force, in the order the reasons are
    // checked.

    /// The legal body's own `status()` is not Active, or does not read as one word.
    bytes32 public constant BODY_NOT_ACTIVE = "body not active";
    /// The Safe the caller pays from is not the legal body's treasury, or the caller names no Safe.
    bytes32 public constant TREASURY_NOT_NAMED = "treasury not named";
    /// The guardian the factory records for the legal body is its treasury.
    bytes32 public constant GUARDIAN_IS_TREASURY = "guardian is treasury";
    /// The legal body's agent key is the guardian the factory records for it.
    bytes32 public constant AGENT_IS_GUARDIAN = "agent is guardian";

    // Why `checkAct` refuses an act once the grant is in force, in the order the reasons are
    // checked: `NOT_LINKED`, `NO_AGENT_KEY`, `AGENT_IS_GUARDIAN` (above), `BAD_SIGNATURE`.

    /// The legal body's `agentId()` read failed, or the factory's `linkedLegalBody` for that agent
    /// failed or does not answer this legal body.
    bytes32 public constant NOT_LINKED = "not linked";
    /// The legal body has no agent key in this record.
    bytes32 public constant NO_AGENT_KEY = "no agent key";
    /// The signature is not the agent key's own over the act under this grant and its text in
    /// force, and, when the key is a contract, that contract answered and its answer is not a yes.
    /// For a key with no code, a signature made under another text of the grant reads so; a key
    /// that is a contract is asked about it and answers for itself (see `checkAct`).
    bytes32 public constant BAD_SIGNATURE = "bad signature";

    /// The getter of a Zodiac module, the rule layer of a Safe, that names the Safe it acts for.
    bytes4 private constant AVATAR_SELECTOR = bytes4(keccak256("avatar()"));

    bytes32 private constant TREASURY_NAMING_TYPEHASH =
        keccak256("TreasuryNaming(address legalBody,address treasury,uint256 nonce,uint256 deadline)");
    bytes32 private constant AGENT_KEY_TYPEHASH =
        keccak256("AgentKey(address legalBody,address agentKey,uint256 nonce,uint256 deadline)");
    bytes32 private constant GRANT_TYPEHASH = keccak256(
        "Grant(string statement,address legalBody,uint256 number,bytes32 text,uint64 from,uint64 until,uint256 nonce,uint256 deadline)"
    );
    bytes32 private constant GRANT_REMOVAL_TYPEHASH =
        keccak256("GrantRemoval(address legalBody,uint256 number,uint256 nonce,uint256 deadline)");
    bytes32 private constant ACT_TYPEHASH = keccak256("Act(address legalBody,uint256 grant,bytes32 text,bytes32 act)");

    /// The legal body factory whose record names each legal body's guardian. Set for life.
    // Named as the read `ITreasuryRecord.factory()` it answers, not in the immutables' case.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    ILegalBodyFactoryReads public immutable factory;

    /// How many approvals each legal body's guardian has given here. Every approval, by signature
    /// or by call, uses one up, so an approval signed and not sent is void after the next one.
    mapping(address legalBody => uint256) public recordNonce;
    /// The treasury each legal body's guardian named, accepted or not.
    mapping(address legalBody => address) public namedTreasuryOf;
    /// Whether a treasury, by its own call, accepted a legal body.
    mapping(address treasury => mapping(address legalBody => bool)) public hasAccepted;
    /// The key each legal body's agent signs with, as its guardian named it.
    mapping(address legalBody => address) public agentKeyOf;
    /// Every grant, by its id.
    mapping(bytes12 id => Grant) private _grants;
    /// How many grants each legal body has had, which is the number of its next grant.
    mapping(address legalBody => uint32) public grantCount;
    /// Each legal body's thread through its guardian writes here.
    mapping(address legalBody => Thread) public thread;

    /// The guardian of `legalBody` named `treasury` in place of `previous`. Zero clears.
    event TreasuryNamed(address indexed legalBody, address indexed previous, address indexed treasury);
    /// `treasury`, by its own call, accepted `legalBody`.
    event LegalBodyAccepted(address indexed treasury, address indexed legalBody);
    /// `treasury`, by its own call, withdrew its acceptance of `legalBody`.
    event AcceptanceWithdrawn(address indexed treasury, address indexed legalBody);
    /// The guardian of `legalBody` named `agentKey` as its agent's key in place of `previous`.
    /// Zero clears.
    event AgentKeySet(address indexed legalBody, address indexed previous, address indexed agentKey);
    /// The guardian `approvedBy` of `legalBody` recorded `text` as its grant `number`, kept under
    /// the grant's `id`: a new grant or a change of one. `from` and `until` are as signed: a `from`
    /// of zero starts at the block's time, an `until` of zero ends on arrival. `statement` is the
    /// words the guardian's wallet showed, and `signature` its approval, empty when the guardian
    /// approved by its own call.
    event GrantRecorded(
        address indexed legalBody,
        bytes12 indexed id,
        uint256 number,
        bytes32 text,
        uint64 from,
        uint64 until,
        address approvedBy,
        string statement,
        bytes signature
    );
    /// The guardian of `legalBody` removed its grant `number`, kept under the grant's `id`, for good.
    event GrantRemoved(address indexed legalBody, bytes12 indexed id, uint256 number);
    /// The guardian write number `number` on `legalBody`, counted from one. `previousBlock` is the
    /// block of the write before it, zero for the first.
    event Recorded(address indexed legalBody, uint64 indexed number, uint64 previousBlock);

    /// The factory's address given to the constructor is zero.
    error ZeroAddress();
    /// The approval is missing or does not check out.
    error BadSignature();
    /// The approval's deadline has passed, or is more than `MAX_SIGNATURE_WINDOW` ahead.
    error BadDeadline();
    /// The factory records no guardian for `legalBody`: it did not create it.
    error NoGuardian(address legalBody);
    /// The treasury named is the guardian, the legal body, the factory or this record.
    error BadTreasury();
    /// The agent's key named is the guardian, the legal body or this record.
    error BadAgentKey();
    /// The grant's number is neither the legal body's next grant nor one it already has.
    error BadGrantNumber();
    /// The grant's statement is empty or longer than `MAX_STATEMENT_BYTES` bytes.
    error BadStatement();
    /// The grant's dates break a rule of `setGrant`: a start in the past, an end not after the
    /// start, an end beyond 48 bits, or an end of zero with a start.
    error BadDates();
    /// The text `text` is not published in this record's store.
    error TextNotPublished(bytes32 text);
    /// Another legal body already holds the grant id `id`.
    error GrantIdTaken(bytes12 id);
    /// The grant with id `id` is removed, and is never changed or removed again.
    error GrantIsRemoved(bytes12 id);
    /// No legal body is under the grant id `id`.
    error UnknownGrant(bytes12 id);
    /// No text of the grant with id `id` has started yet: there is no act message to sign under it
    /// yet.
    error GrantNotStarted(bytes12 id);
    /// A read that `checkAct` makes failed, or answered other than one 32-byte word, and left so
    /// little gas that it may have run out of gas, so `checkAct` gives no answer rather than a
    /// no.
    error InsufficientGas();
    /// The agent key is a contract, and the call that asks it whether the signature is its own
    /// failed: it reverted or ran out of gas, in its own code or in code it calls. The key gave
    /// no answer, so `checkAct` gives none either, rather than a no.
    error AgentKeyDidNotAnswer();

    /// @param factory_ the legal body factory whose record names each legal body's guardian
    constructor(address factory_) EIP712("Novi Corpus Treasury Record", "1") {
        if (factory_ == address(0)) revert ZeroAddress();
        factory = ILegalBodyFactoryReads(factory_);
    }

    // ------------------------------------------------------------------
    // The treasury: named by the guardian, accepted by the treasury
    // ------------------------------------------------------------------

    /// @notice Name `treasury` as the treasury of `legalBody`, in place of the one named before,
    ///         with the guardian's approval: a signature anyone may send, or the guardian's own
    ///         call with an empty signature. The zero address clears the naming.
    /// @dev    A naming alone moves nothing: `treasuryOf` answers the treasury only once it has
    ///         also accepted the legal body by its own call, so a mistyped address, or another
    ///         company's Safe, never becomes a legal body's treasury. Refused when the treasury is
    ///         the guardian, the legal body, the factory or this record: a treasury is a vault of
    ///         its own, apart from the wallet that approves its rules and from the contracts that
    ///         keep them. Uses up the legal body's nonce and is recorded in its thread.
    function setTreasury(address legalBody, address treasury, uint256 deadline, bytes calldata guardianSignature)
        external
    {
        _checkDeadline(deadline);
        address guardian = _guardianOf(legalBody);
        if (
            treasury != address(0)
                && (
                    treasury == guardian || treasury == legalBody || treasury == address(factory)
                        || treasury == address(this)
                )
        ) revert BadTreasury();
        _requireApproval(
            guardian, treasuryNamingDigest(legalBody, treasury, recordNonce[legalBody], deadline), guardianSignature
        );

        _useNonce(legalBody);
        address previous = namedTreasuryOf[legalBody];
        namedTreasuryOf[legalBody] = treasury;
        _record(legalBody);
        emit TreasuryNamed(legalBody, previous, treasury);
    }

    /// @notice The caller, as a treasury, accepts `legalBody`: whenever the guardian names the
    ///         caller, before or after this call, the caller is the legal body's treasury.
    /// @dev    Anyone may accept any legal body, and that alone means nothing: an acceptance counts
    ///         only for the address the guardian names. It is not recorded in the legal body's
    ///         thread, so no stranger can fill another company's history; its present state is
    ///         one read of `hasAccepted`. The acceptance is the caller's own word, so a Safe's
    ///         rules must never let its agent make the Safe call this record: the agent could then
    ///         accept a legal body in the Safe's name. The acceptance is of the legal body, not of
    ///         its guardian of the day: it holds through a change of guardian, and for every later
    ///         naming of the caller, until the caller withdraws it.
    function acceptLegalBody(address legalBody) external {
        hasAccepted[msg.sender][legalBody] = true;
        emit LegalBodyAccepted(msg.sender, legalBody);
    }

    /// @notice The caller, as a treasury, withdraws its acceptance of `legalBody`. If the caller is
    ///         the treasury the guardian named, `treasuryOf` answers zero from now on, until the
    ///         caller accepts again or the guardian names a treasury that has accepted.
    /// @dev    Not recorded in the legal body's thread, like the acceptance.
    function withdrawAcceptance(address legalBody) external {
        hasAccepted[msg.sender][legalBody] = false;
        emit AcceptanceWithdrawn(msg.sender, legalBody);
    }

    /// @notice The treasury both sides agree on: the one the guardian named, when that treasury
    ///         also accepted the legal body by its own call. Zero otherwise. Either side may come
    ///         first.
    function treasuryOf(address legalBody) public view returns (address) {
        address named = namedTreasuryOf[legalBody];
        if (named != address(0) && hasAccepted[named][legalBody]) return named;
        return address(0);
    }

    /// @notice The EIP-712 digest the guardian signs to name `treasury` as the treasury of
    ///         `legalBody`.
    function treasuryNamingDigest(address legalBody, address treasury, uint256 nonce, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(TREASURY_NAMING_TYPEHASH, legalBody, treasury, nonce, deadline)));
    }

    // ------------------------------------------------------------------
    // The agent's key
    // ------------------------------------------------------------------

    /// @notice Name `agentKey` as the key `legalBody`'s agent signs with, in place of the one named
    ///         before, with the guardian's approval: a signature anyone may send, or the guardian's
    ///         own call with an empty signature. The zero address clears it.
    /// @dev    In force at once. The key may be a contract account, and its own signature is not
    ///         asked. Refused when it is the guardian, the legal body or this record, so an agent
    ///         never holds its own guardian's powers. Uses up the legal body's nonce and is
    ///         recorded in its thread.
    function setAgentKey(address legalBody, address agentKey, uint256 deadline, bytes calldata guardianSignature)
        external
    {
        _checkDeadline(deadline);
        address guardian = _guardianOf(legalBody);
        if (agentKey != address(0) && (agentKey == guardian || agentKey == legalBody || agentKey == address(this))) {
            revert BadAgentKey();
        }
        _requireApproval(
            guardian, agentKeyDigest(legalBody, agentKey, recordNonce[legalBody], deadline), guardianSignature
        );

        _useNonce(legalBody);
        address previous = agentKeyOf[legalBody];
        agentKeyOf[legalBody] = agentKey;
        _record(legalBody);
        emit AgentKeySet(legalBody, previous, agentKey);
    }

    /// @notice The EIP-712 digest the guardian signs to name `agentKey` as the key of
    ///         `legalBody`'s agent.
    function agentKeyDigest(address legalBody, address agentKey, uint256 nonce, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(AGENT_KEY_TYPEHASH, legalBody, agentKey, nonce, deadline)));
    }

    // ------------------------------------------------------------------
    // Grants
    // ------------------------------------------------------------------

    /// @notice Record `text` as grant `number` of `legalBody`, in force from `from` to `until`,
    ///         with the guardian's approval: a signature anyone may send, or the guardian's own
    ///         call with an empty signature. A `number` equal to the legal body's `grantCount`
    ///         records a new grant; a smaller one changes that grant. Returns the grant's id.
    /// @dev    The text must already be published in this record's store, so no grant is ever
    ///         without its words on chain. `statement` is the words the guardian's wallet shows,
    ///         1 to `MAX_STATEMENT_BYTES` bytes: it is signed and written in the event, not stored.
    ///         Dates, kept in 48 bits: a `from` of zero starts at the block's time, a later one
    ///         waits, an earlier one is refused. `until` is the text's last second and comes after
    ///         its start. An `until` of zero, allowed only with a `from` of zero, ends the text on
    ///         arrival: a pause, which holds from the very block it lands in however late the
    ///         transaction arrives. A later call with a new end resumes the grant.
    ///         Every text a grant ever had stays in its list, with its start, its end and the
    ///         guardian that approved it, but one: a text still waiting when the next one is
    ///         recorded, which the next one replaces. So a text starting now cancels a waiting one,
    ///         and a text starting later takes its place. A waiting text takes effect by itself at
    ///         its start, with no transaction. A removed grant is never changed again. The record
    ///         does not judge whether a text is wider or narrower than the one before.
    ///         Uses up the legal body's nonce and is recorded in its thread.
    function setGrant(
        address legalBody,
        uint256 number,
        bytes32 text,
        uint64 from,
        uint64 until,
        string calldata statement,
        uint256 deadline,
        bytes calldata guardianSignature
    ) external returns (bytes12 id) {
        _checkDeadline(deadline);
        address guardian = _guardianOf(legalBody);
        uint32 count = grantCount[legalBody];
        if (number > count) revert BadGrantNumber();
        uint256 statementBytes = bytes(statement).length;
        if (statementBytes == 0 || statementBytes > MAX_STATEMENT_BYTES) revert BadStatement();
        if (!isPublished(text)) revert TextNotPublished(text);
        (uint48 start, uint48 end) = _grantDates(from, until);
        _requireApproval(
            guardian,
            grantDigest(statement, legalBody, number, text, from, until, recordNonce[legalBody], deadline),
            guardianSignature
        );

        _useNonce(legalBody);
        id = grantId(legalBody, number);
        Grant storage grant = _grants[id];
        if (number == count) {
            // A new grant. Its id is 12 bytes of a hash: another legal body's grant lands on it
            // only after about 2^96 tries, and even then nothing is overwritten.
            if (grant.legalBody != address(0)) revert GrantIdTaken(id);
            grant.legalBody = legalBody;
            grant.number = count;
            // Checked: past 2^32 - 1 grants of one legal body this reverts.
            grantCount[legalBody] = count + 1;
        } else if (grant.removedAt != 0) {
            revert GrantIsRemoved(id);
        }
        // Only the newest text can still be waiting. The text recorded now takes its place; every
        // other text stays for good.
        Version[] storage versions = grant.versions;
        uint256 versionCount = versions.length;
        if (versionCount != 0 && versions[versionCount - 1].from > block.timestamp) versions.pop();
        versions.push(Version({text: text, from: start, until: end, approvedBy: guardian}));
        _record(legalBody);
        emit GrantRecorded(legalBody, id, number, text, from, until, guardian, statement, guardianSignature);
    }

    /// @notice Remove grant `number` of `legalBody`, at once and for good, with the guardian's
    ///         approval: a signature anyone may send, or the guardian's own call with an empty
    ///         signature.
    /// @dev    From the block that carries it the grant reads "removed", whatever its dates. It is
    ///         never changed or removed again, and a new grant takes the next number. Its texts
    ///         stay readable. Uses up the legal body's nonce and is recorded in its thread.
    function removeGrant(address legalBody, uint256 number, uint256 deadline, bytes calldata guardianSignature)
        external
    {
        _checkDeadline(deadline);
        address guardian = _guardianOf(legalBody);
        if (number >= grantCount[legalBody]) revert BadGrantNumber();
        bytes12 id = grantId(legalBody, number);
        Grant storage grant = _grants[id];
        if (grant.removedAt != 0) revert GrantIsRemoved(id);
        _requireApproval(
            guardian, grantRemovalDigest(legalBody, number, recordNonce[legalBody], deadline), guardianSignature
        );

        _useNonce(legalBody);
        // Safe: a block's time fits in 48 bits for millions of years.
        // forge-lint: disable-next-line(unsafe-typecast)
        grant.removedAt = uint48(block.timestamp);
        _record(legalBody);
        emit GrantRemoved(legalBody, id, number);
    }

    /// @notice The key of grant `number` of `legalBody`: the hash of the two. Part of the fixed
    ///         public rule a Safe is set up by: the agent's role on the Safe is named with this key.
    function grantKey(address legalBody, uint256 number) public pure returns (bytes32) {
        // forge-lint: disable-next-line(asm-keccak256)
        return keccak256(abi.encode(legalBody, number));
    }

    /// @notice The id of grant `number` of `legalBody`: the first 12 bytes of its key. Every line
    ///         of the agent's role on a Safe carries it, and this record keeps the grant under it.
    function grantId(address legalBody, uint256 number) public pure returns (bytes12) {
        return bytes12(grantKey(legalBody, number));
    }

    /// @notice The key of budget `rank` of grant `number` of `legalBody` on a Safe, counted from
    ///         zero: the grant's own key for the first budget, and the hash of the grant's key and
    ///         the rank for each further one.
    function budgetKey(address legalBody, uint256 number, uint256 rank) external pure returns (bytes32) {
        bytes32 key = grantKey(legalBody, number);
        if (rank == 0) return key;
        // forge-lint: disable-next-line(asm-keccak256)
        return keccak256(abi.encode(key, rank));
    }

    /// @notice The EIP-712 digest the guardian signs to record `text` as grant `number` of
    ///         `legalBody`, with `statement` shown by its wallet. The statement is signed as the
    ///         hash of its bytes.
    function grantDigest(
        string calldata statement,
        address legalBody,
        uint256 number,
        bytes32 text,
        uint64 from,
        uint64 until,
        uint256 nonce,
        uint256 deadline
    ) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    GRANT_TYPEHASH, keccak256(bytes(statement)), legalBody, number, text, from, until, nonce, deadline
                )
            )
        );
    }

    /// @notice The EIP-712 digest the guardian signs to remove grant `number` of `legalBody`.
    function grantRemovalDigest(address legalBody, uint256 number, uint256 nonce, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(GRANT_REMOVAL_TYPEHASH, legalBody, number, nonce, deadline)));
    }

    /// @notice The grant with this id now: its legal body and number, when it was removed (zero
    ///         while it is not), the text that has started with its first and last second, and the
    ///         text waiting to start, if any. All zero for an id no legal body holds.
    /// @dev    The text shown is the one that has started, even when it has ended or the grant is
    ///         removed: `grantInForce` says whether it is in force. It is zero while the grant's
    ///         first text still waits. `waiting` and the three fields after it describe the list:
    ///         its newest text starts after the block's time. On a removed grant that text never
    ///         comes into force, as a removal is final; `grantInForce` answers "removed" before
    ///         any date.
    function grantOf(bytes12 id)
        external
        view
        returns (
            address legalBody,
            uint32 number,
            uint48 removedAt,
            bytes32 text,
            uint48 from,
            uint48 until,
            bool waiting,
            bytes32 waitingText,
            uint48 waitingFrom,
            uint48 waitingUntil
        )
    {
        Grant storage grant = _grants[id];
        legalBody = grant.legalBody;
        number = grant.number;
        removedAt = grant.removedAt;
        (bool started, uint256 index) = _lastStartedAt(grant, block.timestamp);
        if (started) {
            Version storage current = grant.versions[index];
            (text, from, until) = (current.text, current.from, current.until);
        }
        uint256 count = grant.versions.length;
        if (count != 0 && grant.versions[count - 1].from > block.timestamp) {
            Version storage next = grant.versions[count - 1];
            (waiting, waitingText, waitingFrom, waitingUntil) = (true, next.text, next.from, next.until);
        }
    }

    /// @notice Whether the grant with this id is in force now, and why not when it is not:
    ///         `NO_GRANT`, `REMOVED`, `NOT_STARTED` or `ENDED`, checked in that order. Zero when it
    ///         is in force.
    function grantInForce(bytes12 id) external view returns (bool inForce, bytes32 reason) {
        (inForce, reason,) = _inForce(_grants[id]);
    }

    /// @notice How many texts the grant with this id has in its list.
    function grantVersionCount(bytes12 id) external view returns (uint256) {
        return _grants[id].versions.length;
    }

    /// @notice Text `index` of the grant with this id, counted from zero in the order they were
    ///         recorded, with its first second, the last second it was signed for, and the
    ///         guardian that approved it. Every text that ever started is here, several recorded
    ///         in one second included, and the one still waiting, if any; a text replaced while it
    ///         waited is only in its `GrantRecorded` event. A text stops applying at its `until` or
    ///         when the next text starts, whichever comes first.
    /// @dev    An index of `grantVersionCount` or more reverts with Solidity's array-bounds panic
    ///         (0x32).
    function grantVersion(bytes12 id, uint256 index) external view returns (Version memory) {
        return _grants[id].versions[index];
    }

    /// @notice The text of the grant with this id that applied at `time`, past or present, and
    ///         whether the grant was in force then: `time` is not past the text's last second, and
    ///         the grant was not yet removed. Zero and false when no text had started by then.
    /// @dev    Time is counted in whole seconds. Blocks on this chain can be faster than a second,
    ///         so several transactions, in one block or in neighbouring blocks, can share a time.
    ///         For a second in which a write landed, the answer is the state after the last write
    ///         of that second. Such a second shows in the state: a text whose `from` is that
    ///         second, or a `removedAt` equal to it. (A write of a text that starts later leaves no
    ///         such mark, and changes nothing for its own second; the start of a waiting text
    ///         shows the same way with no write in it.) For every other second gone by, the answer
    ///         is exact. A transaction earlier in such a second is placed by its block and its
    ///         position in the block, and `grantVersion` gives, with its approver, every text
    ///         that ever started and the one waiting, if any.
    ///         For a time still to come the answer is provisional: it is read from today's list,
    ///         and a later change can alter it.
    ///         The scan goes back from the newest text, so its cost grows with the number of texts
    ///         recorded after `time`. Only the guardian adds texts, and their `from` never
    ///         decreases along the list, so a reader can also binary-search with
    ///         `grantVersionCount` and `grantVersion`.
    function grantTextAt(bytes12 id, uint64 time) external view returns (bytes32 text, bool inForceThen) {
        Grant storage grant = _grants[id];
        (bool started, uint256 index) = _lastStartedAt(grant, time);
        if (!started) return (bytes32(0), false);
        Version storage version = grant.versions[index];
        uint48 removedAt = grant.removedAt;
        return (version.text, time <= version.until && (removedAt == 0 || time < removedAt));
    }

    // ------------------------------------------------------------------
    // The answer to a Safe's rule layer, before each payment
    // ------------------------------------------------------------------

    /// @notice Whether the agent may pay from the Safe under the grant `extra` now: yes, or no with
    ///         the reason. This is the custom condition Zodiac Roles v2.1.1 calls on each line of
    ///         the agent's role on a company's Safe. The caller is the rule layer, the Safe is the
    ///         rule layer's `avatar()`, and `extra` is the grant's id. A yes speaks of the Safe the
    ///         caller names as its `avatar()` and of nothing else: it does not say which Safe a
    ///         payment left. The two are the same only when the caller is the rule layer turned on
    ///         on that Safe, which the Safe's owners decide.
    /// @dev    It does not revert in place of answering, whatever the caller's `avatar()` and the
    ///         legal body's `status()` answer or do, and it can only say no: it adds one
    ///         condition to rules the Safe already enforces, so a mistake here could refuse a
    ///         payment that should pass, never let through one the Safe's own limits refuse. The
    ///         six arguments before `extra` describe the payment (its target, value, data,
    ///         operation, and where in the data the condition applies): the Safe's own rules judge
    ///         them, and this answer does not read them. Each read of the caller and of the legal
    ///         body answers no when it fails. The one read of the factory is of a stored record in
    ///         code that cannot change: it does not fail short of running out of gas. It reads
    ///         neither the factory's word on whether it created the legal body nor the agent's
    ///         identity link, so a legal body the factory's owner took back, or whose identity
    ///         moved, still pays from its own treasury. A caller that is not a rule layer, a plain
    ///         key or a contract with no `avatar()`, gets `TREASURY_NOT_NAMED`.
    ///         Each `avatar()` or `status()` read is passed all the gas there is, with no fixed
    ///         limit, and at most 32 bytes of its answer are copied (see `_readWord`). Like any
    ///         call, `check` fails when it is given too little gas to run its own steps.
    function check(
        address, /* to */
        uint256, /* value */
        bytes calldata, /* data */
        uint8, /* operation */
        uint256, /* location */
        uint256, /* size */
        bytes12 extra
    ) external view returns (bool success, bytes32 reason) {
        // 1. The grant under `extra` is in force: a legal body holds it, it is not removed, and a
        //    text of it has started and is not past its last second.
        Grant storage grant = _grants[extra];
        (bool inForce, bytes32 notInForce,) = _inForce(grant);
        if (!inForce) return (false, notInForce);
        address legalBody = grant.legalBody;

        // 2. The legal body is Active, by its own `status()` read as one raw word: a read that
        //    fails, and a status a later version of its code may add, are not Active.
        (bool ok, uint256 word) = _readWord(legalBody, ILegalBody.status.selector);
        if (!ok || word != uint256(ILegalBody.Status.Active)) return (false, BODY_NOT_ACTIVE);

        // 3. The Safe the caller pays from, its `avatar()`, is the treasury both sides agreed on:
        //    named by the guardian and accepted by the Safe itself. A read that fails, or a word
        //    with any bit above the low 160 set, names no Safe; a caller that names no Safe pays
        //    from no treasury, so the record is not read for it.
        (ok, word) = _readWord(msg.sender, AVATAR_SELECTOR);
        // Safe: the cast runs only when no bit above the low 160 is set.
        // forge-lint: disable-next-line(unsafe-typecast)
        address safe = ok && (word >> 160) == 0 ? address(uint160(word)) : address(0);
        if (safe == address(0) || treasuryOf(legalBody) != safe) return (false, TREASURY_NOT_NAMED);

        // 4. The guardian the factory records now is not that Safe, so the wallet that approves
        //    the Safe's rules never holds its money too. `setTreasury` refuses the guardian of its
        //    moment; this holds the rule after a change of guardian completed in the factory. The
        //    read never reverts here: the factory records a guardian for every legal body it
        //    created, and only such a body has a grant.
        address guardian = _guardianOf(legalBody);
        if (guardian == safe) return (false, GUARDIAN_IS_TREASURY);

        // 5. The agent's key, when the guardian named one, is not the guardian of now, so an agent
        //    never holds its own guardian's powers. `setAgentKey` refuses the guardian of its
        //    moment; this holds the rule after a change of guardian.
        address key = agentKeyOf[legalBody];
        if (key != address(0) && key == guardian) return (false, AGENT_IS_GUARDIAN);

        // 6. Every rule holds.
        return (true, bytes32(0));
    }

    // ------------------------------------------------------------------
    // The answer to anyone: did the agent sign this act under a grant in force?
    // ------------------------------------------------------------------

    /// @notice Whether `signature` is the agent's signature of `act` under the grant `id`, in
    ///         force now, for a legal body the factory links to that agent: yes with the legal
    ///         body and the number of its agent, or no with the reason. Anyone may ask, another
    ///         contract included. `act` is the asker's own fingerprint of the act: an order, a
    ///         quote, an invoice. The agent's key signs `actDigest(id, act)`, a typed message the
    ///         record builds from the grant it finds under `id`: its legal body, its number and
    ///         the fingerprint of its text in force. So a signature speaks for one legal body,
    ///         one of its grants and one text of that grant alone.
    /// @dev    The reasons, in the order they are checked: `NO_GRANT`, `REMOVED`, `NOT_STARTED`,
    ///         `ENDED` (as `grantInForce` answers), `NOT_LINKED`, `NO_AGENT_KEY`,
    ///         `AGENT_IS_GUARDIAN`, `BAD_SIGNATURE`. With a no, `legalBody` is the grant's legal
    ///         body, zero for `NO_GRANT`, and `agentId` is the agent's number as the legal body
    ///         answered it, zero when that read was not made or failed.
    ///         A yes says four things. The grant is in force. The factory's `linkedLegalBody`, for
    ///         the agent the legal body names, answers this legal body, which it does only for a
    ///         legal body that is Active and that it did not take back, among its other
    ///         conditions; the record does not read the legal body's `status()` itself. The legal
    ///         body has an agent key in this record, and that key is not the guardian the factory
    ///         records now. The signature is that key's, over the message that names the grant's
    ///         text in force now, under the factory's signature rule (`SignatureRule`); the caller
    ///         is never taken as the key's approval. A yes does not say that the act is within the
    ///         grant's words: the asker compares the two.
    ///         The message names the grant's words, so a change of words ends the signatures
    ///         made under the words before. When the guardian records another text, from the
    ///         block that carries it, or from the second a waiting text starts, with no
    ///         transaction, a signature made under the earlier text is checked against the new
    ///         message. For a key with no code it gets `BAD_SIGNATURE`. A key that is a contract
    ///         is asked about the new message: its no gives `BAD_SIGNATURE`, and its revert,
    ///         which is how some wallets refuse, gives `AgentKeyDidNotAnswer`. A new end date
    ///         with the same text changes nothing.
    ///         The message names the text and not its place in the grant's list: a signature
    ///         checks out again whenever the same text is in force again, after a pause and a
    ///         resume, after an end and a new start, or when the guardian records again a text
    ///         the grant had before.
    ///         Nor does a yes say when the key signed: the signature carries no date. One made
    ///         during a pause, or long ago, is as good as one made now, for as long as the same
    ///         key is the agent's and the same text is in force. Removing the grant ends the
    ///         signatures already made, for good. Replacing the agent's key, or recording a text
    ///         the grant never had, ends them for as long as that key, or that text, does not
    ///         come back. So the asker puts an expiry and a number of its own inside `act`, and
    ///         asks at the moment it relies on the answer.
    ///         Anything but a yes means "not proven", never "proven false". Too little gas gives
    ///         no answer, never a no of the record's own.
    ///         The two reads: the legal body's `agentId()` and the factory's `linkedLegalBody`
    ///         are each passed all the gas there is, with no fixed limit. When one of them fails
    ///         (its call fails, or its answer is not one 32-byte word) and the gas left after it
    ///         is below the gas just before it divided by 63 (`gasleft() < gasBefore / 63`),
    ///         `checkAct` reverts `InsufficientGas` rather than answer `NOT_LINKED`. The chain
    ///         passes a call all but a 64th of the gas there is, so a contract that itself ran
    ///         out of gas always leaves less than that.
    ///         An agent key that is a contract: when the call that asks it fails, `checkAct`
    ///         reverts `AgentKeyDidNotAnswer` rather than answer `BAD_SIGNATURE`, whatever gas is
    ///         left. A contract account is usually a small proxy in front of shared code; when
    ///         that code runs out of gas the proxy passes the failure up and hands back gas of
    ///         its own, so no measure of the gas left tells it from a refusal. A key contract
    ///         that reverts on a signature it refuses, in place of answering no, gets the same
    ///         revert.
    ///         What the record cannot see: the gas rule sees one call deep. The legal body is a
    ///         proxy too; the rule holds for it because `agentId()` is a plain stored value, as
    ///         every version that inherits `LegalBody` keeps it, so the gas its proxy hands back
    ///         is too little to pay for an answer. And a contract that catches a failed read of
    ///         its own and answers anyway has answered: the factory's `linkedLegalBody` does so
    ///         and answers zero, which gives `NOT_LINKED`, and an agent key's contract that does
    ///         so gives `BAD_SIGNATURE`.
    ///         Like any call, `checkAct` fails when it runs out of gas, and two of its reads can
    ///         be made costly: the factory's `linkedLegalBody` copies the legal body's answers,
    ///         and the signature check copies the whole answer of an agent key that is a
    ///         contract. A contract that asks passes a gas limit of its own. Short of running out
    ///         of gas, of `InsufficientGas` and of `AgentKeyDidNotAnswer`, it answers rather than
    ///         reverts, whatever the legal body and the agent's key answer or do.
    function checkAct(bytes12 id, bytes32 act, bytes calldata signature)
        external
        view
        returns (bool ok, bytes32 reason, address legalBody, uint256 agentId)
    {
        // 1. The grant under `id` is in force. Its legal body, zero when there is none, goes with
        //    every answer from here on. The index of its text in force is kept for step 6.
        Grant storage grant = _grants[id];
        legalBody = grant.legalBody;
        (bool inForce, bytes32 notInForce, uint256 versionIndex) = _inForce(grant);
        if (!inForce) return (false, notInForce, legalBody, 0);

        // 2. The agent the legal body names: its `agentId()`, read as one raw word.
        uint256 gasBefore = gasleft();
        (bool read, uint256 word) = _readWord(legalBody, ILegalBody.agentId.selector);
        if (!read && gasleft() < gasBefore / 63) revert InsufficientGas();
        if (!read) return (false, NOT_LINKED, legalBody, 0);
        agentId = word;

        // 3. The factory links the legal body to that agent: its `linkedLegalBody(agentId)` is
        //    this legal body. The factory's answer is always one word, read by a plain call.
        gasBefore = gasleft();
        (bool success, bytes memory answer) =
            address(factory).staticcall(abi.encodeCall(ILegalBodyFactoryReads.linkedLegalBody, (agentId)));
        read = success && answer.length == 32;
        if (!read && gasleft() < gasBefore / 63) revert InsufficientGas();
        if (!read || abi.decode(answer, (uint256)) != uint256(uint160(legalBody))) {
            return (false, NOT_LINKED, legalBody, agentId);
        }

        // 4. The guardian named a key for the legal body's agent.
        address key = agentKeyOf[legalBody];
        if (key == address(0)) return (false, NO_AGENT_KEY, legalBody, agentId);

        // 5. The key is not the guardian the factory records now, so an agent never holds its own
        //    guardian's powers. `setAgentKey` refuses the guardian of its moment; this holds the
        //    rule after a change of guardian. The read never reverts `NoGuardian` here: the
        //    factory records a guardian for every legal body it created and never clears it, and
        //    only such a body has a grant.
        if (key == _guardianOf(legalBody)) return (false, AGENT_IS_GUARDIAN, legalBody, agentId);

        // 6. The signature is the key's, over the act under this grant and its text in force, by
        //    the factory's rule. A key that is a contract is asked. When that call fails, the key
        //    has not answered, for want of gas or for a reason of its own, and the record does not
        //    say no in its place.
        (bool answered, bool valid) = SignatureRule.tryIsValid(
            key, _actDigest(legalBody, grant.number, grant.versions[versionIndex].text, act), signature
        );
        if (!answered) revert AgentKeyDidNotAnswer();
        if (!valid) return (false, BAD_SIGNATURE, legalBody, agentId);

        // 7. Every rule holds.
        return (true, bytes32(0), legalBody, agentId);
    }

    /// @notice The EIP-712 digest the agent's key signs for `act` under the grant `id` now: the
    ///         typed message `Act(legalBody, grant, text, act)` with the grant's legal body, its
    ///         number, and the fingerprint of the last of its texts that has started, which the
    ///         record reads from the grant itself. Reverts `UnknownGrant` when no legal body is
    ///         under the id, and `GrantNotStarted` while no text of the grant has started.
    /// @dev    The text is the one `grantOf` shows as `text`, and, while the grant is in force,
    ///         the one `checkAct` checks against. It follows the clock: from the second a waiting
    ///         text starts the digest is built from that text, with no transaction. A grant that
    ///         is removed, ended or paused still has its digest, from the last text that started:
    ///         whether the grant is in force is for `checkAct` to say. There is no digest here
    ///         for a text still waiting. The message is plain EIP-712 and `grantOf` gives its
    ///         fields, so a signer that wants a signature ready for the second a waiting text
    ///         starts builds the message itself with `waitingText`. Until that second the
    ///         guardian can still replace the waiting text or cancel it.
    function actDigest(bytes12 id, bytes32 act) external view returns (bytes32) {
        Grant storage grant = _grants[id];
        if (grant.legalBody == address(0)) revert UnknownGrant(id);
        (bool started, uint256 index) = _lastStartedAt(grant, block.timestamp);
        if (!started) revert GrantNotStarted(id);
        return _actDigest(grant.legalBody, grant.number, grant.versions[index].text, act);
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    /// @dev Whether grant `g` is in force now, and why not when it is not, checked in this order:
    ///      `NO_GRANT` when no legal body is under its id; `REMOVED`, before any date; `NOT_STARTED`
    ///      when no text of it has started; `ENDED` when the text that has started is past its last
    ///      second. `versionIndex` is the index of the text in force, zero when none is.
    function _inForce(Grant storage g) private view returns (bool inForce, bytes32 reason, uint256 versionIndex) {
        if (g.legalBody == address(0)) return (false, NO_GRANT, 0);
        if (g.removedAt != 0) return (false, REMOVED, 0);
        (bool started, uint256 index) = _lastStartedAt(g, block.timestamp);
        if (!started) return (false, NOT_STARTED, 0);
        if (block.timestamp > g.versions[index].until) return (false, ENDED, 0);
        return (true, bytes32(0), index);
    }

    /// @dev The index of the last text of `g` whose start is not after `time`: the text that
    ///      applied at `time`. `started` is false when no text had started by then. The scan goes
    ///      back from the newest text. For the present it stops within two steps, as only the
    ///      newest text can still be waiting (see `setGrant`); for a past moment it goes back as
    ///      far as that moment.
    function _lastStartedAt(Grant storage g, uint256 time) private view returns (bool started, uint256 index) {
        Version[] storage versions = g.versions;
        for (uint256 i = versions.length; i > 0; --i) {
            if (versions[i - 1].from <= time) return (true, i - 1);
        }
        return (false, 0);
    }

    /// @dev The first and last second a grant's text is kept with, from the `from` and `until`
    ///      signed. A `from` of zero is the block's time; a later one waits; an earlier one is
    ///      refused. An `until` of zero ends the text on arrival, one second before its start, and
    ///      is allowed only with a `from` of zero, so a pause always holds from the block it lands
    ///      in. Any other `until` comes after the start and fits in 48 bits. Reverts `BadDates`
    ///      otherwise.
    function _grantDates(uint64 from, uint64 until) private view returns (uint48 start, uint48 end) {
        if (from != 0 && from < block.timestamp) revert BadDates();
        uint256 startTime = from == 0 ? block.timestamp : from;
        uint256 endTime;
        if (until == 0) {
            if (from != 0) revert BadDates();
            endTime = startTime - 1;
        } else {
            if (until <= startTime || until > type(uint48).max) revert BadDates();
            endTime = until;
        }
        // Safe: `endTime` fits in 48 bits, checked above or one second before the block's time;
        // `startTime` is below `endTime` or is the block's time. A block's time fits in 48 bits
        // for millions of years.
        // forge-lint: disable-next-line(unsafe-typecast)
        start = uint48(startTime);
        // forge-lint: disable-next-line(unsafe-typecast)
        end = uint48(endTime);
    }

    /// @dev The guardian the factory records for `legalBody` now. Reverts `NoGuardian` when the
    ///      factory records none, which is the case for every address it did not create.
    function _guardianOf(address legalBody) private view returns (address guardian) {
        (guardian,,) = factory.bodyRecord(legalBody);
        if (guardian == address(0)) revert NoGuardian(legalBody);
    }

    /// @dev Calls the getter `selector` of `target`, which takes no arguments, and returns its
    ///      answer as one raw word. `ok` is true only when the call succeeded and returned exactly
    ///      32 bytes. Anything else, a revert, an account with no code, a shorter or a longer
    ///      answer, gives `ok` false instead of reverting here; the caller decides what a failed
    ///      read means. The call is passed all the gas there is: the chain keeps 1/64 of it back,
    ///      so when the target burns all it was given, the call fails and what is left pays for
    ///      the no that follows.
    ///      The call is made in assembly, the one such block in this contract, for one reason.
    ///      Solidity's own low-level call copies the whole answer into memory before its length
    ///      can be read, so a target could answer with a megabyte and leave this contract out of
    ///      gas. Here the call writes at most the first 32 bytes of the answer, into the scratch
    ///      word at memory 0, and `returndatasize()` gives the answer's true length without
    ///      copying it: a longer answer costs this contract nothing more than a short one.
    ///      The block is memory-safe: it writes only that scratch word, which Solidity keeps for
    ///      such use, and reads it back at once. A call that fails can leave its revert data in
    ///      that word, so the word is read only when the call succeeded with exactly 32 bytes.
    function _readWord(address target, bytes4 selector) private view returns (bool ok, uint256 word) {
        bytes memory callData = abi.encodeWithSelector(selector);
        assembly ("memory-safe") {
            let success := staticcall(gas(), target, add(callData, 0x20), mload(callData), 0x00, 0x20)
            ok := and(success, eq(returndatasize(), 0x20))
            if ok { word := mload(0x00) }
        }
    }

    /// @dev The EIP-712 digest of `Act(legalBody, number, text, act)` under this record's signing
    ///      name.
    function _actDigest(address legalBody, uint256 number, bytes32 text, bytes32 act) private view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(ACT_TYPEHASH, legalBody, number, text, act)));
    }

    /// @dev The factory's rule: refuses a deadline that has passed or that is more than
    ///      `MAX_SIGNATURE_WINDOW` ahead. A deadline equal to the block's time passes.
    function _checkDeadline(uint256 deadline) private view {
        if (deadline < block.timestamp || deadline > block.timestamp + MAX_SIGNATURE_WINDOW) revert BadDeadline();
    }

    /// The signer approves by a signature over `digest`, or, with an empty signature, by being the caller.
    /// @dev The factory's rule, word for word. The direct call is what lets a contract account
    ///      with no ERC-1271 approve, and a guardian that holds gas act without signing. An empty
    ///      signature from any other caller, and a signature that does not check out, revert
    ///      `BadSignature`. A non-empty signature is checked by `SignatureRule` whoever sends it.
    function _requireApproval(address signer, bytes32 digest, bytes calldata signature) private view {
        if (signature.length == 0) {
            if (msg.sender != signer) revert BadSignature();
        } else if (!SignatureRule.isValid(signer, digest, signature)) {
            revert BadSignature();
        }
    }

    /// @dev Uses up `legalBody`'s nonce and returns the one it used, so every approval made over
    ///      it, sent or not, is spent.
    function _useNonce(address legalBody) private returns (uint256 nonce) {
        nonce = recordNonce[legalBody];
        recordNonce[legalBody] = nonce + 1;
    }

    /// @dev Adds one guardian write to `legalBody`'s thread: the count goes up by one, `Recorded`
    ///      names the block of the write before, then this block becomes the last. Used by the
    ///      guardian's writes and by nothing else, so no stranger can add to a legal body's thread.
    function _record(address legalBody) private {
        Thread storage legalBodyThread = thread[legalBody];
        uint64 number = legalBodyThread.count + 1;
        legalBodyThread.count = number;
        emit Recorded(legalBody, number, legalBodyThread.lastBlock);
        // Safe: a block number fits in 64 bits for longer than any chain will run.
        // forge-lint: disable-next-line(unsafe-typecast)
        legalBodyThread.lastBlock = uint64(block.number);
    }
}
