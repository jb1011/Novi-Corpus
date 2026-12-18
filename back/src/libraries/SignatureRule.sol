// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

/// @title SignatureRule
/// @notice When a signature counts as an account's: the legal body factory's rule, word for word,
///         so one wallet's signature means the same thing on the factory and on the treasury
///         contracts.
library SignatureRule {
    /// ECDSA first, then ERC-1271 when the signer has code. Never reverts on a malformed signature.
    /// @dev A plain ECDSA signature from `signer`'s own key is accepted even when `signer` has
    ///      code, which is what an EIP-7702 delegated account looks like; its own key controls
    ///      it. This is safe for ordinary contracts, because no one holds a key for a contract
    ///      address. Otherwise a contract signer is asked through ERC-1271, and an account with
    ///      no code and no matching key is refused. The same rule the ERC-8004 identity registry
    ///      uses.
    function isValid(address signer, bytes32 digest, bytes memory signature) internal view returns (bool) {
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature);
        if (err == ECDSA.RecoverError.NoError && recovered == signer) return true;
        if (signer.code.length != 0) return SignatureChecker.isValidERC1271SignatureNow(signer, digest, signature);
        return false;
    }
}
