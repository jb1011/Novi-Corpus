import {
  type Address,
  type ContractFunctionParameters,
  type Hex,
  type PublicClient,
  encodeAbiParameters,
  hexToBytes,
  isAddressEqual,
  keccak256,
  parseAbiParameters,
  slice,
  stringToHex,
  zeroAddress,
  zeroHash,
} from "viem";
import {
  agentReceiverFactoryAbi,
  companyRecordAbi,
  legalBodyAbi,
  legalBodyFactoryAbi,
  treasuryRecordAbi,
} from "../abis/generated";
import {
  SNAPSHOT_MULTICALL_BATCH_BYTES,
  SNAPSHOT_READS_IN_FLIGHT,
  bodyStatusName,
  mapInFlight,
} from "../adapters/arc/legalBodyChain";
import type { RecordContracts } from "./contracts";
import { classOf } from "./errorClass";

/**
 * WHAT THE CHAIN HOLDS FOR ONE LEGAL BODY, read at one block and in bounded work.
 *
 * The contracts decide; this file only asks them. Whether a grant is in force, which of its texts
 * applies and whether a company's confirmation holds are the contracts' own answers, never worked
 * out here from dates.
 *
 * Every call of one read names the head's block, so the answers describe one state of the chain. A
 * call that fails, or a node that does not have that block yet, makes the read throw: nothing that
 * failed becomes an answer. What is thrown never carries the words of a node or a contract.
 */

/** The most grants one read gives, the newest ones. `grantsTotal` says how many there are. */
export const MAX_GRANTS_READ = 20;
/** The most texts one read gives of each grant, the newest ones. `versionsTotal` says how many
 *  there are. */
export const MAX_VERSIONS_READ = 10;
/** The longest text `texts` gives, in bytes. */
export const MAX_TEXT_BYTES_READ = 8_192;
/** The most texts of several parts one call of `texts` reads. */
export const MAX_SEVERAL_PARTS_READ = 20;

/** Why a grant is not in force, as `grantInForce` answers. A paused grant has `ended`. The
 *  contract's fourth reason, "no grant", is never given for a grant it counts. */
export type NotInForce = "removed" | "not_started" | "ended";

/** One text of a grant. */
export interface GrantVersionRead {
  /** Its place in the grant's own list, from 0. */
  index: number;
  /** The text's fingerprint. */
  text: Hex;
  /** Its first second, and the last second it was signed for. A pause has an `until` one second
   *  before its `from`. */
  from: number;
  until: number;
  approvedBy: Address;
}

export interface GrantRead {
  id: Hex;
  number: number;
  removedAt: number | null;
  /** The Treasury Record's answer on the grant alone. The Charter also asks that the legal body be
   *  active: that is `bodyStatus`. */
  inForce: boolean;
  reason: NotInForce | null;
  /** The last text whose date has come, even when it has ended or the grant is removed. An index in
   *  the grant's own list, like `waiting`. The contract does not look at the removal here: on a
   *  removed grant this can be a text that never applied, the one that waited when the grant was
   *  removed, once its date has passed. Its `from` is then after `removedAt`. */
  current: number | null;
  /** The text whose date has not come. On a removed grant it will never apply. */
  waiting: number | null;
  versionsTotal: number;
  /** Newest first, {MAX_VERSIONS_READ} at the most. The text `current` or `waiting` names is the one
   *  with that `index`, never the one at that place here. */
  versions: readonly GrantVersionRead[];
}

export interface RecordRead {
  blockNumber: bigint;
  blockTime: number;
  /** The guardian the factory records. */
  guardian: Address;
  bodyStatus: "active" | "winding_down" | "dissolved";
  agentKey: Address | null;
  /** The treasury the guardian named, accepted or not. */
  namedTreasury: Address | null;
  /** The same one, once it has accepted the legal body itself. */
  treasury: Address | null;
  receiver: { address: Address; created: boolean };
  /** The line of `guardian` in the Company Record. */
  company: {
    address: Address;
    details: Hex | null;
    guardianConfirmedAt: number | null;
    /** The date written on the line. It can stand there while `confirmed` is false. */
    confirmedUntil: number | null;
    /** Whether Novi Corpus's confirmation counts for this legal body now, as `confirmationOf`
     *  answers. It does not for a legal body the factory's owner took back. */
    confirmed: boolean;
  };
  grantsTotal: number;
  /** Newest first. */
  grants: readonly GrantRead[];
}

/** A text by its fingerprint. `too_long`: it is longer than {MAX_TEXT_BYTES_READ}, and is never
 *  shown. `later`: this call reads {MAX_SEVERAL_PARTS_READ} texts of several parts already, and a
 *  later call reads this one. */
export type TextRead =
  | { status: "read"; bytes: Uint8Array }
  | { status: "not_shown"; reason: "too_long" | "later"; parts: number }
  | { status: "not_published" };

/** The most texts kept in memory, 4 MB at the most, and the most long ones remembered as such. */
const MAX_TEXTS_KEPT = 500;
/**
 * The sub-call data of 16 `textOf`, 36 bytes each: the most one request asks of texts of one part.
 * Sixteen of the longest take about 10 million gas to read. A batch of the usual size would hold
 * 113 of them, about 70 million, and Arc's nodes give one call 30 million.
 */
const TEXTS_BATCH_BYTES = 16 * 36;
/** The most texts of several parts one reader asks for at once, whatever the calls: each can cost a
 *  node 15 million gas and answer 131,072 bytes. */
const SEVERAL_PARTS_IN_FLIGHT = 4;
const ONE_SECOND_MS = 1_000;

/** The reasons of `grantInForce` for a grant the record counts, by the word the contract gives. */
const REASONS: ReadonlyMap<Hex, NotInForce> = new Map([
  [stringToHex("removed", { size: 32 }), "removed"],
  [stringToHex("not started", { size: 32 }), "not_started"],
  [stringToHex("ended", { size: 32 }), "ended"],
]);

/** The contract's `grantId`: the first 12 bytes of the hash of the legal body and the number. */
function grantIdOf(legalBody: Address, number: number): Hex {
  const key = encodeAbiParameters(parseAbiParameters("address, uint256"), [
    legalBody,
    BigInt(number),
  ]);
  return slice(keccak256(key), 0, 12);
}

/** The last `most` numbers below `total`, from the highest down. */
function newestBelow(total: number, most: number): number[] {
  return Array.from({ length: Math.min(total, most) }, (_, i) => total - 1 - i);
}

const addressOrNull = (address: Address) => (isAddressEqual(address, zeroAddress) ? null : address);
const timeOrNull = (time: bigint | number) => Number(time) || null;

function reasonOf(inForce: boolean, word: Hex): NotInForce | null {
  if (inForce) return null;
  const reason = REASONS.get(word);
  if (reason === undefined)
    throw new Error("RecordReader: the Treasury Record gives a reason no grant it counts can have");
  return reason;
}

/** Puts `value` in `memory`, and lets the oldest go when {MAX_TEXTS_KEPT} are there. */
function remember<T>(memory: Map<Hex, T>, fingerprint: Hex, value: T): void {
  if (memory.size >= MAX_TEXTS_KEPT) memory.delete(memory.keys().next().value!);
  memory.set(fingerprint, value);
}

/**
 * `ask`, with nothing of a node's or a contract's words in what it throws: only the class of the
 * error. viem puts those words, and the node's address, in its messages. A plain `Error` is one of
 * ours, such as the head's own refusal of a stale node, and passes as it is.
 */
async function inOurWords<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (err) {
    if (err instanceof Error && err.name === "Error") throw err;
    throw new Error(`RecordReader: the chain could not be read (${classOf(err)})`);
  }
}

export class RecordReader {
  /** Texts by their fingerprint, the oldest first. A published text never changes. */
  private readonly kept = new Map<Hex, Uint8Array>();
  /** The parts of each text found longer than {MAX_TEXT_BYTES_READ}, so that it is read once. */
  private readonly long = new Map<Hex, number>();
  /** The reads of published texts under way. Calls share them, whatever block each names: a
   *  published text never changes. Whether it is published yet, each call asks at its own block. */
  private readonly reading = new Map<Hex, Promise<TextRead>>();
  /** The requests in flight for a text of several parts, each alone in its request. */
  private readonly alone = new Set<Promise<Hex>>();

  constructor(
    private readonly d: {
      client: PublicClient;
      /** `LegalBodyChain.head`: it refuses a head older than 120 seconds. */
      head: () => Promise<{ number: bigint; timestamp: bigint }>;
      contracts: RecordContracts;
      legalBodyFactory: Address;
      multicall3?: Address;
    },
  ) {}

  /**
   * The record of `legalBody` at the head. `notBelow`: a block the caller knows of, such as the one
   * of a transaction it saw mined; a head below it is never read.
   *
   * At most three rounds of calls, each built on the answers of the one before. An address the
   * factory records no guardian for is not a legal body of this deployment: it throws, and nothing
   * is ever called at that address, whose code could be anyone's.
   */
  async read(legalBody: Address, notBelow?: bigint): Promise<RecordRead> {
    const head = await this.headFrom(notBelow);
    const { contracts, legalBodyFactory } = this.d;
    const factory = { address: legalBodyFactory, abi: legalBodyFactoryAbi } as const;
    const record = { address: contracts.treasuryRecord, abi: treasuryRecordAbi } as const;
    const company = { address: contracts.companyRecord, abi: companyRecordAbi } as const;
    const creator = { address: contracts.receiverFactory, abi: agentReceiverFactoryAbi } as const;
    const args = [legalBody] as const;

    const [bodyRecord, agentKey, named, treasury, receiver, confirmation, grantsTotal] =
      (await this.answers(
        [
          { ...factory, functionName: "bodyRecord", args },
          { ...record, functionName: "agentKeyOf", args },
          { ...record, functionName: "namedTreasuryOf", args },
          { ...record, functionName: "treasuryOf", args },
          { ...creator, functionName: "receiverOf", args },
          { ...company, functionName: "confirmationOf", args },
          { ...record, functionName: "grantCount", args },
        ],
        head.number,
      )) as readonly [
        readonly [guardian: Address, delay: bigint, version: number],
        Address,
        Address,
        Address,
        readonly [receiver: Address, created: boolean],
        readonly [company: Address, until: bigint, valid: boolean],
        number,
      ];
    const [guardian] = bodyRecord;
    if (isAddressEqual(guardian, zeroAddress))
      throw new Error("RecordReader: the legal body factory records no guardian for this address");

    const newest = newestBelow(grantsTotal, MAX_GRANTS_READ).map((number) => ({
      number,
      id: grantIdOf(legalBody, number),
    }));
    const [line, status, ...facts] = (await this.answers(
      [
        { ...company, functionName: "companyOf", args: [guardian] },
        { address: legalBody, abi: legalBodyAbi, functionName: "status" },
        ...newest.flatMap(({ id }) => [
          { ...record, functionName: "grantOf", args: [id] },
          { ...record, functionName: "grantInForce", args: [id] },
          { ...record, functionName: "grantVersionCount", args: [id] },
        ]),
      ],
      head.number,
    )) as [CompanyLine, number, ...unknown[]];

    const grants = newest.map(({ number, id }, i) => {
      const [holder, itsNumber, removedAt, , , , isWaiting] = facts[3 * i] as GrantOf;
      if (!isAddressEqual(holder, legalBody) || itsNumber !== number)
        throw new Error("RecordReader: the Treasury Record gives another grant than the one asked");
      const [inForce, word] = facts[3 * i + 1] as readonly [boolean, Hex];
      const versionsTotal = Number(facts[3 * i + 2] as bigint);
      // Only the newest text can wait: `setGrant` replaces one that still does. So the last text
      // that has started is the newest, or the one before it.
      const started = isWaiting ? versionsTotal - 2 : versionsTotal - 1;
      return {
        id,
        number,
        removedAt: timeOrNull(removedAt),
        inForce,
        reason: reasonOf(inForce, word),
        current: started < 0 ? null : started,
        waiting: isWaiting ? versionsTotal - 1 : null,
        versionsTotal,
      };
    });
    const places = grants.flatMap(({ id, versionsTotal }) =>
      newestBelow(versionsTotal, MAX_VERSIONS_READ).map((index) => ({ id, index })),
    );
    const versions = (await this.answers(
      places.map(({ id, index }) => ({
        ...record,
        functionName: "grantVersion",
        args: [id, BigInt(index)],
      })),
      head.number,
    )) as Omit<GrantVersionRead, "index">[];

    return {
      blockNumber: head.number,
      blockTime: Number(head.timestamp),
      guardian,
      bodyStatus: bodyStatusName(legalBody, status),
      agentKey: addressOrNull(agentKey),
      namedTreasury: addressOrNull(named),
      treasury: addressOrNull(treasury),
      receiver: { address: receiver[0], created: receiver[1] },
      company: {
        address: guardian,
        details: line.details === zeroHash ? null : line.details,
        guardianConfirmedAt: timeOrNull(line.guardianConfirmedAt),
        confirmedUntil: timeOrNull(line.confirmedUntil),
        confirmed: confirmation[2],
      },
      grantsTotal,
      grants: grants.map((grant) => ({
        ...grant,
        versions: places.flatMap(({ id, index }, i) =>
          id === grant.id ? [{ index, ...versions[i]! }] : [],
        ),
      })),
    };
  }

  /**
   * The texts with these fingerprints, as the store holds them at the block `at`: that of the
   * `read` that named them. Bytes that are not the fingerprint's own throw.
   *
   * How a text was cut says nothing of its length: anyone can publish a short one in two parts
   * before us, and the first copy stays for life. So a text of several parts is read too, at most
   * {MAX_SEVERAL_PARTS_READ} in one call, in the order given. The others are for a `later` call.
   *
   * Each fingerprint is answered as it was given, in capitals or not.
   */
  async texts(fingerprints: readonly Hex[], at: bigint): Promise<ReadonlyMap<Hex, TextRead>> {
    const record = { address: this.d.contracts.treasuryRecord, abi: treasuryRecordAbi } as const;
    const textOf = (fingerprint: Hex) =>
      ({ ...record, functionName: "textOf", args: [fingerprint] }) as const;
    const found = new Map<Hex, TextRead>();
    const asked: Hex[] = [];
    const inLowerCase = (fingerprint: Hex) => fingerprint.toLowerCase() as Hex;
    for (const fingerprint of new Set(fingerprints.map(inLowerCase))) {
      const text = this.inMemory(fingerprint);
      if (text) found.set(fingerprint, text);
      else asked.push(fingerprint);
    }

    const counts = (await this.answers(
      asked.map((fingerprint) => ({ ...record, functionName: "partsOf", args: [fingerprint] })),
      at,
    )) as bigint[];
    const inOnePart: Hex[] = [];
    const inSeveral: { fingerprint: Hex; parts: number }[] = [];
    asked.forEach((fingerprint, i) => {
      const parts = Number(counts[i]);
      if (parts === 0) found.set(fingerprint, { status: "not_published" });
      else if (parts === 1) inOnePart.push(fingerprint);
      else if (inSeveral.length < MAX_SEVERAL_PARTS_READ) inSeveral.push({ fingerprint, parts });
      else found.set(fingerprint, { status: "not_shown", reason: "later", parts });
    });

    const take = (fingerprint: Hex, parts: number, words: Hex): TextRead => {
      const bytes = hexToBytes(words);
      if (keccak256(bytes) !== fingerprint)
        throw new Error(
          `RecordReader: the bytes given for ${fingerprint} have another fingerprint`,
        );
      if (bytes.length > MAX_TEXT_BYTES_READ) {
        remember(this.long, fingerprint, parts);
        return { status: "not_shown", reason: "too_long", parts };
      }
      remember(this.kept, fingerprint, bytes);
      return { status: "read", bytes };
    };
    /** Finds a published text in memory, in the read of it under way, or by `read`, which every call
     *  that needs the text meanwhile waits for too. */
    const share = async (fingerprint: Hex, read: () => Promise<TextRead>) => {
      let text = this.inMemory(fingerprint) ?? this.reading.get(fingerprint);
      if (!text) {
        text = read().finally(() => this.reading.delete(fingerprint));
        this.reading.set(fingerprint, text);
      }
      found.set(fingerprint, await text);
    };
    // The texts of one part this call reads itself: all are in it before its requests leave.
    const batch: Hex[] = [];
    const answers = Promise.resolve().then(() =>
      this.answers(batch.map(textOf), at, TEXTS_BATCH_BYTES),
    );
    const readInBatch = async (fingerprint: Hex) => {
      const place = batch.push(fingerprint) - 1;
      return take(fingerprint, 1, (await answers)[place] as Hex);
    };
    const readAlone = async (fingerprint: Hex, parts: number) => {
      while (this.alone.size >= SEVERAL_PARTS_IN_FLIGHT)
        await Promise.race(this.alone).catch(() => {});
      const words = inOurWords(() =>
        this.d.client.readContract({ ...textOf(fingerprint), blockNumber: at }),
      ).finally(() => this.alone.delete(words));
      this.alone.add(words);
      return take(fingerprint, parts, await words);
    };
    await Promise.all(inOnePart.map((one) => share(one, () => readInBatch(one))));
    // Each is taken as it comes, so a call that fails later does not lose it; and a call asks for
    // four at once at the most, so one that failed starts no more.
    await mapInFlight(inSeveral, SEVERAL_PARTS_IN_FLIGHT, ({ fingerprint, parts }) =>
      share(fingerprint, () => readAlone(fingerprint, parts)),
    );
    return new Map(
      fingerprints.map((given) => {
        const text = found.get(inLowerCase(given))!;
        // A copy for each: the caller may change what it is given.
        return [given, text.status === "read" ? { ...text, bytes: text.bytes.slice() } : text];
      }),
    );
  }

  private inMemory(fingerprint: Hex): TextRead | undefined {
    const bytes = this.kept.get(fingerprint);
    if (bytes) return { status: "read", bytes };
    const parts = this.long.get(fingerprint);
    return parts === undefined ? undefined : { status: "not_shown", reason: "too_long", parts };
  }

  /** The head, asked for once more after a second when it is below `notBelow`. */
  private async headFrom(notBelow = 0n): Promise<{ number: bigint; timestamp: bigint }> {
    const first = await inOurWords(this.d.head);
    if (first.number >= notBelow) return first;
    await new Promise((resolve) => setTimeout(resolve, ONE_SECOND_MS));
    const second = await inOurWords(this.d.head);
    if (second.number >= notBelow) return second;
    throw new Error(
      `RecordReader: the node is behind: its head is block ${second.number}, and block ${notBelow} is known`,
    );
  }

  /**
   * Each call's answer, in the calls' order, at `blockNumber`: through Multicall3 when there is
   * one, in requests of at most `batchSize` bytes of sub-call data; otherwise a read per call, 20
   * at once. One failed call fails them all.
   */
  private async answers(
    calls: readonly ContractFunctionParameters[],
    blockNumber: bigint,
    batchSize = SNAPSHOT_MULTICALL_BATCH_BYTES,
  ): Promise<readonly unknown[]> {
    const { client, multicall3: multicallAddress } = this.d;
    if (calls.length === 0) return [];
    return inOurWords(() =>
      multicallAddress
        ? client.multicall({
            contracts: calls,
            blockNumber,
            allowFailure: false,
            multicallAddress,
            batchSize,
          })
        : mapInFlight(calls, SNAPSHOT_READS_IN_FLIGHT, (call) =>
            client.readContract({ ...call, blockNumber }),
          ),
    );
  }
}

/** What `companyOf` returns, as far as it is read here. */
interface CompanyLine {
  details: Hex;
  guardianConfirmedAt: bigint;
  confirmedUntil: bigint;
}

/** What `grantOf` returns. */
type GrantOf = readonly [
  legalBody: Address,
  number: number,
  removedAt: number,
  text: Hex,
  from: number,
  until: number,
  waiting: boolean,
  waitingText: Hex,
  waitingFrom: number,
  waitingUntil: number,
];
