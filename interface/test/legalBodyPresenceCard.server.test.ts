/**
 * The presence check in World App, rendered as the server renders it: one case per step.
 *
 * The card holds no state and calls nothing as it renders. A check is asked for by its one
 * button; while the request waits, the link World App opens stands as a QR code and as a link to
 * open on a phone, with the seconds left. Every refusal and every failed check is the server's
 * sentence, as served. A time is the server's second, shown to the minute in UTC. For an account
 * Novi Corpus admits without World ID the card asks for no World App: its own words, word for
 * word, one button, and no QR code or link to World App.
 *
 * The ids, links, times and sentences here are made up for this test.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { PresenceCard } from "@/components/legalBody/PresenceCard";
import { utcMinute } from "@/lib/legalBody/agreement";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import type { PresenceStep } from "@/lib/legalBody/presenceStep";

const A = LEGAL_BODY_COPY.agreement;
const P = A.presence;

const LINK = "https://world.example.test/verify?t=made-up&i=made-up-request&k=a%2Bb";
const QR = "data:image/png;base64,bWFkZS11cA==";
const PASSED_AT = 1_796_000_040;
const VALID_UNTIL = PASSED_AT + 900;
/** A sentence of the server's, with the marks that need escaping and a double space. */
const SENTENCE = 'A made-up sentence of the server\'s, with "quotes" & <angle> brackets.  Two spaces stay.';

function card(step: PresenceStep, p: { said?: string | null; busy?: boolean } = {}) {
  const onStart = vi.fn();
  const html = renderToString(
    createElement(PresenceCard, { step, said: p.said ?? null, busy: p.busy ?? false, onStart }),
  );
  return { html, onStart };
}

/** The text a person reads: the markup's tags dropped and its escapes undone. */
const textOf = (html: string): string =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/** A text as React writes it into the markup. */
const escaped = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");

const count = (whole: string, part: string): number => whole.split(part).length - 1;

/** The attributes of the button whose whole text is `label`, or null when there is none. */
function buttonAttributes(html: string, label: string): string | null {
  for (const m of html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)) {
    const inner = m[2].replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
    if (inner === label) return m[1];
  }
  return null;
}

/** Every link, as `[attributes, text]`. */
const links = (html: string): [string, string][] =>
  [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => [m[1], m[2].replace(/<[^>]*>/g, "").trim()]);

const START: PresenceStep = { kind: "start", before: { kind: "none" }, addressFirst: false, admitted: false };
const WAITING: PresenceStep = { kind: "waiting", link: LINK, qr: QR, secondsLeft: 287, sentence: null };

const STEPS: PresenceStep[] = [
  { kind: "hidden" },
  { kind: "not_enrolled" },
  START,
  { kind: "start", before: { kind: "none" }, addressFirst: true, admitted: false },
  { kind: "start", before: { kind: "failed", sentence: SENTENCE }, addressFirst: false, admitted: false },
  { kind: "start", before: { kind: "request_ended" }, addressFirst: false, admitted: false },
  { kind: "start", before: { kind: "pass_expired", passedAt: PASSED_AT }, addressFirst: false, admitted: false },
  { kind: "start", before: { kind: "pass_expired", passedAt: null }, addressFirst: false, admitted: false },
  WAITING,
  { kind: "waiting", link: null, qr: null, secondsLeft: 1, sentence: SENTENCE },
  { kind: "passed", passedAt: PASSED_AT, validUntil: VALID_UNTIL, admitted: false },
  { kind: "passed", passedAt: null, validUntil: null, admitted: false },
];

describe("hidden", () => {
  test("renders nothing at all", () => {
    expect(card({ kind: "hidden" }).html).toBe("");
  });
});

describe("every other step", () => {
  test("the heading and the intro, once", () => {
    for (const step of STEPS.filter((s) => s.kind !== "hidden")) {
      const page = textOf(card(step).html);
      expect(count(page, P.heading)).toBe(1);
      expect(count(page, P.intro)).toBe(1);
    }
  });

  test("rendering calls nothing", () => {
    for (const step of STEPS) {
      const { onStart } = card(step, { said: SENTENCE, busy: true });
      expect(onStart).not.toHaveBeenCalled();
    }
  });
});

describe("not enrolled", () => {
  test("the server's sentence, and nothing to press", () => {
    const { html } = card({ kind: "not_enrolled" }, { said: SENTENCE });
    expect(textOf(html)).toContain(P.notEnrolled);
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<a ");
    // A click's sentence would say the same again: it is not shown here.
    expect(html).not.toContain(escaped(SENTENCE));
  });
});

describe("start", () => {
  test("no check yet: the one button, open", () => {
    const { html } = card(START);
    expect(buttonAttributes(html, P.start)).not.toBeNull();
    expect(buttonAttributes(html, P.start)).not.toMatch(/\sdisabled=""/);
    expect(buttonAttributes(html, P.startAgain)).toBeNull();
    expect(html).not.toContain("<img");
    expect(textOf(html)).not.toContain(P.addressFirst);
  });

  test("no address recorded where the notice is required: the line, and the button closed", () => {
    const { html } = card({ kind: "start", before: { kind: "none" }, addressFirst: true, admitted: false });
    expect(textOf(html)).toContain(P.addressFirst);
    expect(buttonAttributes(html, P.start)).toMatch(/\sdisabled=""/);
  });

  test("a click in flight: the button closed", () => {
    expect(buttonAttributes(card(START, { busy: true }).html, P.start)).toMatch(/\sdisabled=""/);
  });

  test("a click refused: the server's sentence as served, above the button", () => {
    const { html } = card(START, { said: SENTENCE });
    const at = html.indexOf(`>${escaped(SENTENCE)}<`);
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(html.indexOf(`>${P.start}<`));
  });

  test("this visit's check failed: the server's sentence as served, then Start again", () => {
    const { html } = card({ kind: "start", before: { kind: "failed", sentence: SENTENCE }, addressFirst: false, admitted: false });
    const at = html.indexOf(`>${escaped(SENTENCE)}<`);
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(html.indexOf(`>${P.startAgain}<`));
    expect(buttonAttributes(html, P.start)).toBeNull();
    expect(textOf(html)).not.toContain(P.failed);
  });

  test("the request ended: the line, then Start again", () => {
    const { html } = card({ kind: "start", before: { kind: "request_ended" }, addressFirst: false, admitted: false });
    expect(textOf(html)).toContain(P.requestEnded);
    expect(buttonAttributes(html, P.startAgain)).not.toBeNull();
  });

  test("a confirmation more than 15 minutes old: its time, to the minute with UTC once, then Start again", () => {
    const page = textOf(card({ kind: "start", before: { kind: "pass_expired", passedAt: PASSED_AT }, addressFirst: false, admitted: false }).html);
    const time = utcMinute(PASSED_AT * 1000);
    expect(time).toBe("2026-11-30 00:54 UTC");
    expect(page).toContain(fillCopy(P.passExpired, { time: time ?? "" }));
    expect(count(page, "UTC")).toBe(1);
    expect(page).toContain(P.startAgain);
  });

  test("a confirmation more than 15 minutes old, no time from the server: the line without one", () => {
    const page = textOf(card({ kind: "start", before: { kind: "pass_expired", passedAt: null }, addressFirst: false, admitted: false }).html);
    expect(page).toContain(P.passExpiredNoTime);
    expect(page).not.toContain("UTC");
  });
});

describe("waiting", () => {
  test("the QR code of the link, the link to open on a phone, the seconds left, and that the page checks by itself", () => {
    const { html } = card(WAITING);
    const page = textOf(html);
    const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
    expect(imgs).toHaveLength(1);
    expect(imgs[0]).toContain(`src="${QR}"`);
    expect(imgs[0]).toContain(`alt="${P.qrAlt}"`);
    expect(page).toContain(P.scan);
    const [link, ...others] = links(html);
    expect(others).toEqual([]);
    expect(link?.[1]).toBe(P.open);
    expect(link?.[0]).toContain(` href="${escaped(LINK)}"`);
    expect(link?.[0]).toContain(' target="_blank"');
    expect(link?.[0]).toContain(' rel="noreferrer"');
    expect(page).toContain(fillCopy(P.left, { left: fillCopy(A.words.seconds, { n: "287" }) }));
    expect(html).toContain("animate-spin");
    expect(page).toContain(A.email.checksItself);
    // Nothing to press while the request waits: the link is the only way on.
    expect(html).not.toContain("<button");
  });

  test("one second left: said in the singular", () => {
    const page = textOf(card({ ...WAITING, secondsLeft: 1 } as PresenceStep).html);
    expect(page).toContain(fillCopy(P.left, { left: A.words.second }));
  });

  test("no QR code drawn: the link alone", () => {
    const { html } = card({ ...WAITING, qr: null } as PresenceStep);
    expect(html).not.toContain("<img");
    expect(links(html).map(([, text]) => text)).toEqual([P.open]);
  });

  test("a link this page does not open: the line, and no code or link", () => {
    const { html } = card({ kind: "waiting", link: null, qr: null, secondsLeft: 287, sentence: null });
    expect(textOf(html)).toContain(P.linkUnreadable);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<a ");
  });

  test("a read that failed: the server's sentence as served", () => {
    const { html } = card({ ...WAITING, sentence: SENTENCE } as PresenceStep);
    expect(html).toContain(`>${escaped(SENTENCE)}<`);
  });
});

describe("passed", () => {
  test("when it was confirmed and until when it counts, to the minute in UTC, and nothing to press", () => {
    const { html } = card({ kind: "passed", passedAt: PASSED_AT, validUntil: VALID_UNTIL, admitted: false });
    const page = textOf(html);
    const time = utcMinute(PASSED_AT * 1000);
    const until = utcMinute(VALID_UNTIL * 1000);
    expect(until).toBe("2026-11-30 01:09 UTC");
    expect(page).toContain(fillCopy(P.passed, { time: time ?? "", until: until ?? "" }));
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<a ");
  });

  test("no time from the server: the line without one", () => {
    const page = textOf(card({ kind: "passed", passedAt: null, validUntil: null, admitted: false }).html);
    expect(page).toContain(P.passedNoTime);
    expect(page).not.toContain("UTC");
  });
});

describe("an account Novi Corpus admits without World ID", () => {
  const ADMITTED_START: PresenceStep = { kind: "start", before: { kind: "none" }, addressFirst: false, admitted: true };
  const ADMITTED_STEPS: PresenceStep[] = [
    ADMITTED_START,
    { kind: "start", before: { kind: "none" }, addressFirst: true, admitted: true },
    { kind: "start", before: { kind: "pass_expired", passedAt: PASSED_AT }, addressFirst: false, admitted: true },
    { kind: "start", before: { kind: "pass_expired", passedAt: null }, addressFirst: false, admitted: true },
    { kind: "passed", passedAt: PASSED_AT, validUntil: VALID_UNTIL, admitted: true },
    { kind: "passed", passedAt: null, validUntil: null, admitted: true },
  ];

  test("the card's own words, word for word", () => {
    expect(P.headingAdmitted).toBe("The presence check");
    expect(P.introAdmitted).toBe(
      "Novi Corpus admitted this account without World ID, so no check is made in World App. Continue, then sign within 15 minutes.",
    );
    expect(P.startAdmitted).toBe("Continue");
    expect(P.addressFirstAdmitted).toBe(
      "Record an email address for your notices first: the notice is sent when you continue.",
    );
    expect(P.passedAdmitted).toBe(
      "No check in World App is needed for this account. Recorded on {time}. You can sign until {until}.",
    );
    expect(P.passedAdmittedNoTime).toBe("No check in World App is needed for this account.");
  });

  test("every step: its own heading and intro, once, in place of the World App ones; no QR code, no link, nothing of the request in World App", () => {
    for (const step of ADMITTED_STEPS) {
      const { html } = card(step, { said: SENTENCE });
      const page = textOf(html);
      expect(count(page, P.headingAdmitted)).toBe(1);
      expect(count(page, P.introAdmitted)).toBe(1);
      expect(page).not.toContain(P.heading);
      expect(page).not.toContain(P.intro);
      expect(html).not.toContain("<img");
      expect(html).not.toContain("<a ");
      for (const line of [P.start, P.scan, P.open, P.qrAlt, P.addressFirst, P.passedNoTime, A.email.checksItself])
        expect(page).not.toContain(line);
    }
  });

  test("rendering calls nothing", () => {
    for (const step of ADMITTED_STEPS) {
      const { onStart } = card(step, { said: SENTENCE, busy: true });
      expect(onStart).not.toHaveBeenCalled();
    }
  });

  test("start: the one button, Continue, open; never Confirm in World App nor Start again", () => {
    const { html } = card(ADMITTED_START);
    expect(buttonAttributes(html, P.startAdmitted)).not.toBeNull();
    expect(buttonAttributes(html, P.startAdmitted)).not.toMatch(/\sdisabled=""/);
    expect(buttonAttributes(html, P.start)).toBeNull();
    expect(buttonAttributes(html, P.startAgain)).toBeNull();
    expect(count(html, "<button")).toBe(1);
  });

  test("no address recorded where the notice is required: its own line, and Continue closed", () => {
    const { html } = card({ kind: "start", before: { kind: "none" }, addressFirst: true, admitted: true });
    expect(textOf(html)).toContain(P.addressFirstAdmitted);
    expect(textOf(html)).not.toContain(P.addressFirst);
    expect(buttonAttributes(html, P.startAdmitted)).toMatch(/\sdisabled=""/);
  });

  test("a click refused: the server's sentence as served, above Continue", () => {
    const { html } = card(ADMITTED_START, { said: SENTENCE });
    const at = html.indexOf(`>${escaped(SENTENCE)}<`);
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(html.indexOf(`>${P.startAdmitted}<`));
  });

  test("a check more than 15 minutes old: the line said to anyone, with its time, then Continue", () => {
    const page = textOf(
      card({ kind: "start", before: { kind: "pass_expired", passedAt: PASSED_AT }, addressFirst: false, admitted: true })
        .html,
    );
    expect(page).toContain(fillCopy(P.passExpired, { time: utcMinute(PASSED_AT * 1000) ?? "" }));
    expect(page).toContain(P.startAdmitted);
    expect(page).not.toContain(P.startAgain);
    const none = textOf(
      card({ kind: "start", before: { kind: "pass_expired", passedAt: null }, addressFirst: false, admitted: true }).html,
    );
    expect(none).toContain(P.passExpiredNoTime);
  });

  test("passed: when it was recorded and until when the Guardian can sign, to the minute in UTC, and nothing to press", () => {
    const { html } = card({ kind: "passed", passedAt: PASSED_AT, validUntil: VALID_UNTIL, admitted: true });
    const page = textOf(html);
    expect(page).toContain(
      "No check in World App is needed for this account. Recorded on 2026-11-30 00:54 UTC. You can sign until 2026-11-30 01:09 UTC.",
    );
    expect(page).not.toContain(fillCopy(P.passed, { time: "2026-11-30 00:54 UTC", until: "2026-11-30 01:09 UTC" }));
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<a ");
  });

  test("passed, no time from the server: the line without one", () => {
    const page = textOf(card({ kind: "passed", passedAt: null, validUntil: null, admitted: true }).html);
    expect(page).toContain(P.passedAdmittedNoTime);
    expect(page).not.toContain("UTC");
    expect(page).not.toContain(P.passedNoTime);
  });
});
