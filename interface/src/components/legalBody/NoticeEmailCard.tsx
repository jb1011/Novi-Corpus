"use client";

import { useId, useState, type ReactNode } from "react";
import { Button, Callout, Card, SectionTitle, Spinner } from "@/components/onboarding/primitives";
import { utcMinute } from "@/lib/legalBody/agreement";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import type { NoticeDoorOutcome, NoticeEmailStep } from "@/lib/legalBody/grantSafetyStep";
import type { NoticeCardMode } from "@/lib/legalBody/presenceStep";

const A = LEGAL_BODY_COPY.agreement;
const E = A.email;

/** The colour the screens give a refusal's words. */
const REFUSED = "text-[#ff8a84]";
const FIELD =
  "mt-1 w-full max-w-sm rounded-lg border hairline-strong bg-paper-2/80 px-2.5 py-1.5 text-[13px] text-ink disabled:opacity-45";
const LINE = "text-[13px] leading-[1.6] text-muted";
/** Today's card: its own button sends the notice. */
const OWN: NoticeCardMode = { kind: "own" };

/** A time the server gave in unix seconds, to the minute in UTC, or null for none it can read. */
function minuteOf(seconds: number | null): string | null {
  return seconds === null ? null : utcMinute(seconds * 1000);
}

/**
 * The notice by email, before the signature: a render of its step (`noticeEmailStep`). It holds
 * one piece of state of its own: the text typed in the address field, which starts empty, and
 * whether "Change the address" opened that field. Nothing is filled in for the Guardian: an
 * address the server proposes stands beside a button of its own and is never put in the field.
 * While that field is open, the notice cannot be sent. Every click calls its handler; rendering
 * calls nothing.
 *
 * `said` is what the last click on the notice came to, the server's sentence as served; a
 * refusal of an address (`addressSaid`) stands under the field.
 *
 * `mode` is how the notice is sent (`noticeCardMode`). Today's card, by default. Where the presence
 * check is required, the request in World App sends it: the card still records and changes the
 * address and shows the notice's state, but offers its own send only while a confirmation is in
 * time, and says the Guardian can sign only where the server says so. For an account Novi Corpus
 * admits without World ID, the line that the request sends the notice names the presence card's
 * Continue, never World App.
 */
export function NoticeEmailCard({
  step,
  said,
  addressSaid,
  waiting,
  busy,
  onRecord,
  onUseProposed,
  onSend,
  onCheckAgain,
  onRetry,
  initiallyChanging = false,
  mode = OWN,
}: {
  step: NoticeEmailStep;
  said: NoticeDoorOutcome | null;
  addressSaid: string | null;
  /** A wait this visit started is still running (`noticeWaiting`). */
  waiting: boolean;
  /** A click on this card is in flight. */
  busy: boolean;
  /** The address typed, recorded: answers whether it was. */
  onRecord: (email: string) => Promise<boolean>;
  onUseProposed: () => void;
  onSend: () => void;
  onCheckAgain: () => void;
  /** The steps' read, again. */
  onRetry: () => void;
  /** For the card's render test only, which cannot click: the field of "Change the address"
   *  starts open. The screens do not pass it. */
  initiallyChanging?: boolean;
  /** How the notice is sent; today's card where it is not given. */
  mode?: NoticeCardMode;
}) {
  const fieldId = useId();
  const [text, setText] = useState("");
  const [changing, setChanging] = useState(initiallyChanging);

  async function record() {
    if (await onRecord(text)) {
      setText("");
      setChanging(false);
    }
  }

  if (step.kind === "hidden") return null;

  if (step.kind === "reading") {
    return (
      <div className="mt-6 flex items-center gap-2 text-[13px] text-muted">
        <Spinner className="h-3.5 w-3.5" />
      </div>
    );
  }

  if (step.kind === "unreadable") {
    return (
      <div className="mt-6">
        <Callout tone="warn">{step.sentence}</Callout>
        <Button variant="ghost" className="mt-4" onClick={onRetry}>
          {A.retry}
        </Button>
      </div>
    );
  }

  const field = (
    <div className="mt-4 flex flex-col">
      <label htmlFor={fieldId} className="text-[12.5px] text-muted">
        {E.fieldLabel}
      </label>
      <input
        id={fieldId}
        type="email"
        autoComplete="email"
        spellCheck={false}
        className={FIELD}
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
      />
      {addressSaid !== null && <p className={`mt-1.5 text-[12.5px] ${REFUSED}`}>{addressSaid}</p>}
      <div>
        <Button variant="ghost" className="mt-3" onClick={() => void record()} disabled={busy}>
          {E.record}
        </Button>
      </div>
    </div>
  );
  const onRecordLine =
    "email" in step && step.email !== null ? (
      <p className={`mt-4 ${LINE}`}>{fillCopy(E.onRecord, { email: step.email })}</p>
    ) : null;
  // Where the presence check is required, the request in World App sends the notice: the card's
  // own send only while a confirmation is in time, when the adoption-message door queues it.
  const sendOffered = mode.kind === "own" || mode.send;
  // While the field is open, the notice cannot be sent: it would go to the address on record, the
  // one being replaced. "Record this address" is then the one action; a second press of "Change
  // the address" closes the field, clears it, and gives the send back.
  const changeAndSend = (
    <>
      <button
        type="button"
        className="mt-3 text-[12.5px] text-accent underline underline-offset-2 hover:text-ink disabled:opacity-45"
        aria-expanded={changing}
        onClick={() => {
          setText("");
          setChanging((open) => !open);
        }}
        disabled={busy}
      >
        {E.change}
      </button>
      {changing ? (
        field
      ) : sendOffered ? (
        <div>
          <Button className="mt-5" onClick={onSend} disabled={busy}>
            {E.send}
          </Button>
        </div>
      ) : (
        <p className={`mt-4 ${LINE}`}>
          {mode.kind === "presence" && mode.admitted ? E.withCheckAdmitted : E.withCheck}
        </p>
      )}
    </>
  );

  let body: ReactNode;
  switch (step.kind) {
    case "address":
      body = (
        <>
          {field}
          {said !== null && (
            <Callout tone="warn" className="mt-4">
              {said.sentence}
            </Callout>
          )}
          {step.proposed !== null && (
            <div className="mt-5 border-t hairline pt-4">
              <p className={LINE}>{fillCopy(E.proposedIntro, { email: step.proposed })}</p>
              <Button variant="ghost" className="mt-3" onClick={onUseProposed} disabled={busy}>
                {E.useProposed}
              </Button>
            </div>
          )}
        </>
      );
      break;
    case "to_send": {
      const until = minuteOf(step.alsoUntil);
      body = (
        <>
          {onRecordLine}
          {until !== null && <p className={`mt-1 ${LINE}`}>{fillCopy(E.alsoUntil, { time: until })}</p>}
          {said !== null && (
            <Callout tone="warn" className="mt-4">
              {said.sentence}
            </Callout>
          )}
          {changeAndSend}
        </>
      );
      break;
    }
    case "sending":
      body = (
        <>
          {onRecordLine}
          {said !== null && (
            <Callout tone="info" className="mt-4">
              {said.sentence}
            </Callout>
          )}
          {waiting ? (
            <p className={`mt-4 flex items-center gap-2 ${LINE}`}>
              <Spinner className="h-3.5 w-3.5" />
              <span>{E.checksItself}</span>
            </p>
          ) : (
            <>
              <p className={`mt-4 ${LINE}`}>{E.notYet}</p>
              <Button variant="ghost" className="mt-3" onClick={onCheckAgain} disabled={busy}>
                {E.checkAgain}
              </Button>
            </>
          )}
        </>
      );
      break;
    case "failed":
      body = (
        <>
          {onRecordLine}
          <Callout tone="warn" className="mt-4">
            {said !== null && said.kind === "said" ? said.sentence : E.failed}
          </Callout>
          {changeAndSend}
        </>
      );
      break;
    case "sent": {
      const at = minuteOf(step.sentAt);
      body = (
        <>
          {onRecordLine}
          <p className="mt-4 text-[13px] leading-[1.6] text-ink">
            {mode.kind === "presence" && !mode.canSign
              ? at === null
                ? E.sentBeforeCheckNoTime
                : fillCopy(E.sentBeforeCheck, { time: at })
              : at === null
                ? E.sentNoTime
                : fillCopy(E.sent, { time: at })}
          </p>
        </>
      );
      break;
    }
  }

  return (
    <Card className="mt-6 p-6">
      <SectionTitle>{E.heading}</SectionTitle>
      <p className={`mt-3 ${LINE}`}>{E.intro}</p>
      {body}
    </Card>
  );
}
