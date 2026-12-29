// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {AgentReceiverFactory} from "../src/AgentReceiverFactory.sol";
import {CompanyRecord} from "../src/CompanyRecord.sol";
import {LegalBodyFactory} from "../src/LegalBodyFactory.sol";
import {TreasuryRecord} from "../src/TreasuryRecord.sol";
import {IGatewayWallet} from "../src/interfaces/IGatewayWallet.sol";
import {ILegalBodyFactoryReads} from "../src/interfaces/ILegalBodyFactoryReads.sol";

/// @dev The one read of Circle Gateway's wallet that only this script makes: its own number at
///      the Gateway.
interface IGatewayWalletDomain {
    function domain() external view returns (uint32);
}

/// @dev The one read of the legal body factory's owner that only this script makes: the
///      NoviController's `boundTarget`, the only target a selector may be relayed to.
interface IControllerPins {
    function boundTarget(bytes4 selector) external view returns (address);
}

/// @notice Deploys the three treasury contracts a chain has once, in this order: the treasury
///         record on the legal body factory; the Company record on the same factory and that
///         record; and the creator of receiving contracts on that record and Circle's Gateway.
///         A legal body's own receiving contract is created later, by its guardian, through the
///         creator. Arc mainnet and Arc testnet only.
/// @dev    Env of `run`, all nine required:
///           EXPECTED_CHAIN_ID         the chain id the run must be connected to: 5042 (Arc
///                                     mainnet) or 5042002 (Arc testnet)
///           LEGAL_BODY_FACTORY        the legal body factory `DeployMinimal` created on this
///                                     chain, whose record names each guardian
///           COMPANY_RECORD_OWNER      the Company record's owner, a cold key
///           COMPANY_RECORD_CONFIRMER  the Company record's confirmer, a hot key; the zero
///                                     address for none, and the owner alone confirms
///           USDC                      USDC on the connected chain
///           GATEWAY_WALLET            Circle Gateway's wallet contract on the connected chain
///           GATEWAY_MINTER            Circle Gateway's minter contract on the connected chain
///           GATEWAY_DOMAIN            the connected chain's number at the Gateway
///           DEPLOYER                  the account the three creations are sent from; forge
///                                     must hold its key (for example `--account` or `--ledger`)
///
///         Pinned in this file, by chain id, from Circle's published pages and read on both
///         chains on 24 December 2026 (code present, the wallet's `domain()` answers 26, USDC
///         answers six decimals and the symbol USDC):
///                                   Arc mainnet (5042)                          Arc testnet (5042002)
///           USDC            0x3600000000000000000000000000000000000000  0x3600000000000000000000000000000000000000
///           GATEWAY_WALLET  0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE  0x0077777d7EBA4688BDeF3E311b846F25870A19B9
///           GATEWAY_MINTER  0x2222222d7164433c4C09B0b0D809a9b52C04C205  0x0022222ABE238Cc2C7Bb1f21003F0a260052475B
///           GATEWAY_DOMAIN  26                                          26
///         and the ERC-8004 identity registry of each chain, the one `DeployMinimal` pins and
///         binds its factory to.
///
///         `run` refuses a connected chain other than EXPECTED_CHAIN_ID, and a GATEWAY_DOMAIN
///         that does not fit in the 32 bits the creator takes. It refuses a chain with no pins,
///         so any chain but Arc mainnet and Arc testnet, and a USDC, GATEWAY_WALLET,
///         GATEWAY_MINTER or GATEWAY_DOMAIN other than the one pinned for the connected chain.
///         It refuses a LEGAL_BODY_FACTORY that is not shaped as `DeployMinimal` leaves its
///         factory: one whose identity registry is not the registry pinned for the chain, or
///         whose owner is not a contract that pins the legal body creation (`createLegalBody`)
///         to it, as the NoviController does from its constructor. That refuses a contract that
///         is not a factory, a factory on another registry and a factory owned by a key. It does
///         not tell our factory from another one `DeployMinimal` created, by us or by anyone,
///         nor from a contract written to answer these reads: compare LEGAL_BODY_FACTORY with the
///         address in the addresses file before a broadcast. Once the chain id and the size of
///         GATEWAY_DOMAIN are checked, it prints every input, DEPLOYER among them, before any
///         other check, and sends the three creations from DEPLOYER.
///
///         Before any creation, `deploy` refuses inputs that cannot be the factory, the Gateway
///         or USDC: a factory with no code, or one that records a guardian for the zero address
///         or counts it as a legal body; a Gateway wallet or minter with no code; two of USDC,
///         the wallet and the minter at one address; a USDC that does not answer six decimals,
///         asked for its decimals and not for its code, because USDC may be a system address; a
///         wallet whose `availableBalance` or `domain()` reverts; a GATEWAY_DOMAIN other than the
///         wallet's own answer to `domain()`; a zero owner; and a confirmer that is the owner. So
///         a zero factory, wallet, minter, USDC or owner is refused there. `deploy` makes no
///         check of the pins, so a test can drive it with stand-ins on a local chain: the pins
///         are the checks of `run`. Each constructor still refuses what it refuses: the treasury
///         record a zero factory; the Company record a zero factory or record, and a zero owner
///         through OpenZeppelin's `OwnableInvalidOwner`; the creator a zero record, USDC, wallet
///         or minter. A zero confirmer is allowed, and `deploy` allows domain zero, a real
///         Gateway domain, when the wallet answers zero.
///         `deploy` reads every contract back before it returns, so a run whose contracts do
///         not hold the inputs reverts in the local simulation, before anything is sent. After
///         the broadcast, `verify` makes the checks of `run` on the factory and the same
///         read-back again, on the contracts on chain.
///         Arc runs the Osaka rules and Circle's Gateway is built for them, while this project
///         compiles for paris. So `deploy` first sets the rules forge runs the script under to
///         Osaka (`vm.setEvmVersion`). That changes how forge runs the script locally, never
///         what is compiled or sent: the three contracts are the paris build. Without it the
///         read of the Gateway wallet stops in the local simulation.
contract DeployTreasury is Script {
    uint256 internal constant CHAIN_ARC_MAINNET = 5042;
    uint256 internal constant CHAIN_ARC_TESTNET = 5042002;

    /// @dev USDC and Circle Gateway, by chain. The three contracts keep them for life, and the
    ///      checks `deploy` makes on chain do not tell a wrong contract from the right one (EURC
    ///      answers six decimals too), so they are pinned here and the env values must match them.
    address internal constant USDC_ARC_MAINNET = 0x3600000000000000000000000000000000000000;
    address internal constant GATEWAY_WALLET_ARC_MAINNET = 0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE;
    address internal constant GATEWAY_MINTER_ARC_MAINNET = 0x2222222d7164433c4C09B0b0D809a9b52C04C205;
    uint32 internal constant GATEWAY_DOMAIN_ARC_MAINNET = 26;
    address internal constant USDC_ARC_TESTNET = 0x3600000000000000000000000000000000000000;
    address internal constant GATEWAY_WALLET_ARC_TESTNET = 0x0077777d7EBA4688BDeF3E311b846F25870A19B9;
    address internal constant GATEWAY_MINTER_ARC_TESTNET = 0x0022222ABE238Cc2C7Bb1f21003F0a260052475B;
    uint32 internal constant GATEWAY_DOMAIN_ARC_TESTNET = 26;
    /// @dev The ERC-8004 identity registry, by chain: the one `DeployMinimal` pins and binds its
    ///      factory to, the same two values.
    address internal constant REGISTRY_ARC_MAINNET = 0x8004A169FB4a3325136EB29fA0ceB6D2e539a432;
    address internal constant REGISTRY_ARC_TESTNET = 0x8004A818BFB912233c491871b3d84c89A494BD9e;

    /// @dev The three contracts, as `deploy` created them.
    struct Deployment {
        TreasuryRecord treasuryRecord;
        CompanyRecord companyRecord;
        AgentReceiverFactory receiverFactory;
    }

    /// @dev The seven inputs of `deploy`, kept together for its read-back.
    struct Inputs {
        address legalBodyFactory;
        address companyRecordOwner;
        address companyRecordConfirmer;
        address usdc;
        address gatewayWallet;
        address gatewayMinter;
        uint32 gatewayDomain;
    }

    /// @dev What this script pins for one chain.
    struct Pinned {
        address usdc;
        address gatewayWallet;
        address gatewayMinter;
        uint32 gatewayDomain;
        address identityRegistry;
    }

    /// @notice Checks that the run is connected to EXPECTED_CHAIN_ID, reads the seven inputs of
    ///         `deploy` and DEPLOYER from the environment, prints them, refuses inputs other than
    ///         the ones pinned for the connected chain and a factory not shaped as `DeployMinimal`
    ///         leaves it, and deploys the three contracts from DEPLOYER.
    function run() external returns (Deployment memory d) {
        require(block.chainid == vm.envUint("EXPECTED_CHAIN_ID"), "EXPECTED_CHAIN_ID is not the connected chain");
        uint256 domain = vm.envUint("GATEWAY_DOMAIN");
        require(domain <= type(uint32).max, "GATEWAY_DOMAIN does not fit in 32 bits");
        Inputs memory c = Inputs({
            legalBodyFactory: vm.envAddress("LEGAL_BODY_FACTORY"),
            companyRecordOwner: vm.envAddress("COMPANY_RECORD_OWNER"),
            companyRecordConfirmer: vm.envAddress("COMPANY_RECORD_CONFIRMER"),
            usdc: vm.envAddress("USDC"),
            gatewayWallet: vm.envAddress("GATEWAY_WALLET"),
            gatewayMinter: vm.envAddress("GATEWAY_MINTER"),
            // Safe: the require above bounds `domain` to 32 bits.
            // forge-lint: disable-next-line(unsafe-typecast)
            gatewayDomain: uint32(domain)
        });
        address deployer = vm.envAddress("DEPLOYER");
        // Printed before the pins are checked and before the deploy, so a dry run on the right
        // chain shows every input before one of them is refused or anything is sent.
        _printInputs(c, deployer);
        _requirePinned(c);
        vm.startBroadcast(deployer);
        d = deploy(
            c.legalBodyFactory,
            c.companyRecordOwner,
            c.companyRecordConfirmer,
            c.usdc,
            c.gatewayWallet,
            c.gatewayMinter,
            c.gatewayDomain
        );
        vm.stopBroadcast();
        _printAddresses(d, deployer);
    }

    /// @notice The read-back after the broadcast. Makes the checks of `run` on the factory again,
    ///         then every post-condition of `deploy` on the three contracts on the connected
    ///         chain, reading nothing but their state. The success line of a run comes from the
    ///         local simulation, before anything is sent; this is the check of what is on chain.
    ///         USDC and the Gateway are the ones pinned for the connected chain. Env: the values
    ///         the run was given for LEGAL_BODY_FACTORY, COMPANY_RECORD_OWNER,
    ///         COMPANY_RECORD_CONFIRMER and DEPLOYER.
    function verify(address treasuryRecord, address companyRecord, address receiverFactory) external view {
        Pinned memory p = _pinned(block.chainid);
        Inputs memory c = Inputs({
            legalBodyFactory: vm.envAddress("LEGAL_BODY_FACTORY"),
            companyRecordOwner: vm.envAddress("COMPANY_RECORD_OWNER"),
            companyRecordConfirmer: vm.envAddress("COMPANY_RECORD_CONFIRMER"),
            usdc: p.usdc,
            gatewayWallet: p.gatewayWallet,
            gatewayMinter: p.gatewayMinter,
            gatewayDomain: p.gatewayDomain
        });
        _requirePinned(c);
        Deployment memory d = Deployment({
            treasuryRecord: TreasuryRecord(treasuryRecord),
            companyRecord: CompanyRecord(companyRecord),
            receiverFactory: AgentReceiverFactory(receiverFactory)
        });
        _requirePostConditions(d, c, vm.envAddress("DEPLOYER"));
        console2.log("Post-conditions hold on the deployed contracts");
    }

    /// @notice The deploy itself, apart from the reading of the environment, so a test can drive
    ///         it with explicit inputs. Refuses inputs that cannot be the factory, the Gateway or
    ///         USDC (see the contract's notes), then creates the treasury record, then the Company
    ///         record, then the creator of receiving contracts, and reverts unless each one holds
    ///         the inputs.
    function deploy(
        address legalBodyFactory,
        address companyRecordOwner,
        address companyRecordConfirmer,
        address usdc,
        address gatewayWallet,
        address gatewayMinter,
        uint32 gatewayDomain
    ) public returns (Deployment memory d) {
        Inputs memory c = Inputs({
            legalBodyFactory: legalBodyFactory,
            companyRecordOwner: companyRecordOwner,
            companyRecordConfirmer: companyRecordConfirmer,
            usdc: usdc,
            gatewayWallet: gatewayWallet,
            gatewayMinter: gatewayMinter,
            gatewayDomain: gatewayDomain
        });
        // Arc runs the Osaka rules, and Circle's Gateway wallet is built for them: its code uses
        // PUSH0. This project compiles for paris, and forge would also run the reads below under
        // paris, where the wallet's code cannot run. This line sets the rules forge runs this
        // script under, not the rules the contracts are compiled for: the three contracts
        // created below are the paris build, unchanged.
        vm.setEvmVersion("osaka");
        // The inputs, before any creation: the record and every receiving contract are tied to
        // them for life.
        require(legalBodyFactory.code.length != 0, "LEGAL_BODY_FACTORY has no code");
        (address none,,) = ILegalBodyFactoryReads(legalBodyFactory).bodyRecord(address(0));
        require(none == address(0), "LEGAL_BODY_FACTORY does not answer as the factory");
        require(
            !ILegalBodyFactoryReads(legalBodyFactory).isLegalBody(address(0)),
            "LEGAL_BODY_FACTORY does not answer as the factory"
        );
        require(gatewayWallet.code.length != 0 && gatewayMinter.code.length != 0, "a Gateway address has no code");
        require(
            gatewayWallet != gatewayMinter && usdc != gatewayWallet && usdc != gatewayMinter,
            "two inputs are one address"
        );
        require(IERC20Metadata(usdc).decimals() == 6, "USDC does not answer six decimals");
        IGatewayWallet(gatewayWallet).availableBalance(usdc, address(0)); // must not revert
        require(
            IGatewayWalletDomain(gatewayWallet).domain() == gatewayDomain,
            "GATEWAY_DOMAIN is not the Gateway wallet's own"
        );
        require(companyRecordOwner != address(0), "COMPANY_RECORD_OWNER is zero");
        require(companyRecordConfirmer != companyRecordOwner, "the confirmer is the owner");

        d.treasuryRecord = new TreasuryRecord(c.legalBodyFactory);
        d.companyRecord = new CompanyRecord(
            c.legalBodyFactory, address(d.treasuryRecord), c.companyRecordOwner, c.companyRecordConfirmer
        );
        d.receiverFactory = new AgentReceiverFactory(
            address(d.treasuryRecord), c.usdc, c.gatewayWallet, c.gatewayMinter, c.gatewayDomain
        );
        _requirePostConditions(d, c, _deployer());
    }

    /// @dev The account the three creations come from: the account a run broadcasts with, or
    ///      this script itself when no broadcast is on, as when a test calls `deploy`.
    function _deployer() internal view returns (address) {
        (VmSafe.CallerMode mode, address sender,) = vm.readCallers();
        if (mode == VmSafe.CallerMode.Broadcast || mode == VmSafe.CallerMode.RecurrentBroadcast) return sender;
        return address(this);
    }

    /// @dev What this script pins for `chainId`: all zero for a chain it pins nothing for.
    function _pinned(uint256 chainId) internal pure returns (Pinned memory p) {
        if (chainId == CHAIN_ARC_MAINNET) {
            p = Pinned({
                usdc: USDC_ARC_MAINNET,
                gatewayWallet: GATEWAY_WALLET_ARC_MAINNET,
                gatewayMinter: GATEWAY_MINTER_ARC_MAINNET,
                gatewayDomain: GATEWAY_DOMAIN_ARC_MAINNET,
                identityRegistry: REGISTRY_ARC_MAINNET
            });
        } else if (chainId == CHAIN_ARC_TESTNET) {
            p = Pinned({
                usdc: USDC_ARC_TESTNET,
                gatewayWallet: GATEWAY_WALLET_ARC_TESTNET,
                gatewayMinter: GATEWAY_MINTER_ARC_TESTNET,
                gatewayDomain: GATEWAY_DOMAIN_ARC_TESTNET,
                identityRegistry: REGISTRY_ARC_TESTNET
            });
        }
    }

    /// @dev The checks `run` makes on top of `deploy`'s, and `verify` makes again: the connected
    ///      chain has pins; USDC, the Gateway wallet, the Gateway minter and the Gateway domain
    ///      are the ones pinned for it; and the factory is shaped as `DeployMinimal` leaves it.
    function _requirePinned(Inputs memory c) internal view {
        Pinned memory p = _pinned(block.chainid);
        require(p.usdc != address(0), "no USDC or Gateway address is pinned for this chain");
        require(c.usdc == p.usdc, "USDC is not the address pinned for this chain");
        require(c.gatewayWallet == p.gatewayWallet, "GATEWAY_WALLET is not the address pinned for this chain");
        require(c.gatewayMinter == p.gatewayMinter, "GATEWAY_MINTER is not the address pinned for this chain");
        require(c.gatewayDomain == p.gatewayDomain, "GATEWAY_DOMAIN is not the domain pinned for this chain");
        _requireDeployMinimalShape(c.legalBodyFactory, p.identityRegistry);
    }

    /// @dev `factory` is shaped as `DeployMinimal` leaves its factory: its identity registry is
    ///      `registry`, the one pinned for the connected chain, and its owner is a contract that
    ///      pins the legal body creation to it, as the NoviController does from its constructor.
    ///      An address with no answer to one of these reads reverts here with no data. These reads
    ///      do not prove that the factory is the one in the addresses file: another factory created
    ///      by `DeployMinimal` answers them the same way, and so does a contract written to answer
    ///      them.
    function _requireDeployMinimalShape(address factory, address registry) internal view {
        require(factory.code.length != 0, "LEGAL_BODY_FACTORY has no code");
        require(
            address(LegalBodyFactory(factory).identityRegistry()) == registry,
            "LEGAL_BODY_FACTORY's identity registry is not the registry pinned for this chain"
        );
        address owner = LegalBodyFactory(factory).owner();
        require(owner.code.length != 0, "LEGAL_BODY_FACTORY's owner has no code");
        require(
            IControllerPins(owner).boundTarget(LegalBodyFactory.createLegalBody.selector) == factory,
            "LEGAL_BODY_FACTORY's owner does not pin createLegalBody to it"
        );
    }

    /// @dev Each contract holds the inputs it was given, and the values its constructor sets that
    ///      can be read: the treasury record's EIP-712 name and version, and no pending owner on
    ///      the Company record. The treasury record and the creator both read the factory the
    ///      inputs name, so the creator's receiving contracts and the Company record read
    ///      guardians from the same place the treasury record does.
    function _requirePostConditions(Deployment memory d, Inputs memory c, address deployer) internal view {
        TreasuryRecord record = d.treasuryRecord;
        require(address(record.factory()) == c.legalBodyFactory, "TreasuryRecord: factory is not LEGAL_BODY_FACTORY");
        // The name and the version of the EIP-712 domain every signature on the record names. The
        // chain id and the address in that domain are not read back: `eip712Domain` answers the
        // chain and the address it runs on, and OpenZeppelin builds the domain again when they
        // differ from the ones its constructor kept.
        (, string memory name, string memory version,,,,) = record.eip712Domain();
        require(
            keccak256(bytes(name)) == keccak256("Novi Corpus Treasury Record")
                && keccak256(bytes(version)) == keccak256("1"),
            "TreasuryRecord: the EIP-712 name or version is not the record's"
        );

        CompanyRecord companies = d.companyRecord;
        require(address(companies.factory()) == c.legalBodyFactory, "CompanyRecord: factory is not LEGAL_BODY_FACTORY");
        require(address(companies.treasuryRecord()) == address(record), "CompanyRecord: not the new treasury record");
        require(companies.owner() == c.companyRecordOwner, "CompanyRecord: owner is not COMPANY_RECORD_OWNER");
        require(companies.pendingOwner() == address(0), "CompanyRecord: an ownership handover is pending");
        // Implied by the line before today; kept as a guard against a later change to CompanyRecord.
        require(
            c.companyRecordOwner == deployer || companies.owner() != deployer,
            "CompanyRecord: the deployer is the owner, and was not given as COMPANY_RECORD_OWNER"
        );
        require(
            companies.confirmer() == c.companyRecordConfirmer,
            "CompanyRecord: confirmer is not COMPANY_RECORD_CONFIRMER"
        );

        AgentReceiverFactory receivers = d.receiverFactory;
        require(address(receivers.record()) == address(record), "AgentReceiverFactory: not the new treasury record");
        require(
            address(receivers.legalBodyFactory()) == c.legalBodyFactory,
            "AgentReceiverFactory: legal body factory is not LEGAL_BODY_FACTORY"
        );
        require(receivers.usdc() == c.usdc, "AgentReceiverFactory: usdc is not USDC");
        require(receivers.gatewayWallet() == c.gatewayWallet, "AgentReceiverFactory: wallet is not GATEWAY_WALLET");
        require(receivers.gatewayMinter() == c.gatewayMinter, "AgentReceiverFactory: minter is not GATEWAY_MINTER");
        require(receivers.gatewayDomain() == c.gatewayDomain, "AgentReceiverFactory: domain is not GATEWAY_DOMAIN");
    }

    /// @dev Prints the inputs, so the operator checks them before a broadcast.
    function _printInputs(Inputs memory c, address deployer) internal view {
        console2.log("Inputs:");
        console2.log("  chain id (connected):", block.chainid);
        console2.log("  DEPLOYER, the account the three creations are sent from:", deployer);
        console2.log("  LEGAL_BODY_FACTORY, compare with the addresses file:", c.legalBodyFactory);
        console2.log("  COMPANY_RECORD_OWNER, compare with the cold key's screen:", c.companyRecordOwner);
        console2.log("  COMPANY_RECORD_CONFIRMER:", c.companyRecordConfirmer);
        console2.log("  USDC:", c.usdc);
        console2.log("  GATEWAY_WALLET:", c.gatewayWallet);
        console2.log("  GATEWAY_MINTER:", c.gatewayMinter);
        console2.log("  GATEWAY_DOMAIN:", uint256(c.gatewayDomain));
    }

    /// @dev Prints the three addresses, the account they are created from, and how to read them
    ///      back after the broadcast.
    function _printAddresses(Deployment memory d, address deployer) internal pure {
        console2.log("All post-conditions hold in the local simulation. Addresses:");
        console2.log("  TreasuryRecord:", address(d.treasuryRecord));
        console2.log("  CompanyRecord:", address(d.companyRecord));
        console2.log("  AgentReceiverFactory:", address(d.receiverFactory));
        console2.log("  created by DEPLOYER:", deployer);
        console2.log(
            "After the broadcast, read them back on chain: verify(address,address,address), these three in order."
        );
    }
}
