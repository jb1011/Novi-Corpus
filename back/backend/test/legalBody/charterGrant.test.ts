import { getAddress } from "viem";
import { expect, test } from "vitest";
import {
  buildAgreement,
  readVerifiedAgreement,
  storeAgreement,
} from "../../src/legalBody/agreement";
import { buildGrant } from "../../src/legalBody/grant";
import { LEGAL_BODY_CHARTER_2026_11_DRAFT_6 } from "../../src/legalBody/texts/legalBodyCharter";
import type { AgreementFields } from "../../src/legalBody/texts/operatingAgreement";
import { computeOaHash } from "../../src/oa/generator";
import { MemoryDocumentStore } from "../helpers/formationFakes";
import { A } from "../helpers/grantFixtures";

/** Invented company values, and addresses derived from anvil's published test keys only. */
const GUARDIAN = getAddress("0x70997970c51812dc3a010c7d01b50e0d17dc79c8");
const FACTORY = getAddress("0x5fbdb2315678afecb367f032d93f642f64180aa3");
const REGISTRY = getAddress("0xe7f1725e7734ce288f8367e1bb143e90bb3f0512");

const FIELDS: AgreementFields = {
  companyName: "Example Holdings LLC",
  filingNumber: "TEST-0001",
  jurisdiction: "WY",
  guardian: GUARDIAN,
  amendmentDelaySeconds: 172_800,
  chainId: 31_337,
  factory: FACTORY,
  identityRegistry: REGISTRY,
};

const grant = buildGrant(A, { number: 1, version: 1 });
const built = (scheduleA: string) =>
  buildAgreement({ ...FIELDS, scheduleA }, LEGAL_BODY_CHARTER_2026_11_DRAFT_6, {
    source: "customer",
  });

test("the manifest hash the guardian adopts commits to the grant", () => {
  const a = built(grant.scheduleA);
  expect(a.manifestHash).toBe("0xd64906f0ec35737aae35f63a39f8eff3b89e11ea221f025b41c6933f59f79607");
  expect(a.termsDoc).toContain(`Grant 1, version 1. Digest ${grant.digest}.`);
  expect(JSON.parse(a.manifest).terms).toMatchObject({
    textId: "legal-body-operating-agreement",
    textVersion: "2026-11-draft-6",
    textStatus: "draft",
    hash: computeOaHash(a.termsDoc),
  });
});

test("one dollar more in one limit is another agreement", () => {
  const changed = structuredClone(A);
  (changed.acts.pay as { perAct: number }).perAct = 201;
  const b = built(buildGrant(changed, { number: 1, version: 1 }).scheduleA);
  expect(b.manifestHash).toBe("0xc8f1a5527ad0093cb041cb8c7613b82c5f16e2ba856d16d7b0169c29b55da960");
});

test("the stored Charter reads back as the agreement it was frozen with", () => {
  const store = new MemoryDocumentStore();
  const a = built(grant.scheduleA);
  storeAgreement(store, "lb_00000000-0000-4000-8000-000000000001", a);
  const read = readVerifiedAgreement(
    store,
    "lb_00000000-0000-4000-8000-000000000001",
    a.manifestHash,
  );
  expect(read?.termsDoc).toBe(a.termsDoc);
  expect(read?.terms.textVersion).toBe("2026-11-draft-6");
});
