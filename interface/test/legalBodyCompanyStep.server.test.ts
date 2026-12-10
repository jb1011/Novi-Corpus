/**
 * The company step, rendered as the server renders it.
 *
 * On a sandbox the step says out loud what a test declaration is: the label, the hint under the
 * name that it must say it is a test, the hint under the number, and the sentence that the check
 * is automatic and checks nothing. Production asks for the four fields and says none of that. The
 * sub-screens say what the check's state says, with the way back it offers. Rendering sends
 * nothing: every request of the step is a click's. The source pins what a render cannot click:
 * the wallet opens only after the statement is on screen and the adoption's rule let this click
 * sign.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

const calls = vi.hoisted(() => ({ requests: 0, signs: 0 }));

vi.mock("@/lib/api/legalBodyHooks", () => {
  const mutation = () => ({
    mutateAsync: async () => {
      calls.requests += 1;
      throw new Error("not in this test");
    },
    isPending: false,
  });
  return {
    useStatementMessageMutation: mutation,
    useCreateCustomerCompanyMutation: mutation,
    useAbandonCompanyMutation: mutation,
  };
});

vi.mock("@/lib/api/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/hooks")>()),
  useWorldIdMeQuery: () => ({ data: undefined }),
  useCompaniesQuery: () => ({
    data: { companies: [] },
    refetch: async () => {
      calls.requests += 1;
      return { data: { companies: [] } };
    },
  }),
}));

vi.mock("wagmi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("wagmi")>()),
  useSignTypedData: () => ({
    signTypedDataAsync: async () => {
      calls.signs += 1;
      return "0x";
    },
  }),
  useConnection: () => ({ chainId: 5042002 }),
}));

import { CompanyStep, StatementToSign } from "@/components/legalBody/CompanyStep";
import type { LegalBodyStepKit } from "@/components/legalBody/LegalBodyFlow";
import type { CompanyView, LegalBodyConfig, StatementMessageAnswer } from "@/lib/api/types";
import { CHECK_REASON_SENTENCES, LEGAL_BODY_COPY } from "@/lib/legalBody/copy";
import { adoptionRuleOf, signLabelOf, statementOnScreen } from "@/lib/legalBody/declaration";
import type { LegalBodyDerivation } from "@/lib/legalBody/flow";

const C = LEGAL_BODY_COPY.company;
const N = LEGAL_BODY_COPY.notices;
const GUARDIAN = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;

const config = (environment: "sandbox" | "production"): Extract<LegalBodyConfig, { available: true }> => ({
  available: true,
  declarations: true,
  statements: true,
  environment,
  chainId: 5042002,
  identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
  factory: "0x069f4ADEabcBEd3ffFe2cB6Aaf9e7a66E8731456",
  gasSeedOffered: false,
  paymentRequired: false,
  linkTtl: { min: 600, max: 85_800, default: 3_600 },
});

const company = (over: Partial<CompanyView> = {}): CompanyView => ({
  companyId: "co_test",
  environment: "sandbox",
  nameOptions: [{ name: "Example Test Holdings LLC", entityTypeEnding: "", position: 1 }],
  legalNameFiled: null,
  businessPurpose: "not applicable: an existing company",
  industryLabel: "not applicable: an existing company",
  state: "ready",
  filedAt: null,
  filingNumber: null,
  agents: 0,
  createdAt: 1_791_000_000_000,
  provider: "customer",
  declared: { companyName: "Example Test Holdings LLC", filingNumber: "TEST-0001", wordingVersion: "2026-10-draft-1" },
  verification: { state: "verified", checkedAt: 1_791_000_000, reasonCode: null },
  ...over,
});

function kit(
  environment: "sandbox" | "production",
  derivation: LegalBodyDerivation,
  theCompany: CompanyView | null = null,
): LegalBodyStepKit {
  return {
    config: config(environment),
    tenant: GUARDIAN,
    derivation,
    companyId: theCompany?.companyId ?? null,
    orderId: null,
    company: theCompany,
    order: null,
    orders: [],
    remember: vi.fn(),
    startAnother: vi.fn(),
    routeSignIn: vi.fn(() => false),
    door: "declare",
    agentWallet: null,
    refreshAgentWallet: vi.fn(async () => {}),
  };
}

function markup(k: LegalBodyStepKit): string {
  return renderToString(createElement(CompanyStep, { kit: k }));
}

/** The text a person reads: the markup's tags dropped and its escapes undone. */
function text(k: LegalBodyStepKit): string {
  return markup(k)
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

const FORM: LegalBodyDerivation = { phase: "company", companyStep: "form" };

describe("the form", () => {
  test("a sandbox says out loud that this is a test declaration", () => {
    const page = text(kit("sandbox", FORM));
    expect(page).toContain(C.testLabel);
    expect(page).toContain(C.nameHintSandbox);
    expect(page).toContain(C.numberHintSandbox);
    expect(page).toContain(C.sandboxCheck);
    expect(page).toContain(C.labels.companyName);
    expect(page).toContain(C.labels.filingNumber);
    expect(page).toContain(C.sign);
    // A sandbox names its own declarant: nobody types a name there.
    expect(page).not.toContain(C.labels.declarantName);
    expect(page).not.toContain(C.labels.declarantTitle);
  });

  test("production asks for the four fields and says nothing of a test", () => {
    const page = text(kit("production", FORM));
    for (const label of Object.values(C.labels)) expect(page).toContain(label);
    expect(page).not.toContain(C.testLabel);
    expect(page).not.toContain(C.nameHintSandbox);
    expect(page).not.toContain(C.numberHintSandbox);
    expect(page).not.toContain(C.sandboxCheck);
  });

  test("an abandoned company's notice stands above a new form", () => {
    const page = text(kit("sandbox", { ...FORM, notice: { kind: "company_abandoned" } }, company({ state: "abandoned" })));
    expect(page).toContain(N.company_abandoned.title);
    expect(page).toContain(N.company_abandoned.body);
    expect(page).toContain(C.sign);
  });

  test("no statement is shown before one was asked for and checked", () => {
    const page = text(kit("sandbox", FORM));
    expect(page).not.toContain(C.statementHeading);
    expect(page).not.toContain(C.draftWording);
    // Nor a rule of the adoption, and the button reads as today.
    expect(page).not.toContain(C.adoptionRuleHeading);
    expect(page).not.toContain(C.signShown);
  });
});

/**
 * The statement on screen is state a click sets, which a server render cannot reach: the card it
 * is rendered through is rendered here, with the step's own reading of the served answer.
 */
describe("the statement on screen, under the rule its agreement sets on the adoption", () => {
  const STATEMENT = 'I declare, for "Example Test Holdings LLC", an invented test company, what this test says.';
  /** An invented rule, with spaces at its ends and the characters a page escapes. */
  const RULE =
    '  An invented rule for this test: "quoted words", an apostrophe\'s mark, <brackets> & more.\n';

  /** The served answer, as far as the card reads it. */
  const served = (adoptionRule?: string | null): StatementMessageAnswer =>
    ({
      typedData: { message: { statement: STATEMENT, wordingVersion: "2026-10-draft-1" } },
      wordingVersion: "2026-10-draft-1",
      textStatus: "draft",
      ...(adoptionRule === undefined ? {} : { adoptionRule }),
    }) as unknown as StatementMessageAnswer;

  const card = (answer: StatementMessageAnswer): string => {
    const rule = adoptionRuleOf(answer);
    return renderToString(
      createElement(StatementToSign, {
        shown: statementOnScreen(answer),
        rule,
        signLabel: signLabelOf(rule),
        said: null,
        onContinueWith: null,
        busy: false,
        signDisabled: false,
        onSign: vi.fn(),
      }),
    );
  };

  /** The markup's escapes undone, every space and line break kept. */
  const unescaped = (html: string) =>
    html
      .replace(/&#x27;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
  const labels = (html: string) =>
    [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) =>
      m[1].replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim(),
    );

  test("with a rule: the rule as served, character for character, under its heading and above the statement; the button signs the declaration shown", () => {
    const html = card(served(RULE));
    const out = unescaped(html);
    const heading = out.indexOf(C.adoptionRuleHeading);
    const rule = out.indexOf(RULE);
    const statement = out.indexOf(STATEMENT);
    expect(rule).toBeGreaterThan(-1);
    expect(heading).toBeGreaterThan(-1);
    expect(heading).toBeLessThan(rule);
    expect(rule).toBeLessThan(statement);
    expect(labels(html)).toEqual([C.signShown]);
  });

  test("without one, served null or not served: neither the heading nor that label; the statement and today's button", () => {
    for (const answer of [served(null), served(undefined), served("")]) {
      const html = card(answer);
      const out = unescaped(html);
      expect(out).toContain(STATEMENT);
      expect(out).not.toContain(C.adoptionRuleHeading);
      expect(out).not.toContain(C.signShown);
      expect(labels(html)).toEqual([C.sign]);
    }
  });
});

describe("the sub-screens", () => {
  test("failed: the reason's sentence, the way back, a new declaration and abandon", () => {
    const page = text(
      kit(
        "sandbox",
        { phase: "company", companyStep: "failed", notice: { kind: "company_failed", reasonCode: "filing_not_found" } },
        company({ verification: { state: "failed", checkedAt: 1, reasonCode: "filing_not_found" } }),
      ),
    );
    expect(page).toContain(N.company_failed.title);
    expect(page).toContain(CHECK_REASON_SENTENCES.filing_not_found);
    expect(page).toContain(N.company_failed.wayBackSandbox);
    expect(page).toContain(C.newDeclaration);
    expect(page).toContain(C.abandon);
    expect(page).not.toContain(C.sign);
  });

  test("failed on production: the way back names the evidence, which is not on this screen yet", () => {
    const page = text(
      kit(
        "production",
        { phase: "company", companyStep: "failed", notice: { kind: "company_failed", reasonCode: "control_not_shown" } },
        company({ environment: "production", verification: { state: "failed", checkedAt: 1, reasonCode: "control_not_shown" } }),
      ),
    );
    expect(page).toContain(N.company_failed.wayBackProduction);
    expect(page).toContain(C.evidenceUnavailable);
  });

  test("revoked: the API's word, a new declaration and abandon", () => {
    const k = kit(
      "sandbox",
      { phase: "company", companyStep: "revoked", notice: { kind: "company_revoked" } },
      company({ verification: { state: "revoked", checkedAt: 1, reasonCode: null } }),
    );
    const page = text(k);
    expect(page).toContain(N.company_revoked.title);
    // The API's word, in the state-word pill: the title alone would also contain it.
    expect(markup(k)).toMatch(/<span class="rounded-full[^"]*font-mono[^"]*">revoked<\/span>/);
    expect(page).toContain(C.newDeclaration);
    expect(page).toContain(C.abandon);
  });

  test("waiting on production: an operator, a person, not instant; nothing to click", () => {
    const page = text(
      kit(
        "production",
        { phase: "company", companyStep: "waiting" },
        company({ environment: "production", verification: { state: "awaiting_check", checkedAt: null, reasonCode: null } }),
      ),
    );
    expect(page).toContain(C.waiting);
    expect(page).not.toContain(C.abandon);
    expect(page).not.toContain(C.newDeclaration);
  });

  test("evidence on production: the upload is not on this screen yet", () => {
    const page = text(
      kit(
        "production",
        { phase: "company", companyStep: "evidence" },
        company({ environment: "production", verification: { state: "awaiting_check", checkedAt: null, reasonCode: null } }),
      ),
    );
    expect(page).toContain(C.evidenceUnavailable);
  });
});

describe("the step's source", () => {
  const code = readFileSync(
    fileURLToPath(new URL("../src/components/legalBody/CompanyStep.tsx", import.meta.url)),
    "utf8",
  );

  // Nothing on the server can know what was read: this one line keeps the wallet closed until the
  // statement and the adoption's rule were on screen for a click of their own.
  test("in `declare`: the statement on screen, then the rule's check of this click, then the wallet", () => {
    const start = code.indexOf("async function declare(");
    expect(start).toBeGreaterThan(0);
    const next = code.slice(start + 1).search(/\n {2}(async )?function /);
    expect(next).toBeGreaterThan(0);
    const declare = code.slice(start, start + 1 + next);
    // The one way to the wallet in the step is in `declare`.
    expect(code.split("signThroughGate(").length - 1).toBe(1);
    const wallet = declare.indexOf("signThroughGate(");
    const guard = declare.lastIndexOf("if (!signsOnThisClick(", wallet);
    const onScreen = declare.lastIndexOf("setOnScreen(served);", guard);
    expect(wallet).toBeGreaterThan(0);
    expect(guard).toBeGreaterThan(0);
    expect(onScreen).toBeGreaterThan(0);
    // The check returns: this click does not reach the wallet when the rule says it may not.
    expect(declare.slice(guard, declare.indexOf("\n", guard))).toMatch(/\) return;$/);
  });
});

test("rendering sends nothing and opens no wallet", () => {
  calls.requests = 0;
  calls.signs = 0;
  text(kit("sandbox", FORM));
  text(kit("production", FORM));
  text(kit("sandbox", { phase: "company", companyStep: "revoked", notice: { kind: "company_revoked" } }, company()));
  expect(calls).toEqual({ requests: 0, signs: 0 });
});
