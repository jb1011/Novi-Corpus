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
  NOTICE_BEHIND_ALARM_BLOCKS,
  NOTICE_HEAD_MARGIN_BLOCKS,
  NOTICE_WINDOWS_PER_TICK,
  NOTICE_WINDOW_BLOCKS,
  NOTICE_WINDOW_FLOOR_BLOCKS,
  readChangeNotices,
} from "../../src/legalBody/changeNotices";
import { orderLockKey } from "../../src/legalBody/orders";
import { alertOf } from "../../src/observability/criticalAlerts";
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
/** The last block a run reads at HEAD: the head less the margin. */
const READ_TO = HEAD - NOTICE_HEAD_MARGIN_BLOCKS;
const NEW_HASH = keccak256(toHex("the amended text"));

/** One change of each of the six kinds, on a body whose Guardian is `guardian`. */
const SIX: LegalBodyChange[] = [
  {
    kind: "amendment_scheduled",
    newHash: NEW_HASH,
    recordedBy: RELAYER,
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
    environment: "sandbox",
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

/** `change` on `body`, recorded in the transaction and block of `with`, at log `logIndex`. */
function inTheSameTransaction(
  with_: FactoryChange,
  body: Address,
  change: LegalBodyChange,
  logIndex: number,
): FactoryChange {
  const made: FactoryChange = { ...with_, body, change, logIndex };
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

    expect(chain.port.factoryChanges.mock.calls).toEqual([[{ fromBlock: NEXT, toBlock: READ_TO }]]);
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
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(READ_TO + 1n);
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
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(READ_TO + 1n);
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
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(READ_TO + 1n);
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
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(READ_TO + 1n);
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
    chain.state.head = NEXT + 4n * NOTICE_WINDOW_BLOCKS + 10n + NOTICE_HEAD_MARGIN_BLOCKS;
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

// ── The margin behind the head ──────────────────────────────────────────────────────────────

describe("the margin behind the head", () => {
  test("every window ends NOTICE_HEAD_MARGIN_BLOCKS below the head: a change inside the margin is read by a later run, once the head has moved past it", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    const inside = onChain(row.bodyAddress as Address, SIX[1] as LegalBodyChange, READ_TO + 1n);

    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 0 });
    expect(chain.port.factoryChanges.mock.calls).toEqual([[{ fromBlock: NEXT, toBlock: READ_TO }]]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(READ_TO + 1n);
    expect(outboxRows()).toEqual([]);

    chain.state.head = HEAD + 1n;
    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 1 });
    expect(chain.port.factoryChanges.mock.calls[1]).toEqual([
      { fromBlock: READ_TO + 1n, toBlock: READ_TO + 1n },
    ]);
    expect(outboxRows().map((r) => r.idempotency_key)).toEqual([keyOf(row, inside)]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(READ_TO + 2n);
  });

  test("the margin bounds every window of a run, the last one included", async () => {
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    chain.state.head = NEXT + 2n * NOTICE_WINDOW_BLOCKS + 7n + NOTICE_HEAD_MARGIN_BLOCKS;

    expect(await readChangeNotices(deps())).toEqual({ windows: 3, queued: 0 });
    const readTo = chain.state.head - NOTICE_HEAD_MARGIN_BLOCKS;
    for (const [window] of chain.port.factoryChanges.mock.calls)
      expect(window.toBlock).toBeLessThanOrEqual(readTo);
    expect(chain.port.factoryChanges.mock.calls.at(-1)).toEqual([
      { fromBlock: NEXT + 2n * NOTICE_WINDOW_BLOCKS, toBlock: readTo },
    ]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(readTo + 1n);
  });

  test("a head inside the margin reads nothing and moves nothing; one block past it reads one block", async () => {
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    chain.state.head = NEXT + NOTICE_HEAD_MARGIN_BLOCKS - 1n;
    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });
    expect(chain.port.factoryChanges).not.toHaveBeenCalled();
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT);
    expect(ops()).toEqual([]);

    chain.state.head = NEXT + NOTICE_HEAD_MARGIN_BLOCKS;
    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 0 });
    expect(chain.port.factoryChanges.mock.calls).toEqual([[{ fromBlock: NEXT, toBlock: NEXT }]]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT + 1n);
  });

  test("after a first start, the next run reads nothing until the head is the margin past the start", async () => {
    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(HEAD + 1n);

    chain.state.head = HEAD + NOTICE_HEAD_MARGIN_BLOCKS;
    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });
    expect(chain.port.factoryChanges).not.toHaveBeenCalled();

    chain.state.head = HEAD + NOTICE_HEAD_MARGIN_BLOCKS + 1n;
    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 0 });
    expect(chain.port.factoryChanges.mock.calls).toEqual([
      [{ fromBlock: HEAD + 1n, toBlock: HEAD + 1n }],
    ]);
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
        toBlock: Number(READ_TO),
      },
    ]);
    expect(printed.join("\n")).not.toContain(FIRST);
    expect(printed.join("\n")).not.toContain("abab");

    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 1 });
    expect(chain.port.factoryChanges.mock.calls).toEqual([
      [{ fromBlock: NEXT, toBlock: READ_TO }],
      [{ fromBlock: NEXT, toBlock: READ_TO }],
    ]);
    expect(outboxRows().map((r) => r.idempotency_key)).toEqual([keyOf(row, made)]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(READ_TO + 1n);
  });

  test("a failure in the second window keeps the first window's move, and the cursor stops where the unread blocks start", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    chain.state.head = NEXT + 2n * NOTICE_WINDOW_BLOCKS + NOTICE_HEAD_MARGIN_BLOCKS;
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

  test("an agreement that does not re-hash is a read that fails: the run stops before any notice or note of its window, of every body, the cursor stays, one CRITICAL line names the stop; the next run reads the same window again", async () => {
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
        severity: "CRITICAL",
        stage: "agreement",
        errorName: "AgreementUnverifiable",
        legalBodyId: broken.legalBodyId,
        fromBlock: Number(NEXT),
        toBlock: Number(READ_TO),
      },
    ]);

    // The forwarder posts it; no field of it leaves.
    expect(alertOf("legal_body_change_read_failed", ops()[1] as Record<string, unknown>)).toEqual({
      rule: "legal_body_change_read_failed",
      key: "legal_body_change_read_failed",
      detail: {},
    });

    printed = [];
    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });
    expect(chain.port.factoryChanges.mock.calls).toEqual([
      [{ fromBlock: NEXT, toBlock: READ_TO }],
      [{ fromBlock: NEXT, toBlock: READ_TO }],
    ]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT);
    expect(opsNamed("legal_body_change_read_failed")).toHaveLength(1);
  });
});

// ── A notice the queue could not write ──────────────────────────────────────────────────────

describe("a notice the queue could not write", () => {
  test("a fault of the store stops the run as a failed read does: no note of the window, the cursor stays, one CRITICAL line with a fixed name and no error text; the next run, with the store put right, queues the notice once, notes each change once and moves the cursor", async () => {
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
        level: "error",
        severity: "CRITICAL",
        stage: "notice",
        errorName: "NoticeNotStored",
        legalBodyId: row.legalBodyId,
        fromBlock: Number(NEXT),
        toBlock: Number(READ_TO),
      },
    ]);
    expect(printed.join("\n")).not.toContain("hidden-location");
    expect(printed.join("\n")).not.toContain(FIRST);
    // The forwarder posts the stop; the queue's own line of the store is no page of its own.
    expect(alertOf("legal_body_change_read_failed", ops()[2] as Record<string, unknown>)).toEqual({
      rule: "legal_body_change_read_failed",
      key: "legal_body_change_read_failed",
      detail: {},
    });
    expect(
      alertOf("legal_body_change_notice_enqueue_failed", ops()[1] as Record<string, unknown>),
    ).toBeUndefined();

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
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(READ_TO + 1n);
  });

  test("a notice whose words cannot be written is a failure of the words: one CRITICAL line, the change still noted, and the window moves on, never held", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    // A log's index the notice's key refuses: what cannot be told truthfully.
    const made = [
      onChain(row.bodyAddress as Address, SIX[3] as LegalBodyChange, NEXT + 1n, -1),
      onChain(row.bodyAddress as Address, SIX[1] as LegalBodyChange, NEXT + 2n),
    ];

    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 1 });

    expect(outboxRows().map((r) => r.idempotency_key)).toEqual([
      keyOf(row, made[1] as FactoryChange),
    ]);
    const failed = opsNamed("legal_body_change_notice_enqueue_failed");
    expect(failed).toEqual([
      {
        opslog: "legal_body_change_notice_enqueue_failed",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        publicId: row.publicId,
        kind: "recovery_wallet_set",
        failed: "words",
      },
    ]);
    // The forwarder posts it, with the change's kind only.
    expect(
      alertOf("legal_body_change_notice_enqueue_failed", failed[0] as Record<string, unknown>)
        ?.detail,
    ).toEqual({ kind: "recovery_wallet_set" });
    expect(opsNamed("legal_body_change_read_failed")).toEqual([]);
    expect(changeNotes(row).map((e) => e.detail)).toEqual([
      { act: "chain_change", kind: "recovery_wallet_set", txHash: made[0]?.txHash },
      { act: "chain_change", kind: "guardian_change_scheduled", txHash: made[1]?.txHash },
    ]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(READ_TO + 1n);
  });

  test("a recovery wallet set from none to none is told as any other change: one email in its own words, the change noted, no skip and no CRITICAL line, and the window moves on", async () => {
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

    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 2 });

    const rows = Object.fromEntries(outboxRows().map((r) => [r.idempotency_key, r]));
    expect(Object.keys(rows).sort()).toEqual(made.map((c) => keyOf(row, c)).sort());
    const words = legalBodyChangeNoticeEmail({
      change: noneToNone,
      legalName: legalNameOf(row),
      agentId: row.agentId as string,
      recordedAt: made[0]?.blockTime as number,
      txHash: made[0]?.txHash as Hex,
      postalAddress: POSTAL,
    });
    expect(rows[keyOf(row, made[0] as FactoryChange)]).toMatchObject({
      kind: "legal_body_change_notice",
      to_address: FIRST,
      subject: "Guardian notice: a call left a legal body with no recovery wallet, as before",
      text: words.text,
      html: words.html,
    });
    expect(opsNamed("legal_body_change_notice_queued").map((l) => l.kind)).toEqual([
      "recovery_wallet_set",
      "guardian_change_scheduled",
    ]);
    expect(opsNamed("legal_body_change_notice_skipped")).toEqual([]);
    expect(opsNamed("legal_body_change_notice_enqueue_failed")).toEqual([]);
    expect(ops().filter((l) => l.severity === "CRITICAL")).toEqual([]);
    expect(changeNotes(row).map((e) => e.detail)).toEqual([
      { act: "chain_change", kind: "recovery_wallet_set", txHash: made[0]?.txHash },
      { act: "chain_change", kind: "guardian_change_scheduled", txHash: made[1]?.txHash },
    ]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(READ_TO + 1n);
  });
});

// ── A completed change of Guardian Wallet, and the recovery wallet it removed ───────────────

describe("a completed change of Guardian Wallet, and the recovery wallet it removed", () => {
  /** The factory's completion: the recovery wallet removed, then the Guardian Wallet changed, in
   *  one transaction, in that order. */
  const REMOVED: LegalBodyChange = {
    kind: "recovery_wallet_set",
    previousWallet: RECOVERY,
    wallet: zeroAddress,
  };

  test.each([
    { name: "a change", newGuardian: NEW_GUARDIAN, byRecovery: false },
    { name: "a recovery", newGuardian: RECOVERY, byRecovery: true },
  ])(
    "$name completed: the removal of the recovery wallet in its transaction, on the same legal body, sends no email, and the Guardian-changed email says it; both changes are noted, no line is written for the removal, and the window moves on",
    async ({ newGuardian, byRecovery }) => {
      const row = ourBody();
      cursor.start(CHAIN_ID, FACTORY, NEXT);
      const body = row.bodyAddress as Address;
      const removal = onChain(body, REMOVED, NEXT + 1n, 2);
      const changed = inTheSameTransaction(
        removal,
        body,
        {
          kind: "guardian_changed",
          previousGuardian: guardian.address,
          newGuardian,
          byRecovery,
        },
        3,
      );

      expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 1 });

      const rows = outboxRows();
      expect(rows.map((r) => r.idempotency_key)).toEqual([keyOf(row, changed)]);
      expect(rows[0]).toMatchObject({
        to_address: FIRST,
        subject: "Guardian notice: the Guardian Wallet of a legal body has changed",
      });
      expect(String(rows[0]?.text)).toContain(
        "A completed change removes the recovery wallet, if the legal body had one.",
      );
      expect(opsNamed("legal_body_change_notice_queued").map((l) => l.kind)).toEqual([
        "guardian_changed",
      ]);
      expect(opsNamed("legal_body_change_notice_skipped")).toEqual([]);
      expect(opsNamed("legal_body_change_notice_enqueue_failed")).toEqual([]);
      expect(changeNotes(row).map((e) => e.detail)).toEqual([
        { act: "chain_change", kind: "recovery_wallet_set", txHash: removal.txHash },
        { act: "chain_change", kind: "guardian_changed", txHash: changed.txHash },
      ]);
      expect(cursor.get(CHAIN_ID, FACTORY)).toBe(READ_TO + 1n);
    },
  );

  test("a removal in another transaction, a removal of another legal body in the same transaction, and a wallet set in the transaction that completed the change are each told as any other", async () => {
    const first = ourBody(guardian.address, FIRST);
    const second = ourBody(secondGuardian.address, SECOND);
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    const firstBody = first.bodyAddress as Address;
    const changed = onChain(firstBody, SIX[5] as LegalBodyChange, NEXT + 1n, 3);
    const told = [
      // The other legal body's removal, in the transaction that changed the first's Guardian.
      inTheSameTransaction(changed, second.bodyAddress as Address, REMOVED, 4),
      // A wallet named in that transaction: not a removal.
      inTheSameTransaction(
        changed,
        firstBody,
        { kind: "recovery_wallet_set", previousWallet: zeroAddress, wallet: OTHER },
        5,
      ),
      // The first legal body's removal, in a transaction of its own.
      onChain(firstBody, REMOVED, NEXT + 2n, 2),
    ];

    expect(await readChangeNotices(deps())).toEqual({ windows: 1, queued: 4 });

    const rows = Object.fromEntries(outboxRows().map((r) => [r.idempotency_key, r]));
    expect(Object.keys(rows).sort()).toEqual(
      [
        keyOf(first, changed),
        keyOf(second, told[0] as FactoryChange),
        keyOf(first, told[1] as FactoryChange),
        keyOf(first, told[2] as FactoryChange),
      ].sort(),
    );
    expect(rows[keyOf(second, told[0] as FactoryChange)]).toMatchObject({
      to_address: SECOND,
      subject: "Guardian notice: the recovery wallet of a legal body was removed",
    });
    expect(rows[keyOf(first, told[1] as FactoryChange)]).toMatchObject({
      to_address: FIRST,
      subject: "Guardian notice: the recovery wallet of a legal body was set",
    });
    expect(rows[keyOf(first, told[2] as FactoryChange)]).toMatchObject({
      to_address: FIRST,
      subject: "Guardian notice: the recovery wallet of a legal body was removed",
    });
    expect(changeNotes(first)).toHaveLength(3);
    expect(changeNotes(second)).toHaveLength(1);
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
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(READ_TO + 1n);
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

// ── What pages someone ──────────────────────────────────────────────────────────────────────

/** A node's refusal of a window as too wide, as Arc's node words it. */
class RangeTooLarge extends Error {
  constructor() {
    super("requested range too large");
    this.name = "RangeTooLarge";
  }
}

describe("a window the node refuses as too wide", () => {
  test("it is halved, down to the floor, and the run goes on with the narrower window", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    chain.state.head = NEXT + NOTICE_WINDOW_BLOCKS + NOTICE_HEAD_MARGIN_BLOCKS;
    const made = onChain(row.bodyAddress as Address, SIX[3] as LegalBodyChange, NEXT + 1_300n);
    // The node serves 1,250 blocks at most.
    chain.port.factoryChanges.mockImplementation(async ({ fromBlock, toBlock }) => {
      if (toBlock - fromBlock + 1n > 1_250n) throw new RangeTooLarge();
      return chain.state.changes.filter(
        (c) => c.blockNumber >= fromBlock && c.blockNumber <= toBlock,
      );
    });

    expect(await readChangeNotices(deps())).toEqual({ windows: 3, queued: 1 });

    expect(chain.port.factoryChanges.mock.calls).toEqual([
      [{ fromBlock: NEXT, toBlock: NEXT + 4_999n }],
      [{ fromBlock: NEXT, toBlock: NEXT + 2_499n }],
      [{ fromBlock: NEXT, toBlock: NEXT + 1_249n }],
      [{ fromBlock: NEXT + 1_250n, toBlock: NEXT + 2_499n }],
      [{ fromBlock: NEXT + 2_500n, toBlock: NEXT + 3_749n }],
    ]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT + 3_750n);
    expect(outboxRows().map((r) => r.idempotency_key)).toEqual([keyOf(row, made)]);
    expect(opsNamed("legal_body_change_read_failed")).toEqual([]);
  });

  test("refused at the floor too: the run stops with the cursor in place and one warn line; the stall alarm pages once the cursor is far enough behind", async () => {
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    chain.state.head = NEXT + NOTICE_BEHIND_ALARM_BLOCKS + NOTICE_HEAD_MARGIN_BLOCKS;
    chain.port.factoryChanges.mockRejectedValue(new RangeTooLarge());

    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });

    // The first window is cut at the head less the margin, then halved down to the floor.
    const first = NOTICE_BEHIND_ALARM_BLOCKS + 1n;
    expect(chain.port.factoryChanges.mock.calls).toEqual([
      [{ fromBlock: NEXT, toBlock: NEXT + first - 1n }],
      [{ fromBlock: NEXT, toBlock: NEXT + first / 2n - 1n }],
      [{ fromBlock: NEXT, toBlock: NEXT + NOTICE_WINDOW_FLOOR_BLOCKS - 1n }],
    ]);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT);
    expect(opsNamed("legal_body_change_read_failed")).toEqual([
      {
        opslog: "legal_body_change_read_failed",
        at: expect.any(String),
        level: "warn",
        stage: "changes",
        errorName: "RangeTooLarge",
        fromBlock: Number(NEXT),
        toBlock: Number(NEXT + NOTICE_WINDOW_FLOOR_BLOCKS - 1n),
      },
    ]);
    expect(opsNamed("legal_body_change_reader_behind")).toEqual([
      expect.objectContaining({
        severity: "CRITICAL",
        lagBlocks: Number(NOTICE_BEHIND_ALARM_BLOCKS + NOTICE_HEAD_MARGIN_BLOCKS + 1n),
      }),
    ]);
    expect(printed.join("\n")).not.toContain("requested range");
  });
});

describe("the stall alarm", () => {
  test("a run that ends more than NOTICE_BEHIND_ALARM_BLOCKS behind the head writes one CRITICAL line with the lag in blocks, whatever stopped it: here the node refuses the window", async () => {
    ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    chain.state.head = NEXT + NOTICE_BEHIND_ALARM_BLOCKS;
    chain.port.factoryChanges.mockRejectedValue(new NodeFault());

    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });

    const behind = opsNamed("legal_body_change_reader_behind");
    expect(behind).toEqual([
      {
        opslog: "legal_body_change_reader_behind",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        lagBlocks: Number(NOTICE_BEHIND_ALARM_BLOCKS + 1n),
        nextBlock: Number(NEXT),
        headBlock: Number(NEXT + NOTICE_BEHIND_ALARM_BLOCKS),
      },
    ]);
    // The forwarder posts the lag; the key is the line's name alone, so a lag that grows run after
    // run is one alert, posted once, then at most once an hour.
    const posted = alertOf("legal_body_change_reader_behind", behind[0] as Record<string, unknown>);
    expect(posted).toEqual({
      rule: "legal_body_change_reader_behind",
      key: "legal_body_change_reader_behind",
      detail: { lagBlocks: Number(NOTICE_BEHIND_ALARM_BLOCKS + 1n) },
    });
    chain.state.head += 60n;
    await readChangeNotices(deps());
    const later = opsNamed("legal_body_change_reader_behind")[1] as Record<string, unknown>;
    expect(later.lagBlocks).toBe(Number(NOTICE_BEHIND_ALARM_BLOCKS + 61n));
    expect(alertOf("legal_body_change_reader_behind", later)?.key).toBe(posted?.key);
    expect(printed.join("\n")).not.toContain("abab");
  });

  test("at the alarm's bound, or when the run caught up, no line", async () => {
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    chain.state.head = NEXT + NOTICE_BEHIND_ALARM_BLOCKS - 1n;
    chain.port.factoryChanges.mockRejectedValueOnce(new NodeFault());
    await readChangeNotices(deps());
    expect(opsNamed("legal_body_change_reader_behind")).toEqual([]);

    // Behind by far more, but the run reads its windows and is then within the bound.
    chain.state.head = NEXT + 2n * NOTICE_WINDOW_BLOCKS;
    expect(await readChangeNotices(deps())).toEqual({ windows: 2, queued: 0 });
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(chain.state.head - NOTICE_HEAD_MARGIN_BLOCKS + 1n);
    expect(opsNamed("legal_body_change_reader_behind")).toEqual([]);
  });

  test("a run that reads its three windows and is still behind writes the line: a long outage pages while it is caught up", async () => {
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    chain.state.head = NEXT + 3n * NOTICE_WINDOW_BLOCKS + NOTICE_BEHIND_ALARM_BLOCKS;

    expect(await readChangeNotices(deps())).toEqual({ windows: 3, queued: 0 });
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT + 3n * NOTICE_WINDOW_BLOCKS);
    expect(opsNamed("legal_body_change_reader_behind")).toEqual([
      expect.objectContaining({ lagBlocks: Number(NOTICE_BEHIND_ALARM_BLOCKS + 1n) }),
    ]);
  });

  test("the agreement stop pages at once, and the alarm too once the run is far enough behind", async () => {
    const broken = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    chain.state.head = NEXT + NOTICE_BEHIND_ALARM_BLOCKS + 5n;
    onChain(broken.bodyAddress as Address, SIX[5] as LegalBodyChange, NEXT + 2n);
    s.docStore.put(
      agreementDocNames(broken.legalBodyId).terms,
      "a text that is not the one hashed",
    );

    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });
    expect(
      ops()
        .filter((l) => l.severity === "CRITICAL")
        .map((l) => [l.opslog, l.stage]),
    ).toEqual([
      ["legal_body_change_read_failed", "agreement"],
      ["legal_body_change_reader_behind", undefined],
    ]);
  });

  test("a fault of the database that throws out of the run still writes the line, from the cursor the run last moved", async () => {
    const row = ourBody();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    chain.state.head = NEXT + NOTICE_WINDOW_BLOCKS + NOTICE_BEHIND_ALARM_BLOCKS;
    onChain(row.bodyAddress as Address, SIX[1] as LegalBodyChange, NEXT + NOTICE_WINDOW_BLOCKS);
    const real = cursor.advance.bind(cursor);
    let moves = 0;
    vi.spyOn(cursor, "advance").mockImplementation((...args) => {
      if (++moves === 2) throw new DiskFault();
      return real(...args);
    });

    await expect(readChangeNotices(deps())).rejects.toThrow(DiskFault);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(NEXT + NOTICE_WINDOW_BLOCKS);
    expect(opsNamed("legal_body_change_reader_behind")).toEqual([
      expect.objectContaining({
        lagBlocks: Number(NOTICE_BEHIND_ALARM_BLOCKS + 1n),
        nextBlock: Number(NEXT + NOTICE_WINDOW_BLOCKS),
      }),
    ]);
    expect(printed.join("\n")).not.toContain("hidden-location");
  });

  test("a head that cannot be read, a first start, and a cursor another run moved write no alarm", async () => {
    chain.port.head.mockRejectedValueOnce(new NodeFault());
    await readChangeNotices(deps());
    expect(cursor.get(CHAIN_ID, FACTORY)).toBeUndefined();

    // A first start far up the chain: the cursor is at the head plus one, nothing behind it.
    chain.state.head = HEAD + 10n * NOTICE_BEHIND_ALARM_BLOCKS;
    await readChangeNotices(deps());
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(chain.state.head + 1n);

    // Another run moves the cursor up to the head while this one reads a window far behind it:
    // this run says so and stops, and the run that moved it is the one that knows the lag.
    db.prepare("DELETE FROM legal_body_notice_cursor").run();
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    const top = chain.state.head + 1n;
    chain.port.factoryChanges.mockImplementationOnce(async ({ fromBlock }) => {
      cursor.advance(CHAIN_ID, FACTORY, fromBlock, top);
      return [];
    });
    expect(await readChangeNotices(deps())).toEqual({ windows: 0, queued: 0 });
    expect(opsNamed("legal_body_change_cursor_moved")).toHaveLength(1);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(top);
    expect(opsNamed("legal_body_change_reader_behind")).toEqual([]);
  });
});

describe("a notice skipped on a production deployment", () => {
  test("with no email system, or no address recorded, the skip is a CRITICAL line the forwarder posts; the change is still noted, and the window moves on", async () => {
    const row = ourBody(guardian.address, null);
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    onChain(row.bodyAddress as Address, SIX[0] as LegalBodyChange, NEXT + 1n);
    onChain(row.bodyAddress as Address, SIX[2] as LegalBodyChange, NEXT + 2n, 4);

    expect(await readChangeNotices(deps({ environment: "production" }))).toEqual({
      windows: 1,
      queued: 0,
    });
    chain.state.head += 1n;
    onChain(row.bodyAddress as Address, SIX[1] as LegalBodyChange, READ_TO + 1n);
    expect(await readChangeNotices(deps({ environment: "production", notice: undefined }))).toEqual(
      { windows: 1, queued: 0 },
    );

    const skipped = opsNamed("legal_body_change_notice_skipped");
    expect(skipped.map((l) => [l.level, l.severity, l.kind, l.reason])).toEqual([
      ["error", "CRITICAL", "amendment_scheduled", "no_address"],
      ["error", "CRITICAL", "guardian_recovery_scheduled", "no_address"],
      ["error", "CRITICAL", "guardian_change_scheduled", "no_email_system"],
    ]);
    for (const line of skipped)
      expect(alertOf("legal_body_change_notice_skipped", line)?.detail).toEqual({
        kind: line.kind,
      });
    expect(changeNotes(row)).toHaveLength(3);
    expect(cursor.get(CHAIN_ID, FACTORY)).toBe(READ_TO + 2n);
  });

  test("on a sandbox deployment the same skips stay info lines, which page no one", async () => {
    const row = ourBody(guardian.address, null);
    cursor.start(CHAIN_ID, FACTORY, NEXT);
    onChain(row.bodyAddress as Address, SIX[0] as LegalBodyChange, NEXT + 1n);
    await readChangeNotices(deps());
    const [line] = opsNamed("legal_body_change_notice_skipped");
    expect(line).toMatchObject({ level: "info", reason: "no_address" });
    expect(line?.severity).toBeUndefined();
    expect(alertOf("legal_body_change_notice_skipped", line as Record<string, unknown>)).toBe(
      undefined,
    );
  });
});

// ── The values ──────────────────────────────────────────────────────────────────────────────

describe("the values", () => {
  test("windows of 5,000 blocks, three a run", () => {
    expect(NOTICE_WINDOW_BLOCKS).toBe(5_000n);
    expect(NOTICE_WINDOWS_PER_TICK).toBe(3);
  });

  test("a margin of 20 blocks behind the head, a floor of 500 blocks for a halved window, and an alarm past 1,800 blocks behind (15 minutes at 2 blocks a second)", () => {
    expect(NOTICE_HEAD_MARGIN_BLOCKS).toBe(20n);
    expect(NOTICE_WINDOW_FLOOR_BLOCKS).toBe(500n);
    expect(NOTICE_BEHIND_ALARM_BLOCKS).toBe(1_800n);
  });
});
