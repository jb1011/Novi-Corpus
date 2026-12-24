/**
 * The auth gate's hydration contract, from the server side.
 *
 * The session lives in sessionStorage, which the server cannot read, so the server must never
 * decide: whatever the client will find, the markup it hydrates against is the loading state.
 * `renderToString` is what the server does, and it needs no DOM.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import type { PublicConfig } from "@/lib/api/types";

const auth = {
  session: null as { token: string } | null,
  isConnected: false,
  isConnecting: false,
  isLoggingIn: false,
  connectWallet: async () => {},
  login: async () => {},
};
vi.mock("@/components/onboarding/AuthProvider", () => ({ useAuth: () => auth }));

const config = vi.hoisted(() => ({ data: undefined as PublicConfig | undefined }));
vi.mock("@/lib/api/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/hooks")>()),
  usePublicConfigQuery: () => ({ data: config.data, isError: false, refetch: async () => undefined }),
}));

import { RequireAuth, SignInWall } from "@/components/agents/RequireAuth";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";

const html = () =>
  renderToString(createElement(RequireAuth, null, createElement("p", null, "the guarded page")));

test("server render with a session on hand still shows the loading state, not the page", () => {
  auth.session = { token: "t" };
  const out = html();
  expect(out).toContain("Loading…");
  expect(out).not.toContain("the guarded page");
  expect(out).not.toContain("Sign in to continue");
});

test("server render with no session shows the loading state, not the sign-in panel", () => {
  auth.session = null;
  auth.isConnected = true;
  const out = html();
  expect(out).toContain("Loading…");
  expect(out).not.toContain("Sign in to continue");
  expect(out).not.toContain("the guarded page");
});

describe("the sign-in wall, once hydrated with no session", () => {
  const A = LEGAL_BODY_COPY.access;
  const base: PublicConfig = { walletProviderDefault: "circle", circleCustodyAvailable: true };
  const legalBodies = (over: object) =>
    ({
      available: true,
      declarations: true,
      environment: "production",
      paymentRequired: true,
      ...over,
    }) as never;
  const wall = (data: PublicConfig | undefined) => {
    auth.session = null;
    auth.isConnected = false;
    config.data = data;
    return renderToString(createElement(SignInWall));
  };

  test("where the deployment's list is on: the line before sign-in, above the sign-in card", () => {
    const out = wall({ ...base, legalBodies: legalBodies({ accessListRequired: true }) });
    expect(out).toContain(A.byInvitation);
    expect(out).toContain('role="status"');
    expect(out.indexOf(A.byInvitation)).toBeLessThan(out.indexOf("Sign in to continue"));
    expect(out).not.toContain(A.notListed.replaceAll("'", "&#x27;"));
  });

  test("where it is off, absent, on a deployment with no legal bodies, or before /config is read: the card alone", () => {
    for (const data of [
      { ...base, legalBodies: legalBodies({ accessListRequired: false }) },
      { ...base, legalBodies: legalBodies({}) },
      { ...base, legalBodies: { available: false } },
      base,
      undefined,
    ] as (PublicConfig | undefined)[]) {
      const out = wall(data);
      expect(out).toContain("Sign in to continue");
      expect(out).not.toContain(A.byInvitation);
      expect(out).not.toContain('role="status"');
    }
  });
});
