// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ILegalBodyFactoryReads} from "./interfaces/ILegalBodyFactoryReads.sol";
import {ITreasuryRecord} from "./interfaces/ITreasuryRecord.sol";
import {SignatureRule} from "./libraries/SignatureRule.sol";
import {TextStore} from "./TextStore.sol";

/// @title TreasuryRecord
/// @notice The public record a company's Safe consults before each payment its agent makes. For
///         each legal body it holds the treasury both sides agree on, named by the guardian and
///         accepted by the treasury itself, and the key its agent signs with. It has no owner, no
///         admin, no setting and no upgrade.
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
    /// One text of a grant, with the time it is in force and the guardian that approved it. Two
    /// storage slots.
    struct Version {
        bytes32 text;
        uint48 from;
        uint48 until;
        address approvedBy;
    }

    /// A grant of a legal body: the legal body, its number among the body's grants, when it was
    /// removed (zero while it is not), and every text it ever had, in order.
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

    bytes32 private constant TREASURY_NAMING_TYPEHASH =
        keccak256("TreasuryNaming(address legalBody,address treasury,uint256 nonce,uint256 deadline)");
    bytes32 private constant AGENT_KEY_TYPEHASH =
        keccak256("AgentKey(address legalBody,address agentKey,uint256 nonce,uint256 deadline)");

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
    ///         accept a legal body in the Safe's name.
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
    // Internals
    // ------------------------------------------------------------------

    /// @dev The guardian the factory records for `legalBody` now. Reverts `NoGuardian` when the
    ///      factory records none, which is the case for every address it did not create.
    function _guardianOf(address legalBody) private view returns (address guardian) {
        (guardian,,) = factory.bodyRecord(legalBody);
        if (guardian == address(0)) revert NoGuardian(legalBody);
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
