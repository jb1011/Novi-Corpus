// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {DeployTreasury} from "../script/DeployTreasury.s.sol";
import {AgentReceiverFactory} from "../src/AgentReceiverFactory.sol";
import {TreasuryRecord} from "../src/TreasuryRecord.sol";
import {LegalBodyFactoryTestBase} from "./LegalBodyFactory.t.sol";
import {MockGatewayWallet} from "./mocks/MockGatewayWallet.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

/// @dev The deploy script's `deploy`, driven with explicit inputs on the real legal body factory.
///      With no broadcast on, the three creations come from the script contract itself, which is
///      then the deployer. One test drives `run` too, from inputs it sets in the environment.
contract DeployTreasuryTest is LegalBodyFactoryTestBase {
    /// @dev Arc's number at the Gateway.
    uint32 internal constant DOMAIN = 26;

    DeployTreasury internal script;
    MockUSDC internal usdc;
    MockGatewayWallet internal gatewayWallet;
    address internal gatewayMinter = makeAddr("gatewayMinter");
    /// @dev The Company record's owner and confirmer.
    address internal cold = makeAddr("cold");
    address internal hot = makeAddr("hot");

    function setUp() public override {
        super.setUp();
        script = new DeployTreasury();
        usdc = new MockUSDC();
        gatewayWallet = new MockGatewayWallet(address(usdc), 1_000);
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

    /// Domain zero is a real Gateway domain, so it is not refused.
    function test_deploy_zeroDomainDeploys() public {
        DeployTreasury.Deployment memory d = _deploy(cold, hot, 0);
        _assertDeployment(d, cold, hot, 0);
    }

    // ------------------------------------------------------------------
    // The run, from the environment
    // ------------------------------------------------------------------

    /// `run` reads the seven inputs from the environment and deploys with them, and refuses a
    /// GATEWAY_DOMAIN that does not fit in 32 bits with its own message. Both cases are in this
    /// one test because the environment is shared by every test running at the same time. Under
    /// `forge test` the broadcast records nothing and sends nothing.
    function test_run_readsTheEnvironmentAndRefusesADomainOver32Bits() public {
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
    }

    // ------------------------------------------------------------------
    // A zero input reverts, with the error of the constructor that refuses it
    // ------------------------------------------------------------------
    // The whole deploy reverts with the refusing constructor's own error, passed up as it is.
    // The three contracts each name their zero refusal `ZeroAddress()`, one selector, so the
    // error alone does not say which contract refused: the order of the creations does, as
    // `test_deploy_createsInOrder` pins it. A zero factory is refused by the treasury record,
    // created first, before the Company record could refuse it too.

    /// A zero factory: the treasury record, created first, refuses it.
    function test_deploy_zeroFactoryReverts() public {
        vm.expectRevert(TreasuryRecord.ZeroAddress.selector);
        script.deploy(address(0), cold, hot, address(usdc), address(gatewayWallet), gatewayMinter, DOMAIN);
    }

    /// A zero owner: the Company record refuses it through OpenZeppelin's `Ownable`.
    function test_deploy_zeroOwnerReverts() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableInvalidOwner.selector, address(0)));
        _deploy(address(0), hot, DOMAIN);
    }

    /// A zero USDC: the creator refuses it.
    function test_deploy_zeroUsdcReverts() public {
        vm.expectRevert(AgentReceiverFactory.ZeroAddress.selector);
        script.deploy(address(factory), cold, hot, address(0), address(gatewayWallet), gatewayMinter, DOMAIN);
    }

    /// A zero Gateway wallet: the creator refuses it.
    function test_deploy_zeroGatewayWalletReverts() public {
        vm.expectRevert(AgentReceiverFactory.ZeroAddress.selector);
        script.deploy(address(factory), cold, hot, address(usdc), address(0), gatewayMinter, DOMAIN);
    }

    /// A zero Gateway minter: the creator refuses it.
    function test_deploy_zeroGatewayMinterReverts() public {
        vm.expectRevert(AgentReceiverFactory.ZeroAddress.selector);
        script.deploy(address(factory), cold, hot, address(usdc), address(gatewayWallet), address(0), DOMAIN);
    }
}
