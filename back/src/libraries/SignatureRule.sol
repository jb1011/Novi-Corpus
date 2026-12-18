// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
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

    /// The same rule, for a check that must tell a signer's no from no answer at all.
    /// @dev `valid` is what `isValid` answers, in every case. `answered` is false in one case
    ///      only: `signer` has code, the signature is not its own key's, and the ERC-1271 call
    ///      to it failed. The call fails when the signer reverts or runs out of gas, in its own
    ///      code or in code it calls and whose failure it passes up. `isValid` reads that as a
    ///      no; a caller that must never turn too little gas into a no reads `answered` first.
    ///      The call and the test of its answer are OpenZeppelin's
    ///      (`SignatureChecker.isValidERC1271SignatureNow`, 5.1.0), written out because that
    ///      function does not say whether the call succeeded.
    function tryIsValid(address signer, bytes32 digest, bytes memory signature)
        internal
        view
        returns (bool answered, bool valid)
    {
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature);
        if (err == ECDSA.RecoverError.NoError && recovered == signer) return (true, true);
        if (signer.code.length == 0) return (true, false);
        (bool success, bytes memory result) =
            signer.staticcall(abi.encodeCall(IERC1271.isValidSignature, (digest, signature)));
        if (!success) return (false, false);
        valid = result.length >= 32 && abi.decode(result, (bytes32)) == bytes32(IERC1271.isValidSignature.selector);
        return (true, valid);
    }
}
