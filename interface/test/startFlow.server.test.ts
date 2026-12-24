/**
 * The start page at `/start`, rendered as the server renders it.
 *
 * The session and the per-account memory live in the browser only, so the server never decides:
 * whatever the browser will find, the markup it hydrates against is the blank. Past the hydration
 * guard (`StartDestination`, rendered here directly), the page reads the deployment's config, then
 * the two legal-body gates, then the choice of paths; and where the full product is offered, the
 * gate that stops a legal body shows one link past it to the full product.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test, vi } from "vitest";
import {
  ApiError,
  type AuthSession,
  type CompanyView,
  type Hex,
  type PublicConfig,
  type WorldIdMe,
} from "@/lib/api/types";

const state = vi.hoisted(() => ({
  session: null as AuthSession | null,
  config: { data: undefined as PublicConfig | undefined, isError: false },
  me: { data: undefined as WorldIdMe | undefined, error: null as unknown },
  companies: {
    data: undefined as { companies: CompanyView[] } | undefined,
    error: null as unknown,
  },
  code: { status: "success" as "pending" | "error" | "success", data: undefined as Hex | undefined },
  search: "",
}));

vi.mock("@/components/onboarding/AuthProvider", () => ({
  AuthProvider: ({ children }: { children: unknown }) => children,
  useAuth: () => ({
    session: state.session,
    address: state.session?.address,
    isConnected: state.session !== null,
    isConnecting: false,
    isLoggingIn: false,
    connectWallet: async () => {},
    login: async () => {},
    logout: () => {},
    ensureSession: async () => state.session,
  }),
}));

vi.mock("@/components/providers/Web3Provider", () => ({
  Web3Provider: ({ children }: { children: unknown }) => children,
}));

vi.mock("@/lib/api/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/hooks")>()),
  usePublicConfigQuery: () => ({
    data: state.config.data,
    isError: state.config.isError,
    refetch: async () => undefined,
  }),
  useWorldIdMeQuery: () => ({
    data: state.me.data,
    error: state.me.error,
    refetch: async () => undefined,
  }),
  useCompaniesQuery: () => ({
    data: state.companies.data,
    error: state.companies.error,
    refetch: async () => undefined,
  }),
}));

vi.mock("wagmi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("wagmi")>()),
  useBytecode: () => ({
    status: state.code.status,
    data: state.code.data,
    refetch: async () => undefined,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(state.search),
}));

import { StartDestination, StartFlow } from "@/components/start/StartFlow";
import { FlowHeader } from "@/components/legalBody/FlowFrame";
import { metadata } from "@/app/start/page";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";
import type { LegalBodyGate, SignInStepState } from "@/lib/legalBody/gates";
import { START_COPY } from "@/lib/start/copy";
import { escapeToFullProduct, pathCards, type PathCard, type PathId } from "@/lib/start/paths";

const C = START_COPY.cards;
const S = LEGAL_BODY_COPY.signIn;
const H = LEGAL_BODY_COPY.human;
const TITLES = [C.form.title, C.declare.title, C.full.title];

const TENANT = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const SESSION: AuthSession = { token: "t", address: TENANT, expiresAt: 0 } as AuthSession;

/** A legal-body config that offers both doors on testnet, with the fields a case changes. */
const lb = (over: object = {}) =>
  ({
    available: true,
    declarations: true,
    environment: "sandbox",
    formedDoor: "offered",
    filingWorkingDays: 5,
    paymentRequired: false,
    ...over,
  }) as never;

const base: PublicConfig = { walletProviderDefault: "circle", circleCustodyAvailable: true };
/** Testnet today: the two legal-body doors and the full product. */
const TESTNET: PublicConfig = { ...base, fullProductAvailable: true, legalBodies: lb() };
/** Mainnet before invitations: the declared door alone, no full product. */
const MAINNET: PublicConfig = {
  ...base,
  fullProductAvailable: false,
  legalBodies: lb({ environment: "production", formedDoor: "hidden" }),
};

const ACCEPTED: WorldIdMe = { verified: true, required: true, credential: "orb", realHuman: true };
const WAIVER: WorldIdMe = { verified: true, required: true, credential: "waiver", realHuman: false };
/** A deployed contract's code: a smart account, which cannot sign the declaration. */
const SMART_ACCOUNT_CODE = "0x6080604052348015600f57600080fd5b50" as Hex;

/** Every input at its "signed in, accepted, lists read" value, then the case's changes. */
function given(over: {
  session?: AuthSession | null;
  config?: PublicConfig | undefined;
  configError?: boolean;
  me?: WorldIdMe | undefined;
  meError?: unknown;
  companies?: CompanyView[] | undefined;
  companiesError?: unknown;
  code?: { status: "pending" | "error" | "success"; data: Hex | undefined };
  search?: string;
}) {
  state.session = "session" in over ? (over.session ?? null) : SESSION;
  state.config = {
    data: "config" in over ? over.config : TESTNET,
    isError: over.configError ?? false,
  };
  state.me = { data: "me" in over ? over.me : ACCEPTED, error: over.meError ?? null };
  state.companies = {
    data: "companies" in over ? (over.companies ? { companies: over.companies } : undefined) : { companies: [] },
    error: over.companiesError ?? null,
  };
  state.code = over.code ?? { status: "success", data: undefined };
  state.search = over.search ?? "";
}

/** The markup, with the apostrophes a person reads ("My agent's company") as they read them. */
function render(component: typeof StartFlow | typeof StartDestination | typeof FlowHeader): string {
  const html = renderToString(
    createElement(QueryClientProvider, { client: new QueryClient() }, createElement(component)),
  );
  return html.replace(/&#x27;/g, "'");
}

/** The opening tag of the radio for one path. */
const radio = (html: string, id: PathId) =>
  html.match(new RegExp(`<input[^>]*value="${id}"[^>]*>`))?.[0] ?? null;

/** A button's opening tag, found by its label. */
const buttonWith = (html: string, label: string) =>
  html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*${label}`, "s"))?.[0] ?? null;

const CHECKED = /\schecked=""/;
const DISABLED = /\sdisabled=""/;

describe("the server render of /start", () => {
  test("with a session and a config that offers every path: the blank, nothing that lives in the browser", () => {
    given({});
    const html = render(StartFlow);
    expect(html).toContain('class="min-h-screen bg-paper"');
    for (const title of TITLES) expect(html).not.toContain(title);
    expect(html).not.toContain("Sign in");
    expect(html).not.toContain(START_COPY.title);
    expect(html).not.toContain(START_COPY.needs);
    expect(html).not.toContain(START_COPY.escape.sentence);
  });

  test("with no session: the same blank, never the sign-in card", () => {
    given({ session: null });
    const html = render(StartFlow);
    expect(html).toContain('class="min-h-screen bg-paper"');
    for (const title of TITLES) expect(html).not.toContain(title);
    expect(html).not.toContain("Sign in");
    expect(html).not.toContain(START_COPY.title);
  });

  test("the page's title", () => {
    expect(metadata.title).toBe("Get started: Novi Corpus");
    expect(metadata.title).toBe(START_COPY.page.title);
  });
});

describe("the deployment decides first", () => {
  test("a config still loading: an empty busy page, no card and no sign-in", () => {
    given({ config: undefined });
    const html = render(StartDestination);
    expect(html).toContain('aria-busy="true"');
    for (const title of TITLES) expect(html).not.toContain(title);
    expect(html).not.toContain(S.title);
  });

  test("a config that cannot be read: its sentence and a retry, never a guess", () => {
    given({ config: undefined, configError: true });
    const html = render(StartDestination);
    expect(html).toContain(START_COPY.unreadable);
    expect(buttonWith(html, START_COPY.retry)).not.toBeNull();
    for (const title of TITLES) expect(html).not.toContain(title);
    expect(html).not.toContain(S.title);
  });

  test("a deployment with no way in: its sentence and the way home", () => {
    given({ config: { ...base, fullProductAvailable: false, legalBodies: { available: false } } });
    const html = render(StartDestination);
    expect(html).toContain(START_COPY.none);
    expect(html).toMatch(new RegExp(`<a[^>]*href="/"[^>]*>${START_COPY.home}</a>`));
    expect(html).not.toContain(S.title);
  });

  test("the full product alone: no gate and no choice, the page is on its way to the wizard", () => {
    given({ config: { ...base, fullProductAvailable: true, legalBodies: { available: false } } });
    const html = render(StartDestination);
    expect(html).toContain('aria-busy="true"');
    for (const title of TITLES) expect(html).not.toContain(title);
    expect(html).not.toContain(S.title);
  });
});

describe("the gates", () => {
  test("no session: the sign-in step alone, with no way past it", () => {
    given({ session: null });
    const html = render(StartDestination);
    expect(html).toContain(S.title);
    expect(html).not.toContain(START_COPY.title);
    expect(html).not.toContain(START_COPY.escape.sentence);
  });

  test("a smart account on testnet: the stop, and the link past it to the full product", () => {
    given({ code: { status: "success", data: SMART_ACCOUNT_CODE } });
    const html = render(StartDestination);
    expect(html).toContain(S.smartAccountTitle);
    expect(html).toContain(START_COPY.escape.sentence);
    expect(html).toMatch(
      new RegExp(`<a[^>]*href="/onboarding\\?new=1"[^>]*>${START_COPY.escape.link}</a>`),
    );
    expect(html).not.toContain(START_COPY.title);
  });

  test("a smart account where the full product is not offered: the stop alone", () => {
    given({ config: MAINNET, code: { status: "success", data: SMART_ACCOUNT_CODE } });
    const html = render(StartDestination);
    expect(html).toContain(S.smartAccountTitle);
    expect(html).not.toContain(START_COPY.escape.sentence);
  });

  test("a wallet still being read: the sign-in step, and no link past it", () => {
    given({ code: { status: "pending", data: undefined } });
    const html = render(StartDestination);
    expect(html).toContain(S.checking);
    expect(html).not.toContain(START_COPY.escape.sentence);
    expect(html).not.toContain(START_COPY.title);
  });

  test("a waiver on testnet: the human step, and the link past it to the full product", () => {
    given({ me: WAIVER });
    const html = render(StartDestination);
    expect(html).toContain(H.notAccepted);
    expect(html).toContain(START_COPY.escape.sentence);
    expect(html).toContain('href="/onboarding?new=1"');
    expect(html).not.toContain(START_COPY.title);
  });

  test("a waiver where the full product is not offered: the human step alone", () => {
    given({ config: MAINNET, me: WAIVER });
    const html = render(StartDestination);
    expect(html).toContain(H.notAccepted);
    expect(html).not.toContain(START_COPY.escape.sentence);
    expect(html).not.toContain(START_COPY.title);
  });

  test("a session the server no longer accepts, said by the companies read: back to sign-in", () => {
    given({
      companies: undefined,
      companiesError: new ApiError(401, { code: "unauthorized", message: "session expired" }),
    });
    const html = render(StartDestination);
    expect(html).toContain(S.expiredTitle);
    expect(html).not.toContain("session expired");
    expect(html).not.toContain(START_COPY.title);
  });

  test("a session the server no longer accepts, said by the record read: back to sign-in", () => {
    given({
      me: undefined,
      meError: new ApiError(401, { code: "unauthorized", message: "session expired" }),
    });
    const html = render(StartDestination);
    expect(html).toContain(S.expiredTitle);
    expect(html).not.toContain(START_COPY.title);
  });
});

describe("the return from the identity check", () => {
  const read = (file: string) =>
    readFileSync(fileURLToPath(new URL(`../src/components/${file}`, import.meta.url)), "utf8");
  const PAGES = [
    ["start/StartFlow.tsx", "/start"],
    ["legalBody/LegalBodyFlow.tsx", "/legal-body"],
  ] as const;

  test("back from the check on the testnet: the human step with its Continue, not the choice of paths", () => {
    given({ search: "identityCheck=returned" });
    const html = render(StartDestination);
    expect(html).toContain(H.titleAccepted);
    expect(html).not.toContain(START_COPY.title);
    given({});
    expect(render(StartDestination)).toContain(START_COPY.title);
  });

  test("back from the check to a session that ended while the person was away: sign-in first", () => {
    given({
      search: "identityCheck=returned",
      companies: undefined,
      companiesError: new ApiError(401, { code: "unauthorized", message: "session expired" }),
    });
    const html = render(StartDestination);
    expect(html).toContain(S.expiredTitle);
    expect(html).not.toContain(H.titleAccepted);
    expect(html).not.toContain(START_COPY.title);
  });

  test("back from the check to a tab with no session: the sign-in step, never the choice", () => {
    given({ session: null, search: "identityCheck=returned" });
    const html = render(StartDestination);
    expect(html).toContain(S.title);
    expect(html).not.toContain(START_COPY.title);
  });

  // The render tests (here, and `legalBodyFlowReturn.server.test.ts` for `/legal-body`) show
  // each page reading the return. No render reaches a click, so the two handlers that carry the
  // return on are pinned by their source: the sign-in step's Continue, and the human step's, where
  // the return is spent (`addressAfterContinue`).
  test("both pages spend the return on the human step's Continue, the flag leaving the address there and nowhere else, and name their own return path", () => {
    for (const [file, path] of PAGES) {
      const code = read(file);
      expect(code, file).toContain(`returnPath="${path}"`);
      expect(code, file).toContain("onContinue={() => setView(gateViewAfterSignIn(returned))}");
      expect(code, file).toMatch(
        new RegExp(
          String.raw`onContinue=\{\(\) => \{\s*(?://[^\n]*\n\s*)*` +
            String.raw`const address = addressAfterContinue\(\{\s*returned,\s*path: "${path}",\s*search: window\.location\.search,\s*\}\);\s*` +
            String.raw`if \(address !== null\) window\.history\.replaceState\(null, "", address\);\s*` +
            String.raw`setReturned\(false\);\s*setView\(null\);\s*\}\}`,
        ),
      );
      // The flag leaves the address in that one place, in place, and never by a navigation.
      expect(code.match(/replaceState\(/g), file).toHaveLength(1);
      expect(code, file).not.toContain("returnTaken(");
      expect(code, file).not.toMatch(/router\.(replace|push)\([^)]*identityCheck/);
    }
  });
});

describe("the choice", () => {
  test("signed in and accepted, with the declared path asked for: the choice, that card selected", () => {
    given({ search: "path=declare" });
    const html = render(StartDestination);
    expect(html).toContain(START_COPY.title);
    for (const title of TITLES) expect(html).toContain(title);
    expect(radio(html, "declare")).toMatch(CHECKED);
    expect(radio(html, "form")).not.toMatch(CHECKED);
    expect(radio(html, "full")).not.toMatch(CHECKED);
    expect(buttonWith(html, START_COPY.continue)).not.toMatch(DISABLED);
    expect(html).not.toContain(START_COPY.escape.sentence);
  });

  test("an address parameter outside the three names picks nothing: the first card", () => {
    given({ search: "path=Declare" });
    const html = render(StartDestination);
    expect(radio(html, "form")).toMatch(CHECKED);
    expect(radio(html, "declare")).not.toMatch(CHECKED);
  });

  test("the facts come from the config: testnet's lines on the cards", () => {
    given({});
    const html = render(StartDestination);
    expect(html).toContain(C.form.timeSandbox);
    expect(html).toContain(C.declare.needsSandbox);
    expect(html).toContain("No payment on testnet");
  });

  test("the choice on the start carries no back link of its own: the header has the way to the account", () => {
    given({});
    expect(render(StartDestination)).not.toContain(START_COPY.backToAgents);
  });

  test("the companies list still being read: Continue waits", () => {
    given({ companies: undefined });
    const html = render(StartDestination);
    expect(html).toContain(START_COPY.title);
    expect(buttonWith(html, START_COPY.continue)).toMatch(DISABLED);
  });

  test("a companies list that cannot be read: its sentence and a retry", () => {
    given({
      companies: undefined,
      companiesError: new ApiError(500, { code: "internal", message: "boom" }),
    });
    const html = render(StartDestination);
    expect(html).toContain(START_COPY.companiesUnreadable);
    expect(buttonWith(html, START_COPY.retry)).not.toBeNull();
    expect(html).not.toContain("boom");
  });
});

describe("the access list's line, above every screen of the start", () => {
  const A = LEGAL_BODY_COPY.access;
  /** The deployment's list on, read from `/config` before sign-in. */
  const LISTED_ONLY: PublicConfig = { ...MAINNET, legalBodies: lb({ environment: "production", formedDoor: "hidden", accessListRequired: true }) };
  const BLOCKED = { required: true, listed: false };
  const NOBODY: WorldIdMe = { verified: false, required: true, realHuman: false };

  /** The sentence is on the page and comes before the given text. */
  function above(html: string, sentence: string, text: string) {
    expect(html).toContain(sentence);
    expect(html).toContain(text);
    expect(html.indexOf(sentence)).toBeLessThan(html.indexOf(text));
  }

  test("signed out where the list is on: the line before sign-in, above the sign-in step", () => {
    given({ session: null, config: LISTED_ONLY });
    const html = render(StartDestination);
    above(html, A.byInvitation, S.title);
    expect(html).not.toContain(A.notListed);
  });

  test("signed out where the list is off, or the config has no key: no line", () => {
    for (const config of [MAINNET, TESTNET, { ...TESTNET, legalBodies: lb({ accessListRequired: false }) }]) {
      given({ session: null, config });
      const html = render(StartDestination);
      expect(html).toContain(S.title);
      expect(html).not.toContain(A.byInvitation);
      expect(html).not.toContain('role="status"');
    }
  });

  test("a blocked account with no World ID: the sentence above the human step, and no Verify", () => {
    given({ config: LISTED_ONLY, me: { ...NOBODY, access: BLOCKED } });
    const html = render(StartDestination);
    above(html, A.notListed, H.titleAsk);
    expect(buttonWith(html, H.verify)).toBeNull();
    expect(html).not.toContain(A.byInvitation);
    expect(html).not.toContain(START_COPY.title);
  });

  test("a blocked account with its World ID on record: the sentence above the choice of paths", () => {
    given({ config: LISTED_ONLY, me: { ...ACCEPTED, access: BLOCKED } });
    const html = render(StartDestination);
    above(html, A.notListed, START_COPY.title);
  });

  test("a blocked account on the sign-in step, and where the companies cannot be read: the sentence above each", () => {
    given({ config: LISTED_ONLY, me: { ...ACCEPTED, access: BLOCKED }, code: { status: "pending", data: undefined } });
    above(render(StartDestination), A.notListed, S.checking);
    given({
      config: LISTED_ONLY,
      me: { ...ACCEPTED, access: BLOCKED },
      companies: undefined,
      companiesError: new ApiError(500, { code: "internal", message: "boom" }),
    });
    above(render(StartDestination), A.notListed, START_COPY.companiesUnreadable);
  });

  test("a listed account, a /me with no block, and a config with no key: no line", () => {
    const cases: [PublicConfig, WorldIdMe][] = [
      [LISTED_ONLY, { ...ACCEPTED, access: { required: true, listed: true } }],
      [LISTED_ONLY, { ...NOBODY, access: { required: true, listed: true } }],
      [LISTED_ONLY, ACCEPTED],
      [TESTNET, { ...ACCEPTED, access: { required: false, listed: true } }],
      [TESTNET, NOBODY],
    ];
    for (const [config, me] of cases) {
      given({ config, me });
      const html = render(StartDestination);
      expect(html).not.toContain(A.notListed);
      expect(html).not.toContain(A.byInvitation);
      expect(html).not.toContain('role="status"');
    }
  });
});

describe("the header of /start and /legal-body", () => {
  const F = LEGAL_BODY_COPY.frame;
  const link = (html: string, href: string) =>
    html.match(new RegExp(`<a[^>]*href="${href}"[^>]*>([^<]*)</a>`))?.[1] ?? null;

  test("signed in: a link to My agents beside Exit, so a stored new company never hides the account's legal bodies", () => {
    given({});
    const html = render(FlowHeader);
    expect(link(html, "/agents")).toBe(F.myAgents);
    expect(link(html, "/")).toBe(F.exit);
    expect(F.myAgents).toBe("My agents");
  });

  test("no session: Exit alone", () => {
    given({ session: null });
    const html = render(FlowHeader);
    expect(html).not.toContain('href="/agents"');
    expect(html).not.toContain(F.myAgents);
    expect(link(html, "/")).toBe(F.exit);
  });
});

describe("the one link past the gate", () => {
  const withFull: PathCard[] = pathCards(TESTNET);
  const withoutFull: PathCard[] = pathCards(MAINNET);
  const gates: LegalBodyGate[] = ["signin", "human", "flow"];
  const signIns: SignInStepState[] = [
    "sign_in",
    "expired",
    "checking",
    "check_failed",
    "smart_account",
    "ready",
  ];

  test("never where the full product is not offered", () => {
    for (const gate of gates)
      for (const signIn of signIns)
        expect(escapeToFullProduct({ cards: withoutFull, gate, signIn })).toBe(false);
    expect(escapeToFullProduct({ cards: [], gate: "human", signIn: "ready" })).toBe(false);
  });

  test("under the human step always", () => {
    for (const signIn of signIns)
      expect(escapeToFullProduct({ cards: withFull, gate: "human", signIn })).toBe(true);
  });

  test("under the sign-in step only for a smart account", () => {
    for (const signIn of signIns)
      expect(escapeToFullProduct({ cards: withFull, gate: "signin", signIn })).toBe(
        signIn === "smart_account",
      );
  });

  test("never on the choice, which has its own card", () => {
    for (const signIn of signIns)
      expect(escapeToFullProduct({ cards: withFull, gate: "flow", signIn })).toBe(false);
  });
});

describe("the review line, above every screen of the start once signed in", () => {
  const R = LEGAL_BODY_COPY.review;
  const UNDER_REVIEW = { state: "under_review" } as const;
  const NOBODY: WorldIdMe = { verified: false, required: true, realHuman: false };

  /** The sentence is on the page once, and comes before the given text. */
  function above(html: string, sentence: string, text: string) {
    expect(html).toContain(sentence);
    expect(html.split(sentence)).toHaveLength(2);
    expect(html).toContain(text);
    expect(html.indexOf(sentence)).toBeLessThan(html.indexOf(text));
  }

  /** No review line of any kind on the page. */
  function noLine(html: string) {
    expect(html).not.toContain(R.under_review);
    expect(html).not.toContain(R.not_served);
    expect(html).not.toContain('role="status"');
  }

  test("an account under review with no World ID on record: the line above the human step", () => {
    given({ me: { ...NOBODY, review: UNDER_REVIEW } });
    const html = render(StartDestination);
    above(html, R.under_review, H.titleAsk);
    expect(html).not.toContain(START_COPY.title);
  });

  test("an account under review with its World ID on record: the line above the choice of paths", () => {
    given({ me: { ...ACCEPTED, review: UNDER_REVIEW } });
    const html = render(StartDestination);
    above(html, R.under_review, START_COPY.title);
  });

  test("an account under review on the sign-in step, and where the companies cannot be read: the line above each", () => {
    given({ me: { ...ACCEPTED, review: UNDER_REVIEW }, code: { status: "pending", data: undefined } });
    above(render(StartDestination), R.under_review, S.checking);
    given({
      me: { ...ACCEPTED, review: UNDER_REVIEW },
      companies: undefined,
      companiesError: new ApiError(500, { code: "internal", message: "boom" }),
    });
    above(render(StartDestination), R.under_review, START_COPY.companiesUnreadable);
  });

  test("an account the service is not offered to: its own line, above the choice of paths", () => {
    given({ me: { ...ACCEPTED, review: { state: "not_served" } } });
    const html = render(StartDestination);
    above(html, R.not_served, START_COPY.title);
    expect(html).not.toContain(R.under_review);
  });

  test("an account not under review: no line, on the human step or the choice", () => {
    for (const me of [
      { ...ACCEPTED, review: { state: "none" as const } },
      { ...NOBODY, review: { state: "none" as const } },
    ]) {
      given({ me });
      noLine(render(StartDestination));
    }
  });

  test("a /me with no review block: no line", () => {
    for (const me of [ACCEPTED, NOBODY]) {
      given({ me });
      noLine(render(StartDestination));
    }
  });

  test("signed out: no line, the review state needs a session", () => {
    given({ session: null, me: { ...ACCEPTED, review: UNDER_REVIEW } });
    const html = render(StartDestination);
    expect(html).toContain(S.title);
    noLine(html);
  });
});

describe("the access line and the review line together, on the start", () => {
  const A = LEGAL_BODY_COPY.access;
  const R = LEGAL_BODY_COPY.review;
  const LISTED_ONLY: PublicConfig = {
    ...MAINNET,
    legalBodies: lb({ environment: "production", formedDoor: "hidden", accessListRequired: true }),
  };
  /** Not on the list and under review at once: the server answers the two blocks independently. */
  const BOTH = { access: { required: true, listed: false }, review: { state: "under_review" } } as const;
  const NOBODY: WorldIdMe = { verified: false, required: true, realHuman: false };

  /** Each sentence once, the access line first, both above the given text. */
  function both(html: string, text: string) {
    expect(html.split(A.notListed)).toHaveLength(2);
    expect(html.split(R.under_review)).toHaveLength(2);
    expect(html.split('role="status"')).toHaveLength(3);
    expect(html).toContain(text);
    expect(html.indexOf(A.notListed)).toBeLessThan(html.indexOf(R.under_review));
    expect(html.indexOf(R.under_review)).toBeLessThan(html.indexOf(text));
  }

  test("an account the list does not hold that is also under review: both lines on each of the four screens", () => {
    given({ config: LISTED_ONLY, me: { ...ACCEPTED, ...BOTH }, code: { status: "pending", data: undefined } });
    both(render(StartDestination), S.checking);
    given({ config: LISTED_ONLY, me: { ...NOBODY, ...BOTH } });
    both(render(StartDestination), H.titleAsk);
    given({
      config: LISTED_ONLY,
      me: { ...ACCEPTED, ...BOTH },
      companies: undefined,
      companiesError: new ApiError(500, { code: "internal", message: "boom" }),
    });
    both(render(StartDestination), START_COPY.companiesUnreadable);
    given({ config: LISTED_ONLY, me: { ...ACCEPTED, ...BOTH } });
    both(render(StartDestination), START_COPY.title);
  });

  test("signed out where the list is on, whatever a /me says: the line before sign-in alone", () => {
    given({ session: null, config: LISTED_ONLY, me: { ...ACCEPTED, ...BOTH } });
    const html = render(StartDestination);
    expect(html.split(A.byInvitation)).toHaveLength(2);
    expect(html.split('role="status"')).toHaveLength(2);
    expect(html).not.toContain(A.notListed);
    expect(html).not.toContain(R.under_review);
  });
});
