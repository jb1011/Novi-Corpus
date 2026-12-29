/**
 * The access list's line on "My agents" and on the human step, rendered as the server renders it.
 *
 * `/world-id/me` carries the account's `access` block. Where the deployment's list is on and this
 * account is not on it, every page in the agents shell shows the one sentence the server's doors
 * answer, and the human step offers no Verify (World ID is by invitation too). Where `/me` says
 * nothing of it (a listed account, a backend from before the list, a read that failed, no session),
 * the shell shows nothing more than before.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError, type AuthSession, type WorldIdMe } from "@/lib/api/types";

const state = vi.hoisted(() => ({
  session: null as AuthSession | null,
  me: { data: undefined as WorldIdMe | undefined, error: null as unknown },
}));

vi.mock("@/components/onboarding/AuthProvider", () => ({
  AuthProvider: ({ children }: { children: unknown }) => children,
  useAuth: () => ({
    session: state.session,
    address: state.session?.address,
    ensureSession: async () => state.session,
  }),
}));

vi.mock("@/lib/api/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/hooks")>()),
  useWorldIdMeQuery: () => ({
    data: state.me.data,
    error: state.me.error,
    refetch: async () => undefined,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/agents",
}));

import { AgentShell } from "@/components/agents/AgentShell";
import { AccessBanner } from "@/components/legalBody/AccessBanner";
import { HumanStep } from "@/components/legalBody/HumanStep";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";

const A = LEGAL_BODY_COPY.access;
const H = LEGAL_BODY_COPY.human;
const G = LEGAL_BODY_COPY.human.guardianIdentity;

const SESSION: AuthSession = {
  token: "t",
  address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  expiresAt: 0,
};

const BLOCKED = { required: true, listed: false };

/** What `renderToString` makes of a sentence: React escapes the apostrophe. */
function escaped(s: string): string {
  return s.replaceAll("'", "&#x27;");
}

/** A button's label as React renders it, so a sentence that contains the word does not count. */
const button = (label: string) => new RegExp(`<button[^>]*>(?:(?!</button>).)*${label}`, "s");

function shell(me: WorldIdMe | undefined, error: unknown = null): string {
  state.me = { data: me, error };
  return renderToString(createElement(AgentShell, null, createElement("p", null, "the page")));
}

function humanStep(me: WorldIdMe | undefined): string {
  state.me = { data: me, error: null };
  return renderToString(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(HumanStep, {
        onEngage: () => {},
        onContinue: () => {},
        onBack: () => {},
        returnPath: "/legal-body",
      }),
    ),
  );
}

beforeEach(() => {
  state.session = SESSION;
  state.me = { data: undefined, error: null };
});

describe("AccessBanner", () => {
  test("no line: nothing at all", () => {
    expect(renderToString(createElement(AccessBanner, { lines: [] }))).toBe("");
  });

  test("a line: the line, as a status", () => {
    const html = renderToString(createElement(AccessBanner, { lines: ["a line"] }));
    expect(html).toContain("a line");
    expect(html).toContain('role="status"');
  });
});

describe("the agents shell", () => {
  test("AgentShell shows notListed for a signed-in account with access { required: true, listed: false }", () => {
    const html = shell({ verified: false, required: true, access: BLOCKED });
    expect(html).toContain(escaped(A.notListed));
    expect(html).toContain("support@novicorpus.com");
    expect(html).toContain('role="status"');
    // Above the page, which is still rendered: what the account made stays reachable.
    expect(html).toContain("the page");
    expect(html.indexOf(escaped(A.notListed))).toBeLessThan(html.indexOf("the page"));
    // The before-sign-in line is the flow's only.
    expect(html).not.toContain(A.byInvitation);
  });

  test.each([
    ["a listed account", { verified: true, required: true, access: { required: true, listed: true } }],
    ["a deployment where the list is off", { verified: true, required: true, access: { required: false, listed: true } }],
    ["a /me with no block", { verified: true, required: true }],
  ] as [string, WorldIdMe][])("nothing for %s", (_name, me) => {
    const html = shell(me);
    expect(html).toContain("the page");
    expect(html).not.toContain(escaped(A.notListed));
    expect(html).not.toContain(A.byInvitation);
    expect(html).not.toContain('role="status"');
  });

  test("nothing for a failed read", () => {
    const html = shell(undefined, new ApiError(500, { code: "internal", message: "x" }));
    expect(html).toContain("the page");
    expect(html).not.toContain(escaped(A.notListed));
    expect(html).not.toContain('role="status"');
  });

  test("an account the list does not hold that is also under review: both lines, once each, access first, above the page", () => {
    const html = shell({ verified: false, required: true, access: BLOCKED, review: { state: "under_review" } });
    const access = escaped(A.notListed);
    const review = escaped(LEGAL_BODY_COPY.review.under_review);
    expect(html.split(access)).toHaveLength(2);
    expect(html.split(review)).toHaveLength(2);
    expect(html.split('role="status"')).toHaveLength(3);
    expect(html.indexOf(access)).toBeLessThan(html.indexOf(review));
    expect(html.indexOf(review)).toBeLessThan(html.indexOf("the page"));
  });

  test("nothing signed out, whatever a /me left in a cache says", () => {
    state.session = null;
    const html = shell({ verified: false, required: true, access: BLOCKED, review: { state: "under_review" } });
    expect(html).toContain("the page");
    expect(html).not.toContain(escaped(A.notListed));
    expect(html).not.toContain(A.byInvitation);
    expect(html).not.toContain('role="status"');
  });
});

describe("the human step", () => {
  test("HumanStep for a blocked account with no World ID renders no Verify button", () => {
    const html = humanStep({ verified: false, required: true, realHuman: false, access: BLOCKED });
    expect(html).not.toMatch(button(H.verify));
    expect(html).not.toMatch(button(H.continue));
    for (const point of H.points) expect(html).not.toContain(escaped(point));
    // Back stays: nothing on this step is a dead end.
    expect(html).toMatch(button(H.back));
  });

  test("the same account with a refused record: no Verify either", () => {
    const html = humanStep({ verified: true, required: true, credential: "waiver", realHuman: false, access: BLOCKED });
    expect(html).not.toMatch(button(H.verify));
    expect(html).not.toMatch(button(H.continue));
  });

  test("the same account with its World ID on record goes on to what it made: Continue", () => {
    const html = humanStep({ verified: true, required: true, credential: "orb", realHuman: true, access: BLOCKED });
    expect(html).toMatch(button(H.continue));
  });

  test("a blocked account with a required record not verified: no identity card, no promise of a check", () => {
    for (const record of ["none", "pending"] as const) {
      const html = humanStep({
        verified: false,
        required: true,
        realHuman: false,
        access: BLOCKED,
        identity: { required: true, state: record },
      });
      expect(html).not.toContain("An operator sends you the link by email");
      expect(html).not.toContain(G.title);
    }
  });

  test("a listed account with the same record: the identity card, as before", () => {
    const html = humanStep({
      verified: false,
      required: true,
      realHuman: false,
      access: { required: true, listed: true },
      identity: { required: true, state: "none" },
    });
    expect(html).toContain(G.title);
    expect(html).toContain("An operator sends you the link by email");
  });

  test("a listed account with no World ID: Verify, as before", () => {
    const html = humanStep({
      verified: false,
      required: true,
      realHuman: false,
      access: { required: true, listed: true },
    });
    expect(html).toMatch(button(H.verify));
  });
});
