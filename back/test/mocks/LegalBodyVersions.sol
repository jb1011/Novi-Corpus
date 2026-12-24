// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts/proxy/utils/UUPSUpgradeable.sol";
import {StorageSlot} from "@openzeppelin/contracts/utils/StorageSlot.sol";
import {LegalBody} from "../../src/LegalBody.sol";
import {LegalBodyFactory} from "../../src/LegalBodyFactory.sol";
import {ILegalBody} from "../../src/interfaces/ILegalBody.sol";
import {ILegalBodyVersion} from "../../src/interfaces/ILegalBodyVersion.sol";

// Stand-ins for later versions of the legal body's code, for the upgrade tests. Each but
// LegalBodyDeafGuardianMock, LegalBodyUnreadableMock and LegalBodySwitchedUnreadableMock inherits
// LegalBody, so none can replace the upgrade lock, and each appends state after LegalBody's.
// Those three stand alone, because a version that must misbehave where LegalBody's functions are
// sealed cannot inherit it.
// Each but LegalBodyNoMigrateMock names ILegalBodyVersion as a base and marks `migrate` as
// `override`, so the compiler checks its one-time step against the interface's signature.
// LegalBodyV3Mock has it among its bases through LegalBodyV2Mock. LegalBodyNoMigrateMock has no `migrate`:
// having none is its point. The ones that stand alone name only ILegalBodyVersion: they implement
// just the part of ILegalBody the tests need.
//
// A version's `reinitializer(N)` number must be the number it is published under. A test that
// publishes these in another order than their numbers gets a migration that reverts.
//
// The factory refuses a move after which the body no longer names the guardian it records, the
// same agent, the same fingerprint or the same status. A faulty version that breaks one of these
// from the move on can therefore only be refused: LegalBodyFaultyMock and the three that change
// the agent, the fingerprint or the status do it in their one-time step, and so does
// LegalBodyExtraStatusMock, whose step leaves a value the body's own `status()` cannot return;
// LegalBodyUnreadableMock's step is empty, and its
// fault is in its getters, which revert through a body. The switched forms
// (LegalBodySwitchedFaultyMock, LegalBodySwitchedUnreadableMock) have a clean one-time step and
// show the same fault only once a test calls `switchOnFault` on the body after the move: they put
// a body in a broken state, so a test can show what still holds there.

/// @dev Version 2: one appended variable and a one-time step. `+=` and the counter make a step
///      that ran twice visible.
contract LegalBodyV2Mock is LegalBody, ILegalBodyVersion {
    uint256 public added;
    uint256 public migrations;

    function migrate(uint256 fromVersion) external virtual override onlyRegistrar reinitializer(2) {
        _stepTwo(fromVersion);
        migrations += 1;
    }

    function _stepTwo(uint256 fromVersion) internal {
        if (fromVersion < 2) added += 42;
    }

    function versionLabel() external pure virtual returns (string memory) {
        return "v2";
    }
}

/// @dev Version 3 carries version 2's step for a body that skips version 2.
contract LegalBodyV3Mock is LegalBodyV2Mock {
    uint256 public addedThree;

    function migrate(uint256 fromVersion) external override onlyRegistrar reinitializer(3) {
        _stepTwo(fromVersion);
        if (fromVersion < 3) addedThree += 7;
        migrations += 1;
    }

    function versionLabel() external pure override returns (string memory) {
        return "v3";
    }
}

/// @dev A faulty version 2: its migration overwrites the guardian and the delay in the body.
contract LegalBodyFaultyMock is LegalBody, ILegalBodyVersion {
    address public constant WRONG_GUARDIAN = address(0xBAD);
    uint256 public constant WRONG_DELAY = 1 hours;

    function migrate(uint256) external override onlyRegistrar reinitializer(2) {
        guardian = WRONG_GUARDIAN;
        amendmentDelay = WRONG_DELAY;
    }
}

/// @dev The switched form of LegalBodyFaultyMock, a version 2. Its one-time step is clean, so a
///      body moves to it. `switchOnFault`, which anyone may call on the body after the move,
///      then overwrites the guardian with WRONG_GUARDIAN and the delay with WRONG_DELAY, as the
///      faulty step would have. The wrong guardian is chosen at deployment, so a test can hold
///      its key. The fault is the write itself: there is no switch to keep in storage.
contract LegalBodySwitchedFaultyMock is LegalBody, ILegalBodyVersion {
    address public immutable WRONG_GUARDIAN;
    uint256 public constant WRONG_DELAY = 1 hours;

    constructor(address wrongGuardian_) {
        WRONG_GUARDIAN = wrongGuardian_;
    }

    function migrate(uint256) external override onlyRegistrar reinitializer(2) {}

    function switchOnFault() external {
        guardian = WRONG_GUARDIAN;
        amendmentDelay = WRONG_DELAY;
    }
}

/// @dev A version 3 that repairs a body whose guardian or delay a faulty version rewrote: its
///      one-time step writes back the guardian and the delay its registrar records for the body.
///      A body whose guardian no longer matches the factory's record can move only to a version
///      like this one, since the factory refuses a move after which the two still differ.
contract LegalBodyRestoresRecordMock is LegalBody, ILegalBodyVersion {
    function migrate(uint256) external override onlyRegistrar reinitializer(3) {
        (address recordedGuardian, uint64 recordedDelay,) = LegalBodyFactory(registrar).bodyRecord(address(this));
        guardian = recordedGuardian;
        amendmentDelay = recordedDelay;
    }
}

/// @dev A faulty version 2: its migration gives the body another agent.
contract LegalBodyChangesAgentMock is LegalBody, ILegalBodyVersion {
    function migrate(uint256) external override onlyRegistrar reinitializer(2) {
        agentId = agentId + 1;
    }
}

/// @dev A faulty version 2: its migration gives the body another fingerprint.
contract LegalBodyChangesFingerprintMock is LegalBody, ILegalBodyVersion {
    bytes32 public constant WRONG_HASH = keccak256("an operating agreement nobody approved");

    function migrate(uint256) external override onlyRegistrar reinitializer(2) {
        operatingAgreementHash = WRONG_HASH;
    }
}

/// @dev A faulty version 2: its migration puts the body in another status, WindingDown, as if
///      a dissolution had started that the guardian never asked for.
contract LegalBodyChangesStatusMock is LegalBody, ILegalBodyVersion {
    function migrate(uint256) external override onlyRegistrar reinitializer(2) {
        status = Status.WindingDown;
    }
}

/// @dev A version with no `migrate`: it can be published and can never be applied.
contract LegalBodyNoMigrateMock is LegalBody {
    function hello() external pure returns (uint256) {
        return 1;
    }
}

/// @dev A version 2 whose migration always reverts.
contract LegalBodyRevertingMigrateMock is LegalBody, ILegalBodyVersion {
    error MigrationFailed();

    function migrate(uint256) external view override onlyRegistrar {
        revert MigrationFailed();
    }
}

/// @dev A version whose migration does not count itself: it has no `reinitializer`.
contract LegalBodyUncountedMigrateMock is LegalBody, ILegalBodyVersion {
    uint256 public migrations;

    function migrate(uint256) external override onlyRegistrar {
        migrations += 1;
    }
}

/// @dev A version 2 whose migration calls back into the factory that is upgrading the body, and
///      records whether the factory let it execute the same upgrade a second time.
contract LegalBodyReentrantMigrateMock is LegalBody, ILegalBodyVersion {
    bool public reentered;
    bytes public refusal;

    function migrate(uint256) external override onlyRegistrar reinitializer(2) {
        (bool ok, bytes memory ret) =
            registrar.call(abi.encodeWithSignature("executeLegalBodyUpgrade(address)", address(this)));
        reentered = ok;
        refusal = ret;
    }
}

/// @dev A version 2 that leaves in the status slot a value the first version's code cannot read:
///      the body's own `status()` reverts from then on.
contract LegalBodyExtraStatusMock is LegalBody, ILegalBodyVersion {
    function migrate(uint256) external override onlyRegistrar reinitializer(2) {
        assembly {
            let shift := mul(status.offset, 8)
            let word := and(sload(status.slot), not(shl(shift, 0xff)))
            sstore(status.slot, or(word, shl(shift, 3)))
        }
    }
}

/// @dev A version 2 that hands the body to another registrar, as a move to a later factory would.
contract LegalBodyMovesRegistrarMock is LegalBody, ILegalBodyVersion {
    address public immutable NEW_REGISTRAR;

    constructor(address newRegistrar_) {
        NEW_REGISTRAR = newRegistrar_;
    }

    function migrate(uint256) external override onlyRegistrar reinitializer(2) {
        registrar = NEW_REGISTRAR;
    }
}

/// @dev A version 2 whose one-time step reads what its registrar records about the body and
///      keeps it, so a test can show the records exist before a body moves to the version its
///      guardian adopted.
contract LegalBodyReadsFactoryMock is LegalBody, ILegalBodyVersion {
    address public seenGuardian;
    uint64 public seenDelay;
    uint32 public seenVersion;
    address public seenIdentityOwner;
    uint256 public seenFromVersion;

    function migrate(uint256 fromVersion) external override onlyRegistrar reinitializer(2) {
        LegalBodyFactory factory = LegalBodyFactory(registrar);
        (seenGuardian, seenDelay, seenVersion) = factory.bodyRecord(address(this));
        seenIdentityOwner = factory.identityOwnerOf(address(this));
        seenFromVersion = fromVersion;
    }
}

/// @dev A version whose number is chosen at deployment, for tests that publish many versions
///      (fuzz and invariant handlers). Deploy it with the number it will be published under.
///      Every instance has the same layout, so a body can move from one to a later one.
contract LegalBodyNumberedMock is LegalBody, ILegalBodyVersion {
    uint64 public immutable NUMBER;
    uint256 public migrations;
    uint256 public lastFromVersion;

    constructor(uint64 number_) {
        NUMBER = number_;
    }

    function migrate(uint256 fromVersion) external override onlyRegistrar reinitializer(NUMBER) {
        migrations += 1;
        lastFromVersion = fromVersion;
    }
}

/// @dev A version 2 whose `setGuardian` answers like a body's and writes nothing. LegalBody's
///      functions are not virtual, so it stands alone: it keeps LegalBody's first storage slots,
///      is locked at construction, and passes the three checks `publishVersion` makes (an empty
///      `registrar()` on the logic contract, an `initialize` that reverts
///      `InvalidInitialization`, and `proxiableUUID`), so it can be published and a body on
///      version 1 can move to it. Its own upgrade entry point is guarded by the registrar, so a
///      body on it can move on to a later version.
contract LegalBodyDeafGuardianMock is Initializable, UUPSUpgradeable, ILegalBodyVersion {
    address public registrar;
    address public guardian;
    uint256 public amendmentDelay;
    ILegalBody.Status public status;
    bytes32 public operatingAgreementHash;
    uint256 public agentId;

    error NotRegistrar();

    modifier onlyRegistrar() {
        if (msg.sender != registrar) revert NotRegistrar();
        _;
    }

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @dev Never runs: the logic contract is locked, and a body is set up by version 1.
    function initialize(address, address, uint256, uint256, bytes32) external initializer {}

    function migrate(uint256) external override onlyRegistrar reinitializer(2) {}

    /// @dev The registrar's call succeeds and the guardian stays as it was.
    function setGuardian(address) external view onlyRegistrar {}

    function initializedVersion() external view returns (uint64) {
        return _getInitializedVersion();
    }

    function _authorizeUpgrade(address) internal view override onlyRegistrar {}
}

/// @dev A version 2 whose `agentId()` and `registrar()` revert when they are read through a body.
///      On the logic contract itself they answer as LegalBody's do, so it passes the three checks
///      `publishVersion` makes and can be published. It stands alone, as
///      LegalBodyDeafGuardianMock does, keeps LegalBody's first storage slots, and its own checks
///      read the registrar from storage.
contract LegalBodyUnreadableMock is Initializable, UUPSUpgradeable, ILegalBodyVersion {
    address private _registrar;
    address public guardian;
    uint256 public amendmentDelay;
    ILegalBody.Status public status;
    bytes32 public operatingAgreementHash;
    uint256 private _agentId;

    /// @dev The logic contract's own address, to tell a direct read from a read through a body.
    address private immutable SELF;

    error NotRegistrar();
    error Unreadable();

    modifier onlyRegistrar() {
        if (msg.sender != _registrar) revert NotRegistrar();
        _;
    }

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        SELF = address(this);
        _disableInitializers();
    }

    /// @dev Never runs: the logic contract is locked, and a body is set up by version 1.
    function initialize(address, address, uint256, uint256, bytes32) external initializer {}

    function migrate(uint256) external override onlyRegistrar reinitializer(2) {}

    function registrar() external view returns (address) {
        if (address(this) != SELF) revert Unreadable();
        return _registrar;
    }

    function agentId() external view returns (uint256) {
        if (address(this) != SELF) revert Unreadable();
        return _agentId;
    }

    function initializedVersion() external view returns (uint64) {
        return _getInitializedVersion();
    }

    function _authorizeUpgrade(address) internal view override onlyRegistrar {}
}

/// @dev The switched form of LegalBodyUnreadableMock, a version 2. Its one-time step is clean and
///      every read answers, so a body moves to it. `switchOnFault`, which anyone may call on the
///      body after the move, makes `agentId()`, `operatingAgreementHash()` and `registrar()`
///      revert from then on. It stands alone and keeps LegalBody's first storage slots, as
///      LegalBodyUnreadableMock does, and its own checks read the registrar from storage. The
///      switch is a boolean in a namespaced slot (OpenZeppelin's StorageSlot), clear of
///      LegalBody's slots and of the V2 and V3 mocks' appended ones, so a later version reads
///      clean storage. On the logic contract the switch is off, so it can be published.
contract LegalBodySwitchedUnreadableMock is Initializable, UUPSUpgradeable, ILegalBodyVersion {
    address private _registrar;
    address public guardian;
    uint256 public amendmentDelay;
    ILegalBody.Status public status;
    bytes32 private _operatingAgreementHash;
    uint256 private _agentId;

    bytes32 private constant FAULT_SLOT = keccak256("novi.test.switchedFault");

    error NotRegistrar();
    error Unreadable();

    modifier onlyRegistrar() {
        if (msg.sender != _registrar) revert NotRegistrar();
        _;
    }

    modifier readable() {
        if (StorageSlot.getBooleanSlot(FAULT_SLOT).value) revert Unreadable();
        _;
    }

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @dev Never runs: the logic contract is locked, and a body is set up by version 1.
    function initialize(address, address, uint256, uint256, bytes32) external initializer {}

    function migrate(uint256) external override onlyRegistrar reinitializer(2) {}

    function switchOnFault() external {
        StorageSlot.getBooleanSlot(FAULT_SLOT).value = true;
    }

    function registrar() external view readable returns (address) {
        return _registrar;
    }

    function agentId() external view readable returns (uint256) {
        return _agentId;
    }

    function operatingAgreementHash() external view readable returns (bytes32) {
        return _operatingAgreementHash;
    }

    function initializedVersion() external view returns (uint64) {
        return _getInitializedVersion();
    }

    function _authorizeUpgrade(address) internal view override onlyRegistrar {}
}
