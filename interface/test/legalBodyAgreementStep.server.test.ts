/**
 * The agreement step, rendered as the server renders it.
 *
 * Before the click the step offers one thing: the live draft of this company when there is one,
 * else "Place the order and read the agreement". Rendering places nothing and registers no
 * effect, so React's double effects in development can never place two orders. Once the order
 * exists, its frozen agreement is shown only if it checks against its hash: the terms as text,
 * the hash with what it is for, the draft badge, the delay and the expiry, and a Continue that
 * the checkbox gates. An agreement that does not check is a stop.
 *
 * The words that frame the step follow the agreement's answer. Where it serves no words of
 * adoption, every label is today's, before and after the order. Where it serves them, the step is
 * titled for the Charter once the agreement has checked, the Charter's notice and the words of
 * adoption stand as served, and today's sentence about the agreement filed at formation is gone.
 *
 * Before the order the step follows the grant's form as served: `takesGrant: false` is today's
 * button and today's words; a served form is the form, its preview and an order button that is
 * closed until the Schedule A of the choices on the form is on screen; a read that failed or an
 * answer the form cannot draw is a sentence and a retry, with no order button of either kind. A
 * draft adopted in words and not yet adopted can be abandoned to choose again; nothing else can.
 *
 * The notice by email before the signature is read only for a draft adopted in words and not yet
 * adopted: for any other order its two reads are not enabled and no card is drawn. The card waits
 * for the draft to be read, so a first render never shows it; which step opens the adopt button is
 * `beforeSignature`'s, with its own table. A new version of the Guardian's notice asks its
 * Continue again.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";

vi.mock("wagmi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("wagmi")>()),
  useSignTypedData: () => ({ signTypedDataAsync: async () => "0x" }),
  useSwitchChain: () => ({ switchChainAsync: async () => undefined }),
}));
import { keccak256, stringToBytes, type Hex } from "viem";
import { beforeEach, describe, expect, test, vi } from "vitest";

const calls = vi.hoisted(() => ({ requests: 0, effects: 0 }));
const read = vi.hoisted(() => ({
  id: undefined as string | null | undefined,
  current: { data: undefined, error: null } as { data: unknown; error: unknown },
}));
/** The grant form's read, as the hook reports it: today's answer unless a test says otherwise. */
const grantForm = vi.hoisted(() => ({
  current: { data: { takesGrant: false }, error: null, isPending: false } as {
    data: unknown;
    error: unknown;
    isPending: boolean;
  },
}));

/** The order's steps before the signature and the address on record, as the two hooks report
 *  them, with every call's arguments. Unless a test says otherwise: not read (a disabled query). */
const safety = vi.hoisted(() => ({
  calls: [] as { id: string; options: { enabled: boolean; pollUntilMs: number | null } }[],
  emailCalls: [] as { orderId: string; enabled: boolean }[],
  current: { data: undefined, error: null, isPending: true } as {
    data: unknown;
    error: unknown;
    isPending: boolean;
  },
  email: undefined as unknown,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useEffect: (...args: Parameters<typeof actual.useEffect>) => {
      calls.effects += 1;
      return actual.useEffect(...args);
    },
    useLayoutEffect: (...args: Parameters<typeof actual.useLayoutEffect>) => {
      calls.effects += 1;
      return actual.useLayoutEffect(...args);
    },
  };
});

vi.mock("@/lib/api/legalBodyHooks", () => ({
  useCreateLegalBodyOrderMutation: () => ({
    mutateAsync: async () => {
      calls.requests += 1;
      throw new Error("not in this test");
    },
    mutate: () => {
      calls.requests += 1;
    },
    isPending: false,
  }),
  useLegalBodyOrdersQuery: () => ({
    // As the hook reports a list not read yet: the step's clock is then its own mount time.
    dataUpdatedAt: 0,
    refetch: async () => {
      calls.requests += 1;
      return {};
    },
  }),
  useAdoptionMessageMutation: () => ({
    mutateAsync: async () => {
      calls.requests += 1;
      throw new Error("not in this test");
    },
    isPending: false,
  }),
  useAdoptOrderMutation: () => ({
    mutateAsync: async () => {
      calls.requests += 1;
      throw new Error("not in this test");
    },
    isPending: false,
  }),
  useLegalBodyAgreementQuery: (id: string | null | undefined) => {
    read.id = id;
    return {
      ...read.current,
      refetch: async () => {
        calls.requests += 1;
        return {};
      },
    };
  },
  useGrantFormQuery: () => ({
    ...grantForm.current,
    refetch: async () => {
      calls.requests += 1;
      return {};
    },
  }),
  useGrantPreviewMutation: () => ({
    mutateAsync: async () => {
      calls.requests += 1;
      throw new Error("not in this test");
    },
    isPending: false,
  }),
  useAbandonLegalBodyOrderMutation: () => ({
    mutateAsync: async () => {
      calls.requests += 1;
      throw new Error("not in this test");
    },
    isPending: false,
  }),
  useGrantSafetyQuery: (id: string, options: { enabled: boolean; pollUntilMs: number | null }) => {
    safety.calls.push({ id, options });
    return {
      ...safety.current,
      dataUpdatedAt: 0,
      errorUpdatedAt: 0,
      refetch: async () => {
        calls.requests += 1;
        return {};
      },
    };
  },
  useGuardianEmailQuery: (orderId: string, enabled: boolean) => {
    safety.emailCalls.push({ orderId, enabled });
    return {
      data: safety.email,
      error: null,
      isPending: safety.email === undefined,
      refetch: async () => {
        calls.requests += 1;
        return {};
      },
    };
  },
  useRecordGuardianEmailMutation: () => ({
    mutateAsync: async () => {
      calls.requests += 1;
      throw new Error("not in this test");
    },
    isPending: false,
  }),
}));

import { AgreementStep, CheckedAgreement } from "@/components/legalBody/AgreementStep";
import type { LegalBodyStepKit } from "@/components/legalBody/LegalBodyFlow";
import {
  ApiError,
  type CompanyView,
  type GrantSafetyView,
  type LegalBodyAgreement,
  type LegalBodyConfig,
  type LegalBodyOrderView,
} from "@/lib/api/types";
import { utcMinute } from "@/lib/legalBody/agreement";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import type { LegalBodyDerivation } from "@/lib/legalBody/flow";

const A = LEGAL_BODY_COPY.agreement;
const GUARDIAN = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
const FACTORY = "0x069f4ADEabcBEd3ffFe2cB6Aaf9e7a66E8731456" as const;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

const config: Extract<LegalBodyConfig, { available: true }> = {
  available: true,
  declarations: true,
  statements: true,
  environment: "sandbox",
  chainId: 5042002,
  identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
  factory: FACTORY,
  gasSeedOffered: false,
  paymentRequired: false,
  linkTtl: { min: 600, max: 85_800, default: 3_600 },
};

const company = {
  companyId: "co_test",
  environment: "sandbox",
  state: "ready",
  provider: "customer",
  declared: { companyName: "Example Test Holdings LLC", filingNumber: "TEST-0001", wordingVersion: "2026-10-draft-1" },
  verification: { state: "verified", checkedAt: 1_791_000_000, reasonCode: null },
} as unknown as CompanyView;

/** A draft placed `ageMs` before this test's clock: the step reads the clock itself. */
const draft = (ageMs: number, over: Partial<LegalBodyOrderView> = {}): LegalBodyOrderView => ({
  id: "lbo_draft",
  publicId: "lb_public",
  companyId: "co_test",
  state: "draft",
  chainId: 5042002,
  factory: FACTORY,
  guardian: GUARDIAN,
  amendmentDelay: 172_800,
  agreement: { hash: `0x${"ab".repeat(32)}`, version: 1 },
  agentId: null,
  identityOwner: null,
  bodyAddress: null,
  linkDeadline: null,
  createTxHash: null,
  deployedAt: null,
  pointerSeenAt: null,
  createdAt: iso(Date.now() - ageMs),
  lapseReason: null,
  brokenReason: null,
  revoked: false,
  supersededBy: null,
  replacedBy: null,
  companyName: "Example Test Holdings LLC",
  ...over,
});

const utf8Hash = (s: string): Hex => keccak256(stringToBytes(s));

const TERMS = [
  '# Operating Agreement of "Example Test Holdings LLC"',
  "",
  "Status: draft. This wording is not yet approved for use with a real company.",
  "",
  "## 4. Amendments",
  "",
  "- (a) the Manager has signed the amendment;\n- (b) it was scheduled on chain.",
  "",
].join("\n");

function agreement(termsDoc = TERMS, over: Partial<LegalBodyAgreement> = {}): LegalBodyAgreement {
  const manifest = `${JSON.stringify({ terms: { hash: utf8Hash(termsDoc), textStatus: "draft" } })}\n`;
  return {
    termsDoc,
    manifest,
    manifestHash: utf8Hash(manifest),
    textId: "legal-body-operating-agreement",
    textVersion: "2026-10-draft-1",
    textStatus: "draft",
    ...over,
  };
}

/** A draft whose frozen hash is the served agreement's: the agreement is this order's own. */
const draftOf = (a: LegalBodyAgreement, ageMs: number): LegalBodyOrderView =>
  draft(ageMs, { agreement: { hash: a.manifestHash, version: 1 } });

/**
 * An agreement adopted in words, as the server serves a Charter: its terms open with the
 * Charter's notice line, and its answer carries that line, the words of adoption and the
 * Guardian's notice. Every word here is made up for this test; the marks that need escaping and
 * the double space are there to show that nothing is changed on the way to the screen.
 */
const CHARTER_NOTICE = 'Notice: a made-up line for this test, with "quotes", an apostrophe\'s mark & <angle> brackets.';
const WORDS =
  'I adopt the made-up "Charter" & its Schedule A, as the company\'s <own> words.  Two spaces stay.\nA second line stays too.';
const CHARTER_TERMS = [
  '# Legal Body Charter of "Example Test Holdings DAO LLC"',
  "",
  CHARTER_NOTICE,
  "",
  "## 1. A made-up section",
  "",
  "Made-up terms.",
  "",
].join("\n");
const GUARDIAN_NOTICE = {
  id: "guardian-privacy-notice",
  version: "2026-12-draft-2",
  status: "draft" as const,
  text: "A made-up notice for the Guardian.",
};
const inWords = (over: Partial<LegalBodyAgreement> = {}): LegalBodyAgreement =>
  agreement(CHARTER_TERMS, {
    textId: "legal-body-charter",
    textVersion: "2026-11-draft-6",
    notice: CHARTER_NOTICE,
    adoptionStatement: WORDS,
    guardianNotice: GUARDIAN_NOTICE,
    ...over,
  });

/** The grant form door's answer where the agreement takes a grant. Made up for this test. */
const FORM_NOTICE = 'A made-up notice served with the form, with "quotes" & <angle> brackets.';
const SERVED_FORM = {
  takesGrant: true,
  text: { id: "legal-body-charter", version: "2026-11-draft-6", status: "draft" },
  schema: "novi.legal-body-grant/1",
  amountMax: 1_000_000_000,
  heavyActModes: {
    employ: ["not_allowed", "guardian_signature"],
    borrow: ["not_allowed", "guardian_signature", "alone"],
    guarantee: ["not_allowed", "guardian_signature", "alone"],
    transferProperty: ["not_allowed", "guardian_signature"],
  },
  notice: FORM_NOTICE,
};

/** The order's steps as the server answers them for a grant that needs the notice, where the
 *  deployment requires it: an address on record, nothing queued yet. */
function safetyView(
  over: Partial<Omit<GrantSafetyView, "notice">> & { notice?: Partial<GrantSafetyView["notice"]> } = {},
): GrantSafetyView {
  return {
    needed: over.needed ?? true,
    presence: { required: false, enrolled: false, admitted: false, status: "none", passedAt: null, validUntil: null },
    notice: { required: true, address: "recorded", status: "none", sentAt: null, delivery: null, ...over.notice },
    ready: over.ready ?? false,
  };
}

/** A text as React writes it into the markup. */
const escaped = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");

/** How many times `part` stands in `whole`. */
const count = (whole: string, part: string): number => whole.split(part).length - 1;

const AGREEMENT: LegalBodyDerivation = { phase: "agreement" };

function kit(order: LegalBodyOrderView | null, orders: LegalBodyOrderView[] = []): LegalBodyStepKit {
  return {
    config,
    tenant: GUARDIAN,
    derivation: AGREEMENT,
    companyId: "co_test",
    orderId: order?.id ?? null,
    company,
    order,
    orders: order ? [order, ...orders] : orders,
    remember: vi.fn(),
    startAnother: vi.fn(),
    routeSignIn: vi.fn(() => false),
    door: "declare",
    agentWallet: null,
    refreshAgentWallet: vi.fn(async () => {}),
  };
}

function markup(k: LegalBodyStepKit): string {
  return renderToString(
    createElement(AgreementStep, { kit: k, onRead: vi.fn(), onBackToCompany: vi.fn() }),
  );
}

/** The text a person reads: the markup's tags dropped and its escapes undone. */
function text(k: LegalBodyStepKit): string {
  return markup(k)
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

/** The attributes of the button whose whole text is `label`, or null when there is none. */
function buttonAttributes(html: string, label: string): string | null {
  for (const m of html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)) {
    const inner = m[2].replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
    if (inner === label) return m[1];
  }
  return null;
}

beforeEach(() => {
  read.id = undefined;
  read.current = { data: undefined, error: null };
  grantForm.current = { data: { takesGrant: false }, error: null, isPending: false };
  safety.calls = [];
  safety.emailCalls = [];
  safety.current = { data: undefined, error: null, isPending: true };
  safety.email = undefined;
});

describe("before the click", () => {
  test("one button places the order; nothing is read or placed by rendering", () => {
    const page = text(kit(null));
    expect(page).toContain(A.placeOrder);
    expect(page).toContain(A.introBefore);
    expect(page).not.toContain(A.readCheckbox);
    expect(read.id ?? null).toBeNull();
  });

  test("a live draft of this company is offered instead of a new order", () => {
    const page = text(kit(null, [draft(5 * HOUR + 60_000)]));
    expect(page).toContain("Continue with the order placed 5 hours ago");
    expect(page).toContain(A.draftOffered);
    expect(page).not.toContain(A.placeOrder);
  });

  test("a draft placed under another factory is not offered: a new order is", () => {
    const page = text(kit(null, [draft(HOUR, { factory: "0x00000000000000000000000000000000000fac70" })]));
    expect(page).toContain(A.placeOrder);
    expect(page).not.toContain("Continue with the order placed");
  });

  test("an expired draft is not offered", () => {
    const page = text(kit(null, [draft(DAY + 60_000)]));
    expect(page).toContain(A.placeOrder);
    expect(page).not.toContain("Continue with the order placed");
  });
});

describe("the agreement of the order", () => {
  test("checked against its hash, then shown with every fact, and Continue gated by the checkbox", () => {
    const a = agreement();
    const order = draftOf(a, 2 * HOUR);
    read.current = { data: a, error: null };
    const html = markup(kit(order));
    const page = text(kit(order));

    expect(read.id).toBe(order.id);
    expect(page).toContain(A.introAfter);
    expect(page).toContain('Operating Agreement of "Example Test Holdings LLC"');
    expect(page).toContain("Status: draft. This wording is not yet approved for use with a real company.");
    expect(page).toContain("(a) the Manager has signed the amendment;");
    expect(page).toContain(a.manifestHash);
    expect(page).toContain(A.hashNote);
    expect(page).toContain(A.draftWording);
    expect(page).toContain("wording 2026-10-draft-1");
    expect(page).toContain(fillCopy(A.delay, { delay: "48 hours" }));
    expect(page).toContain(utcMinute(Date.parse(order.createdAt) + DAY) ?? "no expiry");
    expect(page).toContain(A.readCheckbox);
    expect(page).not.toContain(A.placeOrder);

    expect(html).toMatch(/<input[^>]*type="checkbox"/);
    expect(html).not.toMatch(/<input[^>]*type="checkbox"[^>]*checked/);
    const continueButton = buttonAttributes(html, A.continue);
    expect(continueButton).not.toBeNull();
    expect(continueButton).toContain("disabled");
  });

  test("the terms formatted: headings and a list without their marks, every word as served", () => {
    const a = agreement();
    read.current = { data: a, error: null };
    const html = markup(kit(draftOf(a, HOUR)));
    expect(html).toMatch(/<h3[^>]*>Operating Agreement of &quot;Example Test Holdings LLC&quot;<\/h3>/);
    expect(html).toMatch(/<h4[^>]*>4\. Amendments<\/h4>/);
    const items = [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) =>
      (m[1] ?? "").replace(/<[^>]*>/g, ""),
    );
    expect(items).toEqual(["(a) the Manager has signed the amendment;", "(b) it was scheduled on chain."]);
    const page = text(kit(draftOf(a, HOUR)));
    expect(page).not.toContain("# Operating Agreement");
    expect(page).not.toContain("# 4. Amendments");
    expect(page).not.toContain("- (a)");
  });

  test("an approved wording goes without the draft badge", () => {
    const a = agreement(TERMS, { textStatus: "approved" });
    read.current = { data: a, error: null };
    const page = text(kit(draftOf(a, HOUR)));
    expect(page).toContain(A.readCheckbox);
    expect(page).not.toContain(A.draftWording);
  });

  test("markup in the terms is shown as text, never parsed", () => {
    const a = agreement("Plain.\n\n<script>alert(1)</script>\n");
    read.current = { data: a, error: null };
    const html = markup(kit(draftOf(a, HOUR)));
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  test("an agreement that does not check against its hash is a stop: no checkbox, no Continue", () => {
    const a = agreement();
    read.current = { data: { ...a, termsDoc: a.termsDoc.replace("draft.", "draft!") }, error: null };
    const html = markup(kit(draft(HOUR)));
    const page = text(kit(draft(HOUR)));
    expect(page).toContain(A.unverifiable);
    expect(page).toContain("terms_hash");
    expect(page).not.toContain(A.readCheckbox);
    expect(page).not.toContain("Status: draft.");
    expect(buttonAttributes(html, A.continue)).toBeNull();
  });

  test("an agreement consistent in itself but not the order's own is a stop: no checkbox, no Continue", () => {
    read.current = { data: agreement(), error: null };
    const order = draft(HOUR, { agreement: { hash: utf8Hash("another manifest"), version: 1 } });
    const html = markup(kit(order));
    const page = text(kit(order));
    expect(page).toContain(A.unverifiable);
    expect(page).toContain("order_hash");
    expect(page).not.toContain(A.readCheckbox);
    expect(page).not.toContain("Status: draft.");
    expect(buttonAttributes(html, A.continue)).toBeNull();
  });

  test("an order with no frozen agreement shows none", () => {
    read.current = { data: agreement(), error: null };
    const page = text(kit(draft(HOUR, { agreement: null })));
    expect(page).toContain("order_hash");
    expect(page).not.toContain(A.readCheckbox);
  });

  test("while it is read, the step says so", () => {
    expect(text(kit(draft(HOUR)))).toContain(A.reading);
  });

  test("a read that failed shows the API's sentence and a retry", () => {
    read.current = {
      data: undefined,
      error: new ApiError(503, {
        code: "agreement_unreadable",
        message: "This order's stored agreement no longer reads back as the agreement it was frozen with.",
      }),
    };
    const page = text(kit(draft(HOUR)));
    expect(page).toContain("This order's stored agreement no longer reads back as the agreement it was frozen with.");
    expect(page).toContain(A.retry);
    expect(page).not.toContain(A.readCheckbox);
  });
});

describe("the words that frame the step, where the agreement serves no words of adoption", () => {
  const W = A.inWords;
  const charterLabels = [W.titleAfter, W.introAfter, W.termsHeading, W.statementHeading, W.adoptSentence];

  test("before the order: today's title once, with today's intro", () => {
    const page = text(kit(null));
    expect(count(page, A.title)).toBe(1);
    expect(page).toContain(A.introBefore);
    expect(page).not.toContain(A.introAfter);
  });

  test("after the order: today's title once, today's intro, heading and sentence, and none of the Charter's", () => {
    const a = agreement();
    read.current = { data: a, error: null };
    const page = text(kit(draftOf(a, HOUR)));
    expect(count(page, A.title)).toBe(1);
    expect(page).toContain(A.introAfter);
    expect(page).not.toContain(A.introBefore);
    expect(page).toContain(A.termsHeading);
    expect(page).toContain(A.adoptSentence);
    for (const label of charterLabels) expect(page).not.toContain(label);
  });

  test("while the agreement is read, after a failed read, and for one that does not check: today's title and intro", () => {
    const states: { data: unknown; error: unknown }[] = [
      { data: undefined, error: null },
      { data: undefined, error: new ApiError(503, { code: "agreement_unreadable", message: "Not now." }) },
      { data: { ...inWords(), termsDoc: `${CHARTER_TERMS}!` }, error: null },
    ];
    for (const state of states) {
      read.current = state;
      const page = text(kit(draftOf(inWords(), HOUR)));
      expect(count(page, A.title)).toBe(1);
      expect(page).toContain(A.introAfter);
      expect(page).not.toContain(W.titleAfter);
      expect(page).not.toContain(W.introAfter);
    }
  });
});

describe("an agreement adopted in words", () => {
  const W = A.inWords;

  test("the Charter's title, intro, heading and sentence; today's are gone", () => {
    const a = inWords();
    read.current = { data: a, error: null };
    const page = text(kit(draftOf(a, HOUR)));
    for (const label of [W.titleAfter, W.introAfter, W.termsHeading, W.statementHeading, W.adoptSentence])
      expect(page).toContain(label);
    expect(page).not.toContain(A.title);
    expect(page).not.toContain(A.introAfter);
    expect(page).not.toContain(A.termsHeading);
    expect(page).not.toContain(A.adoptSentence);
  });

  test("the words of adoption and the Charter's notice stand character for character", () => {
    const a = inWords();
    read.current = { data: a, error: null };
    const html = markup(kit(draftOf(a, HOUR)));
    // The whole text of one element, with nothing trimmed, joined or formatted.
    expect(html).toContain(`>${escaped(WORDS)}<`);
    expect(html).toMatch(/whitespace-pre-wrap[^>]*>I adopt the made-up/);
    expect(html).toContain(`>${escaped(CHARTER_NOTICE)}<`);
  });

  test("the Charter's notice stands above the terms, and the words above the place of the adopt button", () => {
    const a = inWords();
    read.current = { data: a, error: null };
    const html = markup(kit(draftOf(a, HOUR)));
    const notice = html.indexOf(escaped(CHARTER_NOTICE));
    const heading = html.indexOf(escaped(W.termsHeading));
    const words = html.indexOf(escaped(WORDS));
    const guardianNotice = html.indexOf(GUARDIAN_NOTICE.text);
    const firstButton = html.indexOf("<button");
    expect(notice).toBeGreaterThan(-1);
    expect(notice).toBeLessThan(heading);
    // The Guardian's notice is still to be read: the words already stand, after it and before
    // its Continue.
    expect(guardianNotice).toBeGreaterThan(-1);
    expect(words).toBeGreaterThan(guardianNotice);
    expect(words).toBeLessThan(firstButton);
  });

  test("with no Guardian's notice, the adopt button is offered under the words", () => {
    const a = inWords({ guardianNotice: null });
    read.current = { data: a, error: null };
    const html = markup(kit(draftOf(a, HOUR)));
    const adopt = buttonAttributes(html, A.adopt);
    expect(adopt).not.toBeNull();
    const words = html.indexOf(escaped(WORDS));
    expect(words).toBeGreaterThan(-1);
    expect(words).toBeLessThan(html.indexOf(`>${A.adopt}<`));
  });
});

describe("rendering writes nothing", () => {
  test("no order is placed, nothing is read again, and no effect is registered, in any state", () => {
    calls.requests = 0;
    calls.effects = 0;
    text(kit(null));
    text(kit(null, [draft(HOUR)]));
    read.current = { data: agreement(), error: null };
    text(kit(draftOf(agreement(), HOUR)));
    read.current = { data: { ...agreement(), manifestHash: utf8Hash("other") }, error: null };
    text(kit(draft(HOUR)));
    for (const a of [inWords(), inWords({ guardianNotice: null })]) {
      read.current = { data: a, error: null };
      text(kit(draftOf(a, HOUR)));
    }
    // An agreement adopted in words, on every answer of its steps before the signature.
    for (const current of [
      { data: undefined, error: null, isPending: true },
      { data: undefined, error: new ApiError(503, { code: "x", message: "Not now." }), isPending: false },
      { data: safetyView({ notice: { address: "missing" } }), error: null, isPending: false },
      { data: safetyView(), error: null, isPending: false },
      { data: safetyView({ notice: { status: "queued" } }), error: null, isPending: false },
      { data: safetyView({ ready: true, notice: { status: "sent", sentAt: 1_796_000_000 } }), error: null, isPending: false },
    ]) {
      safety.current = current;
      safety.email = { email: null, recordedAt: null, alsoNotifiedUntil: null, proposed: "made-up@example.test" };
      const a = inWords({ guardianNotice: null });
      read.current = { data: a, error: null };
      text(kit(draftOf(a, HOUR)));
    }
    // Before the order, on every read of the grant's form.
    for (const form of [
      { data: SERVED_FORM, error: null, isPending: false },
      { data: undefined, error: null, isPending: true },
      { data: undefined, error: new ApiError(503, { code: "x", message: "Not now." }), isPending: false },
    ]) {
      grantForm.current = form;
      text(kit(null));
    }
    expect(calls.requests).toBe(0);
    expect(calls.effects).toBe(0);
  });
});

describe("before the order, the grant's form as served", () => {
  const G = A.grant;
  const W = A.inWords;
  const formLabels = [G.preview, G.place, G.allowed, G.counterparties, G.end, W.titleBefore, W.introBefore];

  test("takesGrant false: today's button and today's words, and nothing of the form", () => {
    const html = markup(kit(null));
    const page = text(kit(null));
    expect(count(page, A.title)).toBe(1);
    expect(page).toContain(A.introBefore);
    const place = buttonAttributes(html, A.placeOrder);
    expect(place).not.toBeNull();
    expect(place).not.toMatch(/\sdisabled=""/);
    for (const label of formLabels) expect(page).not.toContain(label);
  });

  test("a served form: the Charter's notice, the form, the preview, and an order button that is closed", () => {
    grantForm.current = { data: SERVED_FORM, error: null, isPending: false };
    const html = markup(kit(null));
    const page = text(kit(null));
    expect(page).toContain(W.titleBefore);
    expect(page).toContain(W.introBefore);
    expect(page).not.toContain(A.title);
    expect(page).not.toContain(A.introBefore);
    expect(html).toContain(`>${escaped(FORM_NOTICE)}<`);
    expect(page).toContain("acts.buy");
    expect(page).toContain(G.allowed);
    expect(buttonAttributes(html, G.preview)).not.toMatch(/\sdisabled=""/);
    expect(buttonAttributes(html, G.place)).toMatch(/\sdisabled=""/);
    expect(buttonAttributes(html, A.placeOrder)).toBeNull();
    expect(page).not.toContain(G.scheduleAHeading);
  });

  test("while the form is read: a spinner, today's words, and no order button of either kind", () => {
    grantForm.current = { data: undefined, error: null, isPending: true };
    const html = markup(kit(null));
    expect(html).toContain("animate-spin");
    expect(count(text(kit(null)), A.title)).toBe(1);
    expect(buttonAttributes(html, A.placeOrder)).toBeNull();
    expect(buttonAttributes(html, G.place)).toBeNull();
  });

  test("a read that failed: the server's sentence and a retry, and no order button of either kind", () => {
    grantForm.current = {
      data: undefined,
      error: new ApiError(503, { code: "legal_text_not_approved", message: "A made-up sentence of the server's." }),
      isPending: false,
    };
    const html = markup(kit(null));
    const page = text(kit(null));
    expect(page).toContain("A made-up sentence of the server's.");
    expect(buttonAttributes(html, A.retry)).not.toBeNull();
    expect(buttonAttributes(html, A.placeOrder)).toBeNull();
    expect(buttonAttributes(html, G.place)).toBeNull();
    expect(count(page, A.title)).toBe(1);
    expect(page).toContain(A.introBefore);
  });

  test("a read refused for sign-in, or with no answer: the step's sentence, never the refusal's", () => {
    for (const error of [
      new ApiError(401, { code: "unauthorized", message: "sign-in required" }),
      new TypeError("Failed to fetch"),
    ]) {
      grantForm.current = { data: undefined, error, isPending: false };
      const html = markup(kit(null));
      const page = text(kit(null));
      expect(page).toContain(G.formUnreadable);
      expect(page).not.toContain("sign-in required");
      expect(buttonAttributes(html, A.retry)).not.toBeNull();
      expect(buttonAttributes(html, A.placeOrder)).toBeNull();
    }
  });

  test("an answer the form cannot draw: the step's sentence and a retry, never today's button", () => {
    grantForm.current = { data: { ...SERVED_FORM, schema: "another" }, error: null, isPending: false };
    const html = markup(kit(null));
    expect(text(kit(null))).toContain(G.formUnreadable);
    expect(buttonAttributes(html, A.placeOrder)).toBeNull();
    expect(buttonAttributes(html, G.place)).toBeNull();
  });

  test("a live draft wins over a served form: it is offered, with today's words, and the form is not drawn", () => {
    grantForm.current = { data: SERVED_FORM, error: null, isPending: false };
    const page = text(kit(null, [draft(2 * HOUR + 60_000)]));
    expect(page).toContain("Continue with the order placed 2 hours ago");
    expect(count(page, A.title)).toBe(1);
    for (const label of formLabels) expect(page).not.toContain(label);
  });
});

describe("the October agreement's header, before and after the order (A4)", () => {
  test("takesGrant false and today's agreement: today's title once, introBefore before the order, introAfter after it", () => {
    const before = text(kit(null));
    expect(count(before, A.title)).toBe(1);
    expect(before).toContain(A.introBefore);
    expect(before).not.toContain(A.introAfter);
    const a = agreement();
    read.current = { data: a, error: null };
    const after = text(kit(draftOf(a, HOUR)));
    expect(count(after, A.title)).toBe(1);
    expect(after).toContain(A.introAfter);
    expect(after).not.toContain(A.introBefore);
  });
});

describe("choose again: a draft adopted in words, not yet adopted", () => {
  const G = A.grant;

  test("shown under the agreement: the line, then the button; its confirmation not yet", () => {
    const a = inWords({ guardianNotice: null });
    read.current = { data: a, error: null };
    const html = markup(kit(draftOf(a, HOUR)));
    const page = text(kit(draftOf(a, HOUR)));
    expect(page).toContain(G.chooseAgainIntro);
    expect(buttonAttributes(html, G.chooseAgain)).not.toBeNull();
    expect(page).not.toContain(G.chooseAgainConfirm);
    expect(html.indexOf(G.chooseAgainIntro)).toBeGreaterThan(html.indexOf(`>${A.adopt}<`));
    expect(html.indexOf(`>${G.chooseAgain}<`)).toBeGreaterThan(html.indexOf(G.chooseAgainIntro));
  });

  test("not for an order already adopted", () => {
    const a = inWords();
    read.current = { data: a, error: null };
    const order = { ...draftOf(a, HOUR), adoptedAt: 1_796_000_000 } as LegalBodyOrderView;
    const page = text(kit(order));
    expect(page).not.toContain(G.chooseAgainIntro);
    expect(page).not.toContain(G.chooseAgain);
  });

  test("never for an agreement of today's kind", () => {
    for (const a of [agreement(), agreement(TERMS, { guardianNotice: GUARDIAN_NOTICE })]) {
      read.current = { data: a, error: null };
      const page = text(kit(draftOf(a, HOUR)));
      expect(page).not.toContain(G.chooseAgainIntro);
      expect(page).not.toContain(G.chooseAgain);
    }
  });

  test("not while the agreement is read, or for one that does not check", () => {
    for (const state of [
      { data: undefined, error: null },
      { data: { ...inWords(), termsDoc: `${CHARTER_TERMS}!` }, error: null },
    ]) {
      read.current = state;
      expect(text(kit(draftOf(inWords(), HOUR)))).not.toContain(G.chooseAgain);
    }
  });
});

describe("Continue, when the thread does not name the order yet", () => {
  const html = (canContinue: boolean) => {
    const a = agreement();
    return renderToString(
      createElement(CheckedAgreement, {
        agreement: a,
        order: draftOf(a, HOUR),
        sessionAddress: GUARDIAN,
        canContinue,
        onContinue: vi.fn(),
        onAbandoned: vi.fn(),
        onNoticeOutdated: vi.fn(),
        onNoticeContinued: vi.fn(),
      }),
    );
  };

  test("a line under the button says why it cannot be pressed", () => {
    const out = html(false);
    expect(buttonAttributes(out, A.continue)).toContain("disabled");
    expect(out.replace(/&#x27;/g, "'")).toContain(A.cannotContinue);
  });

  test("no such line when the thread names the order", () => {
    expect(html(true).replace(/&#x27;/g, "'")).not.toContain(A.cannotContinue);
  });
});

describe("the Guardian's notice before the signature", () => {
  const NOTICE = {
    id: "guardian-privacy-notice",
    version: "2026-12-draft-2",
    status: "draft" as const,
    text: "# Before you sign: what we hold about you\n\nThis notice is for you in person, as the Guardian.",
  };

  const html = (a: LegalBodyAgreement, order: LegalBodyOrderView) =>
    renderToString(
      createElement(CheckedAgreement, {
        agreement: a,
        order,
        sessionAddress: GUARDIAN,
        canContinue: true,
        onContinue: vi.fn(),
        onAbandoned: vi.fn(),
        onNoticeOutdated: vi.fn(),
        onNoticeContinued: vi.fn(),
      }),
    );
  const labels = (out: string) =>
    [...out.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) =>
      m[1].replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim(),
    );

  test("carried by the answer: the notice in a box that scrolls, and Continue before the signature", () => {
    const a = agreement(TERMS, { guardianNotice: NOTICE });
    const out = html(a, draftOf(a, HOUR));
    const page = out.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
    expect(page).toContain(A.guardianNoticeHeading);
    expect(page).toContain("Before you sign: what we hold about you");
    expect(page).not.toContain("# Before you sign");
    expect(out).toMatch(/<h3[^>]*>Before you sign: what we hold about you<\/h3>/);
    expect(page).toContain("This notice is for you in person, as the Guardian.");
    expect(page).toContain("2026-12-draft-2");
    expect(out).toMatch(/overflow-y-auto[^>]*>(?:(?!<\/div>)[\s\S])*Before you sign/);
    // One way on: the notice's Continue. The signature is not offered until it is pressed.
    expect(labels(out)).toEqual([A.guardianNoticeContinue]);
    expect(labels(out)).not.toContain(A.adopt);
  });

  test("not carried, or null: no notice, and the signature offered as before", () => {
    for (const a of [agreement(), agreement(TERMS, { guardianNotice: null })]) {
      const out = html(a, draftOf(a, HOUR));
      expect(out).not.toContain("Before you sign");
      expect(out).not.toContain(A.guardianNoticeHeading.replace(/'/g, "&#x27;"));
      expect(labels(out)).toEqual([A.adopt, A.continue]);
    }
  });

  test("an order already adopted: no notice to read, Continue as before", () => {
    const a = agreement(TERMS, { guardianNotice: NOTICE });
    const order = { ...draftOf(a, HOUR), adoptedAt: 1_796_000_000 } as LegalBodyOrderView;
    const out = html(a, order);
    expect(out).not.toContain("Before you sign");
    expect(labels(out)).toEqual([A.continue]);
  });

  test("rendering asks nothing of the doors", () => {
    calls.requests = 0;
    const a = agreement(TERMS, { guardianNotice: NOTICE });
    html(a, draftOf(a, HOUR));
    expect(calls.requests).toBe(0);
  });
});

describe("the notice by email before the signature", () => {
  const E = A.email;
  const cardLabels = [E.heading, E.intro, E.fieldLabel, E.record, E.send, E.checksItself, E.notYet];
  const answered = (data: GrantSafetyView) => ({ data, error: null, isPending: false });

  test("an order of today's kind: the two reads are called with enabled false, and no card is in the markup", () => {
    for (const a of [agreement(), agreement(TERMS, { guardianNotice: GUARDIAN_NOTICE })]) {
      safety.calls = [];
      safety.emailCalls = [];
      read.current = { data: a, error: null };
      const order = draftOf(a, HOUR);
      const html = markup(kit(order));
      expect(safety.calls.length).toBeGreaterThan(0);
      for (const call of safety.calls)
        expect(call).toEqual({ id: order.id, options: { enabled: false, pollUntilMs: null } });
      expect(safety.emailCalls.length).toBeGreaterThan(0);
      for (const call of safety.emailCalls) expect(call).toEqual({ orderId: order.id, enabled: false });
      const page = text(kit(order));
      for (const label of cardLabels) expect(page).not.toContain(label);
      expect(html).not.toContain('type="email"');
    }
  });

  test("an order of today's kind: the adopt button as today, closed until the draft is read", () => {
    const a = agreement();
    read.current = { data: a, error: null };
    const adopt = buttonAttributes(markup(kit(draftOf(a, HOUR))), A.adopt);
    expect(adopt).not.toBeNull();
    expect(adopt).toMatch(/\sdisabled=""/);
  });

  test("in words, not yet adopted: both reads are enabled for this order, with no wait started", () => {
    const a = inWords({ guardianNotice: null });
    read.current = { data: a, error: null };
    const order = draftOf(a, HOUR);
    markup(kit(order));
    expect(safety.calls.length).toBeGreaterThan(0);
    for (const call of safety.calls)
      expect(call).toEqual({ id: order.id, options: { enabled: true, pollUntilMs: null } });
    for (const call of safety.emailCalls) expect(call).toEqual({ orderId: order.id, enabled: true });
  });

  test("in words, already adopted: neither read is enabled", () => {
    const a = inWords();
    read.current = { data: a, error: null };
    markup(kit({ ...draftOf(a, HOUR), adoptedAt: 1_796_000_000 } as LegalBodyOrderView));
    for (const call of safety.calls) expect(call.options.enabled).toBe(false);
    for (const call of safety.emailCalls) expect(call.enabled).toBe(false);
  });

  test("in words with the notice not sent, on a first render: the adopt button is closed, the draft being unread (which step opens it is `beforeSignature`'s table)", () => {
    const a = inWords({ guardianNotice: null });
    read.current = { data: a, error: null };
    for (const data of [
      safetyView({ notice: { address: "missing" } }),
      safetyView(),
      safetyView({ notice: { status: "queued" } }),
      safetyView({ notice: { status: "failed" } }),
    ]) {
      safety.current = answered(data);
      const adopt = buttonAttributes(markup(kit(draftOf(a, HOUR))), A.adopt);
      expect(adopt).not.toBeNull();
      expect(adopt).toMatch(/\sdisabled=""/);
    }
  });

  test("in words with the notice sent, on a first render: the adopt button is the same as today's agreement's, both closed while the draft is unread", () => {
    const today = agreement();
    read.current = { data: today, error: null };
    const todays = buttonAttributes(markup(kit(draftOf(today, HOUR))), A.adopt);
    const a = inWords({ guardianNotice: null });
    read.current = { data: a, error: null };
    safety.current = answered(safetyView({ ready: true, notice: { status: "sent", sentAt: 1_796_000_000 } }));
    expect(buttonAttributes(markup(kit(draftOf(a, HOUR))), A.adopt)).toBe(todays);
  });

  test("in words on a deployment that does not require the notice, on a first render: the adopt button is the same as today's agreement's", () => {
    const today = agreement();
    read.current = { data: today, error: null };
    const todays = buttonAttributes(markup(kit(draftOf(today, HOUR))), A.adopt);
    const a = inWords({ guardianNotice: null });
    read.current = { data: a, error: null };
    safety.current = answered(safetyView({ ready: true, notice: { required: false, status: "skipped" } }));
    expect(buttonAttributes(markup(kit(draftOf(a, HOUR))), A.adopt)).toBe(todays);
  });

  test("the card waits for the draft to be read: not in the first markup, whatever the steps say", () => {
    const a = inWords({ guardianNotice: null });
    read.current = { data: a, error: null };
    safety.email = { email: null, recordedAt: null, alsoNotifiedUntil: null, proposed: "made-up@example.test" };
    for (const data of [safetyView({ notice: { address: "missing" } }), safetyView(), safetyView({ notice: { status: "queued" } })]) {
      safety.current = answered(data);
      const html = markup(kit(draftOf(a, HOUR)));
      expect(html).not.toContain('type="email"');
      for (const label of cardLabels) expect(text(kit(draftOf(a, HOUR)))).not.toContain(label);
      expect(html).not.toContain("made-up@example.test");
    }
  });

  test("each version of the Guardian's notice, rendered through the order: shown with its Continue, and no adopt button", () => {
    for (const version of [GUARDIAN_NOTICE.version, "2026-12-draft-3"]) {
      const a = inWords({ guardianNotice: { ...GUARDIAN_NOTICE, version, text: `A made-up notice, ${version}.` } });
      read.current = { data: a, error: null };
      safety.current = answered(safetyView({ ready: true, notice: { status: "sent", sentAt: 1_796_000_000 } }));
      const html = markup(kit(draftOf(a, HOUR)));
      expect(html).toContain(`A made-up notice, ${version}.`);
      expect(buttonAttributes(html, A.guardianNoticeContinue)).not.toBeNull();
      expect(buttonAttributes(html, A.adopt)).toBeNull();
    }
  });
});

/**
 * Where the presence check in World App is also required, the step renders on the same reads: its
 * card, like the email card, waits for the draft to be read, so a first render never shows it nor
 * runs its two requests; the adopt button stays closed; nothing is sent and no effect registered.
 * Which step opens the button once the draft is read is `signatureGate`'s, with its own table.
 */
describe("the presence check before the signature", () => {
  const P = A.presence;
  const presence = (over: Partial<GrantSafetyView["presence"]>): GrantSafetyView["presence"] => ({
    required: true,
    enrolled: true,
    admitted: false,
    status: "none",
    passedAt: null,
    validUntil: null,
    ...over,
  });

  test("required, on every status: on a first render no presence card, the adopt button closed, and nothing sent", () => {
    const a = inWords({ guardianNotice: null });
    read.current = { data: a, error: null };
    safety.email = { email: "guardian@example.test", recordedAt: 1_796_000_000, alsoNotifiedUntil: null, proposed: null };
    calls.requests = 0;
    calls.effects = 0;
    for (const data of [
      { ...safetyView(), presence: presence({}) },
      { ...safetyView(), presence: presence({ enrolled: false }) },
      { ...safetyView(), presence: presence({ enrolled: false, admitted: true }) },
      { ...safetyView(), presence: presence({ status: "pending" }) },
      { ...safetyView({ notice: { status: "sent", sentAt: 1_796_000_000 } }), presence: presence({ status: "expired", passedAt: 1_796_000_040, validUntil: 1_796_000_940 }) },
      { ...safetyView({ ready: true, notice: { status: "sent", sentAt: 1_796_000_000 } }), presence: presence({ status: "passed", passedAt: 1_796_000_040, validUntil: 1_796_000_940 }) },
    ]) {
      safety.current = { data, error: null, isPending: false };
      const html = markup(kit(draftOf(a, HOUR)));
      const page = text(kit(draftOf(a, HOUR)));
      for (const label of [
        P.heading,
        P.intro,
        P.start,
        P.notEnrolled,
        P.headingAdmitted,
        P.introAdmitted,
        P.addressFirstAdmitted,
      ])
        expect(page).not.toContain(label);
      const adopt = buttonAttributes(html, A.adopt);
      expect(adopt).not.toBeNull();
      expect(adopt).toMatch(/\sdisabled=""/);
    }
    expect(calls.requests).toBe(0);
    expect(calls.effects).toBe(0);
  });
});
