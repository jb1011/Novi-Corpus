/**
 * The stored grant of an order on the Charter, read from its last row and checked against the
 * frozen text by a reader that answers instead of refusing (`storedOrderGrant`): a grant that does
 * not check is answered by the one word that says why, with no ops line written and nothing
 * thrown. The order's own doors read the same checks through `readOrderGrant`, which still writes
 * its error line and refuses.
 *
 * The database is real (in memory). Every amount is a made-up fixture; every company and filing
 * number is an invention, and every key is one of anvil's published test accounts.
 */
import { type Address, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "../../src/errors";
import { readVerifiedAgreement } from "../../src/legalBody/agreement";
import { SCHEDULE_A_DECLARED_SENTENCE, buildGrant } from "../../src/legalBody/grant";
import {
  type GrantUnverifiable,
  readOrderGrant,
  storedOrderGrant,
} from "../../src/legalBody/orderGrant";
import { createOrder } from "../../src/legalBody/orders";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { CHARTER_LEGAL_TEXTS } from "../../src/legalBody/texts/sets";
import type {
  CharterGrantRepository,
  CharterGrantRow,
} from "../../src/persistence/charterGrantRepository";
import { migrate, openDatabase } from "../../src/persistence/db";
import { ANVIL_ACCOUNT_2, recordHuman } from "../helpers/customerCompanyFixtures";
import { A, B } from "../helpers/grantFixtures";
import {
  type LegalBodyStores,
  customerCompany,
  legalBodyOrderDeps,
  openLegalBodyStores,
} from "../helpers/legalBodyFixtures";

/** The Guardian of every order here, a verified human. */
const guardian: Address = getAddress(ANVIL_ACCOUNT_2.address);

let s: LegalBodyStores;
/** Every line written to stdout since the last reset: the ops lines among them. */
let lines: string[];

beforeEach(() => {
  const db = openDatabase(":memory:");
  migrate(db);
  s = openLegalBodyStores(db);
  recordHuman(s.store, guardian, "3001", Date.now());
  lines = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  s.db.close();
});

/** An order on the Charter pair with fixture `A`, its company declared under the pair's own
 *  declaration: the order's id, its one grant row and its frozen agreement, re-verified. */
function charterOrder() {
  const companyId = customerCompany(s, guardian, {
    wordingVersion: CHARTER_LEGAL_TEXTS.declaration.version,
  });
  const view = createOrder(legalBodyOrderDeps(s, { texts: CHARTER_LEGAL_TEXTS }), guardian, {
    companyId,
    grant: structuredClone(A),
  });
  if (view.agreement === null) throw new Error(`order ${view.id} has no agreement`);
  const verified = readVerifiedAgreement(s.docStore, view.id, view.agreement.hash);
  if (verified === undefined) throw new Error(`order ${view.id}: unreadable agreement`);
  const rows = s.grants.list(view.id);
  const row = rows[0];
  if (rows.length !== 1 || row === undefined) throw new Error(`order ${view.id}: not one grant`);
  return { legalBodyId: view.id, row, verified };
}

/** The grant rows a stub answers in place of the order's own, from the real row: one case for
 *  each word, held to the type by the compiler. */
const STORED: Record<GrantUnverifiable, (row: CharterGrantRow) => CharterGrantRow[]> = {
  no_row: () => [],
  wording_unknown: (row) => [{ ...row, wording: "not-a-wording" }],
  not_canonical: (row) => [{ ...row, canonical: `${row.canonical} ` }],
  digest_mismatch: (row) => [{ ...row, digest: buildGrant(B, { number: 1, version: 1 }).digest }],
  not_in_terms: (row) => {
    const other = buildGrant(B, { number: 1, version: 1 });
    return [{ ...row, canonical: other.canonical, digest: other.digest }];
  },
};
const PROBLEMS = Object.keys(STORED) as GrantUnverifiable[];

describe("the stored grant, read without a throw", () => {
  test.each(PROBLEMS)(
    "a stored grant that does not check is answered by its word, with no line written: %s",
    (problem) => {
      const { legalBodyId, row, verified } = charterOrder();
      const answered = STORED[problem](row);
      const list = vi.fn((_legalBodyId: string) => answered);
      lines = [];

      expect(storedOrderGrant({ grants: { list } }, legalBodyId, verified.termsDoc)).toEqual({
        problem,
      });
      expect(list).toHaveBeenCalledWith(legalBodyId);
      expect(lines).toEqual([]);
    },
  );

  test("a stored grant that checks is answered with the grant and its row, with no line written", () => {
    const { legalBodyId, row, verified } = charterOrder();
    lines = [];

    expect(storedOrderGrant({ grants: s.grants }, legalBodyId, verified.termsDoc)).toEqual({
      grant: buildGrant(A, { number: 1, version: 1 }),
      row,
    });
    expect(lines).toEqual([]);
  });

  test("the last row is the one read: a later row that does not check is answered by its word, never the earlier grant", () => {
    const { legalBodyId, row, verified } = charterOrder();
    const later: CharterGrantRow = { ...row, version: 2, wording: "not-a-wording" };

    expect(
      storedOrderGrant({ grants: { list: () => [row, later] } }, legalBodyId, verified.termsDoc),
    ).toEqual({ problem: "wording_unknown" });
  });
});

describe("the order's own doors", () => {
  test("readOrderGrant still refuses a stored grant that does not check, after one error line", () => {
    const { legalBodyId, row, verified } = charterOrder();
    const answered = STORED.not_in_terms(row);
    const grants: CharterGrantRepository = {
      insert: () => {
        throw new Error("the stub takes no grant");
      },
      list: () => answered,
    };
    lines = [];

    let caught: unknown;
    try {
      readOrderGrant({ grants }, legalBodyId, verified);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiError);
    const err = caught as ApiError;
    expect({ code: err.code, status: err.status, message: err.message }).toEqual({
      code: "grant_unreadable",
      status: 500,
      message: LEGAL_BODY_SENTENCES.grant_unreadable,
    });
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      {
        opslog: "legal_body_grant_unverifiable",
        at: expect.any(String),
        level: "error",
        legalBodyId,
        reason: "not_in_terms",
      },
    ]);
  });
});

describe("the sentence that closes every Schedule A", () => {
  /** Fixture `A` with no act that names an amount: only receiving payment is allowed. */
  const receiveOnly = structuredClone(A);
  for (const kind of [
    "provideServices",
    "acceptEngagement",
    "issueInvoice",
    "buy",
    "pay",
    "engageContractor",
  ] as const)
    receiveOnly.acts[kind] = { allowed: false };

  const lastLine = (choices: typeof A) =>
    buildGrant(choices, { number: 1, version: 1 }).scheduleA.split("\n").at(-1);

  test("is exported under its name, and closes the last line of a Schedule A, with or without an amount", () => {
    expect(SCHEDULE_A_DECLARED_SENTENCE).toBe(
      "Every limit in this grant is declared (section 5.5): nothing of Novi Corpus's stops the agent from exceeding it.",
    );
    expect(lastLine(A)?.endsWith(` ${SCHEDULE_A_DECLARED_SENTENCE}`)).toBe(true);
    expect(lastLine(receiveOnly)).toBe(SCHEDULE_A_DECLARED_SENTENCE);
  });
});
