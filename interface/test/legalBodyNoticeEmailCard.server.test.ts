/**
 * The notice by email, rendered as the server renders it: one case per step.
 *
 * Nothing is filled in for the Guardian: the address field starts empty and has no placeholder,
 * and an address the server proposes stands once, beside a button of its own, never in the field.
 * The server's sentences stand as served. A time is the server's second, shown to the minute in
 * UTC once. Rendering calls nothing.
 *
 * The addresses, times and sentences here are made up for this test.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { NoticeEmailCard } from "@/components/legalBody/NoticeEmailCard";
import { utcMinute } from "@/lib/legalBody/agreement";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import type { NoticeDoorOutcome, NoticeEmailStep } from "@/lib/legalBody/grantSafetyStep";
import type { NoticeCardMode } from "@/lib/legalBody/presenceStep";

const A = LEGAL_BODY_COPY.agreement;
const E = A.email;

const RECORDED = "guardian@example.test";
const PROPOSED = "formation-party@example.test";
const SENT_AT = 1_796_000_000;
const ALSO_UNTIL = 1_796_600_000;
/** A sentence of the server's, with the marks that need escaping and a double space. */
const SENTENCE = 'A made-up sentence of the server\'s, with "quotes" & <angle> brackets.  Two spaces stay.';

const handlers = () => ({
  onRecord: vi.fn(async () => true),
  onUseProposed: vi.fn(),
  onSend: vi.fn(),
  onCheckAgain: vi.fn(),
  onRetry: vi.fn(),
});

function card(
  step: NoticeEmailStep,
  p: {
    said?: NoticeDoorOutcome | null;
    addressSaid?: string | null;
    waiting?: boolean;
    busy?: boolean;
    initiallyChanging?: boolean;
  } = {},
): { html: string; calls: ReturnType<typeof handlers> } {
  const calls = handlers();
  const html = renderToString(
    createElement(NoticeEmailCard, {
      step,
      said: p.said ?? null,
      addressSaid: p.addressSaid ?? null,
      waiting: p.waiting ?? false,
      busy: p.busy ?? false,
      initiallyChanging: p.initiallyChanging,
      ...calls,
    }),
  );
  return { html, calls };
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

/** Every input tag. */
const inputs = (html: string): string[] => [...html.matchAll(/<input\b[^>]*>/g)].map((m) => m[0]);

const STEPS: NoticeEmailStep[] = [
  { kind: "hidden" },
  { kind: "reading" },
  { kind: "unreadable", sentence: SENTENCE },
  { kind: "address", proposed: null },
  { kind: "address", proposed: PROPOSED },
  { kind: "to_send", email: RECORDED, alsoUntil: ALSO_UNTIL },
  { kind: "to_send", email: null, alsoUntil: null },
  { kind: "sending", email: RECORDED },
  { kind: "failed", email: RECORDED },
  { kind: "sent", email: RECORDED, sentAt: SENT_AT },
  { kind: "sent", email: null, sentAt: null },
];

describe("hidden and reading", () => {
  test("hidden renders nothing at all", () => {
    expect(card({ kind: "hidden" }).html).toBe("");
  });

  test("reading: a spinner, and nothing else of the card", () => {
    const { html } = card({ kind: "reading" });
    expect(html).toContain("animate-spin");
    expect(textOf(html).trim()).toBe("");
    expect(html).not.toContain("<button");
  });
});

describe("unreadable", () => {
  test("the server's sentence as served, and a retry that reads the steps again", () => {
    const { html } = card({ kind: "unreadable", sentence: SENTENCE });
    expect(html).toContain(`>${escaped(SENTENCE)}<`);
    expect(buttonAttributes(html, A.retry)).not.toBeNull();
    expect(html).not.toContain("<input");
  });
});

describe("address: none recorded", () => {
  test("the heading, the intro, an empty email field and the button to record it", () => {
    const { html } = card({ kind: "address", proposed: null });
    const page = textOf(html);
    expect(page).toContain(E.heading);
    expect(page).toContain(E.intro);
    expect(page).toContain(E.fieldLabel);
    const [field, ...others] = inputs(html);
    expect(others).toEqual([]);
    expect(field).toMatch(/\stype="email"/);
    expect(field).toMatch(/\sautoComplete="email"/i);
    expect(field).toMatch(/\svalue=""/);
    expect(field).not.toMatch(/placeholder/i);
    // The label names the field.
    const id = /\sid="([^"]+)"/.exec(field)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`for="${id}"`);
    expect(buttonAttributes(html, E.record)).not.toBeNull();
    expect(buttonAttributes(html, E.useProposed)).toBeNull();
    expect(page).not.toContain(E.send);
  });

  test("with an address proposed: the field stays empty, and the address stands once, beside its own button, under the form", () => {
    const { html } = card({ kind: "address", proposed: PROPOSED });
    const [field] = inputs(html);
    expect(field).toMatch(/\svalue=""/);
    expect(field).not.toContain(PROPOSED);
    expect(count(html, PROPOSED)).toBe(1);
    expect(textOf(html)).toContain(fillCopy(E.proposedIntro, { email: PROPOSED }));
    const address = html.indexOf(PROPOSED);
    const record = html.indexOf(`>${E.record}<`);
    const use = html.indexOf(`>${E.useProposed}<`);
    expect(record).toBeGreaterThan(html.indexOf("<input"));
    expect(address).toBeGreaterThan(record);
    expect(use).toBeGreaterThan(address);
  });

  test("a refusal of the address stands under the field, as served", () => {
    const { html } = card({ kind: "address", proposed: null }, { addressSaid: SENTENCE });
    const at = html.indexOf(`>${escaped(SENTENCE)}<`);
    expect(at).toBeGreaterThan(html.indexOf("<input"));
    expect(at).toBeLessThan(html.indexOf(`>${E.record}<`));
  });

  test("busy: no button can be pressed", () => {
    const { html } = card({ kind: "address", proposed: PROPOSED }, { busy: true });
    expect(buttonAttributes(html, E.record)).toMatch(/\sdisabled=""/);
    expect(buttonAttributes(html, E.useProposed)).toMatch(/\sdisabled=""/);
  });
});

describe("to_send: an address recorded, the notice not sent", () => {
  test("the address, the end of the earlier address's notices once, the change and the send", () => {
    const { html } = card({ kind: "to_send", email: RECORDED, alsoUntil: ALSO_UNTIL });
    const page = textOf(html);
    expect(page).toContain(E.heading);
    expect(page).toContain(fillCopy(E.onRecord, { email: RECORDED }));
    const time = utcMinute(ALSO_UNTIL * 1000);
    expect(time).not.toBeNull();
    expect(page).toContain(fillCopy(E.alsoUntil, { time: time ?? "" }));
    expect(count(page, "UTC")).toBe(1);
    expect(buttonAttributes(html, E.change)).not.toBeNull();
    expect(buttonAttributes(html, E.send)).not.toMatch(/\sdisabled=""/);
    // The field opens only on "Change the address".
    expect(html).not.toContain("<input");
  });

  test("no earlier address told: no such line", () => {
    const page = textOf(card({ kind: "to_send", email: RECORDED, alsoUntil: null }).html);
    expect(page).not.toContain(fillCopy(E.alsoUntil, { time: "" }).slice(0, 6));
    expect(page).not.toContain("UTC");
  });

  test("the address's read not back: no address named", () => {
    const page = textOf(card({ kind: "to_send", email: null, alsoUntil: null }).html);
    expect(page).not.toContain(fillCopy(E.onRecord, { email: "" }).trim());
    expect(page).toContain(E.send);
  });

  test("a refusal of the send stands as served", () => {
    const { html } = card(
      { kind: "to_send", email: RECORDED, alsoUntil: null },
      { said: { kind: "said", sentence: SENTENCE } },
    );
    expect(html).toContain(`>${escaped(SENTENCE)}<`);
  });
});

describe("sending: the notice queued", () => {
  test("while the wait runs: the address, the server's sentence, a spinner and the line that it checks by itself", () => {
    const { html } = card(
      { kind: "sending", email: RECORDED },
      { said: { kind: "wait", sentence: SENTENCE }, waiting: true },
    );
    const page = textOf(html);
    expect(page).toContain(fillCopy(E.onRecord, { email: RECORDED }));
    expect(html).toContain(`>${escaped(SENTENCE)}<`);
    expect(html).toContain("animate-spin");
    expect(page).toContain(E.checksItself);
    expect(page).not.toContain(E.notYet);
    expect(buttonAttributes(html, E.checkAgain)).toBeNull();
  });

  test("once the wait is over: not sent yet, and a button to check again", () => {
    const { html } = card({ kind: "sending", email: RECORDED }, { waiting: false });
    const page = textOf(html);
    expect(page).toContain(E.notYet);
    expect(buttonAttributes(html, E.checkAgain)).not.toBeNull();
    expect(page).not.toContain(E.checksItself);
    expect(html).not.toContain("animate-spin");
  });
});

describe("failed: the notice could not be sent", () => {
  test("the server's sentence where one was answered, then the change and the send again", () => {
    const { html } = card({ kind: "failed", email: RECORDED }, { said: { kind: "said", sentence: SENTENCE } });
    const page = textOf(html);
    expect(html).toContain(`>${escaped(SENTENCE)}<`);
    expect(page).not.toContain(E.failed);
    expect(buttonAttributes(html, E.change)).not.toBeNull();
    expect(buttonAttributes(html, E.send)).not.toBeNull();
  });

  test("with no sentence of a refusal: the card's own line", () => {
    for (const said of [null, { kind: "wait", sentence: SENTENCE } as const]) {
      const { html } = card({ kind: "failed", email: RECORDED }, { said });
      expect(textOf(html)).toContain(E.failed);
      expect(html).not.toContain(escaped(SENTENCE));
    }
  });
});

/**
 * "Change the address" opens the field, and a second press closes it and clears it. A render
 * cannot click, so the card is rendered with its field open (`initiallyChanging`) and closed.
 */
describe("Change the address: while its field is open, the notice cannot be sent", () => {
  const SENDABLE: NoticeEmailStep[] = [
    { kind: "to_send", email: RECORDED, alsoUntil: null },
    { kind: "failed", email: RECORDED },
  ];

  test.each(SENDABLE)("$kind, open: the empty field and its record button, and no button that sends", (step) => {
    const { html } = card(step, { initiallyChanging: true });
    const [field, ...others] = inputs(html);
    expect(field).toMatch(/\stype="email"/);
    expect(field).toMatch(/\svalue=""/);
    expect(others).toEqual([]);
    expect(buttonAttributes(html, E.record)).not.toBeNull();
    expect(buttonAttributes(html, E.send)).toBeNull();
    expect(textOf(html)).not.toContain(E.send);
    // The same button, pressed again, closes the field: no new label.
    expect(buttonAttributes(html, E.change)).toMatch(/\saria-expanded="true"/);
  });

  test.each(SENDABLE)("$kind, closed: the send, and no field", (step) => {
    const { html } = card(step, { initiallyChanging: false });
    expect(buttonAttributes(html, E.send)).not.toBeNull();
    expect(html).not.toContain("<input");
    expect(buttonAttributes(html, E.record)).toBeNull();
    expect(buttonAttributes(html, E.change)).toMatch(/\saria-expanded="false"/);
  });
});

describe("sent", () => {
  test("the time of the server's second, to the minute, with UTC once", () => {
    const page = textOf(card({ kind: "sent", email: RECORDED, sentAt: SENT_AT }).html);
    const time = utcMinute(SENT_AT * 1000);
    expect(time).toBe("2026-11-30 00:53 UTC");
    expect(page).toContain(fillCopy(E.sent, { time: time ?? "" }));
    expect(count(page, "UTC")).toBe(1);
    expect(page).not.toContain(E.sentNoTime);
  });

  test("no time from the server: the line without one", () => {
    const page = textOf(card({ kind: "sent", email: null, sentAt: null }).html);
    expect(page).toContain(E.sentNoTime);
    expect(page).not.toContain("UTC");
  });

  test("nothing left to press", () => {
    expect(card({ kind: "sent", email: RECORDED, sentAt: SENT_AT }).html).not.toContain("<button");
  });
});

describe("in every step", () => {
  test("no placeholder, and no field with a value", () => {
    for (const step of STEPS) {
      const { html } = card(step, { said: { kind: "said", sentence: SENTENCE }, addressSaid: SENTENCE });
      expect(html).not.toMatch(/placeholder/i);
      for (const input of inputs(html)) expect(input).toMatch(/\svalue=""/);
    }
  });

  test("rendering calls nothing", () => {
    for (const step of STEPS) {
      const { calls } = card(step, { waiting: true });
      for (const fn of Object.values(calls)) expect(fn).not.toHaveBeenCalled();
    }
  });
});

/**
 * The card's two modes. Where the presence check is not required, the card is today's, given its
 * mode or not. Where it is required, the request in World App sends the notice: the card still
 * records and changes the address and shows the notice's state, offers its own send only while a
 * confirmation is in time, and says the Guardian can sign only where the server says ready. For an
 * account Novi Corpus admits without World ID, the line that the request sends the notice names no
 * World App.
 */
describe("the card's two modes", () => {
  const OWN: NoticeCardMode = { kind: "own" };
  const WITH_CHECK: NoticeCardMode = { kind: "presence", send: false, canSign: false, admitted: false };
  const CONFIRMED: NoticeCardMode = { kind: "presence", send: true, canSign: false, admitted: false };
  const READY: NoticeCardMode = { kind: "presence", send: true, canSign: true, admitted: false };

  function cardIn(
    mode: NoticeCardMode,
    step: NoticeEmailStep,
    p: { said?: NoticeDoorOutcome | null; initiallyChanging?: boolean } = {},
  ): string {
    return renderToString(
      createElement(NoticeEmailCard, {
        step,
        said: p.said ?? null,
        addressSaid: null,
        waiting: false,
        busy: false,
        initiallyChanging: p.initiallyChanging,
        mode,
        ...handlers(),
      }),
    );
  }

  test("the check not required: today's card in every step, whether its mode is given or not", () => {
    for (const step of STEPS)
      for (const initiallyChanging of [false, true])
        expect(cardIn(OWN, step, { initiallyChanging })).toBe(card(step, { initiallyChanging }).html);
  });

  test("the check required, no confirmation in time: no send of its own; the line saying the request sends the notice", () => {
    for (const step of [
      { kind: "to_send", email: RECORDED, alsoUntil: null },
      { kind: "failed", email: RECORDED },
    ] as NoticeEmailStep[]) {
      const html = cardIn(WITH_CHECK, step);
      expect(buttonAttributes(html, E.send)).toBeNull();
      expect(textOf(html)).not.toContain(E.send);
      expect(textOf(html)).toContain(E.withCheck);
      // The address is still changed from here.
      expect(buttonAttributes(html, E.change)).toMatch(/\saria-expanded="false"/);
    }
  });

  test("the check required: the address is recorded and changed as today", () => {
    for (const step of [
      { kind: "address", proposed: null },
      { kind: "address", proposed: PROPOSED },
    ] as NoticeEmailStep[])
      expect(cardIn(WITH_CHECK, step)).toBe(card(step).html);
    const open = cardIn(WITH_CHECK, { kind: "to_send", email: RECORDED, alsoUntil: null }, { initiallyChanging: true });
    expect(buttonAttributes(open, E.record)).not.toBeNull();
    expect(textOf(open)).not.toContain(E.withCheck);
    expect(open).toMatch(/<input\b[^>]*\stype="email"/);
  });

  test("the check required: the notice's state as today while it is on its way", () => {
    for (const waiting of [false, true]) {
      const step: NoticeEmailStep = { kind: "sending", email: RECORDED };
      const own = renderToString(
        createElement(NoticeEmailCard, { step, said: null, addressSaid: null, waiting, busy: false, ...handlers() }),
      );
      const required = renderToString(
        createElement(NoticeEmailCard, {
          step,
          said: null,
          addressSaid: null,
          waiting,
          busy: false,
          mode: WITH_CHECK,
          ...handlers(),
        }),
      );
      expect(required).toBe(own);
    }
  });

  test("the check required, a confirmation in time: the send is offered again (the adoption-message door then queues it)", () => {
    for (const step of [
      { kind: "to_send", email: RECORDED, alsoUntil: null },
      { kind: "failed", email: RECORDED },
    ] as NoticeEmailStep[]) {
      const html = cardIn(CONFIRMED, step);
      expect(buttonAttributes(html, E.send)).not.toBeNull();
      expect(textOf(html)).not.toContain(E.withCheck);
      expect(html).toBe(card(step).html);
    }
  });

  test("the check required, the notice sent but the signature not ready: the time, and no word that the Guardian can sign", () => {
    const page = textOf(cardIn(CONFIRMED, { kind: "sent", email: RECORDED, sentAt: SENT_AT }));
    const time = utcMinute(SENT_AT * 1000) ?? "";
    expect(page).toContain(fillCopy(E.sentBeforeCheck, { time }));
    expect(page).not.toContain(fillCopy(E.sent, { time }));
    expect(count(page, "UTC")).toBe(1);
    const noTime = textOf(cardIn(WITH_CHECK, { kind: "sent", email: null, sentAt: null }));
    expect(noTime).toContain(E.sentBeforeCheckNoTime);
    expect(noTime).not.toContain(E.sentNoTime);
  });

  test("the check required and the server ready: today's line, that the Guardian can sign", () => {
    for (const step of [
      { kind: "sent", email: RECORDED, sentAt: SENT_AT },
      { kind: "sent", email: null, sentAt: null },
    ] as NoticeEmailStep[])
      expect(cardIn(READY, step)).toBe(card(step).html);
  });

  test("an account Novi Corpus admits without World ID, no check in time: no send of its own; the line names the presence check, never World App", () => {
    const admitted: NoticeCardMode = { kind: "presence", send: false, canSign: false, admitted: true };
    expect(E.withCheckAdmitted).toBe("The notice is sent to this address when you continue at the presence check.");
    for (const step of [
      { kind: "to_send", email: RECORDED, alsoUntil: null },
      { kind: "failed", email: RECORDED },
    ] as NoticeEmailStep[]) {
      const html = cardIn(admitted, step);
      expect(buttonAttributes(html, E.send)).toBeNull();
      expect(textOf(html)).toContain(E.withCheckAdmitted);
      expect(textOf(html)).not.toContain(E.withCheck);
      expect(textOf(html)).not.toContain("World App");
      // Otherwise the card is the World ID Guardian's, word for word.
      expect(html.replace(E.withCheckAdmitted, E.withCheck)).toBe(cardIn(WITH_CHECK, step));
    }
    // A check in time, and the server ready: as for anyone.
    for (const [mode, same] of [
      [{ kind: "presence", send: true, canSign: false, admitted: true }, CONFIRMED],
      [{ kind: "presence", send: true, canSign: true, admitted: true }, READY],
    ] as [NoticeCardMode, NoticeCardMode][])
      expect(cardIn(mode, { kind: "sent", email: RECORDED, sentAt: SENT_AT })).toBe(
        cardIn(same, { kind: "sent", email: RECORDED, sentAt: SENT_AT }),
      );
  });
});
