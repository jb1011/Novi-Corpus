/**
 * Where the Guardian lives, rendered as the server renders it: the rough step of the human step,
 * before the identity card.
 *
 * It shows only where `GET /guardian-residence` answers `required: true`, and renders nothing
 * otherwise, so on a deployment that does not ask the human step reads as before. Where it asks:
 * the notice in a scrolling box, the question and its help, every country and, for the United
 * States, every state, the statement with the chosen place repeated in words beside it, and the
 * form's button. Every word of the server's is shown as served. A held answer shows its sentence and no
 * way forward; an answer the beta does not serve shows its sentence and a way to change it.
 * Rendering posts nothing.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  type DeclaredResidence,
  type GuardianIdentityView,
  type GuardianNotice,
  type GuardianResidenceView,
  type ResidenceWording,
  type WorldIdMe,
} from "@/lib/api/types";

const calls = vi.hoisted(() => ({ posts: 0 }));
const read = vi.hoisted(() => ({
  current: { data: undefined, error: null } as { data: unknown; error: unknown },
}));
const me = vi.hoisted(() => ({ current: undefined as unknown }));
/** The identity check's open session, as the card reads it: unread unless a test says. */
const identitySession = vi.hoisted(() => ({ current: undefined as unknown }));

vi.mock("@/components/onboarding/AuthProvider", () => ({
  useAuth: () => ({
    session: { token: "t", address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", expiresAt: 0 },
    address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    ensureSession: async () => ({ token: "t" }),
  }),
}));

vi.mock("@/lib/api/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/hooks")>()),
  useWorldIdMeQuery: () => ({ data: me.current, error: null, refetch: async () => undefined }),
}));

vi.mock("@/lib/api/legalBodyHooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/legalBodyHooks")>()),
  useIdentityCheckSessionQuery: () => ({
    data: identitySession.current,
    error: null,
    dataUpdatedAt: 0,
    isFetchedAfterMount: false,
    refetch: async () => undefined,
  }),
  useGuardianResidenceQuery: () => ({
    ...read.current,
    refetch: async () => {
      calls.posts += 1;
      return {};
    },
  }),
  useDeclareGuardianResidenceMutation: () => ({
    mutateAsync: async () => {
      calls.posts += 1;
      throw new Error("not in this test");
    },
    isPending: false,
  }),
}));

import { HumanStep } from "@/components/legalBody/HumanStep";
import { ResidencePanelView, ResidenceStep } from "@/components/legalBody/ResidenceStep";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import { RESIDENCE_COUNTRIES, US_STATES, type ResidencePanel } from "@/lib/legalBody/residence";

const R = LEGAL_BODY_COPY.residence;
const H = LEGAL_BODY_COPY.human;

/** The words as the server serves them today: fixtures, never the website's copy. */
const WORDING: ResidenceWording = {
  id: "guardian-residence-declaration",
  version: "2026-12-draft-1",
  status: "draft",
  question: "Where do you live?",
  help: "Choose the country where you have your home. It is not always the country of your passport. If you live in the United States, choose your state too.",
  statement:
    "I live in the country, and for the United States the state, that I have chosen here. If that changes, I will tell Novi Corpus before I place another order.",
};

const NOTICE: GuardianNotice = {
  id: "guardian-privacy-notice",
  version: "2026-12-draft-2",
  status: "draft",
  text: "# Before you sign: what we hold about you\n\nThis notice is for you in person, as the Guardian.\n\n## What becomes public, for good\n\nThe address of your Guardian Wallet.",
};

const declared = (over: Partial<DeclaredResidence> = {}): DeclaredResidence => ({
  country: "USA",
  region: "TX",
  declaredAt: 1_796_000_000_000,
  served: true,
  held: false,
  sentence: null,
  noticeCurrent: true,
  toConfirm: false,
  ...over,
});

/** The two sentences the server serves beside an answer, as it serves them today: fixtures, never
 *  the website's copy. */
const HELD =
  "We are checking by hand what you told us about where you live, which can take up to two working days.";
const NOT_SERVED = "During the beta, we do not offer this service where you live.";

const asked = (over: Partial<GuardianResidenceView> = {}): GuardianResidenceView => ({
  required: true,
  wording: WORDING,
  guardianNotice: NOTICE,
  declared: null,
  ...over,
});

const NOT_ASKED: GuardianResidenceView = {
  required: false,
  wording: null,
  guardianNotice: null,
  declared: null,
};

/** The text a person reads: the markup's tags dropped and its escapes undone. */
function textOf(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

/** The labels of the buttons, in order. */
function buttons(html: string): string[] {
  return [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) =>
    textOf(m[1] ?? "").trim(),
  );
}

/** The options of the select with this id, as [value, label, selected]. */
function options(html: string, id: string): [string, string, boolean][] {
  const select = new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`).exec(html);
  if (!select) return [];
  return [...(select[1] ?? "").matchAll(/<option([^>]*)>([\s\S]*?)<\/option>/g)].map((m): [string, string, boolean] => [
    /value="([^"]*)"/.exec(m[1] ?? "")?.[1] ?? "",
    textOf(m[2] ?? "").trim(),
    /\sselected=""/.test(m[1] ?? ""),
  ]);
}

function step(data: GuardianResidenceView | undefined, accepted = true): string {
  read.current = { data, error: null };
  return renderToString(createElement(ResidenceStep, { accepted, checkAhead: true }));
}

const panel = (p: ResidencePanel, said: string | null = null) =>
  renderToString(
    createElement(ResidencePanelView, {
      panel: p,
      said,
      sending: false,
      onDeclare: () => {},
      onChange: () => {},
    }),
  );

beforeEach(() => {
  calls.posts = 0;
  read.current = { data: undefined, error: null };
  me.current = undefined;
});

describe("only where the server asks", () => {
  test("not asked: nothing at all", () => {
    expect(step(NOT_ASKED)).toBe("");
    expect(step({ ...NOT_ASKED, guardianNotice: NOTICE })).toBe("");
  });

  test("not read yet, or a read that failed: nothing at all", () => {
    expect(step(undefined)).toBe("");
  });

  test("asked, but the person is not on record yet: nothing at all", () => {
    expect(step(asked(), false)).toBe("");
  });
});

describe("asked and not yet answered", () => {
  test("the notice, the question, its help, the statement and the form's button, every word as served", () => {
    const html = step(asked());
    const page = textOf(html);
    expect(page).toContain("Before you sign: what we hold about you");
    expect(page).toContain("What becomes public, for good");
    expect(page).not.toContain("# Before you sign");
    expect(page).not.toContain("# What becomes public");
    expect(html).toMatch(/<h3[^>]*>Before you sign: what we hold about you<\/h3>/);
    expect(html).toMatch(/<h4[^>]*>What becomes public, for good<\/h4>/);
    expect(page).toContain("This notice is for you in person, as the Guardian.");
    expect(page).toContain("The address of your Guardian Wallet.");
    expect(page).toContain(WORDING.question);
    expect(page).toContain(WORDING.help);
    expect(page).toContain(WORDING.statement);
    expect(page).toContain(NOTICE.version);
    expect(page).toContain(WORDING.version);
    expect(buttons(html)).toEqual([R.confirm]);
    // Nothing chosen: the form's button cannot be pressed, and no place is repeated yet.
    expect(html).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*>[\\s\\S]*?${R.confirm}`));
    expect(page).not.toContain(fillCopy(R.chosen, { place: "" }).trim());
  });

  test("the notice is in a box of its own that scrolls", () => {
    const html = step(asked());
    expect(html).toMatch(/overflow-y-auto[^>]*>(?:(?!<\/div>)[\s\S])*Before you sign/);
  });

  test("every country, in the order of their names; none chosen", () => {
    const html = step(asked());
    const list = options(html, "residence-country");
    // Only the empty choice stands selected: no country is chosen for the person.
    expect(list[0]).toEqual(["", R.chooseCountry, true]);
    expect(list.slice(1).map(([value, label]) => [value, label])).toEqual(
      RESIDENCE_COUNTRIES.map((c) => [c.code, c.name]),
    );
    expect(list.slice(1).some(([, , selected]) => selected)).toBe(false);
    // No state is asked before the United States is chosen.
    expect(options(html, "residence-state")).toEqual([]);
  });

  test("where the notice is not served: no notice box", () => {
    const page = textOf(step(asked({ guardianNotice: null })));
    expect(page).toContain(WORDING.question);
    expect(page).not.toContain("Before you sign");
  });

  test("no em dash anywhere", () => {
    expect(step(asked())).not.toContain("\u2014");
  });
});

describe("confirming an answer on record (a renewal, or a new notice)", () => {
  test("the place given back, every state by name, and the place repeated in words beside the statement", () => {
    const html = step(asked({ declared: declared({ toConfirm: true }) }));
    const page = textOf(html);
    expect(page).toContain(R.again);
    const states = options(html, "residence-state");
    expect(states[0]).toEqual(["", R.chooseState, false]);
    expect(states.filter(([, , selected]) => selected)).toHaveLength(1);
    expect(states.slice(1).map(([value, label]) => [value, label])).toEqual(
      US_STATES.map((s) => [s.code, s.name]),
    );
    expect(states.find(([, , selected]) => selected)?.[0]).toBe("TX");
    expect(options(html, "residence-country").find(([, , selected]) => selected)?.[0]).toBe("USA");
    expect(page).toContain(fillCopy(R.chosen, { place: "Texas, United States" }));
    // Beside the statement: the two are in the same box.
    expect(html).toMatch(
      new RegExp(`I live in the country[\\s\\S]*?You chose: Texas, United States`),
    );
    expect(buttons(html)).toEqual([R.confirm]);
    expect(html).not.toMatch(/<button[^>]*disabled=""/);
  });

  test("a code the list does not name comes back with nothing chosen", () => {
    const html = step(asked({ declared: declared({ country: "XKX", region: null, noticeCurrent: false }) }));
    const chosen = options(html, "residence-country").filter(([, , selected]) => selected);
    expect(chosen).toEqual([["", R.chooseCountry, true]]);
    expect(html).not.toContain('id="residence-other"');
    expect(html).toMatch(/<button[^>]*disabled=""/);
  });
});

describe("the answer, after the post", () => {
  const place = { country: "USA", region: "TX" };

  test("held: its sentence as served, and no way forward", () => {
    const sentence = "A sentence the server chose, shown as it came.";
    const html = panel({ kind: "answered", place, state: "held", sentence, canChange: false });
    const page = textOf(html);
    expect(page).toContain(sentence);
    expect(page).toContain(fillCopy(R.answered, { place: "Texas, United States" }));
    expect(buttons(html)).toEqual([]);
    expect(html).not.toContain("<select");
    expect(html).not.toContain("<input");
  });

  test("not served: its sentence as served, and a way to change the answer", () => {
    const sentence = "Another sentence the server chose.";
    const html = panel({
      kind: "answered",
      place: { country: "ESP", region: null },
      state: "not_served",
      sentence,
      canChange: true,
    });
    expect(textOf(html)).toContain(sentence);
    expect(textOf(html)).toContain(fillCopy(R.answered, { place: "Spain" }));
    expect(buttons(html)).toEqual([R.change]);
  });

  test("served: the place, and a way to change it", () => {
    const html = panel({ kind: "answered", place, state: "served", sentence: null, canChange: true });
    expect(textOf(html)).toContain(fillCopy(R.answered, { place: "Texas, United States" }));
    expect(buttons(html)).toEqual([R.change]);
  });

  test("read back after a reload: the read's sentence as served, and no label of ours", () => {
    const held = step(asked({ declared: declared({ held: true, sentence: HELD }) }));
    expect(textOf(held)).toContain(HELD);
    expect(buttons(held)).toEqual([]);
    const notServed = step(
      asked({ declared: declared({ country: "ESP", region: null, served: false, sentence: NOT_SERVED }) }),
    );
    expect(textOf(notServed)).toContain(NOT_SERVED);
    expect(textOf(notServed)).toContain(fillCopy(R.answered, { place: "Spain" }));
    expect(buttons(notServed)).toEqual([R.change]);
    // The two labels the step showed before the read carried the sentence.
    for (const html of [held, notServed]) {
      expect(textOf(html)).not.toContain("Waiting for a check by hand");
      expect(textOf(html)).not.toContain("Not offered during the beta");
    }
  });

  test("a refusal of the post: the door's sentence as served, the form kept", () => {
    const sentence = "This beta is by invitation, a sentence the door chose.";
    const html = panel(
      { kind: "form", wording: WORDING, notice: null, initial: null, again: false },
      sentence,
    );
    expect(textOf(html)).toContain(sentence);
    expect(textOf(html)).toContain(WORDING.question);
  });
});

describe("rendering posts nothing", () => {
  test("in any state", () => {
    step(NOT_ASKED);
    step(asked());
    step(asked({ declared: declared({ toConfirm: true }) }));
    step(asked({ declared: declared({ held: true, sentence: HELD }) }));
    expect(calls.posts).toBe(0);
  });
});

describe("in the human step", () => {
  const accepted = (identity?: GuardianIdentityView): WorldIdMe => ({
    verified: true,
    required: true,
    credential: "orb",
    realHuman: true,
    ...(identity ? { identity } : {}),
  });

  /** The step's own buttons: the row under the card, from Back on. The residence form's own
   *  button stands in the card, above it. */
  const nav = (html: string) => {
    const all = buttons(html);
    return all.slice(all.indexOf(`\u2190 ${H.back}`));
  };

  function human(
    data: GuardianResidenceView | undefined,
    record: WorldIdMe,
    residenceAhead = true,
  ): string {
    read.current = { data, error: null };
    me.current = record;
    return renderToString(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(HumanStep, {
          residenceAhead,
          onEngage: () => {},
          onContinue: () => {},
          onBack: () => {},
          returnPath: "/legal-body",
        }),
      ),
    );
  }

  test("asked: the step stands before the identity card, and Continue waits for a served answer", () => {
    const html = human(asked(), accepted({ required: true, state: "none" }));
    const page = textOf(html);
    expect(page).toContain(WORDING.question);
    expect(page.indexOf(WORDING.question)).toBeLessThan(page.indexOf(H.guardianIdentity.title));
    expect(nav(html)).toEqual([`\u2190 ${H.back}`]);
  });

  test("a held answer on record: its sentence as served, and Continue is not offered", () => {
    const html = human(asked({ declared: declared({ held: true, sentence: HELD }) }), accepted());
    expect(textOf(html)).toContain(HELD);
    expect(buttons(html)).toEqual([`\u2190 ${H.back}`]);
  });

  test("a served answer on record: Continue as before", () => {
    const html = human(asked({ declared: declared() }), accepted());
    expect(nav(html)).toEqual([`\u2190 ${H.back}`, H.continue]);
  });

  test("a thread that already names an order: Continue as before, whatever the answer", () => {
    const html = human(
      asked({ declared: declared({ country: "ESP", region: null, served: false, sentence: NOT_SERVED }) }),
      accepted(),
      false,
    );
    expect(nav(html)).toEqual([`\u2190 ${H.back}`, H.continue]);
  });

  test("a renewal offered by the card: an answer to confirm is asked again above it, as the start will ask", () => {
    // A verified record within its renewal window: the card offers "Renew now", and the start
    // refuses until the Guardian confirms where they live (`residence_to_confirm`).
    const DAY = 86_400_000;
    const renewal = (days: number): GuardianIdentityView => ({
      required: true,
      automatic: true,
      state: "verified",
      verifiedAt: Date.now() - DAY,
      expiresAt: Date.now() + days * DAY,
    });
    identitySession.current = { status: "none" };
    try {
      const due = human(asked({ declared: declared({ toConfirm: true }) }), accepted(renewal(30)));
      expect(textOf(due)).toContain(R.again);
      expect(buttons(due)).toContain(R.confirm);
      // Far from its renewal the card offers no start, and the answer stands as recorded.
      const far = human(asked({ declared: declared({ toConfirm: true }) }), accepted(renewal(200)));
      expect(textOf(far)).not.toContain(R.again);
      expect(buttons(far)).not.toContain(R.confirm);
    } finally {
      identitySession.current = undefined;
    }
  });

  test("an identity record that no longer counts holds Continue only while a door is ahead", () => {
    const expired: GuardianIdentityView = { required: true, automatic: true, state: "expired" };
    // A thread that names an order: what exists stays usable.
    expect(nav(human(asked({ declared: declared() }), accepted(expired), false))).toEqual([
      `\u2190 ${H.back}`,
      H.continue,
    ]);
    // A creation still ahead: held, as the door would refuse.
    expect(nav(human(asked({ declared: declared() }), accepted(expired), true))).toEqual([
      `\u2190 ${H.back}`,
    ]);
  });

  test("not asked: the human step reads as before, Continue included", () => {
    const html = human(NOT_ASKED, accepted());
    expect(textOf(html)).not.toContain(WORDING.question);
    expect(buttons(html)).toEqual([`\u2190 ${H.back}`, H.continue]);
  });
});
