/**
 * GET /legal-bodies/act-form/1: the form of an agent's signed act, `novi.agent-act/1`, at its own
 * public address. One fixed document, public for an hour, CORS *, no token of any budget; any other
 * number is the record's 404; mounted wherever the Charter record is wired.
 *
 * Then the round trip from public data alone: a counterparty's view of an agent that makes an act.
 * The test reads the lookup by agent and the form's address from the test app, builds the document
 * from those two JSON answers only, by the table of the form written out here (never by the
 * form's builder), signs it with the agent's key, and the reference check passes it; then the same
 * with the Guardian Wallet's key beside it, for an amount above the agent's own.
 *
 * First of all, the website's fixture (`interface/test/fixtures/agentActSigning.json`): the same
 * two public answers and four acts built from them, written by this file and held equal to what it
 * builds, so the website's tests run the reference check on the record's own answers.
 *
 * The statement service over a real in-memory database and a fake chain, on a fixed clock. Every
 * key that signs is one of anvil's published test accounts, taken from the helpers: the Agent Key
 * is account 3, the Guardian Wallet account 2 (the statement fixtures' tenant). Every other address
 * is a placeholder, and every name, company, filing number and amount an invention.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type Address,
  type Hex,
  hashTypedData,
  isAddressEqual,
  keccak256,
  stringToBytes,
  zeroAddress,
} from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildApiApp } from "../../src/api/app";
import { AGENT_ACT_FORM_DOCUMENT } from "../../src/legalBody/agentAct";
import {
  type ActCheckInput,
  checkAgentAct,
  checkAgentActWithReasons,
} from "../../src/legalBody/agentActCheck";
import { CHARTER_RECORD_NOTES, type CharterRecordDeps } from "../../src/legalBody/charterRecord";
import { verifyPublicStatement } from "../../src/legalBody/publicStatement";
import { charterBody, octoberBody, recordDeps } from "../helpers/charterRecordFixtures";
import { ANVIL_ACCOUNT_2, ANVIL_ACCOUNT_3, CHAIN_ID } from "../helpers/customerCompanyFixtures";
import {
  CLOCK_MS,
  CLOCK_S,
  FakeStatementChain,
  type StatementStores,
  TENANT,
  TEST_ATTESTOR,
  bodyAddressOf,
  openStatementStores,
  passedCheck,
  readyCompany,
  statementDeps,
} from "../helpers/legalBodyStatementFixtures";

// biome-ignore lint/suspicious/noExplicitAny: an answer read from the wire is any JSON value.
type Json = any;

const TRANSPARENCY = "https://www.example.test/transparency";
const STATEMENT_BASE = "https://api.example.test/legal-bodies/by-agent/";
/** The form's address on the same base. */
const ACT_FORM = "https://api.example.test/legal-bodies/act-form/1";
/** The path the form is served at. */
const FORM_PATH = "/legal-bodies/act-form/1";
const AN_HOUR = "public, max-age=3600";
const NO_STORE = "no-store";
/** The record's 404 for a form it does not publish (section 3.6 of the plan). */
const NO_SUCH_FORM = {
  error: "not_found",
  message: "This record publishes no form under that number.",
};
/** The lookup by address's 400 for a value that is not an address, word for word. */
const NOT_AN_ADDRESS = {
  error: "validation_error",
  message: "address must be a 20-byte hex address, either all-lowercase or EIP-55 checksummed",
};
const RATE_LIMITED = { error: "rate_limited", message: "try again in a few seconds" };
/** The keys of the form's document, in their order (section 3.6 of the plan). */
const FORM_KEYS = [
  "form",
  "words",
  "domain",
  "domainNote",
  "primaryType",
  "types",
  "typeString",
  "statement",
  "fields",
  "kinds",
  "amount",
  "maxSignWindowSeconds",
  "priceSource",
  "rules",
];

let s: StatementStores;
let chain: FakeStatementChain;
let clock: number;
let printed: string[];

beforeEach(() => {
  s = openStatementStores();
  chain = new FakeStatementChain();
  clock = CLOCK_MS;
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  s.db.close();
});

type OpsLine = Record<string, unknown>;

/** The ops lines printed for `event`, each without its `opslog` and `at` fields. */
function opsLines(event: string): OpsLine[] {
  return printed.flatMap((line) => {
    try {
      const { opslog, at: _at, ...fields } = JSON.parse(line) as OpsLine;
      return opslog === event ? [fields] : [];
    } catch {
      return [];
    }
  });
}

/** A shared read budget that counts every `take`: `tokens` granted, then none. */
function countingBudget(tokens = Number.POSITIVE_INFINITY) {
  let granted = 0;
  const budget = {
    calls: 0,
    take(): boolean {
      budget.calls += 1;
      if (granted >= tokens) return false;
      granted += 1;
      return true;
    },
  };
  return budget;
}

interface AppOptions {
  /** The shared read budget: the statement's and the lookup's, one instance. */
  readBudget?: { take(): boolean };
  /** The Charter record: the stores' own unless given; false, none. */
  record?: CharterRecordDeps | false;
  /** false: no statement deps, as on a deployment without the attestation key. */
  statements?: boolean;
}

/** The two lookups, the Charter's text door and the form's address, as the lookups' route tests
 *  build them. */
function makeApp(o: AppOptions = {}) {
  const readBudget = o.readBudget ?? countingBudget();
  return buildApiApp({
    webOrigin: "https://www.example.test",
    jwtSecret: "s",
    now: () => clock,
    legalBody: {
      resolver: { resolve: async () => ({ kind: "none" }) },
      readBudget,
      links: { transparency: TRANSPARENCY, metadataBase: "https://api.example.test" },
      network: "testnet",
    },
    legalBodyStatements:
      o.statements === false
        ? undefined
        : statementDeps(s, chain, {
            readBudget,
            now: () => clock,
            links: { transparency: TRANSPARENCY, statementBase: STATEMENT_BASE, actForm: ACT_FORM },
          }),
    legalBodyCharter: o.record === false ? undefined : (o.record ?? recordDeps(s)),
  } as never);
}
type App = ReturnType<typeof makeApp>;

const formAt = (app: App, path = FORM_PATH, headers?: Record<string, string>) =>
  app.request(path, headers ? { headers } : undefined);

/** A Charter body of a checked company, for agent 42, under the pair's grant fixture A, linked on
 *  chain with the Agent Key (anvil's account 3) as the agent's wallet. */
function linkedCharterBody() {
  const companyId = readyCompany(s);
  s.checks.append(passedCheck(companyId));
  const made = charterBody(s, companyId);
  chain.link(made.row, { wallet: ANVIL_ACCOUNT_3.address });
  return made;
}

// ── The website's fixture ──────────────────────────────────────────────────────────────────────
//
// The page where the Guardian signs an act beside the agent is tested on the record's own answers
// and on acts built from them by the round trip's table (below), signed with the helpers' accounts:
// the website's tests run the real check on real signatures and hold no key.
//
// FIRST IN THE FILE. The helpers number the legal bodies they make, and a body's address and its
// creation time follow from that number, inside the statement's and every act's signature. Run
// first, the fixture's body is the helpers' first in every run, of the whole file or of this block.

/** The file the website's tests read: written by this block, never by hand. */
const WEBSITE_FIXTURE = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  "interface",
  "test",
  "fixtures",
  "agentActSigning.json",
);
const WRITE_IT =
  "run `WRITE_WEBSITE_FIXTURE=1 ./node_modules/.bin/vitest run test/api/legalBodyActForm.routes.test.ts` in back/backend, then commit interface/test/fixtures/agentActSigning.json";
/** The base the website's tests read the record at: the base of every address the app serves. */
const RECORD_BASE = "https://api.example.test";
/** The legal body `namesCounterparty` names for the counterparty: a placeholder of the helpers
 *  that no row of the fixture's record holds. */
const COUNTERPARTY_LEGAL_BODY = bodyAddressOf(2);
const FIXTURE_NOTE =
  "Written by back/backend/test/api/legalBodyActForm.routes.test.ts from the answers of the backend's test app, and held equal to them there: WRITE_WEBSITE_FIXTURE=1 writes it again. Every company, name, filing number, amount and address is made up. Every signature is made with anvil's published test accounts, which the backend's test helpers name: this file holds no key.";

/** The act as sent: signed by the Agent Key, and by the Guardian Wallet beside it when
 *  `byGuardian`. */
async function signedAct(typedData: Json, byGuardian: boolean): Promise<Json> {
  return {
    typedData,
    signatures: {
      agentKey: await ANVIL_ACCOUNT_3.signTypedData(typedData),
      guardianWallet: byGuardian ? await ANVIL_ACCOUNT_2.signTypedData(typedData) : null,
    },
  };
}

/** The fixture, built now: the pins the website's tests give, the lookup by agent and the Charter
 *  door as served for the linked Charter body, and four acts built from the two public answers. */
async function websiteFixture(): Promise<Json> {
  const { row } = linkedCharterBody();
  expect(
    row.bodyAddress,
    "the fixture's legal body is not the first the helpers made: keep the website's fixture first in this file",
  ).toBe(bodyAddressOf(1));
  const app = makeApp();
  const { answer, form } = await publicAnswers(app);
  const door = await app.request("/legal-bodies/by-agent/42/charter");
  expect(door.status).toBe(200);
  const charterDoor = await door.json();
  const withGuardian = documentFrom(form, answer, own(form, "200.01", true));
  const namingCounterparty = documentFrom(form, answer, {
    ...own(form, "200.01", true),
    counterpartyLegalBody: COUNTERPARTY_LEGAL_BODY,
  });
  return {
    note: FIXTURE_NOTE,
    clockSeconds: NOW,
    chainId: CHAIN_ID,
    attestor: TEST_ATTESTOR.address,
    recordBase: RECORD_BASE,
    guardianWallet: ANVIL_ACCOUNT_2.address,
    answer,
    charterDoor,
    acts: {
      waitsForGuardian: await signedAct(withGuardian, false),
      signedByBoth: await signedAct(withGuardian, true),
      agentAlone: await signedAct(documentFrom(form, answer, own(form, "150.00", false)), false),
      namesCounterparty: await signedAct(namingCounterparty, false),
    },
  };
}

/**
 * The fixture with its legal body's public id set aside, kept as its type: the record draws a
 * public id at random (`randomUUID`), so it is the one value two builds do not share; the lookup
 * and the Charter door both serve it. Kept as its type, an answer that stops serving it still
 * differs.
 */
function publicIdAside(fixture: Json): Json {
  return {
    ...fixture,
    answer: { ...fixture.answer, publicId: typeof fixture.answer?.publicId },
    charterDoor: { ...fixture.charterDoor, publicId: typeof fixture.charterDoor?.publicId },
  };
}

/** The check's input as the website's tests build it from the fixture: the act and the answer as
 *  written, the lookup by agent's address on the fixture's base (as `act:check` builds it from
 *  `--record-base`), the fixture's clock, and the Charter door's manifest for an act that names a
 *  Guardian Wallet (as `act:check` reads it). */
function inputFrom(fixture: Json, act: Json): ActCheckInput {
  const m = act.typedData.message;
  return {
    act,
    answer: fixture.answer,
    recordUrl: `${fixture.recordBase}/legal-bodies/by-agent/${m.agentId}`,
    nowSeconds: fixture.clockSeconds,
    manifest: isAddressEqual(m.guardianWallet, zeroAddress)
      ? undefined
      : fixture.charterDoor.manifest,
  };
}

/** The committed fixture, as the website's tests read it. */
function committedFixture(): Json {
  expect(existsSync(WEBSITE_FIXTURE), `the website's fixture is missing: ${WRITE_IT}`).toBe(true);
  return JSON.parse(readFileSync(WEBSITE_FIXTURE, "utf8"));
}

describe("the website's fixture", () => {
  test("the committed file is the record's two answers and the acts built from them now (WRITE_WEBSITE_FIXTURE=1 writes it)", async () => {
    const built = await websiteFixture();
    if (process.env.WRITE_WEBSITE_FIXTURE === "1") {
      mkdirSync(dirname(WEBSITE_FIXTURE), { recursive: true });
      writeFileSync(WEBSITE_FIXTURE, `${JSON.stringify(built, null, 2)}\n`);
    }
    expect(
      publicIdAside(committedFixture()),
      `the website's fixture is not the record's answers: ${WRITE_IT}`,
    ).toEqual(publicIdAside(built));
  });

  test("its statement verifies against its attestor at its clock, and the reference check answers its acts as the website's tests read them", async () => {
    const fixture = committedFixture();
    expect(
      await verifyPublicStatement(fixture.answer.statement, {
        attestor: fixture.attestor,
        expectedChainId: fixture.chainId,
        nowSeconds: fixture.clockSeconds,
      }),
    ).toBe(true);

    // Only the Guardian Wallet's signature is missing: the page opens the wallet on that reason
    // alone.
    const waiting = await checkAgentActWithReasons(
      inputFrom(fixture, fixture.acts.waitsForGuardian),
    );
    expect([waiting.result.verdict, waiting.result.reason]).toEqual([
      "fails",
      "guardian_signature_missing",
    ]);
    expect(waiting.found).toEqual(["guardian_signature_missing"]);

    for (const name of ["signedByBoth", "agentAlone"]) {
      const result = await checkAgentAct(inputFrom(fixture, fixture.acts[name]));
      expect([result.verdict, result.reason], name).toEqual(["passes", null]);
    }
  });
});

describe("the form's address", () => {
  test("GET /legal-bodies/act-form/1: 200, the form's document, its keys in order, public for an hour, CORS *", async () => {
    const app = makeApp();
    const res = await formAt(app, FORM_PATH, { Origin: "https://seller.example" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(AN_HOUR);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    const body = await res.json();
    expect(body).toEqual(AGENT_ACT_FORM_DOCUMENT);
    expect(Object.keys(body)).toEqual(FORM_KEYS);
    expect(body.form).toBe("novi.agent-act/1");

    // The same bytes on every request: one fixed document.
    const again = await formAt(app);
    expect(await again.text()).toBe(JSON.stringify(body));
    // No database, no chain: nothing is read, and nothing is written.
    expect(chain.snapshots).toEqual([]);
    expect(printed).toEqual([]);
  });

  test("any other number, or a value that is not one: the record's 404, no-store, CORS *", async () => {
    const app = makeApp();
    for (const n of ["2", "x", "0", "01", "10", "1x", "one"]) {
      const res = await formAt(app, `/legal-bodies/act-form/${n}`, {
        Origin: "https://seller.example",
      });
      expect(res.status, n).toBe(404);
      expect(res.headers.get("cache-control"), n).toBe(NO_STORE);
      expect(res.headers.get("access-control-allow-origin"), n).toBe("*");
      expect(await res.json(), n).toEqual(NO_SUCH_FORM);
    }
  });

  test("GET /legal-bodies/act-form, with no number: answered as the lookup by address answers a value that is not an address", async () => {
    const budget = countingBudget();
    const app = makeApp({ readBudget: budget });
    const res = await formAt(app, "/legal-bodies/act-form");
    const malformed = await formAt(app, "/legal-bodies/not-an-address");
    expect(res.status).toBe(400);
    expect(malformed.status).toBe(400);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    expect(res.headers.get("cache-control")).toBe(malformed.headers.get("cache-control"));
    const body = await res.json();
    expect(body).toEqual(NOT_AN_ADDRESS);
    expect(body).toEqual(await malformed.json());
    expect(budget.calls).toBe(0);
  });

  test("no token of any budget: the form is served to a caller whose own allowance and the shared one are both spent", async () => {
    // The caller's bucket refills on the process clock: held still, the burst is exactly ten.
    vi.useFakeTimers({ toFake: ["Date"] });
    linkedCharterBody();
    const budget = countingBudget(0);
    const app = makeApp({ readBudget: budget });
    const from = { "x-forwarded-for": "10.0.0.1, 192.0.2.7" };
    // Ten lookups by agent: each takes a token of the caller's own bucket, and is refused by the
    // shared one, which is empty.
    for (let i = 0; i < 10; i += 1)
      expect((await formAt(app, "/legal-bodies/by-agent/42", from)).status, `${i}`).toBe(429);
    expect(opsLines("legal_body_statement_throttled")).toEqual([{ bucket: "shared" }]);
    // The caller's own bucket is empty too.
    clock += 60_000;
    const refused = await formAt(app, "/legal-bodies/by-agent/42", from);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual(RATE_LIMITED);
    expect(opsLines("legal_body_statement_throttled")).toEqual([
      { bucket: "shared" },
      { bucket: "client" },
    ]);
    const asked = budget.calls;

    for (let i = 0; i < 20; i += 1) {
      const res = await formAt(app, FORM_PATH, from);
      expect(res.status, `${i}`).toBe(200);
      expect(await res.json()).toEqual(AGENT_ACT_FORM_DOCUMENT);
    }
    expect(budget.calls).toBe(asked);
    expect(chain.snapshots).toEqual([]);
  });

  test("a deployment whose legal bodies are on the October texts: the block reads no_charter as before, and the form's address answers", async () => {
    const companyId = readyCompany(s);
    s.checks.append(passedCheck(companyId));
    chain.link(octoberBody(s, companyId).row);
    const app = makeApp();
    const answer = await (await app.request("/legal-bodies/by-agent/42")).json();
    expect(answer.charter).toEqual({
      status: "no_charter",
      asOf: CLOCK_S,
      note: CHARTER_RECORD_NOTES.noCharter,
    });
    expect((await formAt(app)).status).toBe(200);
  });

  test("a deployment with no Charter record wired, or no statement: hono's 404", async () => {
    for (const app of [makeApp({ record: false }), makeApp({ statements: false })]) {
      for (const path of [FORM_PATH, "/legal-bodies/act-form/2"]) {
        const res = await formAt(app, path);
        expect(res.status, path).toBe(404);
        expect(await res.text(), path).toBe("404 Not Found");
      }
    }
  });
});

// ── The round trip from public data alone ──────────────────────────────────────────────────────

/** What the agent chooses for its act: none of it is read from the record. */
interface Own {
  kind: string;
  amountUsd: string;
  counterpartyLegalBody: Address;
  contentHash: Hex;
  /** Whether the act is made with the Guardian Wallet's signature beside the agent's. */
  withGuardian: boolean;
  issuedAt: string;
  signBefore: string;
}

/**
 * The table of the form (section 3.2 of the plan), written out: where each of the fourteen fields
 * of the document is read. `form` is the answer of the form's address, `answer` the answer of the
 * lookup by agent, `own` the agent's own choices. Nothing else is read: no builder, no store, no
 * constant of the server. If a value a counterparty checks were not in the two public answers, the
 * act built here would not pass.
 */
const TABLE: Record<string, (form: Json, answer: Json, own: Own) => string> = {
  statement: (form) => form.statement,
  legalName: (_form, answer) => answer.statement.message.legalName,
  filingNumber: (_form, answer) => answer.statement.message.filingNumber,
  agentId: (_form, answer) => answer.statement.message.agentId,
  legalBody: (_form, answer) => answer.statement.message.legalBody,
  record: (_form, answer) => answer.charter.actForm.record,
  grantDigest: (_form, answer) => answer.charter.grants[0].digest,
  kind: (_form, _answer, own) => own.kind,
  amountUsd: (_form, _answer, own) => own.amountUsd,
  counterpartyLegalBody: (_form, _answer, own) => own.counterpartyLegalBody,
  contentHash: (_form, _answer, own) => own.contentHash,
  guardianWallet: (_form, answer, own) =>
    own.withGuardian ? answer.charter.guardianWallet : zeroAddress,
  issuedAt: (_form, _answer, own) => own.issuedAt,
  signBefore: (_form, _answer, own) => own.signBefore,
};

/** The document, from the two answers and the agent's choices: the domain from the form and the
 *  signed statement's chain and factory, the types and the primary type as the form serves them,
 *  and each field by the table, in the form's order. */
function documentFrom(form: Json, answer: Json, own: Own): Json {
  const m = answer.statement.message;
  return {
    domain: {
      name: form.domain.name,
      version: form.domain.version,
      chainId: Number(m.chainId),
      verifyingContract: m.factory,
    },
    types: form.types,
    primaryType: form.primaryType,
    message: Object.fromEntries(
      form.fields.map((f: { name: string }) => {
        const read = TABLE[f.name];
        if (read === undefined) throw new Error(`the table has no line for ${f.name}`);
        return [f.name, read(form, answer, own)];
      }),
    ),
  };
}

/** The checker's clock: a minute after the statement, the grant's first showing and the act. */
const NOW = CLOCK_S + 60;
/** The bytes of what the act is about, as the two parties hold them. */
const CONTENT = stringToBytes("purchase order 1: two hours of compute");

/** The two public answers, read from the app as a counterparty reads them: the lookup by agent,
 *  then the form at the address its Charter block names. */
async function publicAnswers(app: App): Promise<{ answer: Json; form: Json }> {
  const lookup = await app.request("/legal-bodies/by-agent/42");
  expect(lookup.status).toBe(200);
  const answer = await lookup.json();
  expect(answer.charter.status).toBe("published");
  const formUrl = new URL(answer.charter.actForm.url);
  expect(formUrl.href).toBe(ACT_FORM);
  const res = await app.request(formUrl.pathname);
  expect(res.status).toBe(200);
  return { answer, form: await res.json() };
}

/** The agent's choices: a purchase of `amountUsd` of `CONTENT`, no counterparty named, issued at
 *  the fixed clock, to be signed within the hour; each held to the rules the form publishes. */
function own(form: Json, amountUsd: string, withGuardian: boolean): Own {
  const choices: Own = {
    kind: "buy",
    amountUsd,
    counterpartyLegalBody: zeroAddress,
    contentHash: keccak256(CONTENT),
    withGuardian,
    issuedAt: String(CLOCK_S),
    signBefore: String(CLOCK_S + 3_600),
  };
  expect(form.kinds).toContain(choices.kind);
  expect(new RegExp(form.amount.pattern).test(choices.amountUsd)).toBe(true);
  expect(Number(choices.signBefore) - Number(choices.issuedAt)).toBeLessThanOrEqual(
    form.maxSignWindowSeconds,
  );
  return choices;
}

describe("the round trip from public data alone", () => {
  /** The check as a counterparty runs it: the act and the answer as received, read at the lookup
   *  by agent's address on the base it pins, with the content it holds. */
  const checked = (act: Json, answer: Json) =>
    checkAgentAct({
      act: JSON.parse(JSON.stringify(act)),
      answer,
      recordUrl: `${STATEMENT_BASE}42`,
      nowSeconds: NOW,
      content: CONTENT,
    });

  test("the table reads every field of the form, in its order, and the answers name nothing internal", async () => {
    const { row } = linkedCharterBody();
    const { answer, form } = await publicAnswers(makeApp());
    expect(Object.keys(TABLE)).toEqual(form.fields.map((f: { name: string }) => f.name));
    // The statement verifies against the attestor the counterparty pins.
    expect(
      await verifyPublicStatement(answer.statement, {
        attestor: TEST_ATTESTOR.address,
        expectedChainId: CHAIN_ID,
        nowSeconds: NOW,
      }),
    ).toBe(true);
    // The internal id of the legal body is in neither answer: its public id is.
    const served = JSON.stringify([answer, form]);
    expect(served).not.toContain(row.legalBodyId);
    expect(answer.publicId).toBe(row.publicId);
  });

  test("an act the agent signs alone, built from the two answers only: the check passes", async () => {
    linkedCharterBody();
    const { answer, form } = await publicAnswers(makeApp());
    const typedData = documentFrom(form, answer, own(form, "150.00", false));
    expect(typedData.message.guardianWallet).toBe(zeroAddress);
    const act = {
      typedData,
      signatures: {
        agentKey: await ANVIL_ACCOUNT_3.signTypedData(typedData),
        guardianWallet: null,
      },
    };

    const result = await checked(act, answer);
    expect(result).toMatchObject({
      verdict: "passes",
      reason: null,
      digest: hashTypedData(typedData),
      signedBy: "agent_key",
      agentSignature: "key",
      readAtBlock: null,
      grantSays: "agent_alone",
    });
  });

  test("an act above the agent's own amount, with the Guardian Wallet's signature beside the agent's: the check passes; without the Guardian named, it does not", async () => {
    linkedCharterBody();
    const { answer, form } = await publicAnswers(makeApp());
    // Grant A lets the agent buy alone up to 200, and above it with the Guardian's signature.
    const typedData = documentFrom(form, answer, own(form, "200.01", true));
    expect(typedData.message.guardianWallet).toBe(TENANT);
    expect(answer.charter.guardianWallet).toBe(ANVIL_ACCOUNT_2.address);
    const act = {
      typedData,
      signatures: {
        agentKey: await ANVIL_ACCOUNT_3.signTypedData(typedData),
        guardianWallet: await ANVIL_ACCOUNT_2.signTypedData(typedData),
      },
    };

    const result = await checked(act, answer);
    expect(result).toMatchObject({
      verdict: "passes",
      reason: null,
      digest: hashTypedData(typedData),
      signedBy: "agent_key_and_guardian_wallet",
      agentSignature: "key",
      grantSays: "with_guardian_signature",
    });

    // The same amount signed by the agent alone is not within the grant.
    const alone = documentFrom(form, answer, own(form, "200.01", false));
    const unsigned = await checked(
      {
        typedData: alone,
        signatures: { agentKey: await ANVIL_ACCOUNT_3.signTypedData(alone), guardianWallet: null },
      },
      answer,
    );
    expect([unsigned.verdict, unsigned.reason]).toEqual(["fails", "guardian_signature_required"]);
  });
});
