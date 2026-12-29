import {
  type Address,
  type Hex,
  type PublicClient,
  hashTypedData,
  isAddressEqual,
  keccak256,
  size,
  zeroAddress,
} from "viem";
import { agentReceiverFactoryAbi, companyRecordAbi, treasuryRecordAbi } from "../abis/generated";
import { contractRefusal, unreadable } from "../adapters/arc/bootVerify";
import { withoutMetadataTrailer } from "../adapters/arc/legalBodyProxyCode";
import { type CodePin, type CodePlace, RECORD_CODE_PINS } from "./codePins";
import type { GatewayPins, RecordContracts } from "./contracts";

/**
 * Whether `code` is the pinned build's. Three things are left out of the comparison, because two
 * deployments of one source can differ in them: the immutable places, which the constructor fills,
 * the source hash of a contract this one creates, and the final metadata, which holds its own.
 * Every other byte counts. An immutable used in several places has one value, so a code where two
 * of its places differ was not made by the constructor, and fails.
 */
export function matchesPin(code: Hex | undefined, pin: CodePin): boolean {
  if (code === undefined) return false;
  const cut = withoutMetadataTrailer(code);
  if (cut === undefined || size(cut) !== pin.bytes) return false;
  let hex = cut.slice(2);
  const at = ({ start, length }: CodePlace) => hex.slice(start * 2, (start + length) * 2);
  if (pin.immutables.some((places) => new Set(places.map(at)).size > 1)) return false;
  for (const { start, length } of [...pin.immutables.flat(), ...pin.embeddedMetadata])
    hex = hex.slice(0, start * 2) + "00".repeat(length) + hex.slice((start + length) * 2);
  return keccak256(`0x${hex}`) === pin.hash;
}

/** The typed-data domain of the Treasury Record, with its chain and its address: what a Guardian
 *  Wallet signs for it is made under this one. */
const TREASURY_RECORD_DOMAIN = { name: "Novi Corpus Treasury Record", version: "1" } as const;

/** What `treasuryNamingDigest` is asked about, to compare the domain it signs under. Any values
 *  would do. */
const NAMING = {
  legalBody: "0x0000000000000000000000000000000000000001",
  treasury: "0x0000000000000000000000000000000000000002",
  nonce: 0n,
  deadline: 0n,
} as const;

/**
 * Prove, when the server starts, that the three 2.0 contracts are the frozen ones, wired to each
 * other and to this deployment.
 *
 * 1. The code at each address is the pinned build's ({matchesPin}). That proves every fact that
 *    lives only in code and that no read could show: the Treasury Record has no owner, the
 *    ownership of the Company Record cannot be given up, and each limit of time and size is the
 *    frozen one.
 * 2. What the constructors wrote is read and compared. The Treasury Record is on this deployment's
 *    legal body factory; it gives its typed-data domain as {TREASURY_RECORD_DOMAIN} on this chain
 *    and at this address, and makes its digests under that domain. The Company Record is on that
 *    factory and that Treasury Record, and has an owner. The creator of receiving addresses is on
 *    both, and on this chain's USDC and Gateway.
 *
 * Two values of the Treasury Record are neither in the pin nor read: the hashes it keeps of its
 * domain's name and version. It uses them only if the chain's id changes after the deployment, so
 * its digest today does not show them.
 *
 * A refusal names the setting, the address and the fact. A read that fails is `unreadable`, an
 * outage and not a refusal, in step 2 too: the code proved in step 1 answers its reads. One can
 * still revert there, `eip712Domain()` when the name or the version is malformed: a refusal.
 */
export async function assertRecordContracts(
  client: PublicClient,
  p: {
    contracts: RecordContracts;
    legalBodyFactory: Address;
    /** The configured chain id (ARC_CHAIN_ID). */
    chainId: number;
    usdc: Address;
    gateway: GatewayPins;
  },
): Promise<void> {
  const { treasuryRecord, companyRecord, receiverFactory } = p.contracts;
  const RECORD = `TREASURY_RECORD_ADDRESS ${treasuryRecord}`;
  const COMPANY = `COMPANY_RECORD_ADDRESS ${companyRecord}`;
  const CREATOR = `AGENT_RECEIVER_FACTORY_ADDRESS ${receiverFactory}`;
  const what = `the 2.0 contracts (${RECORD}, ${COMPANY}, ${CREATOR})`;

  // 1. The code at each address.
  let codes: (Hex | undefined)[];
  try {
    codes = await Promise.all(
      [treasuryRecord, companyRecord, receiverFactory].map((address) =>
        client.getCode({ address }),
      ),
    );
  } catch (err) {
    throw unreadable(what, err);
  }
  const expectedCode = [
    [RECORD, "TreasuryRecord"],
    [COMPANY, "CompanyRecord"],
    [CREATOR, "AgentReceiverFactory"],
  ] as const;
  for (const [i, [subject, contract]] of expectedCode.entries()) {
    const code = codes[i];
    if (code === undefined || code === "0x")
      throw new Error(`boot: ${subject} has no code on this chain`);
    if (!matchesPin(code, RECORD_CODE_PINS[contract]))
      throw new Error(
        `boot: ${subject} does not run the code of the ${contract} contract this build is written for`,
      );
  }

  // 2. What the constructors wrote.
  const record = { address: treasuryRecord, abi: treasuryRecordAbi } as const;
  const company = { address: companyRecord, abi: companyRecordAbi } as const;
  const creator = { address: receiverFactory, abi: agentReceiverFactoryAbi } as const;
  const readAll = () =>
    Promise.all([
      Promise.all([
        client.readContract({ ...record, functionName: "factory" }),
        client.readContract({
          ...record,
          functionName: "treasuryNamingDigest",
          args: [NAMING.legalBody, NAMING.treasury, NAMING.nonce, NAMING.deadline],
        }),
      ]),
      Promise.all([
        client.readContract({ ...company, functionName: "factory" }),
        client.readContract({ ...company, functionName: "treasuryRecord" }),
        client.readContract({ ...company, functionName: "owner" }),
      ]),
      Promise.all([
        client.readContract({ ...creator, functionName: "record" }),
        client.readContract({ ...creator, functionName: "legalBodyFactory" }),
        client.readContract({ ...creator, functionName: "usdc" }),
        client.readContract({ ...creator, functionName: "gatewayWallet" }),
        client.readContract({ ...creator, functionName: "gatewayMinter" }),
        client.readContract({ ...creator, functionName: "gatewayDomain" }),
      ]),
    ]);
  let answers: Awaited<ReturnType<typeof readAll>>;
  try {
    answers = await readAll();
  } catch (err) {
    throw unreadable(what, err);
  }
  const [
    [recordFactory, namingDigest],
    [companyFactory, companyTreasuryRecord, companyOwner],
    [creatorRecord, creatorFactory, usdc, wallet, minter, domain],
  ] = answers;

  const FACTORY = `LEGAL_BODY_FACTORY_ADDRESS ${p.legalBodyFactory}`;
  const chain = `ARC_CHAIN_ID ${p.chainId}`;
  const wiring: [subject: string, read: string, seen: Address, expected: Address, name: string][] =
    [
      [RECORD, "factory()", recordFactory, p.legalBodyFactory, FACTORY],
      [COMPANY, "factory()", companyFactory, p.legalBodyFactory, FACTORY],
      [COMPANY, "treasuryRecord()", companyTreasuryRecord, treasuryRecord, RECORD],
      [CREATOR, "record()", creatorRecord, treasuryRecord, RECORD],
      [CREATOR, "legalBodyFactory()", creatorFactory, p.legalBodyFactory, FACTORY],
      [CREATOR, "usdc()", usdc, p.usdc, `USDC_ADDRESS ${p.usdc}`],
      [
        CREATOR,
        "gatewayWallet()",
        wallet,
        p.gateway.wallet,
        `the Gateway wallet of ${chain}, ${p.gateway.wallet}`,
      ],
      [
        CREATOR,
        "gatewayMinter()",
        minter,
        p.gateway.minter,
        `the Gateway minter of ${chain}, ${p.gateway.minter}`,
      ],
    ];
  for (const [subject, read, seen, expected, name] of wiring)
    if (!isAddressEqual(seen, expected))
      throw new Error(`boot: ${subject} answers ${seen} to ${read}, not ${name}`);
  if (domain !== p.gateway.domain)
    throw new Error(
      `boot: ${CREATOR} answers ${domain} to gatewayDomain(), not the Gateway domain of ${chain}, ${p.gateway.domain}`,
    );

  const readDomain = () => client.readContract({ ...record, functionName: "eip712Domain" });
  let given: Awaited<ReturnType<typeof readDomain>>;
  try {
    given = await readDomain();
  } catch (err) {
    if (!contractRefusal(err)) throw unreadable(what, err);
    throw new Error(
      `boot: ${RECORD} does not give its typed-data domain: a malformed name or version makes its eip712Domain() revert`,
      { cause: err },
    );
  }
  const [, name, version, chainId, verifyingContract] = given;
  const notItsDomain = (field: string, seen: unknown, expected: unknown) =>
    new Error(`boot: ${RECORD} has typed-data domain ${field} ${seen}, not ${expected}`);
  const words = { name, version };
  for (const field of ["name", "version"] as const)
    if (words[field] !== TREASURY_RECORD_DOMAIN[field])
      throw notItsDomain(
        field,
        JSON.stringify(words[field]),
        JSON.stringify(TREASURY_RECORD_DOMAIN[field]),
      );
  if (chainId !== BigInt(p.chainId)) throw notItsDomain("chain id", chainId, chain);
  if (!isAddressEqual(verifyingContract, treasuryRecord))
    throw notItsDomain("verifying contract", verifyingContract, "its own address");

  const expectedDigest = hashTypedData({
    domain: { ...TREASURY_RECORD_DOMAIN, chainId: p.chainId, verifyingContract: treasuryRecord },
    types: {
      TreasuryNaming: [
        { name: "legalBody", type: "address" },
        { name: "treasury", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "TreasuryNaming",
    message: NAMING,
  });
  if (namingDigest !== expectedDigest)
    throw new Error(
      `boot: ${RECORD} does not make its digests under its own typed-data domain: a signature built for this deployment would be refused`,
    );
  if (isAddressEqual(companyOwner, zeroAddress))
    throw new Error(`boot: ${COMPANY} has no owner: nobody could name or void its confirmer`);
}
