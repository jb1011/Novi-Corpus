// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {
    AccessControlDefaultAdminRules
} from "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";

/// @title NoviController
/// @notice The one address through which the platform acts on the legal body factory. The
///         factory names this contract as its owner; the platform's keys hold roles here and
///         nothing on the factory itself.
/// @dev    A relay with a list of allowed selectors (the shape of Euler v2's
///         `GovernorAccessControl`, built on OpenZeppelin 5.1.0's
///         `AccessControlDefaultAdminRules`). A cold ADMIN manages the roles and can replace
///         every key; a hot EXECUTOR (the backend key) may relay exactly the selectors it holds.
///
///         In this release (`script/DeployMinimal.s.sol`, {ControllerSelectors}):
///         - the executor holds two selectors, `createLegalBody` and
///           `scheduleOperatingAgreementUpdate`, both pinned to the factory;
///         - `publishVersion`, `withdrawVersion` and `disavowLegalBody` are pinned to the factory
///           and granted to no one. Each use is a one-off ceremony of the admin through a
///           {BreakGlassOneShot}, which holds the selector for one call;
///         - WILDCARD_ROLE is granted to no one.
///
///         Deliberately absent:
///         - no timelock: a relayed call gives the platform no power over a legal body that the
///           factory does not already bound. A body is created, amended and moved to new code
///           only with its guardian's approval, and a published version must age before a body
///           can start on it (see {LegalBodyFactory});
///         - no pause;
///         - no upgradeability: this contract is small enough to replace. The factory's ownership
///           moves in two steps (`Ownable2Step`), so a replacement takes it over through an admin
///           ceremony, and the factory and every legal body keep their addresses.
///
///         The relay is stateless: it writes no storage, holds no ERC-20 approvals, and cannot
///         hold a role on itself (see {_grantRole}), so a relayed call that re-enters this
///         contract can never gain authority.
contract NoviController is AccessControlDefaultAdminRules, IERC721Receiver {
    /// @notice Role permitting relay of ANY selector. Granted to NO ONE at deployment; it exists
    ///         for admin break-glass ceremonies (grant, act, revoke — ideally atomically via a
    ///         one-shot helper).
    /// @dev    `bytes32(uint256(1))` is right-aligned, so it can never collide with a
    ///         left-aligned `bytes32(bytes4 selector)` role, nor with DEFAULT_ADMIN_ROLE (0x00).
    ///         (Euler uses `type(uint256).max`; this value is equally collision-free.)
    bytes32 public constant WILDCARD_ROLE = bytes32(uint256(1));

    /// @notice Optional per-selector target pin. When set, the relay accepts ONLY this target for
    ///         that selector.
    /// @dev    M5: a selector does not say where it goes. Without a pin, the holder of a selector
    ///         could relay it to any contract that answers it, including a third-party contract
    ///         whose ABI later grows a colliding selector. In this release the constructor pins
    ///         every selector the deploy script names to the legal body factory, and the script
    ///         grants no selector that is not pinned; the contract itself does not enforce that a
    ///         granted selector is pinned. `address(0)` means "unpinned", which is why unbinding
    ///         is a write of `address(0)`. Constructor pins must be contracts, once per selector;
    ///         `address(0)` is only the admin's unpin.
    mapping(bytes4 => address) public boundTarget;

    /// @dev Calldata shorter than 4-byte selector + 20-byte trailing target cannot be a relay.
    ///      (Tightened vs Euler, whose guard is `<= 20`.)
    error MsgDataInvalid();
    /// @dev The selector namespace must stay disjoint from the role namespace: `bytes4(0)` casts
    ///      to DEFAULT_ADMIN_ROLE and would let the admin relay anything without a grant (M1).
    error InvalidSelector();
    error NotAuthorized(bytes4 selector, address caller);
    error TargetNotBound(bytes4 selector, address target);
    /// @dev A bare `call` to an EOA succeeds silently; a decoy relay would pollute the event log
    ///      and read as a successful platform action that never happened.
    error TargetNotContract(address target);
    /// @dev M2: a role held by this contract would be reachable by relaying a call back into the
    ///      fallback (`msg.sender == address(this)`) — total escalation.
    error SelfRoleForbidden();
    /// @dev Granting selectors to the zero address would emit a governance event that authorizes
    ///      no one; almost certainly a mis-scripted deployment.
    error ZeroExecutor();
    /// @dev The constructor's M5 pins are two parallel arrays; a length mismatch means the deploy
    ///      script would silently pin a selector to the wrong target (or drop a pin entirely).
    error PinLengthMismatch();
    /// @dev `address(0)` means "unpinned" in the relay, so a zero constructor pin would silently
    ///      leave a selector unbounded; a codeless target would pin it to nothing; a duplicate
    ///      would let a later entry overwrite an earlier one. All three are deploy-script bugs.
    error ZeroPinTarget();
    error PinTargetNotContract(address target);
    error DuplicatePin(bytes4 selector);

    /// @notice Emitted for every relayed call. Monitoring keys off the TARGET's own events
    ///         (design §8); this is the record of who asked.
    event Relayed(address indexed caller, address indexed target, bytes4 indexed selector);
    event BoundTargetSet(bytes4 indexed selector, address indexed target);

    /// @param initialDelay      DEFAULT_ADMIN handover delay (24h at launch). The admin may later
    ///                          change it via `changeDefaultAdminDelay` (honoring the old delay,
    ///                          increases capped at 5 days) — a monitored call, not a guarantee.
    /// @param admin_            the cold role administrator (hardware/multisig on mainnet: the
    ///                          24h delay gates HANDOVER only, never an admin compromise).
    /// @param executor_         the hot backend key receiving the standing selector grants.
    /// @param executorSelectors the exact selectors the executor may relay at deploy.
    /// @param pinSelectors      M5 target pins applied at construction (parallel to `pinTargets`).
    /// @param pinTargets        the sole target each `pinSelectors` entry may be relayed to.
    /// @dev    The pins exist from block 0 rather than from a follow-up admin ceremony: an
    ///         unpinned registry selector between deploy and ceremony is exactly the window M5
    ///         exists to close, and a ceremony step that can be forgotten is not a control.
    ///         {setBoundTarget} remains for LATER changes (a registry migration, an unpin).
    constructor(
        uint48 initialDelay,
        address admin_,
        address executor_,
        bytes4[] memory executorSelectors,
        bytes4[] memory pinSelectors,
        address[] memory pinTargets
    ) AccessControlDefaultAdminRules(initialDelay, admin_) {
        uint256 len = executorSelectors.length;
        if (len != 0 && executor_ == address(0)) revert ZeroExecutor();
        for (uint256 i = 0; i < len; i++) {
            bytes4 selector = executorSelectors[i];
            // Same partition guard the relay enforces, applied at grant time so a mis-scripted
            // deploy cannot even record a role in the admin/wildcard namespace.
            _requireRelayableSelector(selector);
            _grantRole(bytes32(selector), executor_);
        }

        uint256 pins = pinSelectors.length;
        if (pins != pinTargets.length) revert PinLengthMismatch();
        for (uint256 i = 0; i < pins; i++) {
            bytes4 selector = pinSelectors[i];
            address target = pinTargets[i];
            _requireRelayableSelector(selector);
            if (target == address(0)) revert ZeroPinTarget();
            if (target.code.length == 0) revert PinTargetNotContract(target);
            if (boundTarget[selector] != address(0)) revert DuplicatePin(selector);
            boundTarget[selector] = target;
            emit BoundTargetSet(selector, target);
        }
    }

    /// @notice Pin (or unpin, with `address(0)`) the only target a selector may be relayed to.
    /// @dev    Admin-only and instant: it is a tightening control, and the delay that matters for
    ///         governance is on the admin role itself. The launch pins are set in the constructor;
    ///         this is the path for changing them afterwards.
    function setBoundTarget(bytes4 selector, address target) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _requireRelayableSelector(selector);
        boundTarget[selector] = target;
        emit BoundTargetSet(selector, target);
    }

    /// @notice The entire runtime surface: relay `msg.data[:len-20]` to the address encoded in the
    ///         final 20 bytes, if the caller holds that selector's role (or WILDCARD).
    /// @dev    Non-payable and without a `receive`, so the controller never holds or forwards
    ///         native value (Arc's gas token is USDC — dust sent here is refused, not trapped).
    ///         Return data and reverts are copied back verbatim so the target's custom errors
    ///         reach the backend SDK intact.
    fallback() external {
        if (msg.data.length < 24) revert MsgDataInvalid();

        bytes4 selector = bytes4(msg.data[0:4]);
        _requireRelayableSelector(selector);

        address target = address(bytes20(msg.data[msg.data.length - 20:]));

        if (!hasRole(bytes32(selector), msg.sender) && !hasRole(WILDCARD_ROLE, msg.sender)) {
            revert NotAuthorized(selector, msg.sender);
        }

        address bound = boundTarget[selector];
        if (bound != address(0) && target != bound) revert TargetNotBound(selector, target);

        // EXTCODESIZE also warms the target, so the CALL below pays the warm price: the guard is
        // effectively free relative to an unguarded relay.
        if (target.code.length == 0) revert TargetNotContract(target);

        emit Relayed(msg.sender, target, selector);

        (bool ok, bytes memory ret) = target.call(msg.data[0:msg.data.length - 20]);
        if (!ok) {
            assembly {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        assembly {
            return(add(ret, 0x20), mload(ret))
        }
    }

    /// @notice Answers the ERC-721 receiver hook.
    /// @dev    Kept from the earlier product, where this contract held identities. In this release
    ///         nothing sends it a token: the legal body factory never holds, moves or is approved
    ///         for an identity.
    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }

    /// @dev M1. The one partition guard, enforced everywhere a selector enters the system (deploy
    ///      grants, deploy/admin pins, and the relay itself) so the three can never drift apart.
    ///      The zero check is load-bearing — `bytes32(bytes4(0)) == DEFAULT_ADMIN_ROLE`, so a
    ///      zero-selector relay would satisfy `hasRole` for the admin with no grant at all. The
    ///      WILDCARD check is unreachable for a left-aligned selector and is kept as an assertion
    ///      of the partition, so the invariant survives any future change to WILDCARD_ROLE.
    function _requireRelayableSelector(bytes4 selector) internal pure {
        if (selector == bytes4(0) || bytes32(selector) == WILDCARD_ROLE) revert InvalidSelector();
    }

    /// @dev M2. Blocks every path to a self-held role (constructor, `grantRole`, and any future
    ///      internal grant), which is what makes the relay's reentrancy analysis a guarantee
    ///      rather than an operational promise: a relayed call that bounces back into `fallback`
    ///      arrives with `msg.sender == address(this)`, which can never hold a role.
    function _grantRole(bytes32 role, address account) internal override returns (bool) {
        if (account == address(this)) revert SelfRoleForbidden();
        return super._grantRole(role, account);
    }
}
