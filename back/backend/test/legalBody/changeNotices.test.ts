/**
 * The reader of the factory's changes (`readChangeNotices`, src/legalBody/changeNotices.ts): from
 * its cursor to the head, a window of blocks at a time, it finds the changes recorded on the legal
 * bodies this deployment created, whoever sent them, queues the Guardian's notice of each and
 * notes it on the order; the window's notes and the cursor's move are one transaction. It only
 * ever escalates: a read that fails stops the run and leaves the cursor where it was, so no block
 * is passed unread, and a change on a body of ours is never dropped.
 *
 * On a real in-memory database, with the real outbox, the real Guardians' addresses and the real
 * cursor. The chain is a fake whose head and changes each test sets. Every key is one of anvil's
 * published test accounts, every email address an invention under example.test.
 */
import type Database from "better-sqlite3";
import { type Address, type Hex, getAddress, keccak256, toHex, zeroAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ChangeNoticeChainPort, FactoryChange } from "../../src/adapters/arc/legalBodyChain";
import type { GrantNoticeDeps } from "../../src/email/grantNotice";
import type { LegalBodyChange } from "../../src/email/legalBodyChangeNotice";
import { SqliteEmailOutbox } from "../../src/email/outbox";
import { legalBodyChangeNoticeEmail } from "../../src/email/templates/legalBodyChangeNotice";
import {
  agreementCompanyName,
  agreementDocNames,
  readVerifiedAgreement,
} from "../../src/legalBody/agreement";
import {
  type ChangeNoticeDeps,
  NOTICE_WINDOWS_PER_TICK,
  NOTICE_WINDOW_BLOCKS,
  readChangeNotices,
} from "../../src/legalBody/changeNotices";
import { orderLockKey } from "../../src/legalBody/orders";
import { withKeyedLock } from "../../src/payments/keyedMutex";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteGrantNoticeLinkRepository } from "../../src/persistence/grantNoticeLinkRepository";
import { SqliteGuardianEmailRepository } from "../../src/persistence/guardianEmailRepository";
import { SqliteLegalBodyNoticeCursorRepository } from "../../src/persistence/legalBodyNoticeCursorRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import {
  ANVIL_ACCOUNT_2,
  ANVIL_ACCOUNT_3,
  CHAIN_ID,
  FACTORY,
} from "../helpers/customerCompanyFixtures";
import { A } from "../helpers/grantFixtures";
import {
  type LegalBodyStores,
  OTHER_FACTORY,
  customerCompany,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";
import { bodyIn } from "../helpers/legalBodyStatementFixtures";
import { potBody } from "../helpers/potFixtures";

const guardian = ANVIL_ACCOUNT_2;
const secondGuardian = ANVIL_ACCOUNT_3;

const NEW_GUARDIAN = getAddress("0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC");
const RECOVERY = getAddress("0x90F79bf6EB2c4f870365E785982E1f101E93b906");
const OTHER = getAddress("0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65");
const RELAYER = getAddress("0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc");
/** A body no row of this deployment names. */
const STRANGER_BODY = getAddress("0x00000000000000000000000000000000000b0d99");
/** A body a row of another factory names. */
const OTHER_FACTORY_BODY = getAddress("0x00000000000000000000000000000000000b0d98");

const FIRST = "first@example.test";
const SECOND = "second@example.test";
const APP = "https://www.example.com";
const POSTAL = "1 Example Street, Suite 100, Dover, DE 19901, USA";

/** Unix seconds: the addresses' recording; the changes' blocks come later. */
const T = 1_800_000_000;
const BLOCK_TIME = T + 100;
/** The cursor's block in most cases, and the head the fake chain answers. */
const NEXT = 1_000n;
const HEAD = 1_200n;
const NEW_HASH = keccak256(toHex("the amended text"));

/** One change of each of the six kinds, on a body whose Guardian is `guardian`. */
const SIX: LegalBodyChange[] = [
  {
    kind: "amendment_scheduled",
    newHash: NEW_HASH,
    recordedBy: RELAYER,
    byPlatform: true,
    executableAt: BLOCK_TIME + 172_800,
  },
  {
    kind: "guardian_change_scheduled",
    currentGuardian: guardian.address,
    newGuardian: NEW_GUARDIAN,
    executableAt: BLOCK_TIME + 1_209_600,
  },
  {
    kind: "guardian_recovery_scheduled",
    currentGuardian: guardian.address,
    recoveryWallet: RECOVERY,
    executableAt: BLOCK_TIME + 2_592_000,
  },
  { kind: "recovery_wallet_set", previousWallet: zeroAddress, wallet: RECOVERY },
  { kind: "relinked", previousOwner: OTHER, newOwner: RELAYER },
  {
    kind: "guardian_changed",
    previousGuardian: guardian.address,
    newGuardian: NEW_GUARDIAN,
    byRecovery: false,
  },
];

let db: Database.Database;
let s: LegalBodyStores;
let outbox: SqliteEmailOutbox;
let emails: SqliteGuardianEmailRepository;
let cursor: SqliteLegalBodyNoticeCursorRepository;
let chain: FakeChain;
let printed: string[];
let txs = 0;

/** The fake chain: its head, and the changes the factory recorded, by block. */
function fakeChain() {
  const state = { head: HEAD, changes: [] as FactoryChange[] };
  const port = {
    chainId: CHAIN_ID,
    factory: FACTORY,
    head: vi.fn<ChangeNoticeChainPort["head"]>(async () => ({
      number: state.head,
      timestamp: BigInt(BLOCK_TIME + 3_600),
    })),
    factoryChanges: vi.fn<ChangeNoticeChainPort["factoryChanges"]>(async ({ fromBlock, toBlock }) =>
      state.changes.filter((c) => c.blockNumber >= fromBlock && c.blockNumber <= toBlock),
    ),
  } satisfies ChangeNoticeChainPort;
  return { state, port };
}
type FakeChain = ReturnType<typeof fakeChain>;

const noticeDeps = (): GrantNoticeDeps => ({
  outbox,
  emails,
  links: new SqliteGrantNoticeLinkRepository(db),
  publicAppUrl: APP,
  postalAddress: POSTAL,
  transaction: (fn) => s.repo.transaction(fn),
});

function deps(over: Partial<ChangeNoticeDeps> = {}): ChangeNoticeDeps {
  return {
    repo: s.repo,
    chain: chain.port,
    docStore: s.docStore,
    cursor,
    notice: noticeDeps(),
    transaction: (fn) => s.repo.transaction(fn),
    ...over,
  };
}

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  outbox = new SqliteEmailOutbox(db, { now: () => (T + 500) * 1000 });
  emails = new SqliteGuardianEmailRepository(db);
  cursor = new SqliteLegalBodyNoticeCursorRepository(db);
  chain = fakeChain();
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

const ops = () =>
  printed.flatMap((line) => {
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      return "opslog" in parsed ? [parsed] : [];
    } catch {
      return [];
    }
  });
const opsNamed = (event: string) => ops().filter((l) => l.opslog === event);
const outboxRows = () =>
  db.prepare("SELECT * FROM email_outbox ORDER BY idempotency_key").all() as Record<
    string,
    unknown
  >[];
/** The order's notes of a change on chain, oldest first. */
const changeNotes = (row: LegalBodyRecord) =>
  s.repo
    .listEvents(row.legalBodyId)
    .filter((e) => e.kind === "note" && (e.detail as { act?: unknown })?.act === "chain_change");

/** A legal body of `owner` this deployment created on the Charter, linked; its address recorded
 *  for its Guardian unless told. */
function ourBody(owner = guardian.address, address: string | null = FIRST): LegalBodyRecord {
  if (address !== null) emails.record(owner, address, T);
  const row = potBody(s, { tenant: owner, grant: structuredClone(A), nowMs: T * 1000 });
  printed = [];
  return row;
}

/** The company's name the body's agreement prints. */
function legalNameOf(row: LegalBodyRecord): string {
  if (row.oaManifestHash === null) throw new Error("no agreement");
  const verified = readVerifiedAgreement(s.docStore, row.legalBodyId, row.oaManifestHash);
  const name = verified && agreementCompanyName(verified.termsDoc);
  if (!name) throw new Error("the agreement prints no company name");
  return name;
}

/** `change` on `body`, recorded at block `block` in a transaction of its own, at log `logIndex`. */
function onChain(
  body: Address,
  change: LegalBodyChange,
  block: bigint,
  logIndex = 3,
): FactoryChange {
  const txHash = keccak256(toHex(`change-tx-${++txs}`));
  const made: FactoryChange = {
    body,
    change,
    txHash,
    logIndex,
    blockNumber: block,
    blockTime: BLOCK_TIME + Number(block - NEXT),
  };
  chain.state.changes.push(made);
  return made;
}

const keyOf = (row: LegalBodyRecord, c: FactoryChange) =>
  `legal-body-change:${row.publicId}:${c.txHash}:${c.logIndex}`;

/** A fault that is not the chain's, with a message that must never reach a line. */
class DiskFault extends Error {
  constructor() {
    super("disk fault while writing /example/hidden-location/bodies.db");
    this.name = "DiskFault";
  }
}

/** A node's failure, whose message quotes what a line must never hold. */
class NodeFault extends Error {
  constructor() {
    super(`the node said: ${FIRST} 0x${"ab".repeat(65)}`);
    this.name = "NodeFault";
  }
}

// ── The first run ───────────────────────────────────────────────────────────────────────────

describe("the first run", () => {
  test("with no cursor, it starts the cursor at the head plus one and tells of nothing: a first start tells nothing that happened before it", async () => {
    const row = ourBody();
    onChain(row.bodyAddress as Address, SIX[1] as LegalBodyChange, HEAD - 5n);

    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(HEAD + 1n);
    expect(chain.port.factoryChanges).not.toHaveBeenCalled();
    expect(outboxRows()).toEqual([]);
    expect(changeNotes(row)).toEqual([]);

    // The head has not moved: the next run has nothing to read.
    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });
    expect(chain.port.factoryChanges).not.toHaveBeenCalled();
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(HEAD + 1n);
  });
});

// ── A window ────────────────────────────────────────────────────────────────────────────────

describe("a window", () => {
  test("each of the six changes on a body of this deployment is told: one email each, with its kind's words for the row, the change, its block's time and its transaction; one note each; the cursor moves past the head", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    const made = SIX.map((change, i) =>
      onChain(row.bodyAddress as Address, change, NEXT + 10n * BigInt(i), i),
    );

    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 6 });

    expect(chain.port.factoryChanges.mock.calls).toEqual([[{ fromBlock: NEXT, toBlock: HEAD }]]);
    const legalName = legalNameOf(row);
    const rows = Object.fromEntries(outboxRows().map((r) => [r.idempotency_key, r]));
    expect(Object.keys(rows).sort()).toEqual(made.map((c) => keyOf(row, c)).sort());
    for (const c of made) {
      const words = legalBodyChangeNoticeEmail({
        change: c.change,
        legalName,
        agentId: row.agentId as string,
        recordedAt: c.blockTime,
        txHash: c.txHash,
        postalAddress: POSTAL,
      });
      expect(rows[keyOf(row, c)], c.change.kind).toMatchObject({
        kind: "legal_body_change_notice",
        subject_ref: row.publicId,
        to_address: FIRST,
        status: "pending",
        subject: words.subject,
        text: words.text,
        html: words.html,
      });
    }
    expect(changeNotes(row).map((e) => [e.actor, e.txHash, e.detail])).toEqual(
      made.map((c) => [
        "system",
        null,
        { act: "chain_change", kind: c.change.kind, txHash: c.txHash },
      ]),
    );
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(HEAD + 1n);
    expect(opsNamed("legal_body_change_notice_queued").map((l) => l.kind)).toEqual(
      SIX.map((c) => c.kind),
    );
    expect(printed.join("\n")).not.toContain(FIRST);
  });

  test("changes on two bodies of this deployment in one window are each told to its own Guardian, in the window's order", async () => {
    const first = ourBody(guardian.address, FIRST);
    const second = ourBody(secondGuardian.address, SECOND);
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    const a = onChain(second.bodyAddress as Address, SIX[3] as LegalBodyChange, NEXT + 1n);
    const b = onChain(first.bodyAddress as Address, SIX[4] as LegalBodyChange, NEXT + 2n);

    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 2 });

    const rows = Object.fromEntries(outboxRows().map((r) => [r.idempotency_key, r]));
    expect(rows[keyOf(second, a)]).toMatchObject({ to_address: SECOND });
    expect(rows[keyOf(first, b)]).toMatchObject({ to_address: FIRST });
    expect(opsNamed("legal_body_change_notice_queued").map((l) => l.publicId)).toEqual([
      second.publicId,
      first.publicId,
    ]);
  });

  test("a change on a body this deployment does not know, or on a body a row of another factory names, is skipped with no line; the cursor still moves, and the change of ours beside them is told", async () => {
    const row = ourBody();
    const companyId = customerCompany(s, guardian.address, { filingNumber: "TEST-OTHER-1" });
    const elsewhere = bodyIn("linked", s, companyId, {
      tenant: guardian.address,
      factory: OTHER_FACTORY,
      body: OTHER_FACTORY_BODY,
    });
    printed = [];
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    onChain(STRANGER_BODY, SIX[1] as LegalBodyChange, NEXT + 1n);
    onChain(OTHER_FACTORY_BODY, SIX[3] as LegalBodyChange, NEXT + 2n);
    const ours = onChain(row.bodyAddress as Address, SIX[5] as LegalBodyChange, NEXT + 3n);

    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 1 });

    expect(outboxRows().map((r) => r.idempotency_key)).toEqual([keyOf(row, ours)]);
    expect(changeNotes(elsewhere)).toEqual([]);
    expect(changeNotes(row)).toHaveLength(1);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(HEAD + 1n);
    expect(ops().map((l) => l.opslog)).toEqual(["legal_body_change_notice_queued"]);
  });

  test("with no email system, each change's notice is skipped with its line, its note is still written, and the cursor moves", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    const made = onChain(row.bodyAddress as Address, SIX[2] as LegalBodyChange, NEXT + 4n);

    expect(await readChangeNotices(deps({ notice: undefined }))).toEqual({
      windows: 1,
      queued: 0,
    });

    expect(outboxRows()).toEqual([]);
    expect(opsNamed("legal_body_change_notice_skipped")).toEqual([
      expect.objectContaining({
        publicId: row.publicId,
        kind: "guardian_recovery_scheduled",
        reason: "no_email_system",
      }),
    ]);
    expect(changeNotes(row).map((e) => e.detail)).toEqual([
      { act: "chain_change", kind: "guardian_recovery_scheduled", txHash: made.txHash },
    ]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(HEAD + 1n);
  });

  test("a Guardian with no recorded address: the notice is skipped with its line, the note is written, and the cursor moves", async () => {
    const row = ourBody(guardian.address, null);
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    onChain(row.bodyAddress as Address, SIX[0] as LegalBodyChange, NEXT);

    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 0 });

    expect(outboxRows()).toEqual([]);
    expect(opsNamed("legal_body_change_notice_skipped")).toEqual([
      expect.objectContaining({ kind: "amendment_scheduled", reason: "no_address" }),
    ]);
    expect(changeNotes(row)).toHaveLength(1);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(HEAD + 1n);
  });

  test("it takes no order lock: a change on a body whose order a door holds is told at once", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    onChain(row.bodyAddress as Address, SIX[3] as LegalBodyChange, NEXT + 1n);
    let release: () => void = () => {};
    const held = withKeyedLock(
      orderLockKey(row.legalBodyId),
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 1 });
    expect(changeNotes(row)).toHaveLength(1);
    release();
    await held;
  });

  test("the windows: each at most NOTICE_WINDOW_BLOCKS blocks, at most NOTICE_WINDOWS_PER_TICK a run, from the cursor towards the head; the next run goes on where it stopped, up to the head", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    chain.state.head = NEXT + 4n * NOTICE_WINDOW_BLOCKS + 10n;
    const late = onChain(
      row.bodyAddress as Address,
      SIX[3] as LegalBodyChange,
      NEXT + 3n * NOTICE_WINDOW_BLOCKS + 1n,
    );
    const early = onChain(
      row.bodyAddress as Address,
      SIX[4] as LegalBodyChange,
      NEXT + NOTICE_WINDOW_BLOCKS - 1n,
    );

    expect(await readChangeNotices(deps())).toEqual({ windows: 3, queued: 1 });
    const w = NOTICE_WINDOW_BLOCKS;
    expect(chain.port.factoryChanges.mock.calls).toEqual([
      [{ fromBlock: NEXT, toBlock: NEXT + w - 1n }],
      [{ fromBlock: NEXT + w, toBlock: NEXT + 2n * w - 1n }],
      [{ fromBlock: NEXT + 2n * w, toBlock: NEXT + 3n * w - 1n }],
    ]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT + 3n * w);
    expect(outboxRows().map((r) => r.idempotency_key)).toEqual([keyOf(row, early)]);

    chain.port.factoryChanges.mockClear();
    expect(await readChangeNotices(deps())).toEqual({ windows: 2, queued: 1 });
    expect(chain.port.factoryChanges.mock.calls).toEqual([
      [{ fromBlock: NEXT + 3n * w, toBlock: NEXT + 4n * w - 1n }],
      [{ fromBlock: NEXT + 4n * w, toBlock: NEXT + 4n * w + 10n }],
    ]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT + 4n * w + 11n);
    expect(
      outboxRows()
        .map((r) => r.idempotency_key)
        .sort(),
    ).toEqual([keyOf(row, early), keyOf(row, late)].sort());
  });

  test("a cursor past the head reads nothing and stays", async () => {
    cursor.start(CHAIN_ID, FACTORY, HEAD + 1n);
    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });
    chain.state.head = HEAD - 3n;
    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });
    expect(chain.port.factoryChanges).not.toHaveBeenCalled();
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(HEAD + 1n);
  });
});

// ── A read that fails ───────────────────────────────────────────────────────────────────────

describe("a read that fails", () => {
  test("the head: one line with the error's name, never its message; nothing is read or written, and no cursor is started", async () => {
    ourBody();
    chain.port.head.mockRejectedValueOnce(new NodeFault());

    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });

    expect(cursor.get(CHAIN_ID, FACTORY)).toBeUndefined();
    expect(chain.port.factoryChanges).not.toHaveBeenCalled();
    expect(ops()).toEqual([
      {
        opslog: "legal_body_change_read_failed",
        at: expect.any(String),
        level: "warn",
        stage: "head",
        errorName: "NodeFault",
      },
    ]);
    expect(printed.join("\n")).not.toContain(FIRST);
    expect(printed.join("\n")).not.toContain("abab");
  });

  test("the window's changes: one line with the error's name and the window; the cursor stays, nothing is queued and no note written; the next run reads the same window", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    const made = onChain(row.bodyAddress as Address, SIX[1] as LegalBodyChange, NEXT + 7n);
    chain.port.factoryChanges.mockRejectedValueOnce(new NodeFault());

    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });

    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT);
    expect(outboxRows()).toEqual([]);
    expect(changeNotes(row)).toEqual([]);
    expect(ops()).toEqual([
      {
        opslog: "legal_body_change_read_failed",
        at: expect.any(String),
        level: "warn",
        stage: "changes",
        errorName: "NodeFault",
        fromBlock: Number(NEXT),
        toBlock: Number(HEAD),
      },
    ]);
    expect(printed.join("\n")).not.toContain(FIRST);
    expect(printed.join("\n")).not.toContain("abab");

    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 1 });
    expect(chain.port.factoryChanges.mock.calls).toEqual([
      [{ fromBlock: NEXT, toBlock: HEAD }],
      [{ fromBlock: NEXT, toBlock: HEAD }],
    ]);
    expect(outboxRows().map((r) => r.idempotency_key)).toEqual([keyOf(row, made)]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(HEAD + 1n);
  });

  test("a failure in the second window keeps the first window's move, and the cursor stops where the unread blocks start", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    chain.state.head = NEXT + 2n * NOTICE_WINDOW_BLOCKS;
    onChain(row.bodyAddress as Address, SIX[3] as LegalBodyChange, NEXT + 1n);
    chain.port.factoryChanges.mockImplementationOnce(async ({ fromBlock, toBlock }) =>
      chain.state.changes.filter((c) => c.blockNumber >= fromBlock && c.blockNumber <= toBlock),
    );
    chain.port.factoryChanges.mockRejectedValueOnce(new NodeFault());

    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 1 });

    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT + NOTICE_WINDOW_BLOCKS);
    expect(changeNotes(row)).toHaveLength(1);
    expect(opsNamed("legal_body_change_read_failed")).toEqual([
      expect.objectContaining({
        stage: "changes",
        errorName: "NodeFault",
        fromBlock: Number(NEXT + NOTICE_WINDOW_BLOCKS),
        toBlock: Number(NEXT + 2n * NOTICE_WINDOW_BLOCKS - 1n),
      }),
    ]);
  });

  test("an agreement that does not re-hash is a read that fails: the run stops before any notice or note of its window, of every body, the cursor stays, one line names the stop; the next run reads the same window again", async () => {
    const fine = ourBody(secondGuardian.address, SECOND);
    const broken = ourBody(guardian.address, FIRST);
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    // A change of a body whose agreement is fine comes first in the window.
    onChain(fine.bodyAddress as Address, SIX[3] as LegalBodyChange, NEXT + 1n);
    onChain(broken.bodyAddress as Address, SIX[5] as LegalBodyChange, NEXT + 2n);
    s.docStore.put(
      agreementDocNames(broken.legalBodyId).terms,
      "a text that is not the one hashed",
    );

    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });

    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT);
    expect(outboxRows()).toEqual([]);
    expect(changeNotes(fine)).toEqual([]);
    expect(changeNotes(broken)).toEqual([]);
    expect(ops()).toEqual([
      expect.objectContaining({
        opslog: "legal_body_agreement_unverifiable",
        legalBodyId: broken.legalBodyId,
        reason: "terms_rehash",
      }),
      {
        opslog: "legal_body_change_read_failed",
        at: expect.any(String),
        level: "error",
        stage: "agreement",
        errorName: "AgreementUnverifiable",
        legalBodyId: broken.legalBodyId,
        fromBlock: Number(NEXT),
        toBlock: Number(HEAD),
      },
    ]);

    printed = [];
    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });
    expect(chain.port.factoryChanges.mock.calls).toEqual([
      [{ fromBlock: NEXT, toBlock: HEAD }],
      [{ fromBlock: NEXT, toBlock: HEAD }],
    ]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT);
    expect(opsNamed("legal_body_change_read_failed")).toHaveLength(1);
  });
});

// ── A notice the queue could not write ──────────────────────────────────────────────────────

describe("a notice the queue could not write", () => {
  test("a fault of the store stops the run as a failed read does: no note of the window, the cursor stays, one line with a fixed name and no error text; the next run, with the store put right, queues the notice once, notes each change once and moves the cursor", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    const made = [
      onChain(row.bodyAddress as Address, SIX[1] as LegalBodyChange, NEXT + 1n),
      onChain(row.bodyAddress as Address, SIX[3] as LegalBodyChange, NEXT + 2n),
    ];
    // The first notice is written; the read of the address for the second meets a busy database.
    const real = emails.recipientsAt.bind(emails);
    let reads = 0;
    const recipientsAt = vi.spyOn(emails, "recipientsAt").mockImplementation((...args) => {
      if (++reads === 2) throw new DiskFault();
      return real(...args);
    });

    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 1 });

    expect(outboxRows().map((r) => r.idempotency_key)).toEqual([
      keyOf(row, made[0] as FactoryChange),
    ]);
    expect(changeNotes(row)).toEqual([]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT);
    expect(ops()).toEqual([
      expect.objectContaining({
        opslog: "legal_body_change_notice_queued",
        kind: "guardian_change_scheduled",
      }),
      {
        opslog: "legal_body_change_notice_enqueue_failed",
        at: expect.any(String),
        level: "error",
        publicId: row.publicId,
        kind: "recovery_wallet_set",
        failed: "store",
      },
      {
        opslog: "legal_body_change_read_failed",
        at: expect.any(String),
        level: "warn",
        stage: "notice",
        errorName: "NoticeNotStored",
        legalBodyId: row.legalBodyId,
        fromBlock: Number(NEXT),
        toBlock: Number(HEAD),
      },
    ]);
    expect(printed.join("\n")).not.toContain("hidden-location");
    expect(printed.join("\n")).not.toContain(FIRST);

    recipientsAt.mockRestore();
    printed = [];
    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 2 });

    expect(
      outboxRows()
        .map((r) => r.idempotency_key)
        .sort(),
    ).toEqual(made.map((c) => keyOf(row, c)).sort());
    // The first notice was in the outbox already: only the second is written, with its line.
    expect(opsNamed("legal_body_change_notice_queued")).toEqual([
      expect.objectContaining({ kind: "recovery_wallet_set" }),
    ]);
    expect(opsNamed("legal_body_change_read_failed")).toEqual([]);
    expect(changeNotes(row).map((e) => (e.detail as { txHash: Hex }).txHash)).toEqual(
      made.map((c) => c.txHash),
    );
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(HEAD + 1n);
  });

  test("a notice whose words cannot be written is a failure of the words: its line, the change still noted, and the window moves on, never held", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    const noneToNone: LegalBodyChange = {
      kind: "recovery_wallet_set",
      previousWallet: zeroAddress,
      wallet: zeroAddress,
    };
    const made = [
      onChain(row.bodyAddress as Address, noneToNone, NEXT + 1n),
      onChain(row.bodyAddress as Address, SIX[1] as LegalBodyChange, NEXT + 2n),
    ];

    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 1 });

    expect(outboxRows().map((r) => r.idempotency_key)).toEqual([
      keyOf(row, made[1] as FactoryChange),
    ]);
    expect(opsNamed("legal_body_change_notice_enqueue_failed")).toEqual([
      expect.objectContaining({ kind: "recovery_wallet_set", failed: "words" }),
    ]);
    expect(opsNamed("legal_body_change_read_failed")).toEqual([]);
    expect(changeNotes(row).map((e) => e.detail)).toEqual([
      { act: "chain_change", kind: "recovery_wallet_set", txHash: made[0]?.txHash },
      { act: "chain_change", kind: "guardian_change_scheduled", txHash: made[1]?.txHash },
    ]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(HEAD + 1n);
  });
});

// ── A crash, and another run ────────────────────────────────────────────────────────────────

describe("a crash, and another run", () => {
  test("a crash after the outbox write and before the cursor's move: the run throws, nothing of the window's transaction is kept; the next run reads the window again and queues nothing twice", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    const made = [
      onChain(row.bodyAddress as Address, SIX[1] as LegalBodyChange, NEXT + 1n),
      onChain(row.bodyAddress as Address, SIX[3] as LegalBodyChange, NEXT + 2n),
    ];
    const advance = vi.spyOn(cursor, "advance").mockImplementationOnce(() => {
      throw new DiskFault();
    });

    await expect(readChangeNotices(deps())).rejects.toThrow(DiskFault);
    expect(
      outboxRows()
        .map((r) => r.idempotency_key)
        .sort(),
    ).toEqual(made.map((c) => keyOf(row, c)).sort());
    expect(changeNotes(row)).toEqual([]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT);

    printed = [];
    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 2 });
    expect(advance).toHaveBeenCalledTimes(2);
    expect(
      outboxRows()
        .map((r) => r.idempotency_key)
        .sort(),
    ).toEqual(made.map((c) => keyOf(row, c)).sort());
    // Asked again, the queue writes nothing and no line.
    expect(opsNamed("legal_body_change_notice_queued")).toEqual([]);
    expect(changeNotes(row).map((e) => (e.detail as { txHash: Hex }).txHash)).toEqual(
      made.map((c) => c.txHash),
    );
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(HEAD + 1n);
  });

  test("a note that cannot be written takes the cursor's move and the window's other notes back with it", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    onChain(row.bodyAddress as Address, SIX[1] as LegalBodyChange, NEXT + 1n);
    onChain(row.bodyAddress as Address, SIX[3] as LegalBodyChange, NEXT + 2n);
    const real = s.repo.recordEvent.bind(s.repo);
    let writes = 0;
    vi.spyOn(s.repo, "recordEvent").mockImplementation((...args) => {
      if (++writes === 2) throw new DiskFault();
      real(...args);
    });

    await expect(readChangeNotices(deps())).rejects.toThrow(DiskFault);

    expect(changeNotes(row)).toEqual([]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT);
  });

  test("a run that finds the cursor moved by another run meanwhile writes nothing for the window, says so in one line, and stops", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    chain.state.head = NEXT + 2n * NOTICE_WINDOW_BLOCKS;
    onChain(row.bodyAddress as Address, SIX[1] as LegalBodyChange, NEXT + 1n);
    // Another run reads the same window and moves the cursor while this one reads it.
    chain.port.factoryChanges.mockImplementationOnce(async ({ fromBlock, toBlock }) => {
      cursor.advance(CHAIN_ID, FACTORY, fromBlock, toBlock + 1n);
      return chain.state.changes.filter(
        (c) => c.blockNumber >= fromBlock && c.blockNumber <= toBlock,
      );
    });

    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 1 });

    expect(chain.port.factoryChanges).toHaveBeenCalledTimes(1);
    expect(changeNotes(row)).toEqual([]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT + NOTICE_WINDOW_BLOCKS);
    expect(opsNamed("legal_body_change_cursor_moved")).toEqual([
      {
        opslog: "legal_body_change_cursor_moved",
        at: expect.any(String),
        level: "info",
        fromBlock: Number(NEXT),
        toBlock: Number(NEXT + NOTICE_WINDOW_BLOCKS - 1n),
      },
    ]);
  });

  test("a fault of the database while starting the cursor is thrown to the caller, with nothing written", async () => {
    vi.spyOn(cursor, "start").mockImplementationOnce(() => {
      throw new DiskFault();
    });
    await expect(readChangeNotices(deps())).rejects.toThrow(DiskFault);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBeUndefined();
  });
});

// ── The values ──────────────────────────────────────────────────────────────────────────────

describe("the values", () => {
  test("windows of 5,000 blocks, three a run", () => {
    expect(NOTICE_WINDOW_BLOCKS).toBe(5_000n);
    expect(NOTICE_WINDOWS_PER_TICK).toBe(3);
  });
});
