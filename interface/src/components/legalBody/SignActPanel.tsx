import type { Address, Hex } from "viem";
import { Button, Card, cx } from "@/components/onboarding/primitives";
import type { ActCheckResult, AgentActMessage } from "@/lib/legalBody/actCheck/reference.gen.js";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import { LegalText } from "./LegalText";

/** The document the check let through, and what the record served beside it. Every sentence of
 *  the check in it (`notTold`) is the reference's own. */
export type ActOnScreen = {
  message: AgentActMessage;
  digest: Hex | null;
  grantSays: ActCheckResult["grantSays"];
  /** The grant's Schedule A as the record serves it, or null when it serves none. */
  scheduleA: string | null;
  notTold: string[];
  testRecord: boolean;
  /** The clock of the check that let it through, in unix seconds: the time left is counted from
   *  it, with no timer. */
  checkedAt: number;
};

/**
 * What the page shows under the text box, from the last click:
 * - `none`: nothing checked, or a check that no longer applies;
 * - `text`, `not_in_form`, `no_guardian_named`, `other_chain`, `connect`, `other_wallet`: a stop
 *   before anything was read;
 * - `content_too_large`: the content file chosen is over 5 MB, and the page keeps none;
 * - `content_not_read`: the content file chosen could not be read at the click, so nothing of the
 *   record was read, and the page let the file go;
 * - `not_read`, `statement_not_checked`: the record could not be read, or its statement was not
 *   signed by the pinned attestor;
 * - `ready`: the Guardian Wallet's signature is the one thing missing, so the wallet may open;
 * - `signed_by_both`: the document already carries both signatures;
 * - `refused`: every reason the check found, in its order, each as the reference's sentence;
 * - `declined`, `dropped`, `not_plain_signature`: the wallet did not sign, or gave a signature
 *   that does not pass, which is not kept;
 * - `signed`: the completed document, which passes, and the signature alone.
 */
export type SignActShown =
  | { kind: "none" }
  | { kind: "text"; problem: "not_json" | "too_large" }
  | { kind: "content_too_large" }
  | { kind: "content_not_read" }
  | { kind: "not_in_form"; sentence: string }
  | { kind: "no_guardian_named" }
  | { kind: "other_chain"; documentChainId: number; websiteChainId: number }
  | { kind: "connect"; guardianWallet: Address }
  | { kind: "other_wallet"; guardianWallet: Address; connected: Address }
  | { kind: "not_read" }
  | { kind: "statement_not_checked" }
  | { kind: "ready"; act: ActOnScreen }
  | { kind: "signed_by_both"; act: ActOnScreen }
  | { kind: "refused"; sentences: string[] }
  | { kind: "declined" }
  | { kind: "dropped"; sentence: string }
  | { kind: "not_plain_signature" }
  | {
      kind: "signed";
      text: string;
      signature: Hex;
      /** A link to the text made in this browser, and the file's name. */
      download: { href: string; name: string };
    };

/** The click on its way: its button busy, every control held. */
export type SignActBusy = "connect" | "check" | "sign";

/** The page: not set up (the website's pins are missing), or open. */
export type SignActPageState =
  | { kind: "not_set_up" }
  | {
      kind: "open";
      text: string;
      connected: Address | null;
      busy: SignActBusy | null;
      shown: SignActShown;
      /** The content field's turn: a new number is a new, empty field, once the page let the
       *  file go, so the same file can be chosen again. */
      contentField: number;
    };

/** What a control hands the page. */
export type SignActClicks = {
  text: (text: string) => void;
  documentFile: (file: File | null) => void;
  /** Whether the page keeps the file chosen (or none, for none chosen). */
  contentFile: (file: File | null) => boolean;
  connect: () => void;
  check: () => void;
  sign: () => void;
  copy: (text: string) => void;
};

const W = LEGAL_BODY_COPY.signAct;

const TEXT = "text-[14px] leading-[1.6] text-ink";
const LABEL = "text-[12.5px] font-medium text-ink";
const HEADING = "text-[13px] font-medium text-ink";
const MONO = "break-all font-mono text-[12.5px] leading-[1.55] text-ink";
const BOX = "rounded-xl border hairline bg-paper px-4 py-3";
const LINK_BUTTON =
  "inline-flex items-center justify-center gap-2 rounded-full border hairline-strong bg-paper/40 px-5 py-2.5 text-[13.5px] font-medium text-ink transition-colors hover:bg-paper-2";

/** An amount of the form, in US dollars with two decimals; any other is the form's words. */
const AMOUNT_IN_DOLLARS = /^(0|[1-9][0-9]*)\.[0-9]{2}$/;
const ZERO_ADDRESS = /^0x0{40}$/i;

/**
 * The page where the Guardian signs an act beside the agent: a pure view of one state. Rough on
 * purpose: its words are the plan's, its layout is plain. It reads nothing and keeps nothing; each
 * control hands its click to the page.
 */
export function SignActPanel({ page, on }: { page: SignActPageState; on: SignActClicks }) {
  return (
    <Card className="p-6 sm:p-8">
      <h1 className="text-[22px] font-medium leading-[1.2] tracking-[-0.01em] text-ink">
        {W.title}
      </h1>
      <p className="mt-3 text-[14px] leading-[1.6] text-muted">{W.intro}</p>
      {page.kind === "not_set_up" ? (
        <p className={cx(TEXT, "mt-5")}>{W.notSetUp}</p>
      ) : (
        openPage(page, on)
      )}
    </Card>
  );
}

function openPage(page: Extract<SignActPageState, { kind: "open" }>, on: SignActClicks) {
  const held = page.busy !== null;
  return (
    <div className="mt-6 flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="sign-act-document" className={LABEL}>
          {W.documentLabel}
        </label>
        <textarea
          id="sign-act-document"
          value={page.text}
          readOnly={held}
          rows={12}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => on.text(e.target.value)}
          className="w-full resize-y rounded-xl border hairline-strong bg-paper-2/80 px-3.5 py-2.5 font-mono text-[12.5px] leading-[1.55] text-ink focus:outline-none focus:ring-2 focus:ring-accent/45"
        />
      </div>
      <label className="flex flex-col gap-1.5">
        <span className={LABEL}>{W.documentFile}</span>
        <input
          type="file"
          accept="application/json,.json"
          disabled={held}
          onChange={(e) => {
            on.documentFile(e.target.files?.[0] ?? null);
            // Its text is in the box now: the same file can be chosen again.
            e.target.value = "";
          }}
          className="text-[12.5px] text-muted"
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={LABEL}>{W.contentFile}</span>
        <input
          key={page.contentField}
          type="file"
          disabled={held}
          onChange={(e) => {
            // A file the page does not keep is not left named in the field.
            if (!on.contentFile(e.target.files?.[0] ?? null)) e.target.value = "";
          }}
          className="text-[12.5px] text-muted"
        />
      </label>
      {page.connected !== null && (
        <div className="flex flex-col gap-1">
          <span className={LABEL}>{W.walletConnected}</span>
          <code className={MONO}>{page.connected}</code>
        </div>
      )}
      <div className="flex flex-wrap gap-3">
        {page.connected === null && (
          <Button
            variant="ghost"
            loading={page.busy === "connect"}
            disabled={held}
            onClick={on.connect}
          >
            {W.connectWallet}
          </Button>
        )}
        <Button loading={page.busy === "check"} disabled={held} onClick={on.check}>
          {W.check}
        </Button>
      </div>
      {shownPart(page.shown, page.busy, on)}
    </div>
  );
}

function line(sentence: string) {
  return <p className={TEXT}>{sentence}</p>;
}

function shownPart(shown: SignActShown, busy: SignActBusy | null, on: SignActClicks) {
  switch (shown.kind) {
    case "none":
      return null;
    case "text":
      return line(shown.problem === "not_json" ? W.notJson : W.tooLarge);
    case "content_too_large":
      return line(W.contentTooLarge);
    case "content_not_read":
      return line(W.contentNotRead);
    case "not_in_form":
      return line(shown.sentence);
    case "no_guardian_named":
      return line(W.noGuardianNamed);
    case "other_chain":
      return line(
        fillCopy(W.otherChain, {
          document: String(shown.documentChainId),
          website: String(shown.websiteChainId),
        }),
      );
    case "connect":
      return line(fillCopy(W.connect, { wallet: shown.guardianWallet }));
    case "other_wallet":
      return line(
        fillCopy(W.otherWallet, { wallet: shown.guardianWallet, connected: shown.connected }),
      );
    case "not_read":
      return line(W.notRead);
    case "statement_not_checked":
      return line(W.statementNotChecked);
    case "ready":
      return (
        <div className="flex flex-col gap-5">
          {actPart(shown.act)}
          <div>
            <Button loading={busy === "sign"} disabled={busy !== null} onClick={on.sign}>
              {W.sign}
            </Button>
          </div>
        </div>
      );
    case "signed_by_both":
      return (
        <div className="flex flex-col gap-5">
          {line(W.signed)}
          {actPart(shown.act)}
        </div>
      );
    case "refused":
      return (
        <div className="flex flex-col gap-2">
          {shown.sentences.map((sentence, i) => (
            <p key={i} className={TEXT}>
              {sentence}
            </p>
          ))}
        </div>
      );
    case "declined":
      return line(W.declined);
    case "dropped":
      return (
        <div className="flex flex-col gap-2">
          {line(W.notPassing)}
          {line(shown.sentence)}
        </div>
      );
    case "not_plain_signature":
      return line(W.notPlainSignature);
    case "signed":
      return signedPart(shown, on);
  }
}

/** The document field by field, what the grant says, its Schedule A as served, the words to
 *  sign, and what the check does not tell. */
function actPart(act: ActOnScreen) {
  const m = act.message;
  const F = W.fields;
  const fields: [string, string][] = [
    [F.legalName, m.legalName],
    [F.filingNumber, m.filingNumber],
    [F.agentId, m.agentId],
    [F.legalBody, m.legalBody],
    [F.record, m.record],
    [F.grantDigest, m.grantDigest],
    [F.kind, m.kind],
    [F.amountUsd, AMOUNT_IN_DOLLARS.test(m.amountUsd) ? fillCopy(W.amount, { amount: m.amountUsd }) : m.amountUsd],
    [
      F.counterpartyLegalBody,
      ZERO_ADDRESS.test(m.counterpartyLegalBody) ? W.noCounterparty : m.counterpartyLegalBody,
    ],
    [F.contentHash, m.contentHash],
    [F.guardianWallet, m.guardianWallet],
    [F.issuedAt, utcSecond(m.issuedAt)],
    [F.signBefore, signBeforeLine(m.signBefore, act.checkedAt)],
  ];
  if (act.digest !== null) fields.push([F.digest, act.digest]);
  const grantLine =
    act.grantSays === "agent_alone"
      ? W.grantAlone
      : act.grantSays === "with_guardian_signature"
        ? W.grantWithGuardian
        : null;
  return (
    <div className="flex flex-col gap-5">
      {act.testRecord && <p className="text-[13px] leading-[1.6] text-[#f3cd72]">{W.testRecord}</p>}
      <dl className="flex flex-col gap-2">
        {fields.map(([label, value]) => (
          <div key={label} className="grid gap-1 sm:grid-cols-[180px_1fr] sm:gap-3">
            <dt className="text-[12.5px] text-muted">{label}</dt>
            <dd className={MONO}>{value}</dd>
          </div>
        ))}
      </dl>
      {grantLine !== null && line(grantLine)}
      {act.scheduleA !== null && (
        <div className={BOX}>
          <LegalText text={act.scheduleA} />
        </div>
      )}
      <div className="flex flex-col gap-2">
        <h2 className={HEADING}>{W.wordsHeading}</h2>
        <p className={cx(BOX, "whitespace-pre-wrap text-[13px] leading-[1.6] text-ink")}>
          {m.statement}
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <h2 className={HEADING}>{W.notToldHeading}</h2>
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-[13px] leading-[1.6] text-ink">
          {act.notTold.map((sentence, i) => (
            <li key={i}>{sentence}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** The completed document to copy and to download, and the signature alone to copy. */
function signedPart(shown: Extract<SignActShown, { kind: "signed" }>, on: SignActClicks) {
  return (
    <div className="flex flex-col gap-5">
      {line(W.signed)}
      <div className="flex flex-col gap-2">
        <h2 className={HEADING}>{W.documentHeading}</h2>
        <pre className={cx(BOX, MONO, "max-h-96 overflow-auto whitespace-pre-wrap")}>
          {shown.text}
        </pre>
        <div className="flex flex-wrap gap-3">
          <Button variant="ghost" onClick={() => on.copy(shown.text)}>
            {W.copyDocument}
          </Button>
          <a href={shown.download.href} download={shown.download.name} className={LINK_BUTTON}>
            {W.download}
          </a>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <h2 className={HEADING}>{W.signatureHeading}</h2>
        <code className={cx(BOX, MONO)}>{shown.signature}</code>
        <div>
          <Button variant="ghost" onClick={() => on.copy(shown.signature)}>
            {W.copySignature}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** A time of the document (unix seconds, as the form writes it) in UTC, to the second; as the
 *  seconds themselves when no calendar holds it. */
function utcSecond(seconds: string): string {
  const time = utcCalendar(seconds);
  return time === null ? seconds : `${time} UTC`;
}

/** The sign-before time in UTC, and the time left at the clock of the check; as the seconds
 *  themselves when no calendar holds it. */
function signBeforeLine(signBefore: string, checkedAt: number): string {
  const time = utcCalendar(signBefore);
  if (time === null) return signBefore;
  return fillCopy(W.signBeforeLeft, { time, left: timeLeft(Number(signBefore) - checkedAt) });
}

/** A time (unix seconds) as its UTC date and time to the second, or null when no calendar holds
 *  it. */
function utcCalendar(seconds: string): string | null {
  const at = new Date(Number(seconds) * 1000);
  if (Number.isNaN(at.getTime())) return null;
  return at.toISOString().slice(0, 19).replace("T", " ");
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * The time left, `seconds` of it, in words: whole minutes under an hour ("58 minutes"), hours and
 * minutes under two days ("5 hours and 12 minutes"), days and hours from two days on ("3 days and
 * 4 hours"). Each part is rounded down, so it never says more time is left than there is, and a
 * second part that reads zero is left out ("1 hour", "2 days"). The check refuses a time already
 * passed, so no time the page shows has none left.
 */
export function timeLeft(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < HOUR) return counted(Math.floor(s / MINUTE), "minute");
  if (s < 2 * DAY)
    return inTwoParts(counted(Math.floor(s / HOUR), "hour"), Math.floor((s % HOUR) / MINUTE), "minute");
  return inTwoParts(counted(Math.floor(s / DAY), "day"), Math.floor((s % DAY) / HOUR), "hour");
}

type TimeUnit = "minute" | "hour" | "day";

/** `n` of a unit, in the copy's words: one, or many. */
function counted(n: number, unit: TimeUnit): string {
  const L = W.left;
  const [one, many] =
    unit === "minute" ? [L.minute, L.minutes] : unit === "hour" ? [L.hour, L.hours] : [L.day, L.days];
  return n === 1 ? one : fillCopy(many, { count: String(n) });
}

/** The larger part, then the smaller one when it is not zero. */
function inTwoParts(larger: string, smaller: number, unit: TimeUnit): string {
  if (smaller === 0) return larger;
  return fillCopy(W.left.pair, { larger, smaller: counted(smaller, unit) });
}
