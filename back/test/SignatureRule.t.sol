// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {SignatureRule} from "../src/libraries/SignatureRule.sol";

/// @dev The library's two functions are internal: this calls them.
contract SignatureRuleHarness {
    function isValid(address signer, bytes32 digest, bytes memory signature) external view returns (bool) {
        return SignatureRule.isValid(signer, digest, signature);
    }

    function tryIsValid(address signer, bytes32 digest, bytes memory signature)
        external
        view
        returns (bool answered, bool valid)
    {
        return SignatureRule.tryIsValid(signer, digest, signature);
    }
}

/// @notice The signature rule's own refusal of a signature it cannot read. `ECDSA.tryRecover`
///         answers the zero address, with an error, for such a signature, so the error test is
///         what keeps the zero address from counting as its signer. Every caller today checks
///         that the signer is not zero before it asks; these tests pin the rule itself.
contract SignatureRuleTest is Test {
    SignatureRuleHarness internal rule;
    bytes32 internal constant DIGEST = keccak256("a digest");
    /// @dev The largest `s` OpenZeppelin accepts, half the curve order.
    uint256 internal constant HALF_ORDER = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    function setUp() public {
        rule = new SignatureRuleHarness();
    }

    /// @dev Signatures `tryRecover` cannot read, each of which it answers with the zero address.
    function _malformed() internal pure returns (bytes[] memory bad) {
        bytes32 r = keccak256("r");
        bad = new bytes[](5);
        bad[0] = "";                                                           // empty
        bad[1] = abi.encodePacked(r, bytes32(uint256(1)));                     // 64 bytes
        bad[2] = new bytes(65);                                                // all zero
        bad[3] = abi.encodePacked(r, bytes32(HALF_ORDER + 1), uint8(27));      // s too high
        bad[4] = abi.encodePacked(r, bytes32(uint256(1)), uint8(29));          // v neither 27 nor 28
    }

    function test_malformedSignatureNeverCountsAsTheZeroAddress() public view {
        bytes[] memory bad = _malformed();
        for (uint256 i = 0; i < bad.length; i++) {
            assertFalse(rule.isValid(address(0), DIGEST, bad[i]), "isValid");
            (bool answered, bool valid) = rule.tryIsValid(address(0), DIGEST, bad[i]);
            assertTrue(answered, "tryIsValid: answered");
            assertFalse(valid, "tryIsValid: valid");
        }
    }

    /// A well-formed signature counts for its own key's address and for no other, the zero
    /// address included.
    function test_ownKeysSignatureCountsForItsAddressOnly() public {
        (address signer, uint256 pk) = makeAddrAndKey("signer");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, DIGEST);
        bytes memory signature = abi.encodePacked(r, s, v);

        assertTrue(rule.isValid(signer, DIGEST, signature));
        (bool answered, bool valid) = rule.tryIsValid(signer, DIGEST, signature);
        assertTrue(answered);
        assertTrue(valid);

        address[2] memory others = [address(0), makeAddr("other")];
        for (uint256 i = 0; i < others.length; i++) {
            assertFalse(rule.isValid(others[i], DIGEST, signature));
            (answered, valid) = rule.tryIsValid(others[i], DIGEST, signature);
            assertTrue(answered);
            assertFalse(valid);
        }
    }
}
