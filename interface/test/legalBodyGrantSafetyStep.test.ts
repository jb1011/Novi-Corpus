/**
 * The notice by email before the signature, as tables: what the card shows, read from the order's
 * steps and the address on record; whether the signature is offered; and what a refusal at the
 * adoption-message door means for the card. Every function here is pure: no clock, no request.
 *
 * The addresses, times and sentences here are made up for this test.
 */
import { describe, expect, test } from "vitest";
import { ApiError, type GrantSafetyView, type GuardianEmailView } from "@/lib/api/types";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";
import {
  beforeSignature,
  noticeDoorOutcome,
  noticeEmailStep,
  noticeSentenceOf,
  signatureOpen,
  type NoticeEmailStep,
} from "@/lib/legalBody/grantSafetyStep";

const E = LEGAL_BODY_COPY.agreement.email;

/** The steps as the server answers them for an order whose grant needs the notice, where the
 *  deployment requires it: an address on record, nothing queued yet. */
function view(
  over: Partial<Omit<GrantSafetyView, "notice">> & { notice?: Partial<GrantSafetyView["notice"]> } = {},
): GrantSafetyView {
  return {
    needed: over.needed ?? true,
    presence: { required: false, enrolled: false, admitted: false, status: "none", passedAt: null, validUntil: null },
    notice: {
      required: true,
      address: "recorded",
      status: "none",
      sentAt: null,
      delivery: null,
      ...over.notice,
    },
    ready: over.ready ?? false,
  };
}

const RECORDED = "guardian@example.test";
const PROPOSED = "formation-party@example.test";
const SENT_AT = 1_796_000_000;
const ALSO_UNTIL = 1_796_600_000;

function email(over: Partial<GuardianEmailView> = {}): GuardianEmailView {
  return { email: RECORDED, recordedAt: 1_795_000_000, alsoNotifiedUntil: null, proposed: null, ...over };
}

/** A read that came back with `data`. */
const answered = (data: GrantSafetyView) => ({ data, error: null, pending: false });

/** The step of an agreement adopted in words, not yet adopted; the address's read answered as
 *  given (`undefined`: not back), else with the address on record. */
const step = (
  safety: { data: GrantSafetyView | undefined; error: unknown; pending: boolean },
  ...read: [GuardianEmailView | undefined] | []
): NoticeEmailStep =>
  noticeEmailStep({
    inWords: true,
    adopted: false,
    safety,
    email: read.length === 0 ? email() : read[0],
  });

const refusal = (status: number, code: string, message: string) => new ApiError(status, { code, message });

describe("noticeEmailStep, line by line", () => {
  test("an agreement of today's kind: hidden, whatever the reads say", () => {
    for (const safety of [
      { data: undefined, error: null, pending: true },
      { data: undefined, error: new TypeError("Failed to fetch"), pending: false },
      answered(view()),
    ])
      expect(noticeEmailStep({ inWords: false, adopted: false, safety, email: email() })).toEqual({
        kind: "hidden",
      });
  });

  test("an order already adopted: hidden, whatever the reads say", () => {
    for (const safety of [
      { data: undefined, error: null, pending: true },
      answered(view({ notice: { address: "missing" } })),
    ])
      expect(noticeEmailStep({ inWords: true, adopted: true, safety, email: email() })).toEqual({
        kind: "hidden",
      });
  });

  test("the steps' read in flight: reading", () => {
    expect(step({ data: undefined, error: null, pending: true })).toEqual({ kind: "reading" });
  });

  test("the steps' read failed: unreadable, with the server's sentence as served", () => {
    const sentence = 'A made-up sentence of the server\'s, with "quotes" & <angle> brackets.';
    expect(step({ data: undefined, error: refusal(503, "x", sentence), pending: false })).toEqual({
      kind: "unreadable",
      sentence,
    });
  });

  test("the steps' read failed with no answer of the API's: unreadable, with the card's own line", () => {
    expect(step({ data: undefined, error: new TypeError("Failed to fetch"), pending: false })).toEqual({
      kind: "unreadable",
      sentence: E.noAnswer,
    });
  });

  test("a grant that needs no step, or a deployment that does not require the notice: hidden", () => {
    expect(step(answered(view({ needed: false })))).toEqual({ kind: "hidden" });
    expect(step(answered(view({ notice: { required: false } })))).toEqual({ kind: "hidden" });
    expect(
      step(answered(view({ ready: true, notice: { required: false, status: "skipped" } }))),
    ).toEqual({ kind: "hidden" });
  });

  test("ready: sent, with the server's second and the address on record", () => {
    expect(step(answered(view({ ready: true, notice: { status: "sent", sentAt: SENT_AT } })))).toEqual({
      kind: "sent",
      email: RECORDED,
      sentAt: SENT_AT,
    });
  });

  test("no address on record: address, with the address the server proposes, or null", () => {
    const missing = answered(view({ notice: { address: "missing" } }));
    expect(step(missing, email({ email: null, proposed: PROPOSED }))).toEqual({
      kind: "address",
      proposed: PROPOSED,
    });
    expect(step(missing, email({ email: null, proposed: null }))).toEqual({ kind: "address", proposed: null });
    // The address's read not back yet: nothing is proposed.
    expect(step(missing, undefined)).toEqual({ kind: "address", proposed: null });
  });

  test("queued: sending", () => {
    expect(step(answered(view({ notice: { status: "queued" } })))).toEqual({
      kind: "sending",
      email: RECORDED,
    });
  });

  test("failed: failed", () => {
    expect(step(answered(view({ notice: { status: "failed" } })))).toEqual({
      kind: "failed",
      email: RECORDED,
    });
  });

  test("sent: sent, with the server's second", () => {
    expect(step(answered(view({ notice: { status: "sent", sentAt: SENT_AT } })))).toEqual({
      kind: "sent",
      email: RECORDED,
      sentAt: SENT_AT,
    });
  });

  test("none and skipped: to_send, with the end of the earlier address's notices", () => {
    for (const status of ["none", "skipped"] as const) {
      expect(step(answered(view({ notice: { status } })))).toEqual({
        kind: "to_send",
        email: RECORDED,
        alsoUntil: null,
      });
      expect(step(answered(view({ notice: { status } })), email({ alsoNotifiedUntil: ALSO_UNTIL }))).toEqual({
        kind: "to_send",
        email: RECORDED,
        alsoUntil: ALSO_UNTIL,
      });
    }
  });

  test("the address's read not back: the card names no address", () => {
    expect(step(answered(view()), undefined)).toEqual({ kind: "to_send", email: null, alsoUntil: null });
    expect(step(answered(view({ notice: { status: "queued" } })), undefined)).toEqual({
      kind: "sending",
      email: null,
    });
    expect(step(answered(view({ notice: { status: "failed" } })), undefined)).toEqual({
      kind: "failed",
      email: null,
    });
    expect(step(answered(view({ ready: true, notice: { status: "sent" } })), undefined)).toEqual({
      kind: "sent",
      email: null,
      sentAt: null,
    });
  });

  test("a whole wait: address, to_send, sending, sent", () => {
    const walk = [
      step(answered(view({ notice: { address: "missing" } })), email({ email: null, proposed: PROPOSED })),
      step(answered(view())),
      step(answered(view({ notice: { status: "queued" } }))),
      step(answered(view({ ready: true, notice: { status: "sent", sentAt: SENT_AT } }))),
    ];
    expect(walk.map((s) => s.kind)).toEqual(["address", "to_send", "sending", "sent"]);
    expect(walk.map(signatureOpen)).toEqual([false, false, false, true]);
  });
});

describe("signatureOpen", () => {
  test("offered where nothing is asked, or once the notice was sent; closed in every other step", () => {
    const cases: [NoticeEmailStep, boolean][] = [
      [{ kind: "hidden" }, true],
      [{ kind: "sent", email: RECORDED, sentAt: SENT_AT }, true],
      [{ kind: "sent", email: null, sentAt: null }, true],
      [{ kind: "reading" }, false],
      [{ kind: "unreadable", sentence: "Not now." }, false],
      [{ kind: "address", proposed: PROPOSED }, false],
      [{ kind: "to_send", email: RECORDED, alsoUntil: null }, false],
      [{ kind: "sending", email: RECORDED }, false],
      [{ kind: "failed", email: RECORDED }, false],
    ];
    for (const [s, open] of cases) expect([s.kind, signatureOpen(s)]).toEqual([s.kind, open]);
  });
});

describe("beforeSignature: the card and the adopt button", () => {
  const sent: NoticeEmailStep = { kind: "sent", email: RECORDED, sentAt: SENT_AT };
  const toSend: NoticeEmailStep = { kind: "to_send", email: RECORDED, alsoUntil: null };
  const hidden: NoticeEmailStep = { kind: "hidden" };

  test("the draft not read: no card, and the button closed, as today", () => {
    for (const s of [hidden, toSend, sent])
      expect(beforeSignature({ read: false, noticePending: false, step: s })).toEqual({
        card: false,
        adopt: false,
      });
  });

  test("the Guardian's notice not continued: no card", () => {
    expect(beforeSignature({ read: true, noticePending: true, step: toSend }).card).toBe(false);
  });

  test("the draft read and the notice continued: the card, and the button open only once the notice was sent", () => {
    expect(beforeSignature({ read: true, noticePending: false, step: toSend })).toEqual({
      card: true,
      adopt: false,
    });
    expect(beforeSignature({ read: true, noticePending: false, step: sent })).toEqual({
      card: true,
      adopt: true,
    });
  });

  test("nothing asked on this order: no card, and the button as today, open once the draft is read", () => {
    expect(beforeSignature({ read: true, noticePending: false, step: hidden })).toEqual({
      card: false,
      adopt: true,
    });
  });
});

describe("noticeDoorOutcome: a refusal at the adoption-message door", () => {
  const SENTENCE = 'A made-up sentence of the server\'s, with "quotes" & <angle> brackets.';

  test("grant_notice_pending starts the wait", () => {
    expect(noticeDoorOutcome(refusal(409, "grant_notice_pending", SENTENCE))).toEqual({
      kind: "wait",
      sentence: SENTENCE,
    });
  });

  test("guardian_email_missing reads the address again", () => {
    expect(noticeDoorOutcome(refusal(409, "guardian_email_missing", SENTENCE))).toEqual({
      kind: "address",
      sentence: SENTENCE,
    });
  });

  test("guardian_notice_outdated and guardian_notice_required ask the notice again", () => {
    for (const code of ["guardian_notice_outdated", "guardian_notice_required"])
      expect(noticeDoorOutcome(refusal(409, code, SENTENCE))).toEqual({
        kind: "notice_again",
        sentence: SENTENCE,
      });
  });

  test("anything else of the API's: its sentence, nothing more", () => {
    for (const [status, code] of [
      [409, "grant_notice_failed"],
      [429, "rate_limited"],
      [409, "grant_ends_too_soon"],
      [500, "internal_error"],
      [0, "timeout"],
    ] as const)
      expect(noticeDoorOutcome(refusal(status, code, SENTENCE))).toEqual({
        kind: "said",
        sentence: SENTENCE,
      });
  });

  test("no answer of the API's: the card's own line", () => {
    for (const e of [new TypeError("Failed to fetch"), new Error("x"), undefined, "a string"])
      expect(noticeDoorOutcome(e)).toEqual({ kind: "said", sentence: E.noAnswer });
  });

  test("noticeSentenceOf: the server's sentence, or the card's own line", () => {
    expect(noticeSentenceOf(refusal(400, "guardian_email_not_valid", SENTENCE))).toBe(SENTENCE);
    expect(noticeSentenceOf(new TypeError("Failed to fetch"))).toBe(E.noAnswer);
  });
});
