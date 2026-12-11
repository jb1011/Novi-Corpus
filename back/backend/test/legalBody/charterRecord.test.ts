/**
 * The Charter block of the public record: where the Legal Body Charter of a stated legal body
 * stands, beside the signed statement; the grant it sets out, with each limit labelled declared;
 * the agent's key; and the text the record shows when the block reads `published`.
 *
 * Each case makes a statement with the statement service over a fake chain, a real in-memory
 * database and a fixed clock, then reads the block for it. Every key is one of anvil's published
 * test accounts, every other address a placeholder, and every name, company, filing number and
 * amount an invention. No version of a text is named here: the Charter is the pair's.
 */
import {
  type Address,
  getAddress,
  hashTypedData,
  keccak256,
  recoverAddress,
  stringToBytes,
  zeroAddress,
} from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { agreementDocNames, agreementNotice } from "../../src/legalBody/agreement";
import {
  CHARTER_RECORD_NOTES,
  type CharterBlock,
  type CharterRecordDeps,
  GRANT_LINES,
  type PublishedCharterText,
  type PublishedGrant,
  type PublishedGrantVersion,
  charterOfStatement,
} from "../../src/legalBody/charterRecord";
import {
  GRANT_ACT_KINDS,
  GRANT_HEAVY_ACTS,
  type Grant,
  type GrantChoices,
  SCHEDULE_A_DECLARED_SENTENCE,
  buildGrant,
} from "../../src/legalBody/grant";
import {
  GRANT_CHANGE_DOMAIN_NAME,
  GRANT_CHANGE_DOMAIN_VERSION,
  GRANT_NARROWING_FIELDS,
  GRANT_NARROWING_PRIMARY_TYPE,
  GRANT_REVOCATION_FIELDS,
  GRANT_REVOCATION_PRIMARY_TYPE,
} from "../../src/legalBody/grantChange";
import { STANDINGS } from "../../src/legalBody/standing";
import {
  type LegalBodyStatementDeps,
  type StatementOutcome,
  statementForAgent,
} from "../../src/legalBody/statements";
import { defineLegalText } from "../../src/legalBody/texts/index";
import type { CharterFields } from "../../src/legalBody/texts/legalBodyCharter";
import { AGREEMENT_TEXTS } from "../../src/legalBody/texts/sets";
import type { CharterGrantChangeRow } from "../../src/persistence/charterGrantChangeRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import {
  charterBody,
  charterPair,
  octoberBody,
  recordDeps,
} from "../helpers/charterRecordFixtures";
import { ANVIL_ACCOUNT_2, ANVIL_ACCOUNT_3 } from "../helpers/customerCompanyFixtures";
import { signedChange } from "../helpers/grantChangeFixtures";
import { A, B } from "../helpers/grantFixtures";
import { H } from "../helpers/legalBodyFixtures";
import {
  CLOCK_MS,
  CLOCK_S,
  FakeStatementChain,
  OWNER,
  type StatementStores,
  TENANT,
  openStatementStores,
  passedCheck,
  readyCompany,
  statementDeps,
} from "../helpers/legalBodyStatementFixtures";

let s: StatementStores;
let chain: FakeStatementChain;
let printed: string[];

beforeEach(() => {
  s = openStatementStores();
  chain = new FakeStatementChain();
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  s.db.close();
});

type OpsLine = Record<string, unknown>;

/** The ops lines of `lines`, each without its `at` field. */
function parsed(lines: string[]): OpsLine[] {
  return lines.flatMap((line) => {
    try {
      const { at: _at, ...fields } = JSON.parse(line) as OpsLine;
      return typeof fields.opslog === "string" ? [fields] : [];
    } catch {
      return [];
    }
  });
}

/** The ops lines printed for `event`, each without its `opslog` and `at` fields. */
function opsLines(event: string): OpsLine[] {
  return parsed(printed)
    .filter((line) => line.opslog === event)
    .map(({ opslog: _opslog, ...fields }) => fields);
}

/** The link the block names for the text. */
const TEXT_URL = "https://api.example.test/legal-bodies/by-agent/42/charter";
/** The form's address on the same deployment. */
const FORM_URL = "https://api.example.test/legal-bodies/act-form/1";
/** The address of agent 42's lookup by agent: what an act of this agent states as its record. */
const RECORD_URL = "https://api.example.test/legal-bodies/by-agent/42";
/** The three addresses each caller gives the block. */
const LINKS = { textUrl: TEXT_URL, actFormUrl: FORM_URL, recordUrl: RECORD_URL };
/** One hour, in milliseconds. */
const HOUR_MS = 3_600_000;

const publications = () =>
  s.db.prepare("SELECT legal_body_id, manifest_hash, published_at FROM charter_publications").all();

type Signed = Extract<StatementOutcome, { kind: "statement" }>;

/** The statement of the agent (42 unless told otherwise), over the fake chain, on the fixed clock
 *  unless `over` gives another. */
async function stated(over: Partial<LegalBodyStatementDeps> = {}, agentId = "42"): Promise<Signed> {
  const out = await statementForAgent(statementDeps(s, chain, over), agentId);
  if (out.kind !== "statement") throw new Error(`expected a statement, got ${JSON.stringify(out)}`);
  return out;
}

/** The statement service's clock at `ms`. */
const at = (ms: number): Partial<LegalBodyStatementDeps> => ({ now: () => ms });

/** The long dash, U+2014, written as its code so this file holds none. */
const EM_DASH = String.fromCharCode(0x2014);

/** The words no block holds, and no long dash. */
function expectPlainWords(block: CharterBlock): void {
  const json = JSON.stringify(block);
  expect(json).not.toMatch(/enforced/i);
  expect(json).not.toMatch(/manager/i);
  expect(json).not.toMatch(/non-custodial/i);
  expect(json).not.toContain(EM_DASH);
}

/** Section `n` of a stored text: the lines after its heading, up to the next heading. */
function sectionOf(termsDoc: string, n: string): string {
  const lines = termsDoc.split("\n");
  const heading = lines.findIndex((line) => line.startsWith(`## ${n}. `));
  expect(heading, `the heading of section ${n}`).toBeGreaterThanOrEqual(0);
  const next = lines.findIndex((line, i) => i > heading && line.startsWith("#"));
  return lines.slice(heading + 1, next === -1 ? undefined : next).join("\n");
}

/** The block beside `out`, read over the stores unless `deps` are given, held to the words rule. */
async function charterOf(
  out: Signed,
  deps: CharterRecordDeps = recordDeps(s),
): Promise<{ block: CharterBlock; text: PublishedCharterText | null }> {
  const read = await charterOfStatement(deps, out, LINKS);
  expectPlainWords(read.block);
  return read;
}

/** The block, narrowed to `published`. */
function published(block: CharterBlock): Extract<CharterBlock, { status: "published" }> {
  if (block.status !== "published") throw new Error(`expected published, got ${block.status}`);
  return block;
}

/** A ready customer company of the tenant, with a verified human and a check that passed: the
 *  statement shows its name. */
function checkedCompany(): string {
  const companyId = readyCompany(s);
  s.checks.append(passedCheck(companyId));
  return companyId;
}

/** A Charter body of a checked company, under the grant of `choices` (A unless told otherwise),
 *  linked on chain too. */
function linkedCharterBody(choices = A) {
  const made = charterBody(s, checkedCompany(), { choices });
  chain.link(made.row);
  return made;
}

/** The thirteen lines of a grant, in their order. */
const LINES = [
  "acts.provideServices",
  "acts.acceptEngagement",
  "acts.issueInvoice",
  "acts.receivePayment",
  "acts.buy",
  "acts.pay",
  "acts.engageContractor",
  "heavyActs.employ",
  "heavyActs.borrow",
  "heavyActs.guarantee",
  "heavyActs.transferProperty",
  "counterparties",
  "endsOn",
];

/** The keys of a grant in the block, in their order: the current version's, then its changes. */
const GRANT_KEYS = [
  "number",
  "version",
  "digest",
  "wording",
  "state",
  "stateNote",
  "publishedAt",
  "choices",
  "limits",
  "limitsNote",
  "canonical",
  "scheduleA",
  "revokedAt",
  "change",
  "history",
  "revocation",
  "versionNote",
];

/** Grant A narrowed: only counterparties with an active legal body. */
const Y: GrantChoices = { ...A, counterparties: "active_legal_body" };
/** Y narrowed: buying capped at 400 in thirty days. */
const X: GrantChoices = {
  ...Y,
  acts: {
    ...Y.acts,
    buy: { allowed: true, perAct: 200, per30Days: 400, above: "guardian_signature" },
  },
};

describe("where the Charter stands", () => {
  test("1. a body under the October agreement: no_charter, and nothing is shown or written", async () => {
    const { row } = octoberBody(s, checkedCompany());
    chain.link(row);
    const out = await stated();
    expect(out.statement.message.legalName).not.toBe("");

    const { block, text } = await charterOf(out);
    expect(block).toEqual({
      status: "no_charter",
      asOf: CLOCK_S,
      note: CHARTER_RECORD_NOTES.noCharter,
    });
    expect(Object.keys(block)).toEqual(["status", "asOf", "note"]);
    expect(text).toBeNull();
    expect(publications()).toEqual([]);
    expect(opsLines("legal_body_charter_published")).toEqual([]);
    expect(opsLines("legal_body_charter_unavailable")).toEqual([]);
  });

  test("2. a Charter whose company is not checked: the statement shows no name, and the text is not published", async () => {
    const { row } = charterBody(s, readyCompany(s));
    chain.link(row);
    const out = await stated();
    expect(out.statement.message.legalName).toBe("");

    const { block, text } = await charterOf(out);
    expect(block).toEqual({
      status: "not_published",
      asOf: CLOCK_S,
      firstPublishedAt: null,
      note: CHARTER_RECORD_NOTES.neverPublished,
    });
    expect(Object.keys(block)).toEqual(["status", "asOf", "firstPublishedAt", "note"]);
    expect(text).toBeNull();
    expect(publications()).toEqual([]);
    expect(opsLines("legal_body_charter_published")).toEqual([]);
  });

  test("3. a Charter of a checked, linked, active body: published, with its grant, each limit declared, and the agent's key", async () => {
    const { row, grant, built } = linkedCharterBody();
    const out = await stated();
    const m = out.statement.message;
    expect(m.standing).toBe("active");

    const read = await charterOf(out);
    const block = published(read.block);
    expect(Object.keys(block)).toEqual([
      "status",
      "asOf",
      "publishedAt",
      "legalBodyCreatedAt",
      "text",
      "grants",
      "agentKey",
      "guardianWallet",
      "actForm",
    ]);
    expect(block.asOf).toBe(CLOCK_S);
    expect(block.publishedAt).toBe(CLOCK_S);
    expect(block.legalBodyCreatedAt).toBe(row.deployedAt);

    const { charter } = charterPair();
    expect(block.text).toEqual({
      id: charter.id,
      version: charter.version,
      status: charter.status,
      manifestHash: row.oaManifestHash,
      url: TEXT_URL,
    });
    expect(Object.keys(block.text)).toEqual(["id", "version", "status", "manifestHash", "url"]);
    expect(block.text.manifestHash).toBe(m.oaManifestHash);

    const [stored] = s.grants.list(row.legalBodyId);
    expect(block.grants).toHaveLength(1);
    const [g] = block.grants;
    expect(g).toEqual({
      number: 1,
      version: 1,
      digest: grant.digest,
      wording: stored?.wording,
      state: "in_force",
      stateNote: null,
      publishedAt: CLOCK_S,
      choices: A,
      limits: Object.fromEntries(LINES.map((line) => [line, "declared"])),
      limitsNote: SCHEDULE_A_DECLARED_SENTENCE,
      canonical: grant.canonical,
      scheduleA: grant.scheduleA,
      // A grant the Guardian never changed: version 1, no change, no earlier version.
      revokedAt: null,
      change: null,
      history: [],
      revocation: null,
      versionNote: null,
    });
    if (g === undefined) throw new Error("no grant");
    expect(Object.keys(g)).toEqual(GRANT_KEYS);
    expect(Object.keys(g.limits)).toEqual(LINES);
    expect(keccak256(stringToBytes(g.canonical))).toBe(g.digest);
    expect(g.scheduleA).toContain(`Digest ${g.digest}`);
    expect(g.scheduleA.endsWith(g.limitsNote)).toBe(true);

    expect(block.agentKey).toEqual({
      state: "separate",
      address: m.agentWallet,
      readAtBlock: m.observedAtBlock,
      note: null,
    });
    expect(Object.keys(block.agentKey)).toEqual(["state", "address", "readAtBlock", "note"]);
    expect(m.agentWallet).toBe(OWNER);

    // The Guardian Wallet: the row's, checksummed; the manifest's `guardian`, which the statement
    // commits to through its manifest hash; and the wallet section 2 of the stored text names.
    expect(block.guardianWallet).toBe(getAddress(row.guardian));
    expect(block.guardianWallet).toBe(TENANT);
    expect(JSON.parse(built.manifest).guardian).toBe(block.guardianWallet);
    expect(keccak256(stringToBytes(built.manifest))).toBe(m.oaManifestHash);
    expect(sectionOf(built.termsDoc, "2")).toContain(
      `the wallet ${block.guardianWallet} (the "Guardian Wallet")`,
    );

    // The form, published at its address, naming this agent's lookup by agent as its record.
    expect(block.actForm).toEqual({
      status: "published",
      form: "novi.agent-act/1",
      url: FORM_URL,
      record: RECORD_URL,
      note: CHARTER_RECORD_NOTES.actFormPublished,
    });
    expect(Object.keys(block.actForm)).toEqual(["status", "form", "url", "record", "note"]);

    expect(publications()).toEqual([
      { legal_body_id: row.legalBodyId, manifest_hash: row.oaManifestHash, published_at: CLOCK_S },
    ]);
    expect(opsLines("legal_body_charter_published")).toEqual([{ legalBodyId: row.legalBodyId }]);

    // The text: the two stored files, each hashing to what commits to it.
    const text = read.text;
    if (text === null) throw new Error("no text beside a published block");
    expect(Object.keys(text)).toEqual([
      "publishedAt",
      "manifestHash",
      "manifest",
      "termsDoc",
      "textId",
      "textVersion",
      "textStatus",
      "notice",
      "grantNote",
    ]);
    expect(text).toEqual({
      publishedAt: CLOCK_S,
      manifestHash: row.oaManifestHash,
      manifest: built.manifest,
      termsDoc: built.termsDoc,
      textId: charter.id,
      textVersion: charter.version,
      textStatus: charter.status,
      notice: agreementNotice(built.termsDoc),
      grantNote: null,
    });
    expect(text.notice).toMatch(/^Notice: /);
    expect(keccak256(stringToBytes(text.manifest))).toBe(text.manifestHash);
    expect(JSON.parse(text.manifest).terms.hash).toBe(keccak256(stringToBytes(text.termsDoc)));
  });

  test("4. a later read: asOf moves, the publication time does not, and nothing more is written", async () => {
    const { row } = linkedCharterBody();
    await charterOf(await stated());

    const { block, text } = await charterOf(await stated(at(CLOCK_MS + HOUR_MS)));
    const later = published(block);
    expect(later.asOf).toBe(CLOCK_S + 3_600);
    expect(later.publishedAt).toBe(CLOCK_S);
    expect(later.grants.map((g) => g.publishedAt)).toEqual([CLOCK_S]);
    expect(text?.publishedAt).toBe(CLOCK_S);
    expect(publications()).toEqual([
      { legal_body_id: row.legalBodyId, manifest_hash: row.oaManifestHash, published_at: CLOCK_S },
    ]);
    expect(opsLines("legal_body_charter_published")).toEqual([{ legalBodyId: row.legalBodyId }]);
  });

  test("5. the link breaks after publication: not shown at this time, with the first time; linked again, published with the first time", async () => {
    const { row } = linkedCharterBody();
    await charterOf(await stated());

    chain.linked.delete("42");
    const broken = await stated(at(CLOCK_MS + HOUR_MS));
    expect(broken.statement.message.legalName).toBe("");
    const off = await charterOf(broken);
    expect(off.block).toEqual({
      status: "not_published",
      asOf: CLOCK_S + 3_600,
      firstPublishedAt: CLOCK_S,
      note: CHARTER_RECORD_NOTES.notShownNow,
    });
    expect(Object.keys(off.block)).toEqual(["status", "asOf", "firstPublishedAt", "note"]);
    expect(off.text).toBeNull();

    chain.link(row);
    const again = await charterOf(await stated(at(CLOCK_MS + 2 * HOUR_MS)));
    const block = published(again.block);
    expect(block.asOf).toBe(CLOCK_S + 7_200);
    expect(block.publishedAt).toBe(CLOCK_S);
    expect(again.text?.publishedAt).toBe(CLOCK_S);
    expect(publications()).toHaveLength(1);
    expect(opsLines("legal_body_charter_published")).toEqual([{ legalBodyId: row.legalBodyId }]);
  });

  test("6. a standing that is not active beside a name still shown: the grant reads standing_not_active, and the text stays published", async () => {
    const { row } = linkedCharterBody();

    // The body winding down while the fake chain still links it.
    chain.link(row, { status: "winding_down" });
    const winding = await stated();
    expect(winding.statement.message).toMatchObject({ standing: "inactive" });
    expect(winding.statement.message.legalName).not.toBe("");
    // Another agreement hash on chain than the frozen one.
    chain.link(row, { oaHash: H("c") });
    const changed = await stated(at(CLOCK_MS + HOUR_MS));
    expect(changed.statement.message).toMatchObject({ standing: "unknown" });
    expect(changed.statement.message.legalName).not.toBe("");

    for (const out of [winding, changed]) {
      const { block, text } = await charterOf(out);
      const [g] = published(block).grants;
      expect(g?.state).toBe("standing_not_active");
      expect(g?.stateNote).toBe(CHARTER_RECORD_NOTES.standingNotActive);
      expect(text).not.toBeNull();
    }
  });

  test("6b. only an active standing reads in_force: pending, unknown and inactive each read standing_not_active", async () => {
    linkedCharterBody();
    const active = await stated();
    expect(active.statement.message.standing).toBe("active");

    for (const standing of STANDINGS) {
      const respelled: Signed = {
        ...active,
        standing,
        statement: {
          ...active.statement,
          message: { ...active.statement.message, standing },
        },
      };
      const [g] = published((await charterOf(respelled)).block).grants;
      expect([standing, g?.state, g?.stateNote]).toEqual(
        standing === "active"
          ? ["active", "in_force", null]
          : [standing, "standing_not_active", CHARTER_RECORD_NOTES.standingNotActive],
      );
    }
  });

  test("7. the end day: in force through its last second (UTC), ended from the next, ended beside any standing", async () => {
    const endsOn = "2026-10-08";
    const { row } = linkedCharterBody({ ...A, endsOn });
    const lastSecond = Date.parse(`${endsOn}T23:59:59.000Z`);

    const through = published((await charterOf(await stated(at(lastSecond)))).block);
    expect(through.grants.map((g) => [g.state, g.stateNote])).toEqual([["in_force", null]]);

    const after = await stated(at(lastSecond + 1_000));
    expect(after.statement.message.standing).toBe("active");
    const ended = published((await charterOf(after)).block);
    expect(ended.grants.map((g) => [g.state, g.stateNote])).toEqual([
      ["ended", CHARTER_RECORD_NOTES.ended],
    ]);

    chain.link(row, { status: "winding_down" });
    const windingThrough = published((await charterOf(await stated(at(lastSecond)))).block);
    expect(windingThrough.grants.map((g) => g.state)).toEqual(["standing_not_active"]);
    const windingAfter = await stated(at(lastSecond + 1_000));
    expect(windingAfter.statement.message.standing).toBe("inactive");
    const endedAnyway = published((await charterOf(windingAfter)).block);
    expect(endedAnyway.grants.map((g) => [g.state, g.stateNote])).toEqual([
      ["ended", CHARTER_RECORD_NOTES.ended],
    ]);
  });

  test("8. the Agent Key: none for the zero wallet, same_as_guardian in any letter case, separate for another wallet; an address only for separate", async () => {
    const { row } = linkedCharterBody();

    chain.link(row, { wallet: zeroAddress });
    const none = await stated();
    const noKey = published((await charterOf(none)).block);
    expect(noKey.agentKey).toEqual({
      state: "none",
      address: null,
      readAtBlock: none.statement.message.observedAtBlock,
      note: CHARTER_RECORD_NOTES.noAgentKey,
    });
    // The form is published whatever the Agent Key reads: whether an act can be made is read in
    // `agentKey`, and the Guardian Wallet is shown all the same.
    expect(noKey.actForm.status).toBe("published");
    expect(noKey.actForm).toMatchObject({ url: FORM_URL, record: RECORD_URL });
    expect(noKey.guardianWallet).toBe(TENANT);

    chain.link(row, { wallet: TENANT.toLowerCase() as Address });
    const guardian = await stated();
    const sameAsGuardian = {
      state: "same_as_guardian",
      address: null,
      readAtBlock: guardian.statement.message.observedAtBlock,
      note: CHARTER_RECORD_NOTES.agentKeyIsGuardian,
    };
    const keyIsGuardian = published((await charterOf(guardian)).block);
    expect(keyIsGuardian.agentKey).toEqual(sameAsGuardian);
    expect(keyIsGuardian.actForm.status).toBe("published");
    expect(keyIsGuardian.guardianWallet).toBe(TENANT);
    // The comparison ignores letter case, whatever case the statement writes the wallet in.
    for (const spelling of [TENANT.toLowerCase(), `0x${TENANT.slice(2).toUpperCase()}`]) {
      const respelled: Signed = {
        ...guardian,
        statement: {
          ...guardian.statement,
          message: { ...guardian.statement.message, agentWallet: spelling as Address },
        },
      };
      expect(published((await charterOf(respelled)).block).agentKey).toEqual(sameAsGuardian);
    }

    chain.link(row);
    const own = await stated();
    expect(own.statement.message.agentWallet).toBe(OWNER);
    expect(published((await charterOf(own)).block).agentKey).toEqual({
      state: "separate",
      address: OWNER,
      readAtBlock: own.statement.message.observedAtBlock,
      note: null,
    });
  });

  test("8b. the Guardian Wallet is served checksummed, whatever letter case the row holds it in", async () => {
    const { row } = linkedCharterBody();
    const out = await stated();
    for (const spelling of [TENANT.toLowerCase(), `0x${TENANT.slice(2).toUpperCase()}`]) {
      const deps: CharterRecordDeps = {
        ...recordDeps(s),
        bodies: {
          findById: (id) => {
            const found = s.repo.findById(id);
            return found === undefined ? undefined : { ...found, guardian: spelling as Address };
          },
        },
      };
      const block = published((await charterOf(out, deps)).block);
      expect(block.guardianWallet).toBe(getAddress(row.guardian));
      expect(block.guardianWallet).toBe(TENANT);
      expect(block.guardianWallet).not.toBe(spelling);
    }
  });
});

describe("9. unavailable: the record cannot show the Charter", () => {
  /** A made-up version name this build does not know. */
  const UNKNOWN_VERSION = "made-up-draft-unknown";

  const cases: {
    name: string;
    /** Makes the body and moves what the case needs; answers the block's deps when not the
     *  stores'. */
    setUp: () =>
      | { legalBodyId: string; deps?: CharterRecordDeps }
      | Promise<{ legalBodyId: string; deps?: CharterRecordDeps }>;
    line: { opslog: string; reason: string };
  }[] = [
    {
      name: "the terms file changed by one character",
      setUp: () => {
        const { row, built } = linkedCharterBody();
        const terms = built.termsDoc;
        const i = terms.indexOf("Charter");
        s.docStore.put(
          agreementDocNames(row.legalBodyId).terms,
          `${terms.slice(0, i)}charter${terms.slice(i + "charter".length)}`,
        );
        return { legalBodyId: row.legalBodyId };
      },
      line: { opslog: "legal_body_agreement_unverifiable", reason: "terms_rehash" },
    },
    {
      name: "the manifest file missing",
      setUp: () => {
        const { row } = linkedCharterBody();
        s.docStore.files.delete(agreementDocNames(row.legalBodyId).manifest);
        return { legalBodyId: row.legalBodyId };
      },
      line: { opslog: "legal_body_agreement_unverifiable", reason: "unreadable" },
    },
    {
      name: "a grant row whose grant the frozen text does not hold",
      setUp: () => {
        const storedGrant = buildGrant(B, { number: 1, version: 1 });
        const { row } = charterBody(s, checkedCompany(), { storedGrant });
        chain.link(row);
        return { legalBodyId: row.legalBodyId };
      },
      line: { opslog: "legal_body_grant_unverifiable", reason: "not_in_terms" },
    },
    {
      name: "no grant row",
      setUp: () => {
        const { row } = charterBody(s, checkedCompany(), { storedGrant: null });
        chain.link(row);
        return { legalBodyId: row.legalBodyId };
      },
      line: { opslog: "legal_body_grant_unverifiable", reason: "no_row" },
    },
    {
      // At the opening a legal body has one grant, number 1.
      name: "a row of grant number 2",
      setUp: () => {
        const { row } = linkedCharterBody();
        s.grants.insert(row.legalBodyId, buildGrant(A, { number: 2, version: 1 }));
        return { legalBodyId: row.legalBodyId };
      },
      line: { opslog: "legal_body_grant_unverifiable", reason: "rows_unknown" },
    },
    {
      // A version 2 with no change that made it: a row no door writes.
      name: "a second version of the grant with no change behind it",
      setUp: () => {
        const { row } = linkedCharterBody();
        s.grants.insert(row.legalBodyId, buildGrant(Y, { number: 1, version: 2 }));
        return { legalBodyId: row.legalBodyId };
      },
      line: { opslog: "legal_body_grant_unverifiable", reason: "lineage_broken" },
    },
    {
      // Signed by a key that is not the Guardian's (anvil's account 3): never served, never the
      // grant as it stood before either.
      name: "a narrowing whose signature is not the Guardian's",
      setUp: async () => {
        const { row, grant } = linkedCharterBody();
        await signedChange(s.grantChanges, row, grant, buildGrant(Y, { number: 1, version: 2 }), {
          signer: ANVIL_ACCOUNT_3,
          issuedAt: CLOCK_S - 60,
          changedAt: CLOCK_S - 30,
        });
        return { legalBodyId: row.legalBodyId };
      },
      line: { opslog: "legal_body_grant_unverifiable", reason: "change_not_signed" },
    },
    {
      name: "a revocation whose signature is not the Guardian's",
      setUp: async () => {
        const { row, grant } = linkedCharterBody();
        await signedChange(s.grantChanges, row, grant, null, {
          signer: ANVIL_ACCOUNT_3,
          issuedAt: CLOCK_S - 60,
          changedAt: CLOCK_S - 30,
        });
        return { legalBodyId: row.legalBodyId };
      },
      line: { opslog: "legal_body_grant_unverifiable", reason: "change_not_signed" },
    },
    {
      name: "a manifest whose text version this build does not know",
      setUp: () => {
        const { charter } = charterPair();
        const text = defineLegalText<CharterFields>({
          id: charter.id,
          version: UNKNOWN_VERSION,
          status: charter.status,
          template: charter.template,
        });
        const { row } = charterBody(s, checkedCompany(), { text });
        chain.link(row);
        return { legalBodyId: row.legalBodyId };
      },
      line: { opslog: "legal_body_charter_unavailable", reason: "version_unknown" },
    },
    {
      name: "the row gone from the repository given",
      setUp: () => {
        const { row } = linkedCharterBody();
        return {
          legalBodyId: row.legalBodyId,
          deps: { ...recordDeps(s), bodies: { findById: () => undefined } },
        };
      },
      line: { opslog: "legal_body_charter_unavailable", reason: "row_incomplete" },
    },
    {
      name: "the row without its manifest hash",
      setUp: () => {
        const { row } = linkedCharterBody();
        return {
          legalBodyId: row.legalBodyId,
          deps: {
            ...recordDeps(s),
            bodies: { findById: () => ({ ...row, oaManifestHash: null }) },
          },
        };
      },
      line: { opslog: "legal_body_charter_unavailable", reason: "row_incomplete" },
    },
    {
      name: "the row without its creation time",
      setUp: () => {
        const { row } = linkedCharterBody();
        return {
          legalBodyId: row.legalBodyId,
          deps: {
            ...recordDeps(s),
            bodies: { findById: () => ({ ...row, deployedAt: null }) },
          },
        };
      },
      line: { opslog: "legal_body_charter_unavailable", reason: "row_incomplete" },
    },
  ];

  for (const c of cases)
    test(`${c.name}: unavailable, one error line, the statement untouched`, async () => {
      const { legalBodyId, deps } = await c.setUp();
      const out = await stated();
      expect(out.legalBodyId).toBe(legalBodyId);
      // Without the fault the text would be shown: the statement shows the company's name.
      expect(out.statement.message.legalName).not.toBe("");
      const before = structuredClone(out);

      const mark = printed.length;
      const read = await charterOf(out, deps);
      const lines = parsed(printed.slice(mark));

      expect(read).toEqual({
        block: { status: "unavailable", asOf: CLOCK_S, note: CHARTER_RECORD_NOTES.unavailable },
        text: null,
      });
      expect(Object.keys(read.block)).toEqual(["status", "asOf", "note"]);
      expect(lines).toEqual([{ ...c.line, level: "error", legalBodyId }]);
      expect(publications()).toEqual([]);
      expect(out).toEqual(before);
    });

  test("the grant's rows are read once: the count and the grant come from the same read", async () => {
    const { row } = linkedCharterBody();
    const out = await stated();
    // A second row lands after the first read: a reader that read again would see it.
    let reads = 0;
    const list = (legalBodyId: string) => {
      reads += 1;
      if (reads === 2) s.grants.insert(legalBodyId, buildGrant(A, { number: 1, version: 2 }));
      return s.grants.list(legalBodyId);
    };
    const { block } = await charterOf(out, { ...recordDeps(s), grants: { list } });
    expect(reads).toBe(1);
    expect(published(block).grants.map((g) => [g.number, g.version])).toEqual([[1, 1]]);
    expect(s.grants.list(row.legalBodyId)).toHaveLength(1);
  });
});

describe("10. a write that fails", () => {
  test("a publication that cannot be written throws, and nothing is served as published", async () => {
    linkedCharterBody();
    const out = await stated();
    const failing: CharterRecordDeps = {
      ...recordDeps(s),
      publications: {
        find: () => undefined,
        publishOnce: () => {
          throw new Error("database is locked");
        },
      },
    };
    await expect(charterOfStatement(failing, out, LINKS)).rejects.toThrow("database is locked");
    expect(publications()).toEqual([]);
    expect(opsLines("legal_body_charter_published")).toEqual([]);
  });

  test("a first publication that cannot be read throws too", async () => {
    const { row } = charterBody(s, readyCompany(s));
    chain.link(row);
    const out = await stated();
    const failing: CharterRecordDeps = {
      ...recordDeps(s),
      publications: {
        find: () => {
          throw new Error("database is locked");
        },
        publishOnce: () => {
          throw new Error("publishOnce is not read for a text not shown");
        },
      },
    };
    await expect(charterOfStatement(failing, out, LINKS)).rejects.toThrow("database is locked");
  });
});

test("11. the words no block holds: every status and every sentence served, each block and each grant note held to the words rule", async () => {
  const blocks: CharterBlock[] = [];
  /** The text door's grant notes served beside the blocks. */
  const grantNotes: string[] = [];
  const read = async (over: Partial<LegalBodyStatementDeps> = {}, agentId = "42") => {
    const { block, text } = await charterOfStatement(
      recordDeps(s),
      await stated(over, agentId),
      LINKS,
    );
    blocks.push(block);
    if (text?.grantNote) grantNotes.push(text.grantNote);
    return block;
  };

  const october = octoberBody(s, checkedCompany(), { agentId: "43" });
  chain.link(october.row);
  expect((await read({}, "43")).status).toBe("no_charter");

  const endsOn = "2026-10-08";
  const companyId = readyCompany(s);
  const { row } = charterBody(s, companyId, { choices: { ...A, endsOn } });
  chain.link(row);
  expect(await read()).toMatchObject({ status: "not_published", firstPublishedAt: null });

  s.checks.append(passedCheck(companyId));
  chain.link(row, { wallet: zeroAddress, status: "winding_down" });
  expect(await read()).toMatchObject({
    status: "published",
    grants: [{ state: "standing_not_active" }],
    agentKey: { state: "none" },
  });

  chain.link(row, { wallet: TENANT });
  expect(await read(at(Date.parse(`${endsOn}T23:59:59.000Z`) + 1_000))).toMatchObject({
    status: "published",
    grants: [{ state: "ended" }],
    agentKey: { state: "same_as_guardian" },
  });

  chain.linked.delete("42");
  expect(await read()).toMatchObject({ status: "not_published", firstPublishedAt: CLOCK_S });

  // The Guardian narrows the grant, then revokes it: each change signed with its key (anvil's
  // account 2, the tenant here).
  chain.link(row);
  const v1 = buildGrant({ ...A, endsOn }, { number: 1, version: 1 });
  const v2 = buildGrant({ ...Y, endsOn }, { number: 1, version: 2 });
  await signedChange(s.grantChanges, row, v1, v2, {
    signer: ANVIL_ACCOUNT_2,
    issuedAt: CLOCK_S + 30,
    changedAt: CLOCK_S + 60,
  });
  expect(await read(at(CLOCK_MS + 120_000))).toMatchObject({
    status: "published",
    grants: [{ version: 2, state: "in_force", versionNote: CHARTER_RECORD_NOTES.narrowed }],
  });
  await signedChange(s.grantChanges, row, v2, null, {
    signer: ANVIL_ACCOUNT_2,
    issuedAt: CLOCK_S + 150,
    changedAt: CLOCK_S + 180,
  });
  expect(await read(at(CLOCK_MS + 240_000))).toMatchObject({
    status: "published",
    grants: [{ version: 2, state: "revoked", stateNote: CHARTER_RECORD_NOTES.revoked }],
  });

  s.docStore.files.delete(agreementDocNames(row.legalBodyId).manifest);
  expect((await read()).status).toBe("unavailable");

  // Every sentence the record serves was served here: in a block, or as the text's grant note.
  const served = JSON.stringify([blocks, grantNotes]);
  for (const note of Object.values(CHARTER_RECORD_NOTES)) expect(served).toContain(note);
  // The form's sentence is the published one; the sentence of a form not published is gone.
  expect(served).toContain(CHARTER_RECORD_NOTES.actFormPublished);
  expect(served).not.toContain("is not published in this record yet");
  expect(served).not.toContain("no act can be made in that form");
  expect(served).not.toContain('"not_published","url":null');
  for (const block of blocks) expectPlainWords(block);
  expect(grantNotes.length).toBeGreaterThan(0);
  for (const note of grantNotes) {
    expect(note).toBe(CHARTER_RECORD_NOTES.textAsAdopted);
    expect(note).not.toMatch(/enforced|manager|non-custodial/i);
    expect(note).not.toContain(EM_DASH);
  }
});

test("12. the words the sentences cite are in every Charter version an order can be placed on", () => {
  const orderable = AGREEMENT_TEXTS.filter(
    (entry) => entry.kind === "charter" && entry.scheduleAWording !== null,
  );
  expect(orderable.length).toBeGreaterThan(0);
  expect(orderable.map((entry) => entry.text)).toContain(charterPair().charter);

  for (const { text } of orderable) {
    const lines = text.template.split("\n");
    /** The one paragraph that starts with `start`. */
    const paragraph = (start: string): string => {
      const found = lines.filter((line) => line.startsWith(start));
      expect(found, `${text.version}: the paragraph ${start}`).toHaveLength(1);
      return found[0] ?? "";
    };

    const p53 = paragraph("5.3 ");
    expect(p53).toContain("Until a grant is in force, Novi Corpus's record says so.");
    expect(p53, `${text.version}: 5.3`).toContain("(b) By amendment");
    const p54 = paragraph("5.4 ");
    for (const words of [
      "Before it gives value, a counterparty is expected to check that",
      "the grant is published in the record",
      "in the form published in the record",
    ])
      expect(p54, `${text.version}: 5.4`).toContain(words);
    // What the record's sentences, the two signed statements and the rule of a narrowing cite.
    const p58 = paragraph("5.8 ");
    for (const words of [
      "a counterparty must not rely on any grant while the standing is not active",
      "The Guardian may narrow or revoke a grant at any time.",
      "It takes effect when it is published in the record under the Guardian Wallet's signature",
      "it does not undo an act that was within the grant when it was made",
      "A change that widens in one respect and narrows in another is a widening as a whole.",
    ])
      expect(p58, `${text.version}: 5.8`).toContain(words);

    const heading = lines.findIndex((line) => line.startsWith("## 4. "));
    expect(heading, `${text.version}: the heading of section 4`).toBeGreaterThanOrEqual(0);
    const next = lines.findIndex((line, i) => i > heading && line.startsWith("#"));
    const section4 = lines.slice(heading + 1, next === -1 ? undefined : next).join("\n");
    expect(section4, `${text.version}: section 4`).toContain(
      "While no Agent Key distinct from the Guardian Wallet is recorded, the agent can make no act under this Charter, whatever Schedule A says.",
    );
  }
});

describe("13. the values", () => {
  test("the served sentences, character for character, in plain ASCII", () => {
    expect(CHARTER_RECORD_NOTES).toEqual({
      noCharter:
        "This legal body was not created under a Legal Body Charter. Its agreement sets out no grant, and this record shows none.",
      unavailable:
        "This record cannot show the Charter of this legal body right now. It shows no grant as in force.",
      neverPublished:
        "The Charter of this legal body has not been published in this record. No grant set out in it is in force (section 5.3 of the Charter).",
      notShownNow:
        "This record does not show the Charter of this legal body at this time. Before it gives value, a counterparty is expected to check that the grant is published in the record (section 5.4 of the Charter).",
      standingNotActive:
        "The standing of this legal body does not read active. A counterparty must not rely on any grant while the standing is not active (section 5.8 of the Charter).",
      ended: "The last day of this grant has passed.",
      noAgentKey:
        "The identity registry names no wallet for this agent. Section 4 of the Charter: while no Agent Key distinct from the Guardian Wallet is recorded, the agent can make no act under this Charter, whatever Schedule A says.",
      agentKeyIsGuardian:
        "The wallet the identity registry names for this agent is the Guardian Wallet. Section 4 of the Charter: while no Agent Key distinct from the Guardian Wallet is recorded, the agent can make no act under this Charter, whatever Schedule A says.",
      actFormPublished:
        "The form of an agent's signed act (sections 5.4 and 5.6 of the Charter) is published at the address in this block. This record keeps no list of the acts an agent signs and checks none of them: a counterparty checks an act against this record itself.",
      revoked:
        "The Guardian revoked this grant. It gives the agent no authority from the time shown (section 5.8 of the Charter).",
      narrowed:
        "This is the grant as the Guardian last narrowed it. Earlier versions are listed with the time each one stopped applying (section 5.8 of the Charter).",
      textAsAdopted:
        "Schedule A in this text is the grant as adopted. The Guardian has since narrowed or revoked it: the lookup of this agent shows the grant as it stands now (section 5.8 of the Charter).",
    });
    expect(Object.isFrozen(CHARTER_RECORD_NOTES)).toBe(true);
    for (const note of Object.values(CHARTER_RECORD_NOTES)) expect(note).toMatch(/^[ -~]+$/);
  });

  test("the lines of a grant: the seven kinds of act, the four acts of section 5.6, the counterparties and the end", () => {
    expect(GRANT_LINES).toEqual(LINES);
    expect(GRANT_LINES).toEqual([
      ...GRANT_ACT_KINDS.map((kind) => `acts.${kind}`),
      ...GRANT_HEAVY_ACTS.map((act) => `heavyActs.${act}`),
      "counterparties",
      "endsOn",
    ]);
  });
});

describe("14. the grant as it stands: the Guardian's narrowings and revocation", () => {
  /** The Guardian's change of `from`, the latest version, into `to` (a revocation for null),
   *  signed with the Guardian's key (anvil's account 2, the tenant here), issued thirty seconds
   *  before it is written at `changedAt`. */
  const change = (row: LegalBodyRecord, from: Grant, to: Grant | null, changedAt: number) =>
    signedChange(s.grantChanges, row, from, to, {
      signer: ANVIL_ACCOUNT_2,
      issuedAt: changedAt - 30,
      changedAt,
    });

  /** A stored change as the block shows it. */
  const shown = (c: CharterGrantChangeRow) => ({
    kind: c.kind,
    statement: c.statement,
    at: c.changedAt,
    issuedAt: c.issuedAt,
    guardian: getAddress(c.guardian),
    signedDigest: c.signedDigest,
    signature: c.signature,
  });

  /**
   * A counterparty's check of every change of `g`, from the public answer ALONE: the block's
   * versions, digests and changes (kind, words, time issued, Guardian, signed digest, signature),
   * the lookup's public id, and the legal body, chain and factory the statement signs. No internal
   * id, and none of this server's code but the published type definitions. Each change's message is
   * rebuilt and hashed to its `signedDigest`, and its signature recovers to its `guardian`. Answers
   * the Guardians recovered, the narrowings oldest first, then the revocation.
   */
  async function checkedFromThePublicAnswer(out: Signed, g: PublishedGrant): Promise<Address[]> {
    const m = out.statement.message;
    const domain = {
      name: GRANT_CHANGE_DOMAIN_NAME,
      version: GRANT_CHANGE_DOMAIN_VERSION,
      chainId: Number(m.chainId),
      verifyingContract: m.factory,
    };
    const named = { legalBody: m.legalBody, publicId: out.publicId, grantNumber: BigInt(g.number) };
    const versions: Pick<PublishedGrantVersion, "version" | "digest" | "change">[] = [
      ...g.history,
      g,
    ];
    const signers: Address[] = [];
    for (let i = 1; i < versions.length; i += 1) {
      const from = versions[i - 1];
      const to = versions[i];
      const change = to?.change;
      if (from === undefined || to === undefined || change == null) throw new Error("no change");
      expect(change.kind).toBe("narrowed");
      const digest = hashTypedData({
        domain,
        types: { GrantNarrowing: GRANT_NARROWING_FIELDS },
        primaryType: GRANT_NARROWING_PRIMARY_TYPE,
        message: {
          statement: change.statement,
          ...named,
          fromVersion: BigInt(from.version),
          fromDigest: from.digest,
          toVersion: BigInt(to.version),
          toDigest: to.digest,
          guardian: change.guardian,
          issuedAt: BigInt(change.issuedAt),
        },
      });
      expect(digest).toBe(change.signedDigest);
      const signer = await recoverAddress({ hash: digest, signature: change.signature });
      expect(signer).toBe(change.guardian);
      signers.push(signer);
    }
    const revocation = g.revocation;
    if (revocation !== null) {
      expect(revocation.kind).toBe("revoked");
      const digest = hashTypedData({
        domain,
        types: { GrantRevocation: GRANT_REVOCATION_FIELDS },
        primaryType: GRANT_REVOCATION_PRIMARY_TYPE,
        message: {
          statement: revocation.statement,
          ...named,
          fromVersion: BigInt(g.version),
          fromDigest: g.digest,
          guardian: revocation.guardian,
          issuedAt: BigInt(revocation.issuedAt),
        },
      });
      expect(digest).toBe(revocation.signedDigest);
      const signer = await recoverAddress({ hash: digest, signature: revocation.signature });
      expect(signer).toBe(revocation.guardian);
      signers.push(signer);
    }
    return signers;
  }

  /** The one grant of a published block. */
  async function grantOf(out: Signed) {
    const [g, ...rest] = published((await charterOf(out)).block).grants;
    expect(rest).toEqual([]);
    if (g === undefined) throw new Error("no grant");
    expect(Object.keys(g)).toEqual(GRANT_KEYS);
    return g;
  }

  test("after a narrowing: the current version at the top, version 1 in the history until the change, the change with the Guardian's signature, the version's sentence", async () => {
    const { row, grant: v1 } = linkedCharterBody();
    // The text is first shown at the clock; the Guardian narrows ten minutes later.
    await charterOf(await stated());
    const v2 = buildGrant(Y, { number: 1, version: 2 });
    const narrowing = await change(row, v1, v2, CLOCK_S + 600);

    const out = await stated(at(CLOCK_MS + HOUR_MS));
    const g = await grantOf(out);
    const [stored] = s.grants.list(row.legalBodyId);
    expect(g).toEqual({
      number: 1,
      version: 2,
      digest: v2.digest,
      wording: stored?.wording,
      state: "in_force",
      stateNote: null,
      // The later of the change and the text's first publication.
      publishedAt: CLOCK_S + 600,
      choices: Y,
      limits: Object.fromEntries(LINES.map((line) => [line, "declared"])),
      limitsNote: SCHEDULE_A_DECLARED_SENTENCE,
      canonical: v2.canonical,
      scheduleA: v2.scheduleA,
      revokedAt: null,
      change: shown(narrowing),
      history: [
        {
          version: 1,
          digest: v1.digest,
          choices: A,
          canonical: v1.canonical,
          scheduleA: v1.scheduleA,
          publishedAt: CLOCK_S,
          until: CLOCK_S + 600,
          change: null,
        },
      ],
      revocation: null,
      versionNote: CHARTER_RECORD_NOTES.narrowed,
    });
    const [earlier] = g.history;
    expect(Object.keys(earlier ?? {})).toEqual([
      "version",
      "digest",
      "choices",
      "canonical",
      "scheduleA",
      "publishedAt",
      "until",
      "change",
    ]);
    expect(Object.keys(g.change ?? {})).toEqual([
      "kind",
      "statement",
      "at",
      "issuedAt",
      "guardian",
      "signedDigest",
      "signature",
    ]);
    expect(g.scheduleA).toContain("Grant 1, version 2.");

    // How a counterparty checks the change, from the public answer alone: each canonical hashes to
    // its digest; the message rebuilt from the block, the lookup's public id and the statement's
    // facts hashes to the signed digest; the signature over it recovers to the Guardian, the wallet
    // the adopted text names (the text the statement signs through its manifest hash).
    for (const version of [g, ...g.history])
      expect(keccak256(stringToBytes(version.canonical))).toBe(version.digest);
    expect(g.change?.statement).toBe(narrowing.statement);
    expect(await checkedFromThePublicAnswer(out, g)).toEqual([TENANT]);
    const { block, text } = await charterOf(out);
    expect(text?.termsDoc.toLowerCase()).toContain(`the wallet ${TENANT.toLowerCase()}`);
    // The row's id is in nothing the record serves.
    expect(JSON.stringify([block, text])).not.toContain(row.legalBodyId);

    // The text door serves the adopted text, with the sentence that says so.
    expect(text?.grantNote).toBe(CHARTER_RECORD_NOTES.textAsAdopted);
    expect(text?.termsDoc).toContain(v1.scheduleA);
    expect(text?.termsDoc).not.toContain(v2.scheduleA);
  });

  test("after a second narrowing: two earlier versions, oldest first, each until the change that replaced it", async () => {
    const { row, grant: v1 } = linkedCharterBody();
    await charterOf(await stated());
    const v2 = buildGrant(Y, { number: 1, version: 2 });
    const v3 = buildGrant(X, { number: 1, version: 3 });
    const first = await change(row, v1, v2, CLOCK_S + 600);
    const second = await change(row, v2, v3, CLOCK_S + 1_200);

    const g = await grantOf(await stated(at(CLOCK_MS + HOUR_MS)));
    expect([g.version, g.digest, g.choices, g.publishedAt]).toEqual([
      3,
      v3.digest,
      X,
      CLOCK_S + 1_200,
    ]);
    expect(g.change).toEqual(shown(second));
    expect(g.versionNote).toBe(CHARTER_RECORD_NOTES.narrowed);
    expect(g.history).toEqual([
      {
        version: 1,
        digest: v1.digest,
        choices: A,
        canonical: v1.canonical,
        scheduleA: v1.scheduleA,
        publishedAt: CLOCK_S,
        until: CLOCK_S + 600,
        change: null,
      },
      {
        version: 2,
        digest: v2.digest,
        choices: Y,
        canonical: v2.canonical,
        scheduleA: v2.scheduleA,
        publishedAt: CLOCK_S + 600,
        until: CLOCK_S + 1_200,
        change: shown(first),
      },
    ]);
    expect([g.state, g.revokedAt, g.revocation]).toEqual(["in_force", null, null]);
    expect(await checkedFromThePublicAnswer(await stated(at(CLOCK_MS + HOUR_MS)), g)).toEqual([
      TENANT,
      TENANT,
    ]);
  });

  test("after a revocation: revoked, from the time it was written, with the Guardian's signature and the sentence", async () => {
    const { row, grant: v1 } = linkedCharterBody();
    await charterOf(await stated());
    const v2 = buildGrant(Y, { number: 1, version: 2 });
    const narrowing = await change(row, v1, v2, CLOCK_S + 600);
    const revocation = await change(row, v2, null, CLOCK_S + 1_800);

    const out = await stated(at(CLOCK_MS + HOUR_MS));
    expect(out.statement.message.standing).toBe("active");
    const g = await grantOf(out);
    expect(g).toMatchObject({
      version: 2,
      digest: v2.digest,
      state: "revoked",
      stateNote: CHARTER_RECORD_NOTES.revoked,
      publishedAt: CLOCK_S + 600,
      revokedAt: CLOCK_S + 1_800,
      change: shown(narrowing),
      revocation: shown(revocation),
      versionNote: CHARTER_RECORD_NOTES.narrowed,
    });
    expect(g.revocation?.kind).toBe("revoked");
    expect(g.history.map((h) => [h.version, h.until])).toEqual([[1, CLOCK_S + 600]]);

    // The revocation checks as a narrowing does, over its own message, from the public answer.
    expect(await checkedFromThePublicAnswer(out, g)).toEqual([TENANT, TENANT]);

    const { text } = await charterOf(out);
    expect(text?.grantNote).toBe(CHARTER_RECORD_NOTES.textAsAdopted);
  });

  test("a revocation of version 1: no earlier version, no version sentence, revoked", async () => {
    const { row, grant: v1 } = linkedCharterBody();
    const revocation = await change(row, v1, null, CLOCK_S - 60);
    const g = await grantOf(await stated());
    expect(g).toMatchObject({
      version: 1,
      digest: v1.digest,
      state: "revoked",
      stateNote: CHARTER_RECORD_NOTES.revoked,
      publishedAt: CLOCK_S,
      revokedAt: CLOCK_S - 60,
      change: null,
      history: [],
      revocation: shown(revocation),
      versionNote: null,
    });
  });

  test("a change written before the text was first shown: the version it made is published with the text, and the stored times are served as they are", async () => {
    const { row, grant: v1 } = linkedCharterBody();
    const v2 = buildGrant(Y, { number: 1, version: 2 });
    await change(row, v1, v2, CLOCK_S - 600);

    const g = await grantOf(await stated());
    expect(g.version).toBe(2);
    expect(g.publishedAt).toBe(CLOCK_S);
    // Version 1 stopped applying before the record first showed the text: its time of
    // publication is the text's, and its end is the change's, as stored. No time is invented.
    expect(g.history.map((h) => [h.version, h.publishedAt, h.until])).toEqual([
      [1, CLOCK_S, CLOCK_S - 600],
    ]);
  });

  test("revoked comes first: a revoked grant reads revoked under every standing, and after its last day", async () => {
    const endsOn = "2026-10-08";
    const { row, grant: v1 } = linkedCharterBody({ ...A, endsOn });
    await change(row, v1, null, CLOCK_S - 60);
    const active = await stated();
    for (const standing of STANDINGS) {
      const respelled: Signed = {
        ...active,
        standing,
        statement: { ...active.statement, message: { ...active.statement.message, standing } },
      };
      const g = await grantOf(respelled);
      expect([standing, g.state, g.stateNote]).toEqual([
        standing,
        "revoked",
        CHARTER_RECORD_NOTES.revoked,
      ]);
    }
    chain.link(row, { status: "winding_down" });
    const ended = await stated(at(Date.parse(`${endsOn}T23:59:59.000Z`) + 1_000));
    expect(ended.statement.message.standing).toBe("inactive");
    const g = await grantOf(ended);
    expect([g.state, g.stateNote, g.revokedAt]).toEqual([
      "revoked",
      CHARTER_RECORD_NOTES.revoked,
      CLOCK_S - 60,
    ]);
  });

  test("a narrowed grant reads ended after its last day and standing_not_active beside a standing not active", async () => {
    const endsOn = "2026-10-08";
    const { row, grant: v1 } = linkedCharterBody({ ...A, endsOn });
    await change(row, v1, buildGrant({ ...Y, endsOn }, { number: 1, version: 2 }), CLOCK_S - 60);
    const ended = await grantOf(await stated(at(Date.parse(`${endsOn}T23:59:59.000Z`) + 1_000)));
    expect([ended.version, ended.state]).toEqual([2, "ended"]);
    chain.link(row, { status: "winding_down" });
    const winding = await grantOf(await stated());
    expect([winding.version, winding.state]).toEqual([2, "standing_not_active"]);
  });

  test("a block not published shows nothing of the grant, changed or not; once shown, it shows the changes", async () => {
    const companyId = readyCompany(s);
    const { row, grant: v1 } = charterBody(s, companyId);
    chain.link(row);
    const v2 = buildGrant(Y, { number: 1, version: 2 });
    await change(row, v1, v2, CLOCK_S - 600);
    await change(row, v2, null, CLOCK_S - 300);

    const hidden = await charterOf(await stated());
    expect(hidden).toEqual({
      block: {
        status: "not_published",
        asOf: CLOCK_S,
        firstPublishedAt: null,
        note: CHARTER_RECORD_NOTES.neverPublished,
      },
      text: null,
    });

    s.checks.append(passedCheck(companyId));
    const g = await grantOf(await stated(at(CLOCK_MS + 1_000)));
    expect([g.version, g.state, g.revokedAt]).toEqual([2, "revoked", CLOCK_S - 300]);
  });

  test("the text's grant note: null while the grant is as adopted", async () => {
    linkedCharterBody();
    const { text } = await charterOf(await stated());
    expect(text?.grantNote).toBeNull();
  });
});
