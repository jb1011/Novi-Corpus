/**
 * The formed door's company step, rendered as the server renders it, and the lines of its source a
 * render cannot click. Why the step creates once and how it moves on: `formedCreate`'s header.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

const calls = vi.hoisted(() => ({ requests: 0, createOptions: [] as unknown[] }));
/** A render cannot click: this makes the step's controls read as once a company exists. */
const forced = vi.hoisted(() => ({ created: false }));

vi.mock("@/lib/legalBody/formedCreate", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/legalBody/formedCreate")>();
  return {
    ...real,
    formedCreateControls: (input: Parameters<typeof real.formedCreateControls>[0]) =>
      real.formedCreateControls({ ...input, created: input.created || forced.created }),
  };
});

vi.mock("@/lib/api/hooks", async (importOriginal) => {
  const mutation = () => ({
    mutateAsync: async () => {
      calls.requests += 1;
      throw new Error("not in this test");
    },
    isPending: false,
  });
  return {
    ...(await importOriginal<typeof import("@/lib/api/hooks")>()),
    useWorldIdMeQuery: () => ({ data: undefined }),
    usePublicConfigQuery: () => ({ data: undefined }),
    useFormationRulesQuery: () => ({ data: undefined, isPending: false }),
    useCreateFormationPartyMutation: mutation,
    useCreateCompanyMutation: (options?: unknown) => {
      calls.createOptions.push(options);
      return mutation();
    },
  };
});

import { FormCompanyStep } from "@/components/legalBody/FormCompanyStep";
import type { LegalBodyStepKit } from "@/components/legalBody/LegalBodyFlow";
import type { LegalBodyConfig } from "@/lib/api/types";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";

const C = LEGAL_BODY_COPY.company.formed;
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

function kit(environment: "sandbox" | "production"): LegalBodyStepKit {
  return {
    config: config(environment),
    tenant: GUARDIAN,
    derivation: { phase: "company", companyStep: "form" },
    companyId: null,
    orderId: null,
    company: null,
    order: null,
    orders: [],
    remember: vi.fn(),
    startAnother: vi.fn(),
    routeSignIn: vi.fn(() => false),
    door: "form",
    agentWallet: null,
    refreshAgentWallet: vi.fn(async () => {}),
  };
}

function markup(environment: "sandbox" | "production"): string {
  return renderToString(createElement(FormCompanyStep, { kit: kit(environment) }));
}

/** The text a person reads: the markup's tags dropped and its escapes undone. */
const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/** The opening tag of the button that creates the company. */
function createButton(html: string): string {
  const at = html.indexOf(C.create);
  expect(at).toBeGreaterThan(0);
  const open = html.lastIndexOf("<button", at);
  expect(open).toBeGreaterThanOrEqual(0);
  return html.slice(open, html.indexOf(">", open) + 1);
}

/** The fieldset around the step's fields: its opening tag and what it holds. */
function fieldset(html: string): { tag: string; inside: string } {
  expect(html.match(/<fieldset\b/g)).toHaveLength(1);
  const open = html.indexOf("<fieldset");
  const body = html.indexOf(">", open) + 1;
  return { tag: html.slice(open, body), inside: html.slice(body, html.indexOf("</fieldset>", body)) };
}

/** Markup as once a company exists for this mount, and the page did not move on. */
function markupCreated(environment: "sandbox" | "production"): string {
  forced.created = true;
  try {
    return markup(environment);
  } finally {
    forced.created = false;
  }
}

describe("the render", () => {
  test("the step asks for the create that reads the companies list again before it settles", () => {
    calls.createOptions = [];
    markup("sandbox");
    expect(calls.createOptions).toEqual([{ rereadCompanies: true }]);
  });

  test("a first render: the button and the fields are live, and nothing says a company was created", () => {
    const html = markup("sandbox");
    expect(createButton(html)).not.toMatch(/\sdisabled=/);
    expect(text(html)).toContain(C.sandboxIntro);
    expect(text(html)).not.toContain(C.created);
    const { tag, inside } = fieldset(html);
    expect(tag).not.toMatch(/\sdisabled=/);
    // Nothing looks different until it is disabled: the fieldset's own box is reset.
    for (const reset of ["m-0", "min-w-0", "border-0", "p-0"]) expect(tag).toContain(reset);
    expect(inside).toContain('id="formed-company');
  });

  test("production: the party's fields and the marketing box sit in the same fieldset", () => {
    const { inside } = fieldset(markup("production"));
    expect(inside).toContain('id="formed-company');
    expect(inside).toContain('id="party-email"');
    expect(text(inside)).toContain(C.marketing);
  });

  test("once a company exists, on a page that did not move on: fields and button locked, and the sentence", () => {
    for (const environment of ["sandbox", "production"] as const) {
      const html = markupCreated(environment);
      expect(fieldset(html).tag).toMatch(/\sdisabled=""/);
      expect(createButton(html)).toMatch(/\sdisabled=""/);
      expect(text(html)).toContain(C.created);
    }
  });

  test("production with no names on the identity record: the button is locked, nothing created is said", () => {
    const html = markup("production");
    expect(createButton(html)).toMatch(/\sdisabled=/);
    expect(text(html)).not.toContain(C.created);
  });

  test("rendering sends nothing", () => {
    calls.requests = 0;
    markup("sandbox");
    markup("production");
    expect(calls.requests).toBe(0);
  });

  test("simplified: the purpose is filled in, the intro says so, and the full form is offered", () => {
    const html = renderToString(
      createElement(FormCompanyStep, { kit: { ...kit("sandbox"), formMode: "simplified" } }),
    );
    const page = text(html);
    expect(page).toContain(LEGAL_BODY_COPY.formMode.companyIntro);
    expect(html).toContain("Operating autonomous software agents.");
    expect(page).toContain(LEGAL_BODY_COPY.formMode.switchToPro);
    expect(page).not.toContain(C.sandboxIntro);
  });
});

describe("the sources", () => {
  /** A source file with its comments dropped: a sentence in a comment is not code. */
  const code = (path: string) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const step = code("../src/components/legalBody/FormCompanyStep.tsx");

  /** One function of the step's body, from its line to the next function at the same depth. */
  function fn(name: string): string {
    const start = step.indexOf(`async function ${name}(`);
    expect(start).toBeGreaterThan(0);
    const next = step.slice(start + 1).search(/\n {2}(async )?function /);
    return next < 0 ? step.slice(start) : step.slice(start, start + 1 + next);
  }

  // The gate itself (`runFormedCreate`) has behaviour tests in legalBodyFormedCreate.test.ts.
  test("the button's click runs the chain through the gate, and only there", () => {
    const runs = [...step.matchAll(/runFormedCreate\(([^)]*)\)/g)].map((m) => m[1]);
    expect(runs).toEqual(["attempt, createOnce"]);
    expect(step).toMatch(/function create\(\) \{\s*return runFormedCreate\(attempt, createOnce\);\s*\}/);
    expect(step).toContain("onClick={() => void create()}");
  });

  test("once the company exists: the hold comes first, and no wait comes before the lock and the memory", () => {
    const chain = fn("createOnce");
    const company = chain.indexOf("createCompany.mutateAsync(");
    const held = chain.indexOf("hold();", company);
    const locked = chain.indexOf("setCreated(true);", company);
    const remembered = chain.indexOf("kit.remember(", company);
    expect(company).toBeGreaterThan(0);
    expect(held).toBeGreaterThan(company);
    expect(locked).toBeGreaterThan(held);
    expect(remembered).toBeGreaterThan(held);
    expect(chain.slice(company, Math.max(locked, remembered))).not.toMatch(/\bawait\b/);
  });

  test("the full-product wizard asks once, with no argument: the create that only marks the list stale", () => {
    const wizard = code("../src/components/onboarding/steps/LegalBodyStep.tsx");
    const asked = [...wizard.matchAll(/useCreateCompanyMutation\(([^)]*)\)/g)].map((m) => m[1].trim());
    expect(asked).toEqual([""]);
  });
});
