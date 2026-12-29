/**
 * The account's review line on "My agents", rendered as the server renders it.
 *
 * `/world-id/me` may carry the account's review state. Where it says the account is under review,
 * or not served, every page in the agents shell shows one line that says so; where it says
 * nothing (a backend from before the field, a read that failed, a deployment with no World ID),
 * the shell shows nothing more than before. When a door answers with a hold, the one query client
 * reads `/world-id/me` again, so the door's sentence and the line agree on the same page.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AuthSession, WorldIdMe } from "@/lib/api/types";

const state = vi.hoisted(() => ({
  session: null as AuthSession | null,
  me: { data: undefined as WorldIdMe | undefined, error: null as unknown },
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
import { ReviewBanner } from "@/components/legalBody/ReviewBanner";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";

const R = LEGAL_BODY_COPY.review;

const SESSION: AuthSession = {
  token: "t",
  address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  expiresAt: 0,
};

/** What `renderToString` makes of a sentence: React escapes the apostrophe. */
function escaped(s: string): string {
  return s.replaceAll("'", "&#x27;");
}

function shell(me: WorldIdMe | undefined): string {
  state.session = SESSION;
  state.me = { data: me, error: null };
  return renderToString(createElement(AgentShell, null, createElement("p", null, "the page")));
}

beforeEach(() => {
  state.session = null;
  state.me = { data: undefined, error: null };
});

describe("ReviewBanner", () => {
  test("no line: nothing at all", () => {
    expect(renderToString(createElement(ReviewBanner, { lines: [] }))).toBe("");
  });

  test("a line: the line, as a status", () => {
    const html = renderToString(createElement(ReviewBanner, { lines: ["a line"] }));
    expect(html).toContain("a line");
    expect(html).toContain('role="status"');
  });
});

describe("the agents shell", () => {
  test("a backend that sends no review: neither line, and the page as before", () => {
    const html = shell({ verified: true, required: true });
    expect(html).toContain("the page");
    expect(html).not.toContain(escaped(R.under_review));
    expect(html).not.toContain(escaped(R.not_served));
    expect(html).not.toContain('role="status"');
  });

  test("no review open: neither line", () => {
    const html = shell({ verified: true, required: true, review: { state: "none" } });
    expect(html).not.toContain(escaped(R.under_review));
    expect(html).not.toContain(escaped(R.not_served));
  });

  test("under review: that line, and not the other", () => {
    const html = shell({ verified: true, required: true, review: { state: "under_review" } });
    expect(html).toContain(escaped(R.under_review));
    expect(html).not.toContain(escaped(R.not_served));
  });

  test("not served: that line, with the address to write to", () => {
    const html = shell({ verified: true, required: true, review: { state: "not_served" } });
    expect(html).toContain(escaped(R.not_served));
    expect(html).toContain("support@novicorpus.com");
    expect(html).not.toContain(escaped(R.under_review));
  });

  test("the read failed, or the deployment has no World ID: neither line", () => {
    const html = shell(undefined);
    expect(html).toContain("the page");
    expect(html).not.toContain(escaped(R.under_review));
    expect(html).not.toContain(escaped(R.not_served));
  });
});

describe("the one query client", () => {
  const provider = readFileSync(
    fileURLToPath(new URL("../src/components/providers/Web3Provider.tsx", import.meta.url)),
    "utf8",
  );

  test("reads /world-id/me again when a door answers with a hold, and on nothing else", () => {
    expect(provider).toContain("mutationCache: new MutationCache(");
    expect(provider).toContain("holdAnswered(error)");
    expect(provider).toContain('"worldIdMe"');
  });
});
