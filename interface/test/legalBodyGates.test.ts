/**
 * The doors in front of the legal-body flow, decided as data: whether the deployment offers the
 * flow at all, whether the wallet is signed in and can be the guardian, whether a person is on
 * record, and what the screens around them say. The screens only render these answers.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test, vi } from "vitest";

vi.mock("@/components/onboarding/AuthProvider", () => ({
  useAuth: () => ({ session: null, ensureSession: async () => ({ token: "t" }) }),
}));

import { useLegalBodyConfig } from "@/lib/api/legalBodyHooks";
import { apiKeys } from "@/lib/api/keys";
import {
  ApiError,
  type AccountAccessView,
  type GuardianIdentityView,
  type LegalBodyConfig,
  type PublicConfig,
} from "@/lib/api/types";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";
import {
  accessBannerLines,
  accessBlocks,
  accessListOn,
  addressAfterContinue,
  anySignInRequired,
  arrivalGateView,
  bannerLines,
  gateViewAfterSignIn,
  humanErrorSentence,
  humanStepView,
  identityBlocksGate,
  isSignInRequired,
  legalBodyDoor,
  legalBodyGate,
  ordersRefusedForWorldId,
  reviewBannerLines,
  signInStepState,
  type CodeRead,
  type SignInStepState,
} from "@/lib/legalBody/gates";
import type { WorldIdGateState } from "@/lib/legalBody/worldIdGate";

type AvailableConfig = Extract<LegalBodyConfig, { available: true }>;

const available = (over: Partial<AvailableConfig> = {}): AvailableConfig => ({
  available: true,
  declarations: true,
  statements: true,
  environment: "sandbox",
  chainId: 5042002,
  identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
  factory: "0x069f4ADEabcBEd3ffFe2cB6Aaf9e7a66E8731456",
  gasSeedOffered: false,
  paymentRequired: false,
  linkTtl: { min: 600, max: 85_800, default: 3_600 },
  ...over,
});

/** A `/config` answer from a backend that serves no `legalBodies` field. */
const OLDER_CONFIG: PublicConfig = {
  walletProviderDefault: "circle",
  circleCustodyAvailable: true,
};

const GATE = LEGAL_BODY_COPY.door.notOffered;

describe("legalBodyDoor", () => {
  test("loading: nothing yet, no flow", () => {
    expect(legalBodyDoor({ status: "loading", config: null })).toEqual({ kind: "loading" });
  });

  test("a failed read: the retry, no flow", () => {
    expect(legalBodyDoor({ status: "error", config: null })).toEqual({
      kind: "error",
      sentence: LEGAL_BODY_COPY.door.unreadable,
    });
  });

  test("available false: the gate sentence, no flow", () => {
    expect(legalBodyDoor({ status: "ready", config: { available: false } })).toEqual({
      kind: "closed",
      sentence: GATE,
    });
  });

  test("a config without legalBodies offers no door: the gate sentence, and no flow", () => {
    expect(legalBodyDoor({ status: "ready", config: OLDER_CONFIG.legalBodies })).toEqual({
      kind: "closed",
      sentence: GATE,
    });
  });

  test("available: the flow, with the deployment's facts", () => {
    const config = available({ declarations: false });
    expect(legalBodyDoor({ status: "ready", config })).toEqual({ kind: "open", config });
  });

  test("through the real hook: a /config without legalBodies offers no door", () => {
    const client = new QueryClient();
    client.setQueryData(apiKeys.publicConfig(), OLDER_CONFIG);
    function Probe() {
      const door = legalBodyDoor(useLegalBodyConfig());
      return createElement("p", null, door.kind === "closed" ? door.sentence : door.kind);
    }
    const out = renderToString(createElement(QueryClientProvider, { client }, createElement(Probe)));
    expect(out).toContain(GATE);
    expect(out).not.toContain("open");
  });
});

describe("isSignInRequired", () => {
  test("the hooks' refusal without a session, and the server's 401, both mean sign in", () => {
    expect(isSignInRequired(new ApiError(401, { code: "unauthorized", message: "sign-in required" }))).toBe(true);
    expect(isSignInRequired(new ApiError(401, { code: "unauthorized", message: "token expired" }))).toBe(true);
  });

  test("anything else is the step's own failure", () => {
    expect(isSignInRequired(new ApiError(403, { code: "guardian_not_verified", message: "x" }))).toBe(false);
    expect(isSignInRequired(new Error("unauthorized"))).toBe(false);
    expect(isSignInRequired(null)).toBe(false);
    expect(isSignInRequired({ code: "unauthorized" })).toBe(false);
  });

  test("anySignInRequired looks at every read", () => {
    const refused = new ApiError(401, { code: "unauthorized", message: "sign-in required" });
    expect(anySignInRequired([null, undefined, new Error("offline"), refused])).toBe(true);
    expect(anySignInRequired([null, new Error("offline")])).toBe(false);
    expect(anySignInRequired([])).toBe(false);
  });
});

describe("signInStepState", () => {
  const KEY: CodeRead = { status: "success", data: null };
  const EMPTY: CodeRead = { status: "success", data: "0x" };
  /** `0xef0100` and a 20-byte delegate address: 23 bytes. */
  const DELEGATED: CodeRead = { status: "success", data: `0xef0100${"0".repeat(36)}beef` };
  const CONTRACT: CodeRead = { status: "success", data: "0x6080604052348015600f57600080fd5b50" };
  const PENDING: CodeRead = { status: "pending", data: undefined };
  const FAILED: CodeRead = { status: "error", data: undefined };

  const rows: [string, Parameters<typeof signInStepState>[0], SignInStepState][] = [
    ["no session", { hasSession: false, attempt: null, expired: false, code: KEY }, "sign_in"],
    ["a session while a connect is under way", { hasSession: true, attempt: "connecting", expired: false, code: KEY }, "sign_in"],
    ["a session after a failed attempt", { hasSession: true, attempt: "error", expired: false, code: KEY }, "sign_in"],
    ["a session the server no longer accepts", { hasSession: true, attempt: null, expired: true, code: KEY }, "expired"],
    ["the wallet's code still being read", { hasSession: true, attempt: null, expired: false, code: PENDING }, "checking"],
    ["the wallet's code could not be read", { hasSession: true, attempt: null, expired: false, code: FAILED }, "check_failed"],
    ["a plain key", { hasSession: true, attempt: null, expired: false, code: KEY }, "ready"],
    ["a plain key read as 0x", { hasSession: true, attempt: null, expired: false, code: EMPTY }, "ready"],
    ["a key delegated under EIP-7702 still signs as a key", { hasSession: true, attempt: null, expired: false, code: DELEGATED }, "ready"],
    ["a smart account: a stop", { hasSession: true, attempt: null, expired: false, code: CONTRACT }, "smart_account"],
  ];

  test.each(rows)("%s", (_name, input, state) => {
    expect(signInStepState(input)).toBe(state);
  });
});

describe("legalBodyGate", () => {
  const accepted: WorldIdGateState = { kind: "accepted", credential: "orb" };
  const refused: WorldIdGateState = { kind: "not_accepted", credential: "waiver" };

  test("sign-in first: anything but ready stays on it", () => {
    for (const signIn of ["sign_in", "expired", "checking", "check_failed", "smart_account"] as const) {
      expect(legalBodyGate({ signIn, human: accepted, view: null })).toBe("signin");
    }
  });

  test("signed in, a person not accepted: the human gate", () => {
    for (const human of [
      refused,
      { kind: "loading" },
      { kind: "error" },
      { kind: "unavailable" },
      { kind: "verify", required: true },
    ] as WorldIdGateState[]) {
      expect(legalBodyGate({ signIn: "ready", human, view: null })).toBe("human");
    }
  });

  test("both passed: the flow, so a reload lands on the thread's own step", () => {
    expect(legalBodyGate({ signIn: "ready", human: accepted, view: null })).toBe("flow");
  });

  test("an orders list refused for World ID is the 403 of a missing or waived record", () => {
    expect(
      ordersRefusedForWorldId(
        new ApiError(403, {
          code: "guardian_not_verified",
          message: "the guardian must complete World ID verification first",
        }),
      ),
    ).toBe(true);
    expect(
      ordersRefusedForWorldId(
        new ApiError(403, {
          code: "waiver_not_accepted",
          message: "a waiver does not count",
        }),
      ),
    ).toBe(true);
    expect(
      ordersRefusedForWorldId(new ApiError(401, { code: "unauthorized", message: "sign in" })),
    ).toBe(false);
    expect(ordersRefusedForWorldId(new Error("network"))).toBe(false);
  });

  test("a World ID skip for now lets the person on, and an identity record still holds", () => {
    expect(
      legalBodyGate({
        signIn: "ready",
        human: { kind: "verify", required: true },
        view: null,
        worldIdSkipped: true,
      }),
    ).toBe("flow");
    expect(
      legalBodyGate({
        signIn: "ready",
        human: { kind: "verify", required: true },
        view: null,
        worldIdSkipped: true,
        identityBlocks: true,
      }),
    ).toBe("human");
  });

  test("a person who went back to a gate stays on it until Continue", () => {
    expect(legalBodyGate({ signIn: "ready", human: accepted, view: "signin" })).toBe("signin");
    expect(legalBodyGate({ signIn: "ready", human: accepted, view: "human" })).toBe("human");
  });

  test("an identity record that is required and not verified holds the human step", () => {
    expect(
      legalBodyGate({
        signIn: "ready",
        human: accepted,
        view: null,
        identityBlocks: true,
      }),
    ).toBe("human");
  });

  test("a verified identity record, and a deployment that does not require one, go on", () => {
    expect(legalBodyGate({ signIn: "ready", human: accepted, view: null, identityBlocks: false })).toBe(
      "flow",
    );
    expect(legalBodyGate({ signIn: "ready", human: accepted, view: null })).toBe("flow");
  });

  test("going back to the human gate never skips sign-in", () => {
    expect(legalBodyGate({ signIn: "expired", human: accepted, view: "human" })).toBe("signin");
  });
});

describe("the access list", () => {
  const A = LEGAL_BODY_COPY.access;
  const BLOCKED: AccountAccessView = { required: true, listed: false };
  const LISTED: AccountAccessView = { required: true, listed: true };
  const NOT_REQUIRED: AccountAccessView = { required: false, listed: true };

  test("accessBlocks is true only for { required: true, listed: false }", () => {
    expect(accessBlocks(BLOCKED)).toBe(true);
    expect(accessBlocks(undefined)).toBe(false);
    expect(accessBlocks(null)).toBe(false);
    expect(accessBlocks(NOT_REQUIRED)).toBe(false);
    expect(accessBlocks({ required: false, listed: false })).toBe(false);
    expect(accessBlocks(LISTED)).toBe(false);
  });

  test("accessListOn: the deployment's switch as /config says it, an absent key read as false", () => {
    expect(accessListOn(available({ accessListRequired: true }))).toBe(true);
    expect(accessListOn(available({ accessListRequired: false }))).toBe(false);
    expect(accessListOn(available())).toBe(false);
    expect(accessListOn({ available: false })).toBe(false);
    expect(accessListOn(OLDER_CONFIG.legalBodies)).toBe(false);
    expect(accessListOn(null)).toBe(false);
  });

  test("accessBannerLines: notListed for a blocked account, signed in", () => {
    for (const configRequired of [true, false])
      expect(accessBannerLines({ configRequired, signedIn: true, access: BLOCKED })).toEqual([
        A.notListed,
      ]);
  });

  test("accessBannerLines: byInvitation before sign-in where configRequired", () => {
    expect(accessBannerLines({ configRequired: true, signedIn: false, access: null })).toEqual([
      A.byInvitation,
    ]);
  });

  test("accessBannerLines: none before sign-in where not required, none while /me is not read yet, none for a listed account", () => {
    expect(accessBannerLines({ configRequired: false, signedIn: false, access: null })).toEqual([]);
    expect(accessBannerLines({ configRequired: true, signedIn: true, access: undefined })).toEqual([]);
    expect(accessBannerLines({ configRequired: true, signedIn: true, access: null })).toEqual([]);
    expect(accessBannerLines({ configRequired: true, signedIn: true, access: LISTED })).toEqual([]);
    expect(
      accessBannerLines({ configRequired: false, signedIn: true, access: NOT_REQUIRED }),
    ).toEqual([]);
  });
});

describe("the return from the identity check", () => {
  // Review Focus 2: a person comes back to a tab with no session, or to a session that ended.
  test("back from the check: the human step is held on screen, after the sign-in step when there was one", () => {
    expect(arrivalGateView({ engaged: false, returned: true })).toBe("human");
    expect(arrivalGateView({ engaged: true, returned: true })).toBe("signin");
    expect(arrivalGateView({ engaged: false, returned: false })).toBeNull();
    expect(gateViewAfterSignIn(true)).toBe("human");
    expect(gateViewAfterSignIn(false)).toBeNull();
    const human: WorldIdGateState = { kind: "accepted", credential: "orb" };
    expect(
      legalBodyGate({
        signIn: "ready",
        human,
        view: arrivalGateView({ engaged: false, returned: true }),
        identityBlocks: false,
      }),
    ).toBe("human");
    expect(legalBodyGate({ signIn: "expired", human, view: "human", identityBlocks: false })).toBe(
      "signin",
    );
  });

  test("a person who signed in on this page and did not come back from the check: the sign-in step, as before", () => {
    expect(arrivalGateView({ engaged: true, returned: false })).toBe("signin");
  });

  test("the flag leaves the address on the human step's Continue, where the return is spent, and every other part stays", () => {
    expect(addressAfterContinue({ returned: true, path: "/start", search: "?identityCheck=returned" })).toBe(
      "/start",
    );
    expect(
      addressAfterContinue({
        returned: true,
        path: "/legal-body",
        search: "?order=o_1&identityCheck=returned",
      }),
    ).toBe("/legal-body?order=o_1");
    expect(
      addressAfterContinue({ returned: true, path: "/start", search: "?path=declare&identityCheck=returned" }),
    ).toBe("/start?path=declare");
    // No return, or one already spent: the address is left alone.
    expect(addressAfterContinue({ returned: false, path: "/start", search: "?path=declare" })).toBeNull();
    expect(addressAfterContinue({ returned: false, path: "/legal-body", search: "" })).toBeNull();
  });
});

describe("humanStepView", () => {
  test("loading: the reading line, no button", () => {
    expect(humanStepView({ kind: "loading" })).toEqual({
      title: "ask",
      line: "checking",
      points: false,
      verify: false,
      continue: false,
      retry: false,
    });
  });

  test("no World ID on this deployment: its sentence and no button", () => {
    for (const state of [{ kind: "unavailable" }, { kind: "skip" }] as WorldIdGateState[]) {
      expect(humanStepView(state)).toEqual({
        title: "ask",
        line: "unavailable",
        points: false,
        verify: false,
        continue: false,
        retry: false,
        });
    }
  });

  test("a failed read: its sentence and a retry", () => {
    expect(humanStepView({ kind: "error" })).toMatchObject({ line: "unreadable", retry: true, verify: false, continue: false });
  });

  test("nobody on record: the points and Verify", () => {
    expect(humanStepView({ kind: "verify", required: true })).toEqual({
      title: "ask",
      line: null,
      points: true,
      verify: true,
      continue: false,
      retry: false,
    });
  });

  test("a record this product refuses: the record line, the points and Verify, never Continue", () => {
    expect(humanStepView({ kind: "not_accepted", credential: "waiver" })).toEqual({
      title: "ask",
      line: "record",
      points: true,
      verify: true,
      continue: false,
      retry: false,
    });
  });

  test("accepted: the record and Continue", () => {
    expect(humanStepView({ kind: "accepted", credential: "orb" })).toEqual({
      title: "accepted",
      line: "record",
      points: false,
      verify: false,
      continue: true,
      retry: false,
    });
  });

  test("with a blocked account: no points, no Verify, no Continue and no line for verify and not_accepted", () => {
    const blocked: AccountAccessView = { required: true, listed: false };
    const nothing = {
      title: "ask",
      line: null,
      points: false,
      verify: false,
      continue: false,
      retry: false,
    };
    expect(humanStepView({ kind: "verify", required: true }, null, blocked)).toEqual(nothing);
    expect(humanStepView({ kind: "not_accepted", credential: "waiver" }, null, blocked)).toEqual(nothing);
  });

  test("with a blocked account: accepted, loading, error and unavailable are as they are", () => {
    const blocked: AccountAccessView = { required: true, listed: false };
    for (const state of [
      { kind: "accepted", credential: "orb" },
      { kind: "loading" },
      { kind: "error" },
      { kind: "unavailable" },
      { kind: "skip" },
    ] as WorldIdGateState[]) {
      expect(humanStepView(state, null, blocked)).toEqual(humanStepView(state));
    }
    // A removed person whose World ID is on record goes on to what they made.
    expect(humanStepView({ kind: "accepted", credential: "orb" }, null, blocked).continue).toBe(true);
    // A record that is not verified still holds Continue on an accepted World ID, while a door is
    // ahead, as for any account.
    const notVerified: GuardianIdentityView = { required: true, state: "none" };
    expect(humanStepView({ kind: "accepted", credential: "orb" }, notVerified, blocked).continue).toBe(false);
  });

  test("a listed account, and a /me with no block, see the step as before", () => {
    const views: (AccountAccessView | null | undefined)[] = [
      { required: true, listed: true },
      { required: false, listed: true },
      undefined,
      null,
    ];
    for (const access of views) {
      expect(humanStepView({ kind: "verify", required: true }, null, access)).toEqual(
        humanStepView({ kind: "verify", required: true }),
      );
      expect(humanStepView({ kind: "not_accepted", credential: "waiver" }, null, access)).toEqual(
        humanStepView({ kind: "not_accepted", credential: "waiver" }),
      );
    }
  });

  test("the identity check: optional on the testnet, and on mainnet no Continue until it counts", () => {
    const accepted: WorldIdGateState = { kind: "accepted", credential: "orb" };
    expect(humanStepView(accepted, { required: false, automatic: true, state: "none" }).continue).toBe(true);
    expect(humanStepView(accepted, { required: true, automatic: true, state: "pending" }).continue).toBe(false);
    expect(humanStepView(accepted, { required: true, automatic: true, state: "verified" }).continue).toBe(true);
    expect(identityBlocksGate({ required: false, automatic: true, state: "none" })).toBe(false);
    expect(identityBlocksGate({ required: true, automatic: true, state: "needs_review" })).toBe(true);
    expect(identityBlocksGate({ required: true, automatic: true, state: "verified" })).toBe(false);
  });

  test("an identity record holds Continue only while a door that reads it is still ahead", () => {
    const accepted: WorldIdGateState = { kind: "accepted", credential: "orb" };
    // The server reads the record where a company or an order is created, and nowhere after: a
    // thread that names an order is past those doors, so a record that expired or was revoked
    // never keeps the Guardian off it.
    for (const state of ["none", "pending", "failed", "needs_review", "expired", "revoked"] as const) {
      const record: GuardianIdentityView = { required: true, automatic: true, state };
      expect(humanStepView(accepted, record, null, true).continue).toBe(false);
      expect(humanStepView(accepted, record, null, false).continue).toBe(true);
    }
    // Left out, the door is ahead: the step holds, as on a page with no thread yet.
    expect(humanStepView(accepted, { required: true, automatic: true, state: "expired" }).continue).toBe(false);
    // A verified record, or a deployment that does not require one, never holds it.
    for (const doorAhead of [true, false]) {
      expect(humanStepView(accepted, { required: true, automatic: true, state: "verified" }, null, doorAhead).continue).toBe(true);
      expect(humanStepView(accepted, { required: false, automatic: true, state: "none" }, null, doorAhead).continue).toBe(true);
    }
    // Nothing else of the view moves with it.
    const expired: GuardianIdentityView = { required: true, automatic: true, state: "expired" };
    expect(humanStepView(accepted, expired, null, false)).toEqual({ ...humanStepView(accepted, expired), continue: true });
  });
});

describe("humanErrorSentence", () => {
  const W = LEGAL_BODY_COPY.human.worldErrors;

  test("no error, no sentence", () => {
    expect(humanErrorSentence(null)).toBeNull();
  });

  test("World's own refusals in plain words", () => {
    expect(humanErrorSentence("world:nullifier_replayed")).toBe(W.sameHuman);
    expect(humanErrorSentence("world:max_verifications_reached")).toBe(W.sameHuman);
    expect(humanErrorSentence("world:user_rejected")).toBe(W.dismissed);
    expect(humanErrorSentence("world:verification_rejected")).toBe(W.dismissed);
  });

  test("any other World code is named, not hidden", () => {
    const s = humanErrorSentence("world:connection_failed");
    expect(s).toContain("connection_failed");
    expect(s).not.toContain("{code}");
  });

  test("the API's own sentence is shown as served", () => {
    expect(humanErrorSentence("World ID verification is not configured.")).toBe(
      "World ID verification is not configured.",
    );
  });
});

describe("bannerLines", () => {
  test("sandbox without payment: the banner and the one money sentence", () => {
    expect(bannerLines(available())).toEqual([
      LEGAL_BODY_COPY.sandbox.banner,
      LEGAL_BODY_COPY.sandbox.noPaymentStep,
    ]);
  });

  test("sandbox that charges: the banner, and nothing about money", () => {
    expect(bannerLines(available({ paymentRequired: true }))).toEqual([LEGAL_BODY_COPY.sandbox.banner]);
  });

  test("production: no banner, and no money sentence about a testnet", () => {
    expect(bannerLines(available({ environment: "production" }))).toEqual([]);
    expect(bannerLines(available({ environment: "production", paymentRequired: true }))).toEqual([]);
  });
});

describe("reviewBannerLines", () => {
  const R = LEGAL_BODY_COPY.review;

  test("no review, or none open: no line", () => {
    expect(reviewBannerLines(undefined)).toEqual([]);
    expect(reviewBannerLines(null)).toEqual([]);
    expect(reviewBannerLines({ state: "none" })).toEqual([]);
  });

  test("under review: the one line that says so", () => {
    expect(reviewBannerLines({ state: "under_review" })).toEqual([R.under_review]);
  });

  test("not served: the one line that says so", () => {
    expect(reviewBannerLines({ state: "not_served" })).toEqual([R.not_served]);
  });

  test.each([
    ["an inherited name", { state: "constructor" }],
    ["another inherited name", { state: "toString" }],
    ["no state", {}],
    ["a state that is not a string", { state: 1 }],
    ["the bare string", "under_review"],
  ])("a state this build does not know (%s): no line", (_label, review) => {
    expect(reviewBannerLines(review as never)).toEqual([]);
  });
});
