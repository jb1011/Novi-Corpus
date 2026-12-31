import type { Address } from "viem";

/** Where the three 2.0 contracts of a deployment are. */
export interface RecordContracts {
  /** `TreasuryRecord`: each legal body's treasury, agent key and grants, and the published texts. */
  treasuryRecord: Address;
  /** `CompanyRecord`: the company behind each guardian address, and its confirmation. */
  companyRecord: Address;
  /** `AgentReceiverFactory`: creates the contract a legal body's agent is paid at. */
  receiverFactory: Address;
}

/**
 * The three addresses a deployment is set with, or `undefined` when none is set: it has no 2.0
 * contracts. They are deployed together and wired to each other, so some without the others is
 * refused, naming the missing ones. `assertRecordContracts` proves what stands at them.
 */
export function recordContractsOf(e: {
  TREASURY_RECORD_ADDRESS?: Address;
  COMPANY_RECORD_ADDRESS?: Address;
  AGENT_RECEIVER_FACTORY_ADDRESS?: Address;
}): RecordContracts | undefined {
  const { TREASURY_RECORD_ADDRESS, COMPANY_RECORD_ADDRESS, AGENT_RECEIVER_FACTORY_ADDRESS } = e;
  if (TREASURY_RECORD_ADDRESS && COMPANY_RECORD_ADDRESS && AGENT_RECEIVER_FACTORY_ADDRESS)
    return {
      treasuryRecord: TREASURY_RECORD_ADDRESS,
      companyRecord: COMPANY_RECORD_ADDRESS,
      receiverFactory: AGENT_RECEIVER_FACTORY_ADDRESS,
    };

  // Listed by name: `e` can be the whole environment.
  const settings = Object.entries({
    TREASURY_RECORD_ADDRESS,
    COMPANY_RECORD_ADDRESS,
    AGENT_RECEIVER_FACTORY_ADDRESS,
  });
  const set = settings.filter(([, address]) => address).map(([name]) => name);
  const missing = settings.filter(([, address]) => !address).map(([name]) => name);
  if (set.length === 0) return undefined;
  throw new Error(
    `Invalid config: ${set.join(" and ")} set without ${missing.join(" and ")}: the three 2.0 contracts are deployed together, so name all three or none`,
  );
}

/** The typed-data domain of the Treasury Record, with its chain and its address: what a Guardian
 *  Wallet signs for it is made under this one. */
export const TREASURY_RECORD_DOMAIN = {
  name: "Novi Corpus Treasury Record",
  version: "1",
} as const;

/** Circle Gateway on one chain: its two contracts and the chain's number there. */
export interface GatewayPins {
  wallet: Address;
  minter: Address;
  domain: number;
}

/** The values `script/DeployTreasury.s.sol` pins, by chain id: Arc mainnet and Arc testnet. */
const GATEWAY_BY_CHAIN: Readonly<Record<number, GatewayPins>> = {
  5042: {
    wallet: "0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE",
    minter: "0x2222222d7164433c4C09B0b0D809a9b52C04C205",
    domain: 26,
  },
  5042002: {
    wallet: "0x0077777d7EBA4688BDeF3E311b846F25870A19B9",
    minter: "0x0022222ABE238Cc2C7Bb1f21003F0a260052475B",
    domain: 26,
  },
};

/** The Gateway the creator of receiving addresses must be built on for `chainId`, or `undefined`
 *  for a chain the 2.0 contracts are not deployed on. */
export function gatewayOf(chainId: number): GatewayPins | undefined {
  return GATEWAY_BY_CHAIN[chainId];
}
