"use client";

import type { ReactNode } from "react";
import { Button, Callout, Card, SectionTitle, Spinner } from "@/components/onboarding/primitives";
import { utcMinute } from "@/lib/legalBody/agreement";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import type { PresenceBefore, PresenceStep } from "@/lib/legalBody/presenceStep";

const A = LEGAL_BODY_COPY.agreement;
const P = A.presence;

const LINE = "text-[13px] leading-[1.6] text-muted";
/** The link World App opens, drawn as the screens draw a ghost button. */
const LINK_BUTTON =
  "inline-flex items-center justify-center gap-2 rounded-full border hairline-strong bg-paper/40 px-5 py-2.5 text-[13.5px] font-medium text-ink transition-colors hover:bg-paper-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60";

/** A time the server gave in unix seconds, to the minute in UTC, or null for none it can read. */
function minuteOf(seconds: number | null): string | null {
  return seconds === null ? null : utcMinute(seconds * 1000);
}

/** Seconds in words: "1 second", "N seconds". */
function secondsWords(n: number): string {
  return n === 1 ? A.words.second : fillCopy(A.words.seconds, { n: String(n) });
}

/** What came before a new check, said above its button. */
function Before({ before }: { before: PresenceBefore }): ReactNode {
  switch (before.kind) {
    case "none":
      return null;
    case "failed":
      return (
        <Callout tone="warn" className="mt-4">
          {before.sentence}
        </Callout>
      );
    case "request_ended":
      return <p className={`mt-4 ${LINE}`}>{P.requestEnded}</p>;
    case "pass_expired": {
      const at = minuteOf(before.passedAt);
      return (
        <p className={`mt-4 ${LINE}`}>
          {at === null ? P.passExpiredNoTime : fillCopy(P.passExpired, { time: at })}
        </p>
      );
    }
  }
}

/**
 * The presence check in World App, before the signature: a render of its step (`presenceStep`).
 * It holds no state. A check is asked for by a click only (`onStart`); while its request waits,
 * the link World App opens stands as a QR code to scan from a computer and as a link to open on a
 * phone, with the seconds left and the page's own reading of the check. Every refusal and every
 * failed check is the server's sentence, as served (`said`, the last click's). For an account
 * Novi Corpus admits without World ID (a step marked `admitted`), the card asks for no World App:
 * its own heading, intro, button (always Continue) and lines, no QR code and no link. Rendering
 * calls nothing.
 */
export function PresenceCard({
  step,
  said,
  busy,
  onStart,
}: {
  step: PresenceStep;
  /** What the last click on this card came to, when it opened no check: the server's sentence. */
  said: string | null;
  /** A click on this card is in flight. */
  busy: boolean;
  onStart: () => void;
}) {
  if (step.kind === "hidden") return null;
  const admitted = (step.kind === "start" || step.kind === "passed") && step.admitted;

  let body: ReactNode;
  switch (step.kind) {
    case "not_enrolled":
      body = (
        <Callout tone="warn" className="mt-4">
          {P.notEnrolled}
        </Callout>
      );
      break;
    case "start":
      body = (
        <>
          <Before before={step.before} />
          {step.addressFirst && (
            <p className={`mt-4 ${LINE}`}>{admitted ? P.addressFirstAdmitted : P.addressFirst}</p>
          )}
          {said !== null && (
            <Callout tone="warn" className="mt-4">
              {said}
            </Callout>
          )}
          <div>
            <Button
              className="mt-5"
              onClick={onStart}
              disabled={step.addressFirst}
              loading={busy}
            >
              {admitted ? P.startAdmitted : step.before.kind === "none" ? P.start : P.startAgain}
            </Button>
          </div>
        </>
      );
      break;
    case "waiting":
      body = (
        <>
          {step.link === null ? (
            <p className={`mt-4 ${LINE}`}>{P.linkUnreadable}</p>
          ) : (
            <div className="mt-4 flex flex-col items-start gap-3">
              {step.qr !== null && (
                // A data: address drawn in the browser: next/image has nothing to optimise.
                // eslint-disable-next-line @next/next/no-img-element -- see the line above
                <img src={step.qr} alt={P.qrAlt} width={240} height={240} />
              )}
              <p className={LINE}>{P.scan}</p>
              <a className={LINK_BUTTON} href={step.link} target="_blank" rel="noreferrer">
                {P.open}
              </a>
            </div>
          )}
          <p className={`mt-4 ${LINE}`}>
            {fillCopy(P.left, { left: secondsWords(step.secondsLeft) })}
          </p>
          <p className={`mt-1 flex items-center gap-2 ${LINE}`}>
            <Spinner className="h-3.5 w-3.5" />
            <span>{A.email.checksItself}</span>
          </p>
          {step.sentence !== null && (
            <Callout tone="warn" className="mt-4">
              {step.sentence}
            </Callout>
          )}
        </>
      );
      break;
    case "passed": {
      const at = minuteOf(step.passedAt);
      const until = minuteOf(step.validUntil);
      body = (
        <p className="mt-4 text-[13px] leading-[1.6] text-ink">
          {at === null || until === null
            ? admitted
              ? P.passedAdmittedNoTime
              : P.passedNoTime
            : fillCopy(admitted ? P.passedAdmitted : P.passed, { time: at, until })}
        </p>
      );
      break;
    }
  }

  return (
    <Card className="mt-6 p-6">
      <SectionTitle>{admitted ? P.headingAdmitted : P.heading}</SectionTitle>
      <p className={`mt-3 ${LINE}`}>{admitted ? P.introAdmitted : P.intro}</p>
      {body}
    </Card>
  );
}
