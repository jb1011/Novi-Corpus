/**
 * The formed door's company step, rendered as the server renders it, and the two lines of its
 * source a render cannot click.
 *
 * The step asks for the create that reads the tenant's companies list again before it settles, so
 * the flow moves on once the company exists; the full-product wizard asks for the one that does
 * not. A first render offers a live button and says nothing of a created company. The source pins
 * the once-per-mount guard: a click's attempt is taken before its first wait, and once the company
 * exists the lock and the memory are set in one continuation, so the created sentence never flashes
 * on a page that moves on.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

const calls = vi.hoisted(() => ({ requests: 0, createOptions: [] as unknown[] }));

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

describe("the render", () => {
  test("the step asks for the create that reads the companies list again before it settles", () => {
    calls.createOptions = [];
    markup("sandbox");
    expect(calls.createOptions).toEqual([{ rereadCompanies: true }]);
  });

  test("a first render: the button is live, and nothing says a company was created", () => {
    const html = markup("sandbox");
    expect(createButton(html)).not.toMatch(/\sdisabled=/);
    expect(text(html)).toContain(C.sandboxIntro);
    expect(text(html)).not.toContain(C.created);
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
});

describe("the sources", () => {
  const read = (path: string) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
  const step = read("../src/components/legalBody/FormCompanyStep.tsx");

  /** One function of the step's body, from its line to the next function at the same depth. */
  function fn(name: string): string {
    const start = step.indexOf(`async function ${name}(`);
    expect(start).toBeGreaterThan(0);
    const next = step.slice(start + 1).search(/\n {2}(async )?function /);
    return next < 0 ? step.slice(start) : step.slice(start, start + 1 + next);
  }

  test("in `create`: the attempt is checked and taken before its first wait", () => {
    const create = fn("create");
    const check = create.indexOf("if (!mayStartFormedCreate(attempt.current)) return;");
    const take = create.indexOf('attempt.current = "running";');
    const firstWait = create.search(/\bawait\b/);
    expect(check).toBeGreaterThan(0);
    expect(take).toBeGreaterThan(check);
    expect(firstWait).toBeGreaterThan(take);
  });

  test("once the company exists: its hold, the lock and the memory, with no wait between them", () => {
    const chain = fn("createOnce");
    const company = chain.indexOf("createCompany.mutateAsync(");
    const held = chain.indexOf('attempt.current = "created";', company);
    const locked = chain.indexOf("setCreated(true);", company);
    const remembered = chain.indexOf("kit.remember(", company);
    expect(company).toBeGreaterThan(0);
    expect(held).toBeGreaterThan(company);
    expect(locked).toBeGreaterThan(held);
    expect(remembered).toBeGreaterThan(locked);
    expect(chain.slice(company, remembered)).not.toMatch(/\bawait\b/);
  });

  test("the full-product wizard asks for the create that only marks the list stale", () => {
    const wizard = read("../src/components/onboarding/steps/LegalBodyStep.tsx");
    expect(wizard).toContain("useCreateCompanyMutation()");
  });
});
