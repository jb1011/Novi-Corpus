/**
 * The operator's commands over the access list: `access:add`, `access:remove` and `access:list`.
 *
 * Each command opens the database through the configuration, so every test works in a temporary
 * data directory, migrated, and reads the rows through its own connection over the same file. The
 * exported functions are called with a configuration of the test's own (the list required, or
 * not) and a fixed clock; one run through `buildCli` proves the registration.
 *
 * Every address is an invention, never a real wallet.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { getAddress, isAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  ACCESS_LABEL,
  addAccess,
  listAccess,
  parseAccessAddress,
  removeAccess,
} from "../../src/cli/access";
import { buildCli } from "../../src/cli/index";
import { osUser } from "../../src/cli/operator";
import { SqliteAccessListRepository } from "../../src/persistence/accessListRepository";
import { migrate, openDatabase } from "../../src/persistence/db";

/** Invented addresses, in lower case: each one's checksummed spelling has capital letters. */
const A = "0xacce550000000000000000000000000000a0001a";
const B = "0xacce550000000000000000000000000000b0002b";
const C = "0xacce550000000000000000000000000000c0003c";
const D = "0xacce550000000000000000000000000000d0004d";

/** 2026-12-07T10:00:00Z. */
const T0 = Date.parse("2026-12-07T10:00:00.000Z");
const HOUR = 3_600_000;
const clock = (ms: number) => () => ms;
const iso = (ms: number) => new Date(ms).toISOString();

const ON = { accessList: { required: true } };
const OFF = { accessList: { required: false } };

const NOT_HERE =
  "refusing: the access list table is not here yet: start the API of this build once, then run this again";
const NOT_AN_ADDRESS =
  "refusing: the address must be a wallet address: 0x and 40 hexadecimal characters";
const BAD_CHECKSUM =
  "refusing: the address mixes capital and lower-case letters that do not match its checksum, so a character may be wrong: copy it again from where it came from";
const LABEL_RULE =
  "refusing: --label must match ^[a-z0-9._-]{2,40}$: a reference of your own, never the person's name";
const REMOVAL_NOTE =
  "Nothing this account already made was changed. To stop what exists: legal-body:revoke stops an order or a legal body; company:revoke revokes a company of any provider (it takes no new order and its legal body's statement reads revoked, but a filing already sent to the provider goes on); formation:abandon clears only a filing parked before it reached the provider.";

let dir: string;
let db: Database.Database;
let repo: SqliteAccessListRepository;
/** Every line written to standard output, the commands' and the ops lines alike. */
let printed: string[];
const savedEnv = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "access-commands-"));
  process.env.DATA_DIR = dir;
  process.env.ARC_TESTNET_RPC_URL = "https://rpc.example";
  process.env.PLATFORM_PRIVATE_KEY = `0x${"a".repeat(64)}`;
  for (const name of ["ARC_NETWORK", "ACCESS_LIST_REQUIRED", "DOOLA_API_KEY", "OPERATOR_NAME"])
    Reflect.deleteProperty(process.env, name);
  db = openDatabase(join(dir, "legalbody.db"));
  migrate(db);
  repo = new SqliteAccessListRepository(db);
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...savedEnv };
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

// ── Fixtures ──────────────────────────────────────────────────────────────────────────────────

const isOpsLine = (line: string): boolean => {
  try {
    const parsed = JSON.parse(line) as unknown;
    return typeof parsed === "object" && parsed !== null && "opslog" in parsed;
  } catch {
    return false;
  }
};

/** The ops lines written so far, parsed. */
const opsLines = (): Record<string, unknown>[] =>
  printed.filter(isOpsLine).map((line) => JSON.parse(line) as Record<string, unknown>);

const rows = (): unknown[] => db.prepare("SELECT * FROM access_list ORDER BY address").all();

const totalChanges = (): number =>
  (db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;

/** The refusal's message: the call must throw. */
function refusalOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected a refusal");
}

function added(address: string, at: number, label = "pilot-a", operator = "op-a") {
  return addAccess(db, ON, address, { label, operator, yes: true }, clock(at));
}

function removed(address: string, at: number, reason = "pilot ended", operator = "op-b") {
  return removeAccess(db, ON, address, { reason, operator, yes: true }, clock(at));
}

// ── access:add ────────────────────────────────────────────────────────────────────────────────

describe("access:add", () => {
  test("add without --yes prints what it would write and writes nothing, no ops line", () => {
    const out = addAccess(db, ON, A, { label: "pilot-a", operator: "op-a" }, clock(T0));

    expect(out).toEqual({
      written: false,
      wouldAdd: { address: getAddress(A), label: "pilot-a" },
      previous: null,
      note: "nothing was written: run the same command with --yes to add this address",
      required: true,
    });
    expect(rows()).toEqual([]);
    expect(opsLines()).toEqual([]);
  });

  test("add with --yes writes the row under the checksummed address with the operator and the OS user, and one access_list_changed line with the first ten characters of the address", () => {
    const out = added(A, T0);

    expect(out).toEqual({
      written: true,
      address: getAddress(A),
      label: "pilot-a",
      addedAt: "2026-12-07T10:00:00.000Z",
      operator: "op-a",
      previous: null,
      required: true,
    });
    expect(repo.find(A)).toEqual({
      address: getAddress(A),
      label: "pilot-a",
      addedAt: T0,
      addedBy: "op-a",
      addedOsUser: osUser(),
      removed: null,
    });
    expect(opsLines()).toEqual([
      {
        opslog: "access_list_changed",
        at: expect.any(String),
        act: "added",
        tenant: "0xACcE5500…",
        operator: "op-a",
        osUser: osUser(),
      },
    ]);
  });
});

// ── Review Focus 1: the address as the operator pastes it ────────────────────────────────────

describe("the address the operator pastes", () => {
  test("an address typed in lower case is stored checksummed", () => {
    // The two spellings differ, so the test says something.
    expect(getAddress(A)).not.toBe(A);
    expect(parseAccessAddress(A)).toBe(getAddress(A));

    added(A, T0);

    expect(db.prepare("SELECT address FROM access_list").all()).toEqual([
      { address: getAddress(A) },
    ]);
    expect(repo.isListed(getAddress(A))).toBe(true);
  });

  test("a mixed-case address with one wrong character is refused and nothing is stored", () => {
    const right = getAddress(A);
    // One digit mistyped, the capitals copied as they were: the repository alone would take it.
    const typo = `${right.slice(0, -2)}2${right.slice(-1)}`;
    // One letter's case flipped.
    const flipped = `${right.slice(0, 3)}${right[3]?.toLowerCase()}${right.slice(4)}`;
    for (const value of [typo, flipped]) {
      expect(value).not.toBe(right);
      expect(isAddress(value, { strict: false })).toBe(true);
      expect(isAddress(value, { strict: true })).toBe(false);

      expect(refusalOf(() => parseAccessAddress(value))).toBe(BAD_CHECKSUM);
      expect(
        refusalOf(() =>
          addAccess(db, ON, value, { label: "pilot-a", operator: "op-a", yes: true }, clock(T0)),
        ),
      ).toBe(BAD_CHECKSUM);
      expect(
        refusalOf(() =>
          removeAccess(db, ON, value, { reason: "r", operator: "op-a", yes: true }, clock(T0)),
        ),
      ).toBe(BAD_CHECKSUM);
    }
    expect(rows()).toEqual([]);
    expect(opsLines()).toEqual([]);
  });

  test("an address written all in capitals carries no checksum: it is taken like one in lower case, as the same account", () => {
    const capitals = `0x${A.slice(2).toUpperCase()}`;
    // viem's strict check alone would refuse it.
    expect(isAddress(capitals, { strict: true })).toBe(false);
    expect(parseAccessAddress(capitals)).toBe(getAddress(A));

    expect(added(capitals, T0)).toMatchObject({ written: true, address: getAddress(A) });
    expect(repo.isListed(getAddress(A))).toBe(true);
    // The same account in lower case is already on the list.
    expect(
      refusalOf(() => addAccess(db, ON, A, { label: "pilot-b", operator: "op-b" }, clock(T0))),
    ).toBe(`refusing: ${getAddress(A)} is already on the list: added ${iso(T0)} by op-a`);
    expect(
      removeAccess(
        db,
        ON,
        capitals,
        { reason: "r", operator: "op-a", yes: true },
        clock(T0 + HOUR),
      ),
    ).toMatchObject({ written: true, address: getAddress(A) });
    expect(repo.isListed(getAddress(A))).toBe(false);
  });

  test("text that is no address is refused", () => {
    for (const value of ["", "not-an-address", "0x1234", `${A}00`, A.slice(2)]) {
      expect(refusalOf(() => parseAccessAddress(value))).toBe(NOT_AN_ADDRESS);
      expect(
        refusalOf(() =>
          addAccess(db, ON, value, { label: "pilot-a", operator: "op-a", yes: true }, clock(T0)),
        ),
      ).toBe(NOT_AN_ADDRESS);
      expect(
        refusalOf(() =>
          removeAccess(db, ON, value, { reason: "r", operator: "op-a", yes: true }, clock(T0)),
        ),
      ).toBe(NOT_AN_ADDRESS);
    }
    expect(rows()).toEqual([]);
    expect(opsLines()).toEqual([]);
  });
});

// ── Review Focus 5: the operator's slips ─────────────────────────────────────────────────────

describe("the operator's slips", () => {
  test("adding a listed address is refused, naming who added it and when", () => {
    added(A, T0);
    const before = rows();
    const expected = `refusing: ${getAddress(A)} is already on the list: added 2026-12-07T10:00:00.000Z by op-a`;

    for (const yes of [false, true])
      expect(
        refusalOf(() =>
          addAccess(db, ON, A, { label: "pilot-b", operator: "op-b", yes }, clock(T0 + HOUR)),
        ),
      ).toBe(expected);

    expect(rows()).toEqual(before);
    expect(opsLines()).toHaveLength(1);
  });

  test("removing an unknown address is refused", () => {
    for (const yes of [false, true])
      expect(
        refusalOf(() => removeAccess(db, ON, B, { reason: "r", operator: "op-a", yes }, clock(T0))),
      ).toBe(
        `refusing: ${getAddress(B)} is not on the list: it was never added. Check that it is the address you meant: access:list --all prints every address ever added`,
      );
    expect(rows()).toEqual([]);
    expect(opsLines()).toEqual([]);
  });

  test("removing a removed address is refused", () => {
    added(A, T0);
    removed(A, T0 + HOUR);
    const before = rows();

    for (const yes of [false, true])
      expect(
        refusalOf(() =>
          removeAccess(db, ON, A, { reason: "again", operator: "op-c", yes }, clock(T0 + 2 * HOUR)),
        ),
      ).toBe(
        `refusing: ${getAddress(A)} is not on the list: it was removed 2026-12-07T11:00:00.000Z by op-b`,
      );

    expect(rows()).toEqual(before);
    expect(opsLines()).toHaveLength(2);
  });

  test("adding a removed address prints previous with both dates, then the row is listed again under the new label", () => {
    added(A, T0);
    removed(A, T0 + HOUR);
    const previous = { addedAt: "2026-12-07T10:00:00.000Z", removedAt: "2026-12-07T11:00:00.000Z" };

    const dryRun = addAccess(
      db,
      ON,
      A,
      { label: "pilot-b", operator: "op-c" },
      clock(T0 + 2 * HOUR),
    );
    expect(dryRun).toEqual({
      written: false,
      wouldAdd: { address: getAddress(A), label: "pilot-b" },
      previous,
      note: "nothing was written: run the same command with --yes to add this address",
      required: true,
    });
    expect(repo.isListed(A)).toBe(false);

    const out = added(A, T0 + 2 * HOUR, "pilot-b", "op-c");
    expect(out).toEqual({
      written: true,
      address: getAddress(A),
      label: "pilot-b",
      addedAt: "2026-12-07T12:00:00.000Z",
      operator: "op-c",
      previous,
      required: true,
    });
    expect(listAccess(db, ON, { all: true })).toEqual({
      required: true,
      listed: [
        {
          address: getAddress(A),
          label: "pilot-b",
          addedAt: "2026-12-07T12:00:00.000Z",
          addedBy: "op-c",
        },
      ],
      removed: [],
    });
  });

  test("on a server whose switch is off, add and remove write, and every output, the dry runs too, prints required: false", () => {
    expect(addAccess(db, OFF, A, { label: "pilot-a", operator: "op-a" }, clock(T0))).toMatchObject({
      written: false,
      required: false,
    });
    const out = addAccess(db, OFF, A, { label: "pilot-a", operator: "op-a", yes: true }, clock(T0));

    expect(out).toMatchObject({ written: true, address: getAddress(A), required: false });
    expect(repo.isListed(A)).toBe(true);
    expect(listAccess(db, OFF, {})).toEqual({
      required: false,
      listed: [{ address: getAddress(A), label: "pilot-a", addedAt: iso(T0), addedBy: "op-a" }],
    });
    expect(
      removeAccess(db, OFF, A, { reason: "r", operator: "op-a" }, clock(T0 + HOUR)),
    ).toMatchObject({ written: false, required: false });
    expect(
      removeAccess(db, OFF, A, { reason: "r", operator: "op-a", yes: true }, clock(T0 + HOUR)),
    ).toMatchObject({ written: true, required: false });
    expect(repo.isListed(A)).toBe(false);
  });

  test("on a database without the table each command refuses with the sentence above", () => {
    db.exec("DROP TABLE access_list");

    for (const yes of [false, true]) {
      expect(
        refusalOf(() => addAccess(db, ON, A, { label: "pilot-a", operator: "op-a", yes })),
      ).toBe(NOT_HERE);
      expect(refusalOf(() => removeAccess(db, ON, A, { reason: "r", operator: "op-a", yes }))).toBe(
        NOT_HERE,
      );
    }
    expect(refusalOf(() => listAccess(db, ON, {}))).toBe(NOT_HERE);
    expect(refusalOf(() => listAccess(db, OFF, { all: true }))).toBe(NOT_HERE);
    // No command migrates.
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'access_list'").all()).toEqual(
      [],
    );
  });
});

// ── The rules of a label, an operator and a reason ───────────────────────────────────────────

describe("the label, the operator and the reason", () => {
  test("a label outside ACCESS_LABEL is refused", () => {
    expect(ACCESS_LABEL.source).toBe("^[a-z0-9._-]{2,40}$");
    for (const label of ["Jane Doe", "a", "a".repeat(41)])
      for (const yes of [false, true])
        expect(
          refusalOf(() => addAccess(db, ON, A, { label, operator: "op-a", yes }, clock(T0))),
        ).toBe(LABEL_RULE);
    expect(rows()).toEqual([]);
    // The edges are taken.
    for (const label of ["ab", "a".repeat(40), "beta-07", "pilot.a_1"])
      expect(addAccess(db, ON, A, { label, operator: "op-a" }, clock(T0))).toMatchObject({
        written: false,
        wouldAdd: { label },
      });
  });

  test("--operator outside OPERATOR_NAME is refused", () => {
    added(A, T0);
    const OPERATOR_RULE = "refusing: --operator must match ^[a-z0-9._-]{2,40}$";
    for (const operator of ["Operator One", "x", "a".repeat(41)])
      for (const yes of [false, true]) {
        expect(
          refusalOf(() => addAccess(db, ON, B, { label: "pilot-b", operator, yes }, clock(T0))),
        ).toBe(OPERATOR_RULE);
        expect(
          refusalOf(() => removeAccess(db, ON, A, { reason: "r", operator, yes }, clock(T0))),
        ).toBe(OPERATOR_RULE);
      }
    expect(repo.isListed(A)).toBe(true);
    expect(repo.find(B)).toBeUndefined();
  });

  test("an empty reason and one of 301 characters are refused", () => {
    added(A, T0);
    for (const yes of [false, true]) {
      expect(
        refusalOf(() => removeAccess(db, ON, A, { reason: "", operator: "op-b", yes }, clock(T0))),
      ).toBe("refusing: --reason must not be empty");
      expect(
        refusalOf(() =>
          removeAccess(db, ON, A, { reason: "r".repeat(301), operator: "op-b", yes }, clock(T0)),
        ),
      ).toBe("refusing: --reason must be at most 300 characters");
    }
    expect(repo.isListed(A)).toBe(true);
    // 300 is taken.
    expect(
      removeAccess(db, ON, A, { reason: "r".repeat(300), operator: "op-b" }, clock(T0)),
    ).toMatchObject({ written: false });
  });
});

// ── access:remove, access:list ───────────────────────────────────────────────────────────────

describe("access:remove and access:list", () => {
  test("remove without --yes prints what it would write and writes nothing, no ops line", () => {
    added(A, T0);
    const before = rows();

    expect(
      removeAccess(db, ON, A, { reason: "pilot ended", operator: "op-b" }, clock(T0 + HOUR)),
    ).toEqual({
      written: false,
      wouldRemove: { address: getAddress(A), label: "pilot-a", reason: "pilot ended" },
      note: "nothing was written: run the same command with --yes to remove this address",
      required: true,
    });
    expect(rows()).toEqual(before);
    expect(opsLines()).toHaveLength(1);
  });

  test("remove with --yes sets the removal and prints the fixed note", () => {
    added(A, T0);

    const out = removed(A, T0 + HOUR, "pilot ended", "op-b");

    expect(out).toEqual({
      written: true,
      address: getAddress(A),
      removedAt: "2026-12-07T11:00:00.000Z",
      operator: "op-b",
      note: REMOVAL_NOTE,
      required: true,
    });
    expect(repo.find(A)?.removed).toEqual({
      at: T0 + HOUR,
      by: "op-b",
      osUser: osUser(),
      reason: "pilot ended",
    });
    expect(repo.isListed(A)).toBe(false);
    // The reason's text is never on the ops line.
    expect(opsLines()[1]).toEqual({
      opslog: "access_list_changed",
      at: expect.any(String),
      act: "removed",
      tenant: "0xACcE5500…",
      operator: "op-b",
      osUser: osUser(),
    });
  });

  test("list prints the listed rows oldest first and no removed row; --all adds them", () => {
    // Written A, B, C, D and dated A, C, B, D; D removed. The listed rows oldest first are A, C,
    // B: not the order of their stored (checksummed) addresses (C, A, B), nor of the addresses in
    // lower case or of the writes (both A, B, C), nor any of these reversed.
    added(A, T0, "pilot-a", "op-c");
    added(B, T0 + 2 * HOUR, "pilot-b", "op-a");
    added(C, T0 + HOUR, "pilot-c", "op-b");
    added(D, T0 + 3 * HOUR, "pilot-d", "op-a");
    removed(D, T0 + 4 * HOUR, "pilot ended", "op-d");

    const order = [A, C, B].map((a) => getAddress(a));
    const byAddress = [...order].sort();
    expect(byAddress).toEqual([C, A, B].map((a) => getAddress(a)));
    for (const wrong of [byAddress, [A, B, C].map((a) => getAddress(a))]) {
      expect(order).not.toEqual(wrong);
      expect(order).not.toEqual([...wrong].reverse());
    }

    const listed = [
      { address: getAddress(A), label: "pilot-a", addedAt: iso(T0), addedBy: "op-c" },
      { address: getAddress(C), label: "pilot-c", addedAt: iso(T0 + HOUR), addedBy: "op-b" },
      { address: getAddress(B), label: "pilot-b", addedAt: iso(T0 + 2 * HOUR), addedBy: "op-a" },
    ];
    expect(listAccess(db, ON, {})).toEqual({ required: true, listed });
    expect(listAccess(db, ON, { all: true })).toEqual({
      required: true,
      listed,
      removed: [
        {
          address: getAddress(D),
          label: "pilot-d",
          addedAt: iso(T0 + 3 * HOUR),
          addedBy: "op-a",
          removedAt: iso(T0 + 4 * HOUR),
          removedBy: "op-d",
          reason: "pilot ended",
        },
      ],
    });
  });

  test("list writes nothing", () => {
    added(A, T0);
    added(B, T0 + HOUR);
    removed(B, T0 + 2 * HOUR);
    const before = rows();
    const changes = totalChanges();
    const lines = opsLines().length;

    listAccess(db, ON, {});
    listAccess(db, ON, { all: true });

    expect(rows()).toEqual(before);
    expect(totalChanges()).toBe(changes);
    expect(opsLines()).toHaveLength(lines);
  });
});

// ── The registration ─────────────────────────────────────────────────────────────────────────

describe("through the CLI", () => {
  const noChain = () => {
    throw new Error("this command must not build a chain context");
  };

  async function cli(args: string[]): Promise<Record<string, unknown>> {
    const from = printed.length;
    await buildCli(noChain).parseAsync(["node", "cli", ...args]);
    const outputs = printed.slice(from).filter((line) => !isOpsLine(line));
    expect(outputs).toHaveLength(1);
    return JSON.parse(outputs[0] as string) as Record<string, unknown>;
  }

  test("the three commands are registered and run against the configured database", async () => {
    // A sandbox with the switch turned on, as a rehearsal would.
    process.env.ACCESS_LIST_REQUIRED = "true";

    expect(
      await cli(["access:add", A, "--label", "pilot-a", "--operator", "op-a", "--yes"]),
    ).toMatchObject({ written: true, address: getAddress(A), label: "pilot-a", required: true });
    expect(await cli(["access:list"])).toMatchObject({
      required: true,
      listed: [{ address: getAddress(A), label: "pilot-a", addedBy: "op-a" }],
    });
    expect(
      await cli(["access:remove", A, "--reason", "pilot ended", "--operator", "op-a", "--yes"]),
    ).toMatchObject({ written: true, address: getAddress(A), note: REMOVAL_NOTE, required: true });
    expect(await cli(["access:list", "--all"])).toMatchObject({
      required: true,
      listed: [],
      removed: [{ address: getAddress(A), reason: "pilot ended", removedBy: "op-a" }],
    });
    // The rows are in the database the configuration names, the one this test opened.
    expect(repo.find(A)?.removed?.reason).toBe("pilot ended");
  });

  test("with the switch unset on a sandbox, a command still writes and says required: false", async () => {
    expect(
      await cli(["access:add", A, "--label", "pilot-a", "--operator", "op-a", "--yes"]),
    ).toMatchObject({ written: true, required: false });
    expect(repo.isListed(A)).toBe(true);
  });

  test("a refusal through the CLI is thrown, and writes nothing", async () => {
    await expect(
      buildCli(noChain).parseAsync([
        "node",
        "cli",
        "access:add",
        "not-an-address",
        "--label",
        "pilot-a",
        "--operator",
        "op-a",
        "--yes",
      ]),
    ).rejects.toThrow(NOT_AN_ADDRESS);
    expect(rows()).toEqual([]);
  });
});
