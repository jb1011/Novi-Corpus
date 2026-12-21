// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {VmSafe} from "forge-std/Vm.sol";
import {DeployTreasury} from "../script/DeployTreasury.s.sol";
import {AgentReceiverFactory} from "../src/AgentReceiverFactory.sol";
import {TreasuryRecord} from "../src/TreasuryRecord.sol";
import {LegalBodyFactoryTestBase} from "./LegalBodyFactory.t.sol";
import {MockGatewayWallet} from "./mocks/MockGatewayWallet.sol";
import {MockMisbehaving} from "./mocks/MockMisbehaving.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

/// @dev A contract with the factory's two reads that answers them wrongly for the zero address:
///      it records `guardian_` for every address, and counts every address as a legal body when
///      `counts_` is set.
contract LookAlikeFactory {
    address internal immutable guardian_;
    bool internal immutable counts_;

    constructor(address guardian, bool counts) {
        guardian_ = guardian;
        counts_ = counts;
    }

    function bodyRecord(address) external view returns (address guardian, uint64 delay, uint32 version) {
        return (guardian_, 0, 0);
    }

    function isLegalBody(address) external view returns (bool) {
        return counts_;
    }
}

/// @dev The Gateway wallet stand-in that also answers the wallet's own number at the Gateway,
///      `domain()`, as Circle's wallet does. The number is held in the code, so a copy of the
///      code elsewhere answers the same number.
contract MockGatewayWalletWithDomain is MockGatewayWallet {
    uint32 public immutable domain;

    constructor(address token_, uint256 delay_, uint32 domain_) MockGatewayWallet(token_, delay_) {
        domain = domain_;
    }
}

/// @dev The deploy script's `deploy`, driven with explicit inputs on the real legal body factory.
///      With no broadcast on, the three creations come from the script contract itself, which is
///      then the deployer. One test drives `run` too, from inputs it sets in the environment.
contract DeployTreasuryTest is LegalBodyFactoryTestBase {
    /// @dev Arc's number at the Gateway.
    uint32 internal constant DOMAIN = 26;

    DeployTreasury internal script;
    MockUSDC internal usdc;
    MockGatewayWalletWithDomain internal gatewayWallet;
    address internal gatewayMinter = makeAddr("gatewayMinter");
    /// @dev The Company record's owner and confirmer.
    address internal cold = makeAddr("cold");
    address internal hot = makeAddr("hot");

    function setUp() public override {
        super.setUp();
        script = new DeployTreasury();
        usdc = new MockUSDC();
        // The wallet answers DOMAIN, the domain the tests deploy with.
        gatewayWallet = new MockGatewayWalletWithDomain(address(usdc), 1_000, DOMAIN);
        // The creator only keeps the minter's address and never calls it here. One byte of code
        // there passes the script's check that a Gateway address has code.
        vm.etch(gatewayMinter, hex"00");
    }

    /// @dev The script's deploy with the fixture's inputs, the owner, the confirmer and the
    ///      domain given.
    function _deploy(address owner_, address confirmer_, uint32 domain)
        internal
        returns (DeployTreasury.Deployment memory)
    {
        return script.deploy(
            address(factory), owner_, confirmer_, address(usdc), address(gatewayWallet), gatewayMinter, domain
        );
    }

    /// @dev Each contract of `d` holds the inputs, read back from outside the script.
    function _assertDeployment(DeployTreasury.Deployment memory d, address owner_, address confirmer_, uint32 domain)
        internal
        view
    {
        assertEq(address(d.treasuryRecord.factory()), address(factory), "TreasuryRecord: factory");

        assertEq(address(d.companyRecord.factory()), address(factory), "CompanyRecord: factory");
        assertEq(address(d.companyRecord.treasuryRecord()), address(d.treasuryRecord), "CompanyRecord: record");
        assertEq(d.companyRecord.owner(), owner_, "CompanyRecord: owner");
        assertEq(d.companyRecord.pendingOwner(), address(0), "CompanyRecord: no pending owner");
        assertEq(d.companyRecord.confirmer(), confirmer_, "CompanyRecord: confirmer");

        assertEq(address(d.receiverFactory.record()), address(d.treasuryRecord), "AgentReceiverFactory: record");
        assertEq(address(d.receiverFactory.legalBodyFactory()), address(factory), "AgentReceiverFactory: factory");
        assertEq(d.receiverFactory.usdc(), address(usdc), "AgentReceiverFactory: usdc");
        assertEq(d.receiverFactory.gatewayWallet(), address(gatewayWallet), "AgentReceiverFactory: wallet");
        assertEq(d.receiverFactory.gatewayMinter(), gatewayMinter, "AgentReceiverFactory: minter");
        assertEq(d.receiverFactory.gatewayDomain(), domain, "AgentReceiverFactory: domain");
    }

    /// @dev The script's deploy with these inputs, the fixture's owner, confirmer and domain.
    function _deployWith(address factory_, address usdc_, address wallet_, address minter_)
        internal
        returns (DeployTreasury.Deployment memory)
    {
        return script.deploy(factory_, cold, hot, usdc_, wallet_, minter_, DOMAIN);
    }

    /// @dev `deploy` with these inputs, and the fixture's owner, confirmer and domain, reverts
    ///      with no data: a read the script makes of an address that cannot answer it fails
    ///      before a check of the script's own can name it.
    function _assertDeployRevertsWithNoData(address factory_, address usdc_, address wallet_, address minter_)
        internal
    {
        (bool ok, bytes memory data) = address(script).call(
            abi.encodeCall(DeployTreasury.deploy, (factory_, cold, hot, usdc_, wallet_, minter_, DOMAIN))
        );
        assertFalse(ok, "deploy reverts");
        assertEq(data.length, 0, "with no data");
    }

    /// @dev Where the script's next creation lands, `offset` creations from now.
    function _nextCreation(uint256 offset) internal view returns (address) {
        return vm.computeCreateAddress(address(script), vm.getNonce(address(script)) + offset);
    }

    // ------------------------------------------------------------------
    // The deploy and its read-back
    // ------------------------------------------------------------------

    function test_deploy_eachContractHoldsTheInputs() public {
        DeployTreasury.Deployment memory d = _deploy(cold, hot, DOMAIN);
        _assertDeployment(d, cold, hot, DOMAIN);
        assertTrue(d.companyRecord.owner() != address(script), "the deployer is not the owner");
    }

    /// The treasury record first, then the Company record, then the creator: the script's three
    /// creations in turn.
    function test_deploy_createsInOrder() public {
        address first = _nextCreation(0);
        address second = _nextCreation(1);
        address third = _nextCreation(2);
        DeployTreasury.Deployment memory d = _deploy(cold, hot, DOMAIN);
        assertEq(address(d.treasuryRecord), first, "the treasury record first");
        assertEq(address(d.companyRecord), second, "the Company record second");
        assertEq(address(d.receiverFactory), third, "the creator third");
    }

    /// The deployer is the owner only when it is the owner given.
    function test_deploy_deployerIsTheOwnerWhenGivenAsTheOwner() public {
        DeployTreasury.Deployment memory d = _deploy(address(script), hot, DOMAIN);
        _assertDeployment(d, address(script), hot, DOMAIN);
    }

    /// A zero confirmer is allowed: there is none, and the owner alone confirms.
    function test_deploy_zeroConfirmerDeploys() public {
        DeployTreasury.Deployment memory d = _deploy(cold, address(0), DOMAIN);
        _assertDeployment(d, cold, address(0), DOMAIN);
    }

    /// Domain zero is a real Gateway domain, so it is not refused when the wallet answers zero.
    function test_deploy_zeroDomainDeploys() public {
        gatewayWallet = new MockGatewayWalletWithDomain(address(usdc), 1_000, 0);
        DeployTreasury.Deployment memory d = _deploy(cold, hot, 0);
        _assertDeployment(d, cold, hot, 0);
    }

    /// Circle's Gateway wallet on Arc is built for newer rules than this project compiles for:
    /// its code uses PUSH0. A wallet whose code does (it answers 26 to every call) cannot be
    /// read under the rules this suite starts with. `deploy` reads it all the same, because it
    /// first sets the rules the script runs under to Osaka.
    function test_deploy_readsAWalletWhoseCodeUsesPush0() public {
        address wallet = makeAddr("push0Wallet");
        // PUSH1 26, PUSH0, MSTORE, PUSH1 32, PUSH0, RETURN
        vm.etch(wallet, hex"601a5f5260205ff3");
        // A call that stops at an instruction the rules do not know burns all the gas it was
        // given: give it little.
        (bool readBefore,) = wallet.staticcall{gas: 100_000}(abi.encodeWithSignature("domain()"));
        assertFalse(readBefore, "the suite starts under rules where this wallet's code cannot run");

        DeployTreasury.Deployment memory d =
            script.deploy(address(factory), cold, hot, address(usdc), wallet, gatewayMinter, DOMAIN);

        assertEq(vm.getEvmVersion(), "osaka", "deploy set the rules the script runs under");
        assertEq(d.receiverFactory.gatewayWallet(), wallet, "the creator holds the wallet");
        assertEq(d.receiverFactory.gatewayDomain(), DOMAIN, "and the domain the wallet answered");
        (bool readAfter, bytes memory answer) = wallet.staticcall(abi.encodeWithSignature("domain()"));
        assertTrue(readAfter, "the wallet's code runs now");
        assertEq(abi.decode(answer, (uint256)), DOMAIN, "and answers 26");
    }

    // ------------------------------------------------------------------
    // The run, from the environment
    // ------------------------------------------------------------------

    /// `run` reads the eight inputs from the environment and deploys with them, refuses a
    /// GATEWAY_DOMAIN that does not fit in 32 bits with its own message, refuses a connected
    /// chain that is not EXPECTED_CHAIN_ID with its own message, and reverts when
    /// EXPECTED_CHAIN_ID is missing, its value empty, with the other seven set. The four cases are
    /// in this one test because the environment is shared by every test running at the same
    /// time; the test ends with EXPECTED_CHAIN_ID set to empty. Under `forge test` the broadcast
    /// records nothing and sends nothing.
    function test_run_readsTheEnvironmentAndRefusesADomainOver32BitsAndAnotherChain() public {
        vm.setEnv("EXPECTED_CHAIN_ID", vm.toString(block.chainid));
        vm.setEnv("LEGAL_BODY_FACTORY", vm.toString(address(factory)));
        vm.setEnv("COMPANY_RECORD_OWNER", vm.toString(cold));
        vm.setEnv("COMPANY_RECORD_CONFIRMER", vm.toString(hot));
        vm.setEnv("USDC", vm.toString(address(usdc)));
        vm.setEnv("GATEWAY_WALLET", vm.toString(address(gatewayWallet)));
        vm.setEnv("GATEWAY_MINTER", vm.toString(gatewayMinter));
        vm.setEnv("GATEWAY_DOMAIN", vm.toString(uint256(DOMAIN)));
        DeployTreasury.Deployment memory d = script.run();
        _assertDeployment(d, cold, hot, DOMAIN);

        vm.setEnv("GATEWAY_DOMAIN", "4294967296");
        vm.expectRevert(bytes("GATEWAY_DOMAIN does not fit in 32 bits"));
        script.run();

        vm.setEnv("GATEWAY_DOMAIN", vm.toString(uint256(DOMAIN)));
        vm.setEnv("EXPECTED_CHAIN_ID", vm.toString(block.chainid + 1));
        vm.expectRevert(bytes("EXPECTED_CHAIN_ID is not the connected chain"));
        script.run();

        // EXPECTED_CHAIN_ID missing: `vm.envUint` reverts on an empty value, before anything is
        // read or created. The other seven are still set. A reverted `run()` leaves nothing behind.
        vm.setEnv("EXPECTED_CHAIN_ID", "");
        assertEq(vm.envString("LEGAL_BODY_FACTORY"), vm.toString(address(factory)), "the other names are set");
        try script.run() {
            fail("run() reverts when EXPECTED_CHAIN_ID is empty");
        } catch (bytes memory data) {
            emit log_named_bytes("revert data with EXPECTED_CHAIN_ID empty", data);
            assertGt(data.length, 0, "the revert carries data");
            assertNotEq(
                keccak256(data),
                keccak256(abi.encodeWithSignature("Error(string)", "EXPECTED_CHAIN_ID is not the connected chain")),
                "the empty value is refused itself, not read as another chain"
            );
        }
    }

    // ------------------------------------------------------------------
    // The script's own refusals, before any creation
    // ------------------------------------------------------------------

    /// A factory address with no code, the zero address among them.
    function test_deploy_factoryWithNoCodeReverts() public {
        vm.expectRevert(bytes("LEGAL_BODY_FACTORY has no code"));
        _deployWith(makeAddr("notAFactory"), address(usdc), address(gatewayWallet), gatewayMinter);
        vm.expectRevert(bytes("LEGAL_BODY_FACTORY has no code"));
        _deployWith(address(0), address(usdc), address(gatewayWallet), gatewayMinter);
    }

    /// A contract that is not the factory: one that records a guardian for the zero address, one
    /// that counts the zero address as a legal body, and one with no such read at all.
    function test_deploy_contractThatIsNotTheFactoryReverts() public {
        address recordsZero = address(new LookAlikeFactory(makeAddr("aGuardian"), false));
        vm.expectRevert(bytes("LEGAL_BODY_FACTORY does not answer as the factory"));
        _deployWith(recordsZero, address(usdc), address(gatewayWallet), gatewayMinter);

        address countsZero = address(new LookAlikeFactory(address(0), true));
        vm.expectRevert(bytes("LEGAL_BODY_FACTORY does not answer as the factory"));
        _deployWith(countsZero, address(usdc), address(gatewayWallet), gatewayMinter);

        // USDC has code and no `bodyRecord`: the read itself reverts.
        _assertDeployRevertsWithNoData(address(usdc), address(usdc), address(gatewayWallet), gatewayMinter);
    }

    /// A Gateway wallet or a Gateway minter with no code, the zero address among them.
    function test_deploy_gatewayAddressWithNoCodeReverts() public {
        vm.expectRevert(bytes("a Gateway address has no code"));
        _deployWith(address(factory), address(usdc), makeAddr("noWallet"), gatewayMinter);
        vm.expectRevert(bytes("a Gateway address has no code"));
        _deployWith(address(factory), address(usdc), address(gatewayWallet), makeAddr("noMinter"));
        vm.expectRevert(bytes("a Gateway address has no code"));
        _deployWith(address(factory), address(usdc), address(0), gatewayMinter);
        vm.expectRevert(bytes("a Gateway address has no code"));
        _deployWith(address(factory), address(usdc), address(gatewayWallet), address(0));
    }

    /// Two of USDC, the Gateway wallet and the Gateway minter at one address, each pair in turn.
    function test_deploy_twoInputsAtOneAddressReverts() public {
        vm.expectRevert(bytes("two inputs are one address"));
        _deployWith(address(factory), address(usdc), address(gatewayWallet), address(gatewayWallet));
        vm.expectRevert(bytes("two inputs are one address"));
        _deployWith(address(factory), address(usdc), address(usdc), gatewayMinter);
        vm.expectRevert(bytes("two inputs are one address"));
        _deployWith(address(factory), address(usdc), address(gatewayWallet), address(usdc));
    }

    /// A USDC that answers 18 decimals; and one with no code, the zero address among them, whose
    /// read of its decimals itself reverts.
    function test_deploy_usdcThatDoesNotAnswerSixDecimalsReverts() public {
        address eighteen = address(new MockMisbehaving(MockMisbehaving.Mode.Word, 18));
        vm.expectRevert(bytes("USDC does not answer six decimals"));
        _deployWith(address(factory), eighteen, address(gatewayWallet), gatewayMinter);

        _assertDeployRevertsWithNoData(address(factory), makeAddr("noUsdc"), address(gatewayWallet), gatewayMinter);
        _assertDeployRevertsWithNoData(address(factory), address(0), address(gatewayWallet), gatewayMinter);
    }

    /// A Gateway wallet whose `availableBalance` reverts.
    function test_deploy_walletWhoseBalanceReadRevertsReverts() public {
        address wallet = address(new MockMisbehaving(MockMisbehaving.Mode.Reverts, 0));
        _assertDeployRevertsWithNoData(address(factory), address(usdc), wallet, gatewayMinter);
    }

    /// A Gateway wallet with no `domain()`: the shared stand-in, which answers `availableBalance`
    /// and has no fallback. It differs from the fixture's wallet only by that read, so the
    /// script's read of the domain is what reverts, with no data.
    function test_deploy_walletWithNoDomainReadReverts() public {
        address wallet = address(new MockGatewayWallet(address(usdc), 1_000));
        _assertDeployRevertsWithNoData(address(factory), address(usdc), wallet, gatewayMinter);
    }

    /// A GATEWAY_DOMAIN other than the Gateway wallet's own answer, the next number and zero, is
    /// refused with the script's own message, before any creation. The recorder keeps the
    /// accesses of a reverted call, so a creation the revert undid would still show.
    function test_deploy_domainThatIsNotTheWalletsOwnReverts() public {
        assertEq(gatewayWallet.domain(), DOMAIN, "the wallet answers DOMAIN");

        vm.startStateDiffRecording();
        vm.expectRevert(bytes("GATEWAY_DOMAIN is not the Gateway wallet's own"));
        _deploy(cold, hot, DOMAIN + 1);
        vm.expectRevert(bytes("GATEWAY_DOMAIN is not the Gateway wallet's own"));
        _deploy(cold, hot, 0);
        VmSafe.AccountAccess[] memory accesses = vm.stopAndReturnStateDiff();

        bool walletRead;
        for (uint256 i; i < accesses.length; ++i) {
            assertTrue(accesses[i].kind != VmSafe.AccountAccessKind.Create, "nothing is created");
            if (accesses[i].account == address(gatewayWallet)) walletRead = true;
        }
        // The wallet is read only inside the two refused calls: their accesses were recorded.
        assertTrue(walletRead, "the refused calls are recorded");
    }

    /// The confirmer given is the owner given.
    function test_deploy_confirmerIsTheOwnerReverts() public {
        vm.expectRevert(bytes("the confirmer is the owner"));
        _deploy(cold, cold, DOMAIN);
    }

    /// A zero owner, with a confirmer and with none: the script's own message, before the check
    /// that the confirmer is not the owner. The Company record's own refusal of a zero owner,
    /// OpenZeppelin's `OwnableInvalidOwner`, is pinned in `CompanyRecord.t.sol`.
    function test_deploy_zeroOwnerReverts() public {
        vm.expectRevert(bytes("COMPANY_RECORD_OWNER is zero"));
        _deploy(address(0), hot, DOMAIN);
        vm.expectRevert(bytes("COMPANY_RECORD_OWNER is zero"));
        _deploy(address(0), address(0), DOMAIN);
    }

    // ------------------------------------------------------------------
    // Past the script's checks, the constructors still refuse a zero input
    // ------------------------------------------------------------------
    // On a chain the zero address has no code, so a zero factory, wallet, minter or USDC meets
    // the script's own refusal first: each test below asserts that refusal first, with no code
    // at the zero address. It then gives the zero address the code of what it stands for, which
    // passes the script's checks while the input stays the zero address, and asserts that the
    // constructor that takes the input still refuses it, its own error passed up as it is. The
    // three contracts each name their zero refusal `ZeroAddress()`, one selector, so the error
    // alone does not say which contract refused: the order of the creations does, as
    // `test_deploy_createsInOrder` pins it. A zero factory is refused by the treasury record,
    // created first, before the Company record could refuse it too.

    /// A zero factory: the script refuses it; past the script, the treasury record does.
    function test_deploy_zeroFactoryReverts() public {
        vm.expectRevert(bytes("LEGAL_BODY_FACTORY has no code"));
        script.deploy(address(0), cold, hot, address(usdc), address(gatewayWallet), gatewayMinter, DOMAIN);

        vm.etch(address(0), address(factory).code);
        vm.expectRevert(TreasuryRecord.ZeroAddress.selector);
        script.deploy(address(0), cold, hot, address(usdc), address(gatewayWallet), gatewayMinter, DOMAIN);
    }

    /// A zero USDC: the script's read of its decimals reverts with no data; past the script, the
    /// creator refuses it.
    function test_deploy_zeroUsdcReverts() public {
        _assertDeployRevertsWithNoData(address(factory), address(0), address(gatewayWallet), gatewayMinter);

        vm.etch(address(0), address(usdc).code);
        vm.expectRevert(AgentReceiverFactory.ZeroAddress.selector);
        script.deploy(address(factory), cold, hot, address(0), address(gatewayWallet), gatewayMinter, DOMAIN);
    }

    /// A zero Gateway wallet: the script refuses it; past the script, the creator does.
    function test_deploy_zeroGatewayWalletReverts() public {
        vm.expectRevert(bytes("a Gateway address has no code"));
        script.deploy(address(factory), cold, hot, address(usdc), address(0), gatewayMinter, DOMAIN);

        vm.etch(address(0), address(gatewayWallet).code);
        vm.expectRevert(AgentReceiverFactory.ZeroAddress.selector);
        script.deploy(address(factory), cold, hot, address(usdc), address(0), gatewayMinter, DOMAIN);
    }

    /// A zero Gateway minter: the script refuses it; past the script, the creator does.
    function test_deploy_zeroGatewayMinterReverts() public {
        vm.expectRevert(bytes("a Gateway address has no code"));
        script.deploy(address(factory), cold, hot, address(usdc), address(gatewayWallet), address(0), DOMAIN);

        vm.etch(address(0), hex"00");
        vm.expectRevert(AgentReceiverFactory.ZeroAddress.selector);
        script.deploy(address(factory), cold, hot, address(usdc), address(gatewayWallet), address(0), DOMAIN);
    }
}
