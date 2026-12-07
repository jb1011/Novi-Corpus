/**
 * The rule that says, per door, whether the Guardian is asked where they live and shown the
 * Guardian's notice, and the one builder of the notice a door serves.
 *
 * The rule follows the needs the pair of texts names, never the pair's name: the October pair names
 * none, so on it nothing is asked on any deployment. A production deployment asks what its pair
 * names; a test deployment asks nothing unless the setting LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX is
 * on, and then asks as production does.
 */
import { expect, test } from "vitest";
import {
  type GuardianScopeMode,
  guardianScopeMode,
  servedGuardianNotice,
} from "../../src/legalBody/guardianScope";
import { GUARDIAN_PRIVACY_NOTICE } from "../../src/legalBody/texts/guardianNotice";
import {
  CHARTER_LEGAL_TEXTS,
  type ProductionNeed,
  octoberLegalTexts,
} from "../../src/legalBody/texts/sets";

const BOTH = { residence: true, notice: true };
const NEITHER = { residence: false, notice: false };

/** A pair naming exactly these needs. */
const naming = (productionNeeds: readonly ProductionNeed[]) => ({ productionNeeds });

// ── The mode ──

test("on production, the October pair asks neither, the setting on or off", () => {
  expect(guardianScopeMode(octoberLegalTexts(), "production", false)).toEqual(NEITHER);
  expect(guardianScopeMode(octoberLegalTexts(), "production", true)).toEqual(NEITHER);
});

test("on production, the Charter pair asks both, the setting on or off", () => {
  expect(guardianScopeMode(CHARTER_LEGAL_TEXTS, "production", false)).toEqual(BOTH);
  expect(guardianScopeMode(CHARTER_LEGAL_TEXTS, "production", true)).toEqual(BOTH);
});

test("on a test deployment, neither pair asks anything", () => {
  expect(guardianScopeMode(octoberLegalTexts(), "sandbox", false)).toEqual(NEITHER);
  expect(guardianScopeMode(CHARTER_LEGAL_TEXTS, "sandbox", false)).toEqual(NEITHER);
});

test("on a test deployment with the setting on, the Charter pair asks both, and the October pair still nothing", () => {
  expect(guardianScopeMode(CHARTER_LEGAL_TEXTS, "sandbox", true)).toEqual(BOTH);
  expect(guardianScopeMode(octoberLegalTexts(), "sandbox", true)).toEqual(NEITHER);
});

test("a pair naming one of the two needs asks that one alone, wherever the rule is on", () => {
  for (const [environment, onSandbox] of [
    ["production", false],
    ["sandbox", true],
  ] as const) {
    const where = `${environment}, setting ${onSandbox}`;
    expect(
      guardianScopeMode(naming(["guardian_residence_scope"]), environment, onSandbox),
      where,
    ).toEqual({ residence: true, notice: false });
    expect(
      guardianScopeMode(naming(["guardian_notice_before_adoption"]), environment, onSandbox),
      where,
    ).toEqual({ residence: false, notice: true });
  }
  // Off, it asks neither, whatever the pair names.
  expect(guardianScopeMode(naming(["guardian_residence_scope"]), "sandbox", false)).toEqual(
    NEITHER,
  );
  expect(guardianScopeMode(naming(["guardian_notice_before_adoption"]), "sandbox", false)).toEqual(
    NEITHER,
  );
});

test("the other needs of a pair ask nothing of the Guardian here", () => {
  const others = naming([
    "presence_check_at_grant",
    "email_notice_at_grant",
    "narrowing_and_revocation",
    "act_form_published",
  ]);
  expect(guardianScopeMode(others, "production", false)).toEqual(NEITHER);
  expect(guardianScopeMode(others, "sandbox", true)).toEqual(NEITHER);
});

// ── The notice served ──

test("the notice served is the deployment's notice: its id, version, status and text", () => {
  const served = servedGuardianNotice(BOTH);
  expect(served).toStrictEqual({
    id: "guardian-privacy-notice",
    version: GUARDIAN_PRIVACY_NOTICE.version,
    status: GUARDIAN_PRIVACY_NOTICE.status,
    text: GUARDIAN_PRIVACY_NOTICE.template,
  });
  // The text is the notice rendered: it has no placeholder, so it is the template itself.
  expect(served?.text).toBe(GUARDIAN_PRIVACY_NOTICE.render({}));
  expect(Object.isFrozen(served)).toBe(true);
});

test("the notice served is null exactly when the mode shows no notice", () => {
  for (const residence of [false, true]) {
    const noNotice: GuardianScopeMode = { residence, notice: false };
    const notice: GuardianScopeMode = { residence, notice: true };
    expect(servedGuardianNotice(noNotice), `residence ${residence}`).toBeNull();
    expect(servedGuardianNotice(notice), `residence ${residence}`).not.toBeNull();
  }
});

test("every door reads the same notice through the rule: the Charter on production serves it, the October pair does not", () => {
  expect(servedGuardianNotice(guardianScopeMode(CHARTER_LEGAL_TEXTS, "production", false))).toBe(
    servedGuardianNotice(BOTH),
  );
  expect(
    servedGuardianNotice(guardianScopeMode(octoberLegalTexts(), "production", false)),
  ).toBeNull();
  expect(servedGuardianNotice(guardianScopeMode(CHARTER_LEGAL_TEXTS, "sandbox", false))).toBeNull();
});
