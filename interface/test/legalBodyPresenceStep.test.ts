/**
 * The presence check in World App before the signature, as tables: whether it is asked; what its
 * card shows and offers, read from the order's steps and from the check this visit opened as its
 * status door last answered; when the signature is offered; how the email card sends the notice in
 * each of its two modes; which links the card opens; and which refusals read the steps again.
 * Every function here is pure: the clock comes in as a number, and nothing is sent.
 *
 * The ids, links, times and sentences here are made up for this test.
 */
import { describe, expect, test, vi } from "vitest";
import {
  ApiError,
  type GrantSafetyView,
  type PresenceCheckStatus,
  type PresenceRequestAnswer,
} from "@/lib/api/types";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";
import { beforeSignature, type NoticeEmailStep } from "@/lib/legalBody/grantSafetyStep";
import { PRESENCE_GRACE_MS } from "@/lib/legalBody/polling";
import {
  PRESENCE_SERVER_CODES,
  noticeCardMode,
  openedPresenceCheck,
  presenceAsked,
  presenceLink,
  presenceSentenceOf,
  presenceStep,
  readsStepsAgain,
  signatureGate,
  type OpenPresenceCheck,
  type PresenceStep,
} from "@/lib/legalBody/presenceStep";

const P = LEGAL_BODY_COPY.agreement.presence;

/** The made-up second the check was opened, and its request's end, 300 seconds later. */
const OPENED = 1_796_000_000;
const ENDS = OPENED + 300;
const PASSED_AT = OPENED + 40;
const VALID_UNTIL = PASSED_AT + 900;
const LINK = "https://world.example.test/verify?t=made-up&i=made-up-request";
const QR = "data:image/png;base64,bWFkZS11cA==";
const SENTENCE = 'A made-up sentence of the server\'s, with "quotes" & <angle> brackets.';

type Presence = GrantSafetyView["presence"];

/** The steps as the server answers them where the check and the notice are required: an address
 *  on record, the Guardian enrolled, no check yet. */
function view(
  over: { needed?: boolean; ready?: boolean; presence?: Partial<Presence>; notice?: Partial<GrantSafetyView["notice"]> } = {},
): GrantSafetyView {
  return {
    needed: over.needed ?? true,
    presence: {
      required: true,
      enrolled: true,
      admitted: false,
      status: "none",
      passedAt: null,
      validUntil: null,
      ...over.presence,
    },
    notice: { required: true, address: "recorded", status: "none", sentAt: null, delivery: null, ...over.notice },
    ready: over.ready ?? false,
  };
}

const answered = (data: GrantSafetyView) => ({ data, error: null, pending: false });

/** The check this visit opened, from the request door's answer. */
function opened(over: Partial<OpenPresenceCheck> = {}): OpenPresenceCheck {
  return {
    checkId: "4c0f3a39-1d0e-4f5a-9b7e-made0up00001",
    connectorURI: LINK,
    expiresAt: ENDS,
    qr: QR,
    openedAtMs: OPENED * 1000,
    ...over,
  };
}

function status(over: Partial<PresenceCheckStatus> = {}): PresenceCheckStatus {
  return { status: "pending", code: null, message: null, passedAt: null, validUntil: null, ...over };
}

const refusal = (s: number, code: string, message = SENTENCE) => new ApiError(s, { code, message });

/** The card's step for an agreement adopted in words, not adopted, the steps read as `v`. */
function step(
  v: GrantSafetyView,
  p: {
    check?: OpenPresenceCheck | null;
    status?: { data: PresenceCheckStatus | undefined; error: unknown };
    nowMs?: number;
  } = {},
): PresenceStep {
  return presenceStep({
    inWords: true,
    adopted: false,
    safety: answered(v),
    check: p.check ?? null,
    status: p.status ?? { data: undefined, error: null },
    nowMs: p.nowMs ?? OPENED * 1000,
  });
}

const START_NONE: PresenceStep = { kind: "start", before: { kind: "none" }, addressFirst: false, admitted: false };

describe("presenceAsked", () => {
  test("an agreement of today's kind, or an order adopted: not asked, whatever the steps say", () => {
    for (const [inWords, adopted] of [
      [false, false],
      [true, true],
      [false, true],
    ] as const)
      expect(presenceAsked({ inWords, adopted, safety: answered(view()) })).toBe(false);
  });

  test("the steps not read, or read with a failure: not asked here (the email card says the read's state)", () => {
    for (const safety of [
      { data: undefined, error: null, pending: true },
      { data: undefined, error: refusal(503, "x"), pending: false },
      // An answer kept from before, beside a failed read: the failure is said first.
      { data: view(), error: refusal(503, "x"), pending: false },
      { data: undefined, error: null, pending: false },
    ])
      expect(presenceAsked({ inWords: true, adopted: false, safety })).toBe(false);
  });

  test("a grant that needs no step, or a deployment that does not require the check: not asked", () => {
    expect(presenceAsked({ inWords: true, adopted: false, safety: answered(view({ needed: false })) })).toBe(false);
    expect(
      presenceAsked({ inWords: true, adopted: false, safety: answered(view({ presence: { required: false } })) }),
    ).toBe(false);
  });

  test("a check already used by the adoption: not asked", () => {
    expect(
      presenceAsked({ inWords: true, adopted: false, safety: answered(view({ presence: { status: "used" } })) }),
    ).toBe(false);
  });

  test("required, on each other status: asked", () => {
    for (const s of ["none", "pending", "passed", "expired"] as const)
      expect(presenceAsked({ inWords: true, adopted: false, safety: answered(view({ presence: { status: s } })) })).toBe(
        true,
      );
  });
});

describe("presenceStep, with no check opened on this visit", () => {
  test("not asked: hidden", () => {
    expect(
      presenceStep({
        inWords: false,
        adopted: false,
        safety: answered(view()),
        check: opened(),
        status: { data: status({ status: "passed", passedAt: PASSED_AT, validUntil: VALID_UNTIL }), error: null },
        nowMs: OPENED * 1000,
      }),
    ).toEqual({ kind: "hidden" });
    expect(step(view({ presence: { required: false } }))).toEqual({ kind: "hidden" });
    expect(step(view({ presence: { status: "used", passedAt: PASSED_AT, validUntil: VALID_UNTIL } }))).toEqual({
      kind: "hidden",
    });
  });

  test("no check yet: start, with the button open", () => {
    expect(step(view())).toEqual(START_NONE);
  });

  test("a request still open from before this visit: start, which the request door answers with the same check", () => {
    expect(step(view({ presence: { status: "pending" } }))).toEqual(START_NONE);
  });

  test("no address recorded where the notice is required: start, the button waiting for the address", () => {
    expect(step(view({ notice: { address: "missing" } }))).toEqual({
      kind: "start",
      before: { kind: "none" },
      addressFirst: true,
      admitted: false,
    });
    // Where the notice is not required, no address is asked for.
    expect(step(view({ notice: { required: false, address: "missing" } }))).toEqual(START_NONE);
  });

  test("the Guardian's World ID check holds no session: not_enrolled, nothing to press", () => {
    expect(step(view({ presence: { enrolled: false } }))).toEqual({ kind: "not_enrolled" });
    expect(step(view({ presence: { enrolled: false, status: "pending" } }))).toEqual({ kind: "not_enrolled" });
  });

  test("a confirmation in time: passed, with the server's times", () => {
    expect(step(view({ presence: { status: "passed", passedAt: PASSED_AT, validUntil: VALID_UNTIL } }))).toEqual({
      kind: "passed",
      passedAt: PASSED_AT,
      validUntil: VALID_UNTIL,
      admitted: false,
    });
  });

  test("a confirmation more than 15 minutes old: start again, saying when it was", () => {
    expect(step(view({ presence: { status: "expired", passedAt: PASSED_AT, validUntil: VALID_UNTIL } }))).toEqual({
      kind: "start",
      before: { kind: "pass_expired", passedAt: PASSED_AT },
      addressFirst: false,
      admitted: false,
    });
  });
});

describe("presenceStep, with the check this visit opened", () => {
  test("not read yet: waiting, with its link, its QR code and the seconds to its end", () => {
    expect(step(view({ presence: { status: "pending" } }), { check: opened() })).toEqual({
      kind: "waiting",
      link: LINK,
      qr: QR,
      secondsLeft: 300,
      sentence: null,
    });
  });

  test("pending: the seconds left follow the screen's clock, and stop at 0", () => {
    const at = (seconds: number) =>
      step(view({ presence: { status: "pending" } }), {
        check: opened(),
        status: { data: status(), error: null },
        nowMs: (OPENED + seconds) * 1000 + 999,
      });
    expect(at(0)).toMatchObject({ kind: "waiting", secondsLeft: 300 });
    expect(at(120)).toMatchObject({ kind: "waiting", secondsLeft: 180 });
    expect(at(299)).toMatchObject({ kind: "waiting", secondsLeft: 1 });
    expect(at(300)).toMatchObject({ kind: "waiting", secondsLeft: 0 });
    expect(at(310)).toMatchObject({ kind: "waiting", secondsLeft: 0 });
  });

  test("still pending once the wait is over by the screen's clock: start again, the request ended", () => {
    const over = ENDS * 1000 + PRESENCE_GRACE_MS;
    const s = (nowMs: number) =>
      step(view({ presence: { status: "pending" } }), { check: opened(), status: { data: status(), error: null }, nowMs });
    expect(s(over - 1)).toMatchObject({ kind: "waiting", secondsLeft: 0 });
    expect(s(over)).toEqual({ kind: "start", before: { kind: "request_ended" }, addressFirst: false, admitted: false });
  });

  test("passed: passed, with the status door's times, before the steps are read again", () => {
    for (const s of ["none", "pending"] as const)
      expect(
        step(view({ presence: { status: s } }), {
          check: opened(),
          status: { data: status({ status: "passed", passedAt: PASSED_AT, validUntil: VALID_UNTIL }), error: null },
        }),
      ).toEqual({ kind: "passed", passedAt: PASSED_AT, validUntil: VALID_UNTIL, admitted: false });
  });

  test("passed, but the steps read since say that confirmation is more than 15 minutes old: start again", () => {
    expect(
      step(view({ presence: { status: "expired", passedAt: PASSED_AT, validUntil: VALID_UNTIL } }), {
        check: opened(),
        status: { data: status({ status: "passed", passedAt: PASSED_AT, validUntil: VALID_UNTIL }), error: null },
      }),
    ).toEqual({ kind: "start", before: { kind: "pass_expired", passedAt: PASSED_AT }, addressFirst: false, admitted: false });
  });

  test("failed: start again, under the server's sentence as served", () => {
    expect(
      step(view(), {
        check: opened(),
        status: { data: status({ status: "failed", code: "presence_replayed", message: SENTENCE }), error: null },
      }),
    ).toEqual({ kind: "start", before: { kind: "failed", sentence: SENTENCE }, addressFirst: false, admitted: false });
  });

  test("failed with no sentence served: the card's own line", () => {
    expect(
      step(view(), { check: opened(), status: { data: status({ status: "failed", code: "x" }), error: null } }),
    ).toEqual({ kind: "start", before: { kind: "failed", sentence: P.failed }, addressFirst: false, admitted: false });
  });

  test("expired: start again, the request ended", () => {
    expect(step(view(), { check: opened(), status: { data: status({ status: "expired" }), error: null } })).toEqual({
      kind: "start",
      before: { kind: "request_ended" },
      addressFirst: false,
      admitted: false,
    });
  });

  test("a read refused (a 4xx): start again, under that refusal's sentence", () => {
    for (const [s, code] of [
      [404, "not_found"],
      [401, "unauthorized"],
      [403, "real_human_required"],
    ] as const)
      expect(
        step(view({ presence: { status: "pending" } }), {
          check: opened(),
          status: { data: status(), error: refusal(s, code) },
        }),
      ).toEqual({ kind: "start", before: { kind: "failed", sentence: SENTENCE }, addressFirst: false, admitted: false });
  });

  test("a read that failed otherwise: still waiting, with the server's sentence where one came back", () => {
    expect(
      step(view({ presence: { status: "pending" } }), {
        check: opened(),
        status: { data: status(), error: refusal(503, "presence_unavailable") },
      }),
    ).toMatchObject({ kind: "waiting", sentence: SENTENCE });
    expect(
      step(view({ presence: { status: "pending" } }), {
        check: opened(),
        status: { data: undefined, error: new TypeError("Failed to fetch") },
      }),
    ).toMatchObject({ kind: "waiting", sentence: null });
  });

  test("a link this page does not open: waiting, with no link and no QR code", () => {
    for (const uri of ["http://world.example.test/verify", "javascript:alert(1)", "data:text/html,x", "not a link"])
      expect(step(view(), { check: opened({ connectorURI: uri }) })).toEqual({
        kind: "waiting",
        link: null,
        qr: null,
        secondsLeft: 300,
        sentence: null,
      });
  });

  test("no QR code drawn: waiting, with the link alone", () => {
    expect(step(view(), { check: opened({ qr: null }) })).toMatchObject({ kind: "waiting", link: LINK, qr: null });
  });

  test("while a confirmation is in time, no new check is offered, whatever this visit's check says", () => {
    const inTime = view({ presence: { status: "passed", passedAt: PASSED_AT, validUntil: VALID_UNTIL } });
    for (const data of [
      undefined,
      status(),
      status({ status: "failed", code: "presence_replayed", message: SENTENCE }),
      status({ status: "expired" }),
    ])
      expect(step(inTime, { check: opened(), status: { data, error: null } })).toEqual({
        kind: "passed",
        passedAt: PASSED_AT,
        validUntil: VALID_UNTIL,
        admitted: false,
      });
  });

  test("a whole check: start, waiting, passed", () => {
    const walk = [
      step(view()),
      step(view({ presence: { status: "pending" } }), { check: opened(), status: { data: status(), error: null } }),
      step(view({ presence: { status: "pending" } }), {
        check: opened(),
        status: { data: status({ status: "passed", passedAt: PASSED_AT, validUntil: VALID_UNTIL }), error: null },
      }),
      step(view({ presence: { status: "passed", passedAt: PASSED_AT, validUntil: VALID_UNTIL } }), {
        check: opened(),
        status: { data: status({ status: "passed", passedAt: PASSED_AT, validUntil: VALID_UNTIL }), error: null },
      }),
    ];
    expect(walk.map((s) => s.kind)).toEqual(["start", "waiting", "passed", "passed"]);
  });
});

describe("presenceStep, for an account Novi Corpus admits without World ID", () => {
  /** The steps of an admitted account: never enrolled, admitted. */
  const admitted = (over: { presence?: Partial<Presence>; notice?: Partial<GrantSafetyView["notice"]> } = {}) =>
    view({ presence: { enrolled: false, admitted: true, ...over.presence }, notice: over.notice });

  test("no check yet, or a request open from before: start, marked admitted, never not_enrolled", () => {
    for (const s of ["none", "pending"] as const)
      expect(step(admitted({ presence: { status: s } }))).toEqual({
        kind: "start",
        before: { kind: "none" },
        addressFirst: false,
        admitted: true,
      });
  });

  test("no address recorded where the notice is required: start, marked admitted, the button waiting for the address", () => {
    expect(step(admitted({ notice: { address: "missing" } }))).toEqual({
      kind: "start",
      before: { kind: "none" },
      addressFirst: true,
      admitted: true,
    });
  });

  test("a check in time: passed, marked admitted, with the server's times", () => {
    expect(step(admitted({ presence: { status: "passed", passedAt: PASSED_AT, validUntil: VALID_UNTIL } }))).toEqual({
      kind: "passed",
      passedAt: PASSED_AT,
      validUntil: VALID_UNTIL,
      admitted: true,
    });
  });

  test("a check more than 15 minutes old: start, marked admitted, saying when it was", () => {
    expect(step(admitted({ presence: { status: "expired", passedAt: PASSED_AT, validUntil: VALID_UNTIL } }))).toEqual({
      kind: "start",
      before: { kind: "pass_expired", passedAt: PASSED_AT },
      addressFirst: false,
      admitted: true,
    });
  });

  test("the email card: the presence mode, marked admitted", () => {
    expect(noticeCardMode(admitted())).toEqual({ kind: "presence", send: false, canSign: false, admitted: true });
    expect(
      noticeCardMode(
        view({
          ready: true,
          presence: { enrolled: false, admitted: true, status: "passed" },
          notice: { status: "sent", sentAt: OPENED },
        }),
      ),
    ).toEqual({ kind: "presence", send: true, canSign: true, admitted: true });
  });
});

describe("openedPresenceCheck: what the screen follows of the request door's answer", () => {
  const ANSWER: PresenceRequestAnswer = {
    checkId: "4c0f3a39-1d0e-4f5a-9b7e-made0up00001",
    connectorURI: LINK,
    expiresAt: ENDS,
    admitted: false,
  };

  test("a check in World App: the check to follow, its link drawn once as a QR code, timed after the drawing", async () => {
    const draw = vi.fn(async () => QR);
    const now = vi.fn(() => OPENED * 1000);
    expect(await openedPresenceCheck(ANSWER, draw, now)).toEqual(opened());
    expect(draw.mock.calls).toEqual([[LINK]]);
    expect(now).toHaveBeenCalledTimes(1);
  });

  test("a link this page does not open: the check to follow, with no QR code drawn", async () => {
    const draw = vi.fn(async () => QR);
    const check = await openedPresenceCheck({ ...ANSWER, connectorURI: "javascript:alert(1)" }, draw, () => 0);
    expect(check).toMatchObject({ connectorURI: "javascript:alert(1)", qr: null });
    expect(draw).not.toHaveBeenCalled();
  });

  test("an account Novi Corpus admits without World ID: nothing to follow, so no wait, no QR code and no poll", async () => {
    const draw = vi.fn(async () => QR);
    const now = vi.fn(() => 0);
    expect(await openedPresenceCheck({ ...ANSWER, connectorURI: null, admitted: true }, draw, now)).toBeNull();
    expect(draw).not.toHaveBeenCalled();
    expect(now).not.toHaveBeenCalled();
  });
});

describe("signatureGate: the presence card and the adopt button", () => {
  const sent: NoticeEmailStep = { kind: "sent", email: "guardian@example.test", sentAt: OPENED };
  const toSend: NoticeEmailStep = { kind: "to_send", email: "guardian@example.test", alsoUntil: null };
  const sending: NoticeEmailStep = { kind: "sending", email: "guardian@example.test" };
  const hidden: NoticeEmailStep = { kind: "hidden" };

  test("the draft not read: no presence card, and the button closed", () => {
    for (const noticePending of [false, true])
      expect(signatureGate({ read: false, noticePending, notice: sent, presence: true, ready: true })).toEqual({
        presenceCard: false,
        adopt: false,
      });
  });

  test("the Guardian's notice not continued: no presence card (the screen draws the notice's Continue in place of the button, as today)", () => {
    expect(signatureGate({ read: true, noticePending: true, notice: sent, presence: true, ready: true }).presenceCard).toBe(
      false,
    );
  });

  test("the check asked: its card, and the button open only on ready", () => {
    expect(signatureGate({ read: true, noticePending: false, notice: sent, presence: true, ready: false })).toEqual({
      presenceCard: true,
      adopt: false,
    });
    expect(signatureGate({ read: true, noticePending: false, notice: sent, presence: true, ready: true })).toEqual({
      presenceCard: true,
      adopt: true,
    });
  });

  test("a notice sent with no confirmation in time does not open the signature", () => {
    expect(signatureGate({ read: true, noticePending: false, notice: sent, presence: true, ready: false }).adopt).toBe(false);
  });

  test("a confirmation in time with the notice not sent does not open it either", () => {
    for (const notice of [toSend, sending])
      expect(signatureGate({ read: true, noticePending: false, notice, presence: true, ready: true }).adopt).toBe(false);
  });

  test("the check asked where the notice is not: the button follows ready alone", () => {
    expect(signatureGate({ read: true, noticePending: false, notice: hidden, presence: true, ready: false })).toEqual({
      presenceCard: true,
      adopt: false,
    });
    expect(signatureGate({ read: true, noticePending: false, notice: hidden, presence: true, ready: true }).adopt).toBe(true);
  });

  test("the check not asked: no presence card, and the button is beforeSignature's for every step of the notice, with ready as the server says it", () => {
    // Where the check is not asked, the server's ready is the notice sent (or no step at all).
    const steps: [NoticeEmailStep, boolean][] = [
      [hidden, false],
      [hidden, true],
      [{ kind: "reading" }, false],
      [{ kind: "unreadable", sentence: SENTENCE }, false],
      [{ kind: "address", proposed: null }, false],
      [toSend, false],
      [sending, false],
      [{ kind: "failed", email: null }, false],
      [sent, true],
    ];
    for (const [notice, ready] of steps)
      for (const read of [false, true])
        for (const noticePending of [false, true])
          expect([notice.kind, signatureGate({ read, noticePending, notice, presence: false, ready })]).toEqual([
            notice.kind,
            { presenceCard: false, adopt: beforeSignature({ read, noticePending, step: notice }).adopt },
          ]);
  });
});

describe("noticeCardMode: the email card's two modes", () => {
  test("the check not required (or no steps read, or no grant to sign): today's card", () => {
    for (const v of [undefined, view({ presence: { required: false } }), view({ needed: false })])
      expect(noticeCardMode(v)).toEqual({ kind: "own" });
  });

  test("the check required: no send of its own until a confirmation is in time; you can sign only on ready", () => {
    expect(noticeCardMode(view())).toEqual({ kind: "presence", send: false, canSign: false, admitted: false });
    for (const s of ["pending", "expired"] as const)
      expect(noticeCardMode(view({ presence: { status: s } }))).toEqual({
        kind: "presence",
        send: false,
        canSign: false,
        admitted: false,
      });
    expect(noticeCardMode(view({ presence: { status: "passed" } }))).toEqual({
      kind: "presence",
      send: true,
      canSign: false,
      admitted: false,
    });
    expect(
      noticeCardMode(view({ ready: true, presence: { status: "passed" }, notice: { status: "sent", sentAt: OPENED } })),
    ).toEqual({ kind: "presence", send: true, canSign: true, admitted: false });
  });
});

describe("presenceLink", () => {
  test("an https link is opened and drawn as it is; anything else is not", () => {
    expect(presenceLink(LINK)).toBe(LINK);
    for (const uri of ["http://world.example.test/verify", "javascript:alert(1)", "data:text/html,x", "", "world.example.test/verify"])
      expect(presenceLink(uri)).toBeNull();
  });

  test("no link served (an account Novi Corpus admits without World ID): none opened", () => {
    expect(presenceLink(null)).toBeNull();
  });
});

describe("refusals", () => {
  test("presenceSentenceOf: the server's sentence, or the card's own line", () => {
    expect(presenceSentenceOf(refusal(409, "presence_not_enrolled"))).toBe(SENTENCE);
    expect(presenceSentenceOf(new TypeError("Failed to fetch"))).toBe(P.noAnswer);
    expect(presenceSentenceOf(undefined)).toBe(P.noAnswer);
  });

  test("readsStepsAgain: the presence step's refusals and a stale message read the steps again; nothing else does", () => {
    expect([...PRESENCE_SERVER_CODES]).toEqual([
      "presence_required",
      "presence_expired",
      "adoption_stale",
      "presence_not_enrolled",
      "presence_not_needed",
    ]);
    for (const code of PRESENCE_SERVER_CODES) expect(readsStepsAgain(refusal(409, code))).toBe(true);
    for (const code of ["grant_notice_pending", "presence_unavailable", "constructor", "__proto__", "rate_limited"])
      expect(readsStepsAgain(refusal(409, code))).toBe(false);
    for (const e of [new TypeError("Failed to fetch"), undefined, "presence_required"]) expect(readsStepsAgain(e)).toBe(false);
  });
});
