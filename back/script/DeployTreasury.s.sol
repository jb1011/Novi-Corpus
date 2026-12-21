// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {AgentReceiverFactory} from "../src/AgentReceiverFactory.sol";
import {CompanyRecord} from "../src/CompanyRecord.sol";
import {TreasuryRecord} from "../src/TreasuryRecord.sol";
import {IGatewayWallet} from "../src/interfaces/IGatewayWallet.sol";
import {ILegalBodyFactoryReads} from "../src/interfaces/ILegalBodyFactoryReads.sol";

/// @dev The one read of Circle Gateway's wallet that only this script makes: its own number at
///      the Gateway.
interface IGatewayWalletDomain {
    function domain() external view returns (uint32);
}

/// @notice Deploys the three treasury contracts a chain has once, in this order: the treasury
///         record on the legal body factory; the Company record on the same factory and that
///         record; and the creator of receiving contracts on that record and Circle's Gateway.
///         A legal body's own receiving contract is created later, by its guardian, through the
///         creator.
/// @dev    Env, all eight required:
///           EXPECTED_CHAIN_ID         the chain id the run must be connected to
///           LEGAL_BODY_FACTORY        the legal body factory whose record names each guardian
///           COMPANY_RECORD_OWNER      the Company record's owner, a cold key
///           COMPANY_RECORD_CONFIRMER  the Company record's confirmer, a hot key; the zero
///                                     address for none, and the owner alone confirms
///           USDC                      USDC on the connected chain
///           GATEWAY_WALLET            Circle Gateway's wallet contract on the connected chain
///           GATEWAY_MINTER            Circle Gateway's minter contract on the connected chain
///           GATEWAY_DOMAIN            the connected chain's number at the Gateway
///
///         The values known when this script was written, each to be checked again at deploy
///         time and never trusted from this file:
///           USDC            0x3600000000000000000000000000000000000000
///           GATEWAY_DOMAIN  26
///           testnet  GATEWAY_WALLET 0x0077777d7EBA4688BDeF3E311b846F25870A19B9
///                    GATEWAY_MINTER 0x0022222ABE238Cc2C7Bb1f21003F0a260052475B
///           mainnet  GATEWAY_WALLET 0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE
///                    GATEWAY_MINTER 0x2222222d7164433c4C09B0b0D809a9b52C04C205
///
///         `run` refuses a connected chain other than EXPECTED_CHAIN_ID, and a GATEWAY_DOMAIN
///         that does not fit in the 32 bits the creator takes. Before any creation, `deploy`
///         refuses inputs that cannot be the factory, the Gateway or USDC: a factory with no
///         code, or one that records a guardian for the zero address or counts it as a legal
///         body; a Gateway wallet or minter with no code; two of USDC, the wallet and the minter
///         at one address; a USDC that does not answer six decimals, asked for its decimals and
///         not for its code, because USDC may be a system address; a wallet whose
///         `availableBalance` or `domain()` reverts; a GATEWAY_DOMAIN other than the wallet's
///         own answer to `domain()`; a zero owner; and a confirmer that is the owner. So a zero
///         factory, wallet, minter, USDC or owner is refused there. These checks do not prove
///         that the inputs are the right ones: the Gateway domain is compared with the answer of
///         the wallet given, which proves it right only if that wallet is Circle's. Compare each
///         input with the values above before a broadcast. Each constructor still refuses what it
///         refuses: the treasury record a zero factory; the Company record a zero factory or
///         record, and a zero owner through OpenZeppelin's `OwnableInvalidOwner`; the creator a
///         zero record, USDC, wallet or minter. A zero confirmer is allowed, and so is domain
///         zero, a real Gateway domain, when the wallet answers zero.
///         `deploy` reads every contract back before it returns, so a run whose contracts do
///         not hold the inputs reverts in the local simulation, before anything is sent.
///         Arc runs the Osaka rules and Circle's Gateway is built for them, while this project
///         compiles for paris. So `deploy` first sets the rules forge runs the script under to
///         Osaka (`vm.setEvmVersion`). That changes how forge runs the script locally, never
///         what is compiled or sent: the three contracts are the paris build. Without it the
///         read of the Gateway wallet stops in the local simulation.
contract DeployTreasury is Script {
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

    /// @notice Checks that the run is connected to EXPECTED_CHAIN_ID, reads the seven inputs of
    ///         `deploy` from the environment, prints them, and deploys the three contracts from
    ///         the account the run broadcasts with.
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
        // Printed before the deploy, so a dry run shows every input before anything is sent.
        _printInputs(c);
        vm.startBroadcast();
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
        _printAddresses(d);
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

    /// @dev Each contract holds the inputs it was given. The treasury record and the creator
    ///      both read the factory the inputs name, so the creator's receiving contracts and the
    ///      Company record read guardians from the same place the treasury record does.
    function _requirePostConditions(Deployment memory d, Inputs memory c, address deployer) internal view {
        TreasuryRecord record = d.treasuryRecord;
        require(address(record.factory()) == c.legalBodyFactory, "TreasuryRecord: factory is not LEGAL_BODY_FACTORY");

        CompanyRecord companies = d.companyRecord;
        require(address(companies.factory()) == c.legalBodyFactory, "CompanyRecord: factory is not LEGAL_BODY_FACTORY");
        require(address(companies.treasuryRecord()) == address(record), "CompanyRecord: not the new treasury record");
        require(companies.owner() == c.companyRecordOwner, "CompanyRecord: owner is not COMPANY_RECORD_OWNER");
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
    function _printInputs(Inputs memory c) internal view {
        console2.log("Inputs:");
        console2.log("  chain id (connected):", block.chainid);
        console2.log("  LEGAL_BODY_FACTORY:", c.legalBodyFactory);
        console2.log("  COMPANY_RECORD_OWNER, compare with the cold key's screen:", c.companyRecordOwner);
        console2.log("  COMPANY_RECORD_CONFIRMER:", c.companyRecordConfirmer);
        console2.log("  USDC:", c.usdc);
        console2.log("  GATEWAY_WALLET:", c.gatewayWallet);
        console2.log("  GATEWAY_MINTER:", c.gatewayMinter);
        console2.log("  GATEWAY_DOMAIN:", uint256(c.gatewayDomain));
    }

    /// @dev Prints the three addresses.
    function _printAddresses(Deployment memory d) internal pure {
        console2.log("All post-conditions hold in the local simulation. Addresses:");
        console2.log("  TreasuryRecord:", address(d.treasuryRecord));
        console2.log("  CompanyRecord:", address(d.companyRecord));
        console2.log("  AgentReceiverFactory:", address(d.receiverFactory));
    }
}
