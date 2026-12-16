import type { Address } from "viem";
import { type BuiltAgreement, buildAgreement, storeAgreement } from "../../src/legalBody/agreement";
import type { CharterRecordDeps } from "../../src/legalBody/charterRecord";
import { type Grant, type GrantChoices, buildGrant } from "../../src/legalBody/grant";
import type { LegalText } from "../../src/legalBody/texts/index";
import type { CharterFields } from "../../src/legalBody/texts/legalBodyCharter";
import type { AgreementFields } from "../../src/legalBody/texts/operatingAgreement";
import {
  CHARTER_LEGAL_TEXTS,
  type LegalTextSet,
  octoberLegalTexts,
} from "../../src/legalBody/texts/sets";
import { SqliteCharterPublicationRepository } from "../../src/persistence/charterPublicationRepository";
import type { LegalBodyRecord } from "../../src/persistence/legalBodyRepository";
import { CHAIN_ID, FACTORY } from "./customerCompanyFixtures";
import { A } from "./grantFixtures";
import { type LegalBodyStores, REGISTRY } from "./legalBodyFixtures";
import { type PublicRowState, TENANT, bodyIn } from "./legalBodyStatementFixtures";

/**
 * The fixtures of the Charter block of the public record, over the statement fixtures' stores,
 * fake chain and fixed clock: a legal body whose stored agreement is the Charter the build holds,
 * with its grant's row, or the October agreement with none; and the block's dependencies over the
 * same stores.
 *
 * No version of a text is written here: the Charter is read from the pair the build holds. The
 * company's name and filing number are the inventions the statement fixtures' passed check
 * records (`passedCheck`), and the grants' amounts are the made-up ones of `grantFixtures.ts`.
 */

/** The Charter pair the build holds, and its Charter, read once. */
const CHARTER_PAIR: { pair: LegalTextSet; charter: LegalText<CharterFields> } = (() => {
  const pair = CHARTER_LEGAL_TEXTS;
  if (pair.agreement.kind !== "charter")
    throw new Error("charterRecordFixtures: the Charter pair's agreement is not a Charter");
  return Object.freeze({ pair, charter: pair.agreement.text });
})();

/** The Charter pair the build holds (`CHARTER_LEGAL_TEXTS`), and its Charter. */
export function charterPair(): { pair: LegalTextSet; charter: LegalText<CharterFields> } {
  return CHARTER_PAIR;
}

/** The agreement's fields of a body made here: the invented company the statement fixtures'
 *  passed check records, the tenant as its guardian, the delay `bodyIn` creates with, on the
 *  test deployment. */
function agreementFields(): AgreementFields {
  return {
    companyName: "Example Holdings LLC",
    filingNumber: "TEST-0001",
    jurisdiction: "WY",
    guardian: TENANT,
    amendmentDelaySeconds: 172_800,
    chainId: CHAIN_ID,
    factory: FACTORY,
    identityRegistry: REGISTRY,
  };
}

/** A body made here: its row, and the agreement stored under its id. */
export interface MadeBody {
  row: LegalBodyRecord;
  built: BuiltAgreement;
}

/**
 * A legal body of the company under the Charter: a grant of `choices` (A unless told otherwise),
 * number 1, version 1; the agreement built from the Charter (the pair's unless `text` is given)
 * with that grant's Schedule A; a row brought to `state` (`linked` unless told otherwise) that
 * freezes the agreement's manifest hash; the agreement stored under the row's id; and the row of
 * `storedGrant` (the grant built here unless told otherwise; none for null).
 */
export function charterBody(
  s: LegalBodyStores,
  companyId: string,
  o: {
    choices?: GrantChoices;
    state?: PublicRowState;
    agentId?: string;
    text?: LegalText<CharterFields>;
    storedGrant?: Grant | null;
    /** The body's address and its creation time, as `bodyIn` takes them. */
    body?: Address;
    deployedAt?: number;
  } = {},
): MadeBody & { grant: Grant } {
  const grant = buildGrant(o.choices ?? A, { number: 1, version: 1 });
  const built = buildAgreement(
    { ...agreementFields(), scheduleA: grant.scheduleA },
    o.text ?? charterPair().charter,
    { source: "customer" },
  );
  const row = bodyIn(o.state ?? "linked", s, companyId, {
    agentId: o.agentId,
    oaHash: built.manifestHash,
    body: o.body,
    deployedAt: o.deployedAt,
  });
  storeAgreement(s.docStore, row.legalBodyId, built);
  const stored = o.storedGrant === undefined ? grant : o.storedGrant;
  if (stored !== null) s.grants.insert(row.legalBodyId, stored);
  return { row, grant, built };
}

/** A legal body of the company under the October agreement, which takes no grant: the same as
 *  `charterBody`, with no grant and no grant row. */
export function octoberBody(
  s: LegalBodyStores,
  companyId: string,
  o: { state?: PublicRowState; agentId?: string } = {},
): MadeBody {
  const { agreement } = octoberLegalTexts();
  if (agreement.kind !== "plain")
    throw new Error("charterRecordFixtures: the October agreement is not a plain text");
  const built = buildAgreement(agreementFields(), agreement.text, { source: "customer" });
  const row = bodyIn(o.state ?? "linked", s, companyId, {
    agentId: o.agentId,
    oaHash: built.manifestHash,
  });
  storeAgreement(s.docStore, row.legalBodyId, built);
  return { row, built };
}

/** The block's dependencies over the stores: their legal bodies, grants, grants' changes and
 *  documents, and the first publications in the same database. */
export function recordDeps(s: LegalBodyStores): CharterRecordDeps {
  return {
    bodies: s.repo,
    grants: s.grants,
    grantChanges: s.grantChanges,
    publications: new SqliteCharterPublicationRepository(s.db),
    docStore: s.docStore,
  };
}
