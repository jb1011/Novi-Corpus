// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ILegalBodyFactoryReads} from "./interfaces/ILegalBodyFactoryReads.sol";
import {ITreasuryRecord} from "./interfaces/ITreasuryRecord.sol";

/// @title CompanyRecord
/// @notice The Company record. Each address has one line. Only that address writes the line's
///         details, the fingerprint of a text published in the treasury record's store and meant
///         to give its company's legal name, state and filing number, and the time of its own
///         last confirmation of them. The confirmer, or the owner, writes on the line a
///         confirmation of those details until a date, and the confirmation ends by itself after
///         that date. A legal body's company is the guardian the legal body factory records for
///         it at the moment of the read.
/// @dev    The owner also replaces the confirmer and voids a confirmer from a given time on.
///         Novi Corpus means the owner to be a cold key and the confirmer a hot key. Ownership
///         moves in two steps and can never be renounced. This record has no payable function
///         and no function that moves a token, and its only calls to other contracts are reads:
///         `isPublished` on the treasury record, `bodyRecord` and `isLegalBody` on the factory.
///         The treasury record does not read this record.
contract CompanyRecord is Ownable2Step {
    /// A company's line. The company writes `details`, the fingerprint of its details in the
    /// treasury record's store, and `guardianConfirmedAt`, the time of its own last confirmation.
    /// The confirmer or the owner writes the confirmation: `confirmedUntil`, the last second it
    /// can hold; `confirmedAt`, when it was written; `confirmedBy`, who wrote it; and
    /// `confirmedDetails`, the details it names. Four storage slots.
    struct Company {
        bytes32 details;
        uint64 guardianConfirmedAt;
        uint64 confirmedUntil;
        uint64 confirmedAt;
        address confirmedBy;
        bytes32 confirmedDetails;
    }

    /// The furthest ahead a confirmation's date may be: at most this long after the time of the
    /// block that writes it.
    uint256 public constant MAX_CONFIRMATION = 400 days;

    /// The legal body factory whose record names each legal body's guardian, the company the
    /// legal body reads here. Set for life.
    // Named as the surface reads it, not in the immutables' case.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    ILegalBodyFactoryReads public immutable factory;
    /// The treasury record, whose store holds the words of every company's details. Set for life.
    // Named as the surface reads it, not in the immutables' case.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    ITreasuryRecord public immutable treasuryRecord;
    /// The key that confirms companies, besides the owner. Zero when there is none.
    address public confirmer;
    /// For each confirmer, the time from which no confirmation it wrote counts. Zero when it is
    /// not voided.
    mapping(address confirmer => uint64) public voidedFrom;
    /// Every company's line, by the company's address.
    mapping(address company => Company) private _companies;

    /// `company` wrote `details` on its own line.
    event CompanySet(address indexed company, bytes32 details);
    /// `company` confirmed its own line at time `at`.
    event CompanyConfirmedByGuardian(address indexed company, uint64 at);
    /// `by`, the confirmer or the owner, confirmed `details` on `company`'s line until `until`,
    /// the last second the confirmation can hold.
    event ConfirmationSet(address indexed company, bytes32 details, uint64 until, address indexed by);
    /// The owner named `confirmer` as the confirmer in place of `previous`. Zero is no confirmer.
    /// Also emitted at construction for the first confirmer, zero included, with `previous`
    /// zero.
    event ConfirmerSet(address indexed previous, address indexed confirmer);
    /// The owner voided `confirmer` from time `from`: no confirmation it wrote at that time or
    /// later counts. A new call replaces the time set before for the same confirmer, earlier or
    /// later.
    event ConfirmerVoided(address indexed confirmer, uint64 from);

    /// The factory's or the treasury record's address given to the constructor is zero.
    error ZeroAddress();
    /// The details given are zero.
    error ZeroDetails();
    /// The text `details` is not published in the treasury record's store.
    error TextNotPublished(bytes32 details);
    /// The caller's line has no details.
    error NoCompany();
    /// The caller is neither the confirmer nor the owner.
    error NotConfirmer();
    /// The caller is voided from a time that has come: it writes no confirmation.
    error VoidedConfirmer();
    /// The details given are zero, or are not the details on the company's line now.
    error DetailsMismatch();
    /// A confirmation's date is more than `MAX_CONFIRMATION` after the block's time, or the time
    /// a confirmer is voided from is zero.
    error BadDate();
    /// Ownership cannot be renounced.
    error CannotRenounce();

    /// @param factory_ The legal body factory. Not zero.
    /// @param treasuryRecord_ The treasury record, whose store holds the details. Not zero.
    /// @param initialOwner The owner. Not zero: OpenZeppelin's `Ownable` refuses a zero owner with
    ///        its own `OwnableInvalidOwner`, before this constructor's own checks.
    /// @param confirmer_ The confirmer. Zero is allowed: there is none, and the owner alone
    ///        confirms.
    constructor(address factory_, address treasuryRecord_, address initialOwner, address confirmer_)
        Ownable(initialOwner)
    {
        if (factory_ == address(0) || treasuryRecord_ == address(0)) revert ZeroAddress();
        factory = ILegalBodyFactoryReads(factory_);
        treasuryRecord = ITreasuryRecord(treasuryRecord_);
        confirmer = confirmer_;
        emit ConfirmerSet(address(0), confirmer_);
    }

    // ------------------------------------------------------------------
    // The company's own line
    // ------------------------------------------------------------------

    /// @notice Write `details` on the caller's own line, in place of the details there before:
    ///         the fingerprint of a text published in the treasury record's store.
    /// @dev    Leaves the rest of the line as it is, the confirmation included. A confirmation
    ///         names the details it was given for, and `isConfirmed` counts it only while the line
    ///         holds those details.
    function setCompany(bytes32 details) external {
        if (details == bytes32(0)) revert ZeroDetails();
        if (!treasuryRecord.isPublished(details)) revert TextNotPublished(details);

        _companies[msg.sender].details = details;
        emit CompanySet(msg.sender, details);
    }

    /// @notice Write the block's time on the caller's own line, as its own confirmation of the
    ///         line, which must have details. Only the last time is kept. It is not the
    ///         confirmer's confirmation: `isConfirmed` does not read it.
    function confirmCompany() external {
        Company storage line = _companies[msg.sender];
        if (line.details == bytes32(0)) revert NoCompany();

        uint64 at = _now();
        line.guardianConfirmedAt = at;
        emit CompanyConfirmedByGuardian(msg.sender, at);
    }

    // ------------------------------------------------------------------
    // Novi Corpus's confirmation
    // ------------------------------------------------------------------

    /// @notice Confirm `details` on `company`'s line until `until`, the last second the
    ///         confirmation can hold, in place of the confirmation there before. The confirmer or
    ///         the owner only. `details` must not be zero and must be the details on the line
    ///         now, so a confirmation never lands on details swapped just before. `until` is at
    ///         most `MAX_CONFIRMATION` after the block's time; any earlier date is accepted, the
    ///         past included, which is how a confirmation is pulled back or ended at once. The
    ///         line keeps who wrote the confirmation and when. A caller voided from a time that
    ///         has come writes none (`VoidedConfirmer`, see `voidConfirmer`).
    function setConfirmation(address company, bytes32 details, uint64 until) external {
        if (msg.sender != confirmer && msg.sender != owner()) revert NotConfirmer();
        uint64 voided = voidedFrom[msg.sender];
        if (voided != 0 && block.timestamp >= voided) revert VoidedConfirmer();
        Company storage line = _companies[company];
        if (details == bytes32(0) || details != line.details) revert DetailsMismatch();
        if (until > block.timestamp + MAX_CONFIRMATION) revert BadDate();

        line.confirmedUntil = until;
        line.confirmedDetails = details;
        line.confirmedBy = msg.sender;
        line.confirmedAt = _now();
        emit ConfirmationSet(company, details, until, msg.sender);
    }

    /// @notice Name `confirmer_` as the confirmer, in place of the one before. The owner only.
    ///         Zero leaves no confirmer, and the owner alone confirms. Nothing the confirmer before
    ///         wrote changes: `voidConfirmer` is how it stops counting.
    function setConfirmer(address confirmer_) external onlyOwner {
        address previous = confirmer;
        confirmer = confirmer_;
        emit ConfirmerSet(previous, confirmer_);
    }

    /// @notice Void `confirmer_` from time `from`: no confirmation it wrote at that time or later
    ///         counts, whether it is on a line already or written after this call. From that time
    ///         on it also writes no confirmation. An owner that voided its own address lifts it
    ///         with a new call and a time far ahead. The owner only; `from` is not zero. A new
    ///         call replaces the time, earlier or later. It does not replace the confirmer:
    ///         `setConfirmer` does.
    function voidConfirmer(address confirmer_, uint64 from) external onlyOwner {
        if (from == 0) revert BadDate();

        voidedFrom[confirmer_] = from;
        emit ConfirmerVoided(confirmer_, from);
    }

    /// @notice Refused, always: the record keeps an owner, which can replace and void a
    ///         confirmer. Ownership moves only in two steps, to the account that accepts it.
    function renounceOwnership() public pure override {
        revert CannotRenounce();
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    /// @notice `company`'s line as stored. All zero for an address that never wrote its line.
    function companyOf(address company) external view returns (Company memory) {
        return _companies[company];
    }

    /// @notice Whether the confirmation on `company`'s line holds now: the line has details,
    ///         the confirmation names those details, its date has not passed (it holds during its
    ///         last second), and the one who wrote it is not voided from a time at or before the
    ///         time it wrote it. It ends by itself, with no transaction.
    function isConfirmed(address company) public view returns (bool) {
        Company storage line = _companies[company];
        if (line.details == bytes32(0) || line.confirmedDetails != line.details) return false;
        if (block.timestamp > line.confirmedUntil) return false;
        uint64 voided = voidedFrom[line.confirmedBy];
        return voided == 0 || line.confirmedAt < voided;
    }

    /// @notice The confirmation that counts for `legalBody`, in one read. `company` is the
    ///         guardian the factory records for `legalBody` now, zero for an address it did not
    ///         create. `until` is the date on `company`'s line. `valid` is true exactly when
    ///         `company` is not zero, the factory says it created `legalBody` and has not taken
    ///         it back (`isLegalBody`), and `isConfirmed(company)`.
    function confirmationOf(address legalBody) external view returns (address company, uint64 until, bool valid) {
        (company,,) = factory.bodyRecord(legalBody);
        until = _companies[company].confirmedUntil;
        valid = company != address(0) && factory.isLegalBody(legalBody) && isConfirmed(company);
    }

    /// @dev The block's time, as the line stores it.
    function _now() private view returns (uint64) {
        // Safe: a block's time fits in 64 bits for billions of years.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(block.timestamp);
    }
}
