/**
 * Safety at the grant step: the rule that says when the two steps before a grant is served for the
 * Guardian Wallet's signature apply (the presence check and the notice by email), the mode a
 * deployment takes them in, and the start check of a production deployment whose pair of texts
 * names them.
 *
 * The start check cannot be reached on a production deployment yet: the pair that names the two
 * steps is refused there first, while needs of its own are not built. So it is called directly
 * here, on the pair as it is, with the wired blocks a test hands it.
 *
 * Every amount here is a made-up fixture.
 */
import { expect, test } from "vitest";
import {
  GRANT_ACT_KINDS,
  GRANT_HEAVY_ACTS,
  type Grant,
  type GrantChoices,
  buildGrant,
} from "../../src/legalBody/grant";
import {
  assertGrantSafetyWiring,
  grantNeedsSafety,
  grantSafetyMode,
} from "../../src/legalBody/grantSafety";
import {
  CHARTER_LEGAL_TEXTS,
  type ProductionNeed,
  octoberLegalTexts,
} from "../../src/legalBody/texts/sets";
import { A, B } from "../helpers/grantFixtures";

/** Choices that allow nothing: no kind of section 5.2 and no act of section 5.6. */
const NOTHING: GrantChoices = {
  acts: {
    provideServices: { allowed: false },
    acceptEngagement: { allowed: false },
    issueInvoice: { allowed: false },
    receivePayment: { allowed: false },
    buy: { allowed: false },
    pay: { allowed: false },
    engageContractor: { allowed: false },
  },
  heavyActs: {
    employ: { mode: "not_allowed" },
    borrow: { mode: "not_allowed" },
    guarantee: { mode: "not_allowed" },
    transferProperty: { mode: "not_allowed" },
  },
  counterparties: "anyone",
  endsOn: null,
};

/** `NOTHING` with one kind of act allowed, at the smallest amounts. Issuing invoices comes with
 *  receiving payment, as a grant's choices require. */
function onlyKind(kind: (typeof GRANT_ACT_KINDS)[number]): GrantChoices {
  const choices = structuredClone(NOTHING);
  if (kind === "receivePayment") choices.acts.receivePayment = { allowed: true };
  else if (kind === "buy" || kind === "pay" || kind === "engageContractor")
    choices.acts[kind] = { allowed: true, perAct: 1, per30Days: 1, above: "not_allowed" };
  else choices.acts[kind] = { allowed: true, perAct: 1, above: "not_allowed" };
  if (kind === "issueInvoice") choices.acts.receivePayment = { allowed: true };
  return choices;
}

const grantOf = (choices: GrantChoices): Grant => buildGrant(choices, { number: 1, version: 1 });

// ── The rule ──

test("every grant of the fixtures needs both steps", () => {
  for (const [name, choices] of [
    ["A", A],
    ["B", B],
  ] as const)
    expect(grantNeedsSafety(grantOf(choices)), name).toBe(true);
});

test("a grant that only lets the agent receive payment is a grant: it needs both steps", () => {
  const grant = grantOf(onlyKind("receivePayment"));
  expect(grant.value.choices.acts.receivePayment).toEqual({ allowed: true });
  expect(grantNeedsSafety(grant)).toBe(true);
});

test("no buildable grant escapes the rule: any one kind of act, or any one act of section 5.6 however it is allowed", () => {
  for (const kind of GRANT_ACT_KINDS)
    expect(grantNeedsSafety(grantOf(onlyKind(kind))), kind).toBe(true);
  for (const act of GRANT_HEAVY_ACTS) {
    const withSignature = structuredClone(NOTHING);
    withSignature.heavyActs[act] = { mode: "guardian_signature" };
    expect(grantNeedsSafety(grantOf(withSignature)), `${act} with the signature`).toBe(true);
    const alone = structuredClone(NOTHING);
    alone.heavyActs[act] = { mode: "alone", perAct: 1 };
    expect(grantNeedsSafety(grantOf(alone)), `${act} alone`).toBe(true);
  }
});

test("an agreement that takes no grant needs neither step", () => {
  expect(grantNeedsSafety(null)).toBe(false);
});

test("choices that allow nothing build no grant, and the rule says no grant to sign of them all the same", () => {
  expect(() => grantOf(NOTHING)).toThrow(
    new Error("grant: the choices allow nothing, and a grant allows something"),
  );
  // Never built: a grant's value carrying such choices, made by hand, reads as no grant to sign.
  const built = grantOf(A);
  const allowsNothing = { ...built, value: { ...built.value, choices: NOTHING } } as Grant;
  expect(grantNeedsSafety(allowsNothing)).toBe(false);
});

// ── The mode ──

test("a production deployment requires both steps, the setting on or off", () => {
  const required = { presence: "required", notice: "required" };
  expect(grantSafetyMode("production", false)).toEqual(required);
  expect(grantSafetyMode("production", true)).toEqual(required);
});

test("a test deployment requires neither step and sends the notice when it can; with the setting on, it requires both", () => {
  expect(grantSafetyMode("sandbox", false)).toEqual({
    presence: "not_required",
    notice: "when_possible",
  });
  expect(grantSafetyMode("sandbox", true)).toEqual({ presence: "required", notice: "required" });
});

// ── The start check of a production deployment whose pair names the two steps ──

const WORLD_REFUSAL =
  "Invalid config: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-6 on a production deployment needs World ID set for production (WORLD_APP_ID, WORLD_RP_ID, WORLD_RP_SIGNING_KEY, WORLD_ENVIRONMENT=production): the presence check before a grant is served for signature rests on it";
const EMAIL_REFUSAL =
  "Invalid config: LEGAL_BODY_AGREEMENT_VERSION 2026-11-draft-6 on a production deployment needs the email system with the provider's sender (PUBLIC_APP_URL, EMAIL_FROM, EMAIL_POSTAL_ADDRESS, EMAIL_PROVIDER=resend, RESEND_API_KEY, RESEND_WEBHOOK_SECRET): a notice is sent before a grant is served for signature";

const WORLD_PRODUCTION = { environment: "production" } as const;
const RESEND = { provider: "resend" } as const;

test("on a production deployment the Charter needs World ID wired and set for production", () => {
  for (const world of [undefined, { environment: "staging" }, { environment: "sandbox" }] as const)
    expect(
      () => assertGrantSafetyWiring(CHARTER_LEGAL_TEXTS, "production", { world, email: RESEND }),
      world?.environment ?? "not wired",
    ).toThrow(new Error(WORLD_REFUSAL));
});

test("on a production deployment the Charter needs the email system wired with the provider's sender", () => {
  for (const email of [undefined, { provider: "console" }] as const)
    expect(
      () =>
        assertGrantSafetyWiring(CHARTER_LEGAL_TEXTS, "production", {
          world: WORLD_PRODUCTION,
          email,
        }),
      email?.provider ?? "not wired",
    ).toThrow(new Error(EMAIL_REFUSAL));
});

test("with both wired, a production deployment passes; with neither, World ID is named first", () => {
  expect(() =>
    assertGrantSafetyWiring(CHARTER_LEGAL_TEXTS, "production", {
      world: WORLD_PRODUCTION,
      email: RESEND,
    }),
  ).not.toThrow();
  expect(() =>
    assertGrantSafetyWiring(CHARTER_LEGAL_TEXTS, "production", {
      world: undefined,
      email: undefined,
    }),
  ).toThrow(new Error(WORLD_REFUSAL));
});

test("the checks follow the needs the pair names, not the pair's name", () => {
  const naming = (productionNeeds: readonly ProductionNeed[]) => ({
    ...CHARTER_LEGAL_TEXTS,
    productionNeeds,
  });
  const nothingWired = { world: undefined, email: undefined };
  expect(() =>
    assertGrantSafetyWiring(naming(["email_notice_at_grant"]), "production", nothingWired),
  ).toThrow(new Error(EMAIL_REFUSAL));
  expect(() =>
    assertGrantSafetyWiring(naming(["presence_check_at_grant"]), "production", {
      world: WORLD_PRODUCTION,
      email: undefined,
    }),
  ).not.toThrow();
  expect(() =>
    assertGrantSafetyWiring(
      naming(["narrowing_and_revocation", "act_form_published"]),
      "production",
      nothingWired,
    ),
  ).not.toThrow();
});

test("a production deployment on the October texts, and a test deployment on either pair, need neither World ID nor email here", () => {
  const nothingWired = { world: undefined, email: undefined };
  expect(() =>
    assertGrantSafetyWiring(octoberLegalTexts(), "production", nothingWired),
  ).not.toThrow();
  expect(() => assertGrantSafetyWiring(CHARTER_LEGAL_TEXTS, "sandbox", nothingWired)).not.toThrow();
  expect(() => assertGrantSafetyWiring(octoberLegalTexts(), "sandbox", nothingWired)).not.toThrow();
});
