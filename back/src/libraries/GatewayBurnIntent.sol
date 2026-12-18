// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title GatewayBurnIntent
/// @notice Circle Gateway's request to take money out of a Gateway balance, a "burn intent", and
///         the EIP-712 digest of it that the Gateway asks the balance's signer to approve.
/// @dev    Field for field, the encoding of the test contract whose requests Circle accepted on
///         Arc testnet on 17 December 2026. The signing domain has a name and a version only,
///         {name: "GatewayWallet", version: "1"}, with no chain id and no verifying contract.
///         Addresses travel as 32-byte words, the address in the low 20 bytes.
library GatewayBurnIntent {
    /// What a request moves: from which Gateway domain, contract, token, balance (the depositor)
    /// and signer; to which domain, contract, token and recipient; who alone may finish it (zero
    /// for anyone); how much; a salt that tells two requests apart; and data for a hook.
    struct TransferSpec {
        uint32 version;
        uint32 sourceDomain;
        uint32 destinationDomain;
        bytes32 sourceContract;
        bytes32 destinationContract;
        bytes32 sourceToken;
        bytes32 destinationToken;
        bytes32 sourceDepositor;
        bytes32 destinationRecipient;
        bytes32 sourceSigner;
        bytes32 destinationCaller;
        uint256 value;
        bytes32 salt;
        bytes hookData;
    }

    /// A transfer spec, with the block height that limits when it may be used and the most fee
    /// it may pay.
    struct BurnIntent {
        uint256 maxBlockHeight;
        uint256 maxFee;
        TransferSpec spec;
    }

    bytes32 internal constant TRANSFER_SPEC_TYPEHASH = keccak256(
        "TransferSpec(uint32 version,uint32 sourceDomain,uint32 destinationDomain,bytes32 sourceContract,bytes32 destinationContract,bytes32 sourceToken,bytes32 destinationToken,bytes32 sourceDepositor,bytes32 destinationRecipient,bytes32 sourceSigner,bytes32 destinationCaller,uint256 value,bytes32 salt,bytes hookData)"
    );
    bytes32 internal constant BURN_INTENT_TYPEHASH = keccak256(
        "BurnIntent(uint256 maxBlockHeight,uint256 maxFee,TransferSpec spec)TransferSpec(uint32 version,uint32 sourceDomain,uint32 destinationDomain,bytes32 sourceContract,bytes32 destinationContract,bytes32 sourceToken,bytes32 destinationToken,bytes32 sourceDepositor,bytes32 destinationRecipient,bytes32 sourceSigner,bytes32 destinationCaller,uint256 value,bytes32 salt,bytes hookData)"
    );
    bytes32 internal constant DOMAIN_SEPARATOR = keccak256(
        abi.encode(keccak256("EIP712Domain(string name,string version)"), keccak256("GatewayWallet"), keccak256("1"))
    );

    /// @notice The Gateway's EIP-712 digest of `intent`: the digest its signer approves.
    function digest(BurnIntent memory intent) internal pure returns (bytes32) {
        bytes32 structHash =
            // forge-lint: disable-next-line(asm-keccak256)
            keccak256(abi.encode(BURN_INTENT_TYPEHASH, intent.maxBlockHeight, intent.maxFee, _specHash(intent.spec)));
        // forge-lint: disable-next-line(asm-keccak256)
        return keccak256(abi.encodePacked(hex"1901", DOMAIN_SEPARATOR, structHash));
    }

    /// @dev The EIP-712 hash of a transfer spec. Its fifteen words are encoded in two halves and
    ///      joined, which gives the same bytes as one `abi.encode` of all fifteen; the halves keep
    ///      the compiler's stack small. The hook data enters as its `keccak256`, as EIP-712 encodes
    ///      a `bytes` field.
    function _specHash(TransferSpec memory s) private pure returns (bytes32) {
        // forge-lint: disable-start(asm-keccak256)
        return keccak256(
            bytes.concat(
                abi.encode(
                    TRANSFER_SPEC_TYPEHASH,
                    s.version,
                    s.sourceDomain,
                    s.destinationDomain,
                    s.sourceContract,
                    s.destinationContract,
                    s.sourceToken,
                    s.destinationToken
                ),
                abi.encode(
                    s.sourceDepositor,
                    s.destinationRecipient,
                    s.sourceSigner,
                    s.destinationCaller,
                    s.value,
                    s.salt,
                    keccak256(s.hookData)
                )
            )
        );
        // forge-lint: disable-end(asm-keccak256)
    }
}
