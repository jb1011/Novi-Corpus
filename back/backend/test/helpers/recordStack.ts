import { type Address, type PublicClient, type WalletClient, zeroAddress } from "viem";
import type { GatewayPins, RecordContracts } from "../../src/record/contracts";
import { deployContract } from "./legalBodyStack";

/**
 * The three 2.0 contracts on a local chain, in the order `script/DeployTreasury.s.sol` creates
 * them: the Treasury Record on the legal body factory, then the Company Record and the creator of
 * receiving addresses on that record. The Company Record has no confirmer: its owner alone
 * confirms. The creator only keeps the USDC and Gateway addresses, so they need no code here.
 */
export async function deployRecordStack(p: {
  wallet: WalletClient;
  pub: PublicClient;
  factory: Address;
  usdc: Address;
  gateway: GatewayPins;
  owner: Address;
}): Promise<RecordContracts> {
  const treasuryRecord = await deployContract(p.wallet, p.pub, "TreasuryRecord", [p.factory]);
  const companyRecord = await deployContract(p.wallet, p.pub, "CompanyRecord", [
    p.factory,
    treasuryRecord,
    p.owner,
    zeroAddress,
  ]);
  const receiverFactory = await deployContract(p.wallet, p.pub, "AgentReceiverFactory", [
    treasuryRecord,
    p.usdc,
    p.gateway.wallet,
    p.gateway.minter,
    p.gateway.domain,
  ]);
  return { treasuryRecord, companyRecord, receiverFactory };
}
