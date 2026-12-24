"use client";

import { useRef, useState } from "react";
import { useSignTypedData, useSwitchChain } from "wagmi";
import { StepNav } from "@/components/onboarding/OnboardingFlow";
import {
  AmberPill,
  Button,
  Callout,
  Card,
  SectionTitle,
  Spinner,
  StepHeader,
} from "@/components/onboarding/primitives";
import {
  useAbandonLegalBodyOrderMutation,
  useAdoptOrderMutation,
  useAdoptionMessageMutation,
  useCreateLegalBodyOrderMutation,
  useGrantFormQuery,
  useGrantSafetyQuery,
  useGuardianEmailQuery,
  useLegalBodyAgreementQuery,
  useLegalBodyOrdersQuery,
  usePresenceCheckQuery,
  useRecordGuardianEmailMutation,
  useRequestPresenceMutation,
} from "@/lib/api/legalBodyHooks";
import {
  ApiError,
  type Address,
  type GrantSafetyView,
  type LegalBodyAgreement,
  type LegalBodyOrderView,
} from "@/lib/api/types";
import {
  CHARTER_ADOPTION_TYPE,
  adoptWithWallet,
  adoptedInWords,
} from "@/lib/legalBody/adoptionGate";
import {
  agreementFacts,
  agreementOnScreen,
  agreementProblem,
  agreementReadSentence,
  canChooseAgain,
  chooseAgainRefusalSentence,
  delayLine,
  draftOffer,
  expiryLine,
  guardianNoticeEcho,
  guardianNoticeOf,
  orderEntry,
  orderGrantRefusal,
  orderRefusalOutcome,
  placedOrder,
} from "@/lib/legalBody/agreement";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";
import { grantKey } from "@/lib/legalBody/grantForm";
import {
  beforeSignature,
  noticeDoorOutcome,
  noticeEmailStep,
  noticeSentenceOf,
  type NoticeDoorOutcome,
} from "@/lib/legalBody/grantSafetyStep";
import { NOTICE_WAIT_MS, lastReadAtMs, noticeWaiting } from "@/lib/legalBody/polling";
import { presenceQrCode } from "@/lib/legalBody/presenceQr";
import {
  noticeCardMode,
  openedPresenceCheck,
  presenceAsked,
  presenceSentenceOf,
  presenceStep,
  readsStepsAgain,
  signatureGate,
  type OpenPresenceCheck,
} from "@/lib/legalBody/presenceStep";
import { flowNowMs } from "@/lib/legalBody/resume";
import { GrantOrderPanel, type HeldProblems } from "./GrantFormCard";
import { GuardianNoticeBox } from "./GuardianNoticeBox";
import { LegalText } from "./LegalText";
import { NoticeEmailCard } from "./NoticeEmailCard";
import { PresenceCard } from "./PresenceCard";
import type { LegalBodyStepKit } from "./LegalBodyFlow";

const A = LEGAL_BODY_COPY.agreement;
/** No draft refused on this visit. */
const NO_REFUSED: readonly string[] = [];

/**
 * The agreement: the order is placed, and its frozen operating agreement is read.
 *
 * Before the order exists the step offers one thing: the live draft of this company when there is
 * one ("Continue with the order placed N hours ago"); else, by the grant's form the server serves
 * (`orderEntry`), "Place the order and read the agreement" where the agreement takes no grant, or
 * the grant's form, where the Guardian chooses the grant and reads its Schedule A before the
 * order. A form that cannot be read is a stop with a retry, never the order without a grant. The
 * order is placed by a click alone, once per click: never on mount and never in an effect, since
 * React runs effects twice in development and an effect would place two orders against a cap.
 * This component has no effect at all.
 *
 * Once the order exists, its agreement is read and checked in the browser before a word of it is
 * shown (`agreementProblem`): against its own hashes, and against the hash this order froze, so an
 * agreement that is consistent but another order's is refused too. One that does not check is a
 * stop, with no Continue. The terms are shown formatted by `LegalText`, never as HTML, with the
 * hash the link will sign, the draft badge, the amendment delay and the draft's expiry. "I have
 * read this draft" gates Continue, which records nothing: it tells the shell, in memory, that this
 * order's agreement was read (`onRead`), and the shell moves on to the identity step. A reload
 * shows the agreement again.
 *
 * Where the agreement's answer carries the Guardian's notice (`guardianNotice`), the notice stands
 * before the signature, in a box that scrolls, with its own Continue: the signature is offered
 * once that is pressed, and both adoption doors are sent the version the answer carried
 * (`adoptWithWallet`). An order already adopted shows no notice.
 *
 * The adoption is signed in the form the server served, and only after the gate checked it
 * against this order, this agreement and the wallet in session (`adoptWithWallet`): the wallet is
 * asked to change network and to sign only for an open gate. Where the agreement's answer serves
 * words of adoption (`adoptedInWords`), the step is framed for the Charter, the Charter's notice
 * stands above the terms and the words stand above the adopt button, each as served. Until such
 * an order is adopted, the Guardian may abandon it to choose the grant again, in two clicks. Each
 * side of the order renders the step's header, since only it knows what it has read.
 *
 * For such an order, where the server's steps ask for it, the notice of the grant is sent by email
 * before the signature (`NoticeEmailCard`): an address recorded by a click, the notice asked for
 * by a click, and a wait the click starts, read on a timer by the steps' query (never a write).
 * The signature is offered once that notice was sent. A Guardian's notice that changed under the
 * Guardian is read again: the agreement is read again, and the checked agreement is keyed by that
 * notice's version, so its ticks and its Continue are asked again, without an effect.
 *
 * Where the steps also ask for the presence check in World App (`PresenceCard`, beside the email
 * card), the check is asked for by a click, which also queues the notice where it is required, so
 * the email card then offers no send of its own; the check's status is read on a timer while its
 * request waits (never a write). For an account Novi Corpus admits without World ID, the click
 * passes the check at once, with no World App: no check is followed (no QR code, no poll), and the
 * steps are read again. Wherever a step is asked, the signature is offered only once the server's
 * steps say `ready`.
 */
export function AgreementStep({
  kit,
  onRead,
  onBackToCompany,
  refusedDraftIds,
}: {
  kit: LegalBodyStepKit;
  /** In memory only: this order's agreement was read on this visit. */
  onRead: (orderId: string) => void;
  /** The order door said the company cannot stand behind a body: the shell reads the company
   *  again and carries the door's sentence back to the company step. */
  onBackToCompany: (sentence: string) => void;
  /** The drafts the link door refused on this visit: none is offered again to continue. */
  refusedDraftIds?: readonly string[];
}) {
  // The order just placed, until the thread names it: the list is read again before the click
  // settles, so this covers only a list that could not be read.
  const [placed, setPlaced] = useState<LegalBodyOrderView | null>(null);
  const order =
    kit.order ?? (placed !== null && placed.companyId === kit.companyId ? placed : null);

  return (
    <div>
      {order ? (
        <OrderAgreement
          key={order.id}
          kit={kit}
          order={order}
          canContinue={kit.order !== null && kit.order.id === order.id}
          onRead={onRead}
          onAbandoned={() => setPlaced(null)}
        />
      ) : (
        <PlaceOrder
          kit={kit}
          onPlaced={setPlaced}
          onBackToCompany={onBackToCompany}
          refusedDraftIds={refusedDraftIds ?? NO_REFUSED}
        />
      )}
    </div>
  );
}

/** The step's header, rendered by each side of the order with the words it has read. */
function AgreementHeader({ title, intro }: { title: string; intro: string }) {
  return <StepHeader eyebrow={LEGAL_BODY_COPY.rail.labels.agreement} title={title} intro={intro} />;
}

/* ── Before the order ─────────────────────────────────────────────────────────────────────── */

function PlaceOrder({
  kit,
  onPlaced,
  onBackToCompany,
  refusedDraftIds,
}: {
  kit: LegalBodyStepKit;
  onPlaced: (order: LegalBodyOrderView) => void;
  onBackToCompany: (sentence: string) => void;
  refusedDraftIds: readonly string[];
}) {
  const { config, companyId } = kit;
  const createOrder = useCreateLegalBodyOrderMutation();
  const ordersQuery = useLegalBodyOrdersQuery();
  const formQuery = useGrantFormQuery();
  const [said, setSaid] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // The order door's own refusal of a grant: its problems, with the key of the grant placed. The
  // form shows them only while it holds that grant.
  const [grantProblems, setGrantProblems] = useState<HeldProblems | null>(null);
  // Set and cleared inside the click: a second click before the first settles places nothing.
  const inFlight = useRef(false);
  const [mountedAt] = useState(() => Date.now());
  // The shell's clock: it moves with every read of the list, so no timer runs for a draft's age.
  const nowMs = flowNowMs(mountedAt, [ordersQuery.dataUpdatedAt]);

  const offer =
    companyId === null
      ? null
      : draftOffer({
          orders: kit.orders,
          companyId,
          where: { chainId: config.chainId, factory: config.factory },
          nowMs,
          refused: refusedDraftIds,
        });

  const entry = orderEntry({
    draftOffered: offer !== null,
    form: { data: formQuery.data, error: formQuery.error, pending: formQuery.isPending },
  });

  /** The live draft, continued: the memory names it, with no owner chosen for it yet. */
  function continueWith(draft: LegalBodyOrderView) {
    kit.remember({ companyId: draft.companyId, orderId: draft.id, ownerChoice: null, agentId: null });
  }

  /** The click: one order, once. With a grant where the form was served; with none, the order
   *  is sent exactly as today, with no `grant` key. */
  async function onPlace(grant?: Record<string, unknown>) {
    if (companyId === null || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setSaid(null);
    setGrantProblems(null);
    try {
      let answer: unknown;
      try {
        answer = await createOrder.mutateAsync(
          grant === undefined ? { companyId } : { companyId, grant },
        );
      } catch (e) {
        if (kit.routeSignIn(e)) return;
        // The door's two refusals of a grant: nothing was written, so the list is not read again.
        const refused = orderGrantRefusal(e);
        if (refused !== null) {
          setSaid(refused.sentence);
          if (refused.kind === "grant_not_valid" && grant !== undefined)
            setGrantProblems({ key: grantKey(grant), problems: refused.problems });
          if (refused.kind === "grant_not_taken") void formQuery.refetch();
          return;
        }
        const outcome = orderRefusalOutcome(e);
        if (outcome.kind === "company") {
          setSaid(outcome.sentence);
          onBackToCompany(outcome.sentence);
          return;
        }
        setSaid(outcome.kind === "sentence" ? outcome.sentence : A.noAnswer);
        // An order may have been placed all the same: the list read again offers it as a draft.
        void ordersQuery.refetch();
        return;
      }
      const placed = placedOrder(answer, companyId);
      if (placed === null) {
        setSaid(A.noAnswer);
        void ordersQuery.refetch();
        return;
      }
      onPlaced(placed);
      kit.remember({ companyId, orderId: placed.id, ownerChoice: null, agentId: null });
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  if (entry.kind === "grant") {
    return (
      <>
        <AgreementHeader title={A.inWords.titleBefore} intro={A.inWords.introBefore} />
        <GrantOrderPanel
          form={entry.form}
          companyId={companyId}
          busy={submitting}
          problems={grantProblems}
          onPlace={(grant) => void onPlace(grant)}
          routeSignIn={kit.routeSignIn}
        />
        {said && (
          <Callout tone="warn" className="mt-6">
            {said}
          </Callout>
        )}
      </>
    );
  }

  if (entry.kind === "reading") {
    return (
      <>
        <AgreementHeader title={A.title} intro={A.introBefore} />
        <div className="flex items-center gap-2 py-8 text-[13px] text-muted">
          <Spinner className="h-3.5 w-3.5" />
        </div>
      </>
    );
  }

  if (entry.kind === "unreadable") {
    return (
      <>
        <AgreementHeader title={A.title} intro={A.introBefore} />
        <Callout tone="warn">{entry.sentence}</Callout>
        <StepNav>
          <Button
            onClick={() => {
              if (kit.routeSignIn(formQuery.error)) return;
              void formQuery.refetch();
            }}
          >
            {A.retry}
          </Button>
        </StepNav>
      </>
    );
  }

  // A live draft, or an agreement that takes no grant: today's screen.
  return (
    <>
      <AgreementHeader title={A.title} intro={A.introBefore} />
      {offer && (
        <Card className="p-6">
          <p className="text-[13.5px] leading-[1.6] text-muted">{A.draftOffered}</p>
        </Card>
      )}
      {said && (
        <Callout tone="warn" className="mt-6">
          {said}
        </Callout>
      )}
      <StepNav>
        {offer ? (
          <Button onClick={() => continueWith(offer.order)} disabled={submitting}>
            {offer.label}
          </Button>
        ) : (
          <Button onClick={() => void onPlace()} loading={submitting} disabled={companyId === null}>
            {A.placeOrder}
          </Button>
        )}
      </StepNav>
    </>
  );
}

/* ── The order's agreement ────────────────────────────────────────────────────────────────── */

function OrderAgreement({
  kit,
  order,
  canContinue,
  onRead,
  onAbandoned,
}: {
  kit: LegalBodyStepKit;
  order: LegalBodyOrderView;
  /** Whether the thread names this order yet: Continue moves the thread's order. */
  canContinue: boolean;
  onRead: (orderId: string) => void;
  /** The step forgets the order it placed on this visit. */
  onAbandoned: () => void;
}) {
  const agreementQuery = useLegalBodyAgreementQuery(order.id);
  const { data, error } = agreementQuery;
  // The server's sentence of a notice that changed under the Guardian, until the new notice's
  // Continue is pressed.
  const [outdatedSaid, setOutdatedSaid] = useState<string | null>(null);
  // Consistent in itself, and this order's own: anything else is a stop, before a word is shown.
  const problem = data === undefined ? null : agreementProblem(order, data);
  // The Charter's words frame the step only for an agreement that checked and is adopted in
  // words; today's frame it in every other state, the read in flight included.
  const inWords = data !== undefined && problem === null && adoptedInWords(data);
  const header = (
    <AgreementHeader
      title={inWords ? A.inWords.titleAfter : A.title}
      intro={inWords ? A.inWords.introAfter : A.introAfter}
    />
  );

  if (data !== undefined) {
    if (problem !== null) {
      return (
        <>
          {header}
          <Callout tone="warn">
            {A.unverifiable}{" "}
            <span className="font-mono text-[11px] text-muted-2">({problem})</span>
          </Callout>
        </>
      );
    }
    return (
      <>
        {header}
        {outdatedSaid !== null && (
          <Callout tone="warn" className="mb-6">
            {outdatedSaid}
          </Callout>
        )}
        <CheckedAgreement
          // A new notice is a new reading: its Continue, the ticks and the wait start again.
          key={guardianNoticeOf(data)?.version ?? "none"}
          agreement={data}
          order={order}
          sessionAddress={kit.tenant}
          canContinue={canContinue}
          onContinue={() => onRead(order.id)}
          onAbandoned={() => {
            onAbandoned();
            kit.startAnother("new_order");
          }}
          onNoticeOutdated={(sentence) => {
            setOutdatedSaid(sentence);
            // Never stale by itself: read again, so the notice the doors now ask for is shown.
            void agreementQuery.refetch();
          }}
          onNoticeContinued={() => setOutdatedSaid(null)}
        />
      </>
    );
  }

  if (error) {
    return (
      <>
        {header}
        <Callout tone="warn">{agreementReadSentence(error)}</Callout>
        <StepNav>
          <Button
            onClick={() => {
              if (kit.routeSignIn(error)) return;
              void agreementQuery.refetch();
            }}
          >
            {A.retry}
          </Button>
        </StepNav>
      </>
    );
  }

  return (
    <>
      {header}
      <div className="flex items-center gap-2 py-8 text-[13px] text-muted">
        <Spinner className="h-3.5 w-3.5" /> {A.reading}
      </div>
    </>
  );
}

/** An agreement that checked against its hash and is the order's own, with every fact beside
 *  it. Exported for its render test only. */
export function CheckedAgreement({
  agreement,
  order,
  sessionAddress,
  canContinue,
  onContinue,
  onAbandoned,
  onNoticeOutdated,
  onNoticeContinued,
}: {
  agreement: LegalBodyAgreement;
  order: LegalBodyOrderView;
  /** The wallet in session, which the gate holds the adoption's Guardian to. */
  sessionAddress: Address;
  canContinue: boolean;
  onContinue: () => void;
  /** This draft was abandoned to choose the grant again: a new order, from the step's start. */
  onAbandoned: () => void;
  /** A door said the Guardian's notice on screen is not the one it asks for: its sentence. */
  onNoticeOutdated: (sentence: string) => void;
  /** The Guardian's notice's Continue was pressed. */
  onNoticeContinued: () => void;
}) {
  const [read, setRead] = useState(false);
  const [adopted, setAdopted] = useState(order.adoptedAt != null);
  const [adopting, setAdopting] = useState(false);
  // What the last adopt click came to, when it did not adopt: a sentence, and the gate's problem
  // after it where the gate refused.
  const [adoptSaid, setAdoptSaid] = useState<{ sentence: string; problem: string | null } | null>(
    null,
  );
  const [nowMs] = useState(() => Date.now());
  const adoptionMessage = useAdoptionMessageMutation(order.id);
  const adopt = useAdoptOrderMutation(order.id);
  const { signTypedDataAsync } = useSignTypedData();
  const { switchChainAsync } = useSwitchChain();
  const shown = agreementOnScreen(agreement);
  const facts = agreementFacts(order, nowMs);
  const expiry = expiryLine(facts);
  const adoptedNow = adopted || order.adoptedAt != null;
  // The Guardian's notice, before the signature, until its Continue is pressed. An order already
  // adopted is answered its stored time by both doors: no notice to read.
  const [noticeRead, setNoticeRead] = useState(false);
  const notice = adoptedNow ? null : guardianNoticeOf(agreement);
  const noticePending = notice !== null && !noticeRead;
  // Served words of adoption: the Charter's labels, and the words above the adopt button.
  const inWords = adoptedInWords(agreement);
  const charterNotice = typeof agreement.notice === "string" ? agreement.notice : null;

  // The notice by email, before the signature: read only for an order adopted in words and not
  // adopted. `pollUntilMs` is the end of a wait a click started, set in that click only.
  const asked = inWords && !adoptedNow;
  const [pollUntilMs, setPollUntilMs] = useState<number | null>(null);
  const safetyQuery = useGrantSafetyQuery(order.id, { enabled: asked, pollUntilMs });
  const emailQuery = useGuardianEmailQuery(order.id, asked);
  const recordEmail = useRecordGuardianEmailMutation(order.id);
  const [noticeSaid, setNoticeSaid] = useState<NoticeDoorOutcome | null>(null);
  const [addressSaid, setAddressSaid] = useState<string | null>(null);
  const [noticeBusy, setNoticeBusy] = useState(false);
  // Set and cleared inside a click: a second click before the first settles sends nothing.
  const noticeInFlight = useRef(false);
  const safety = {
    data: safetyQuery.data,
    error: safetyQuery.error,
    pending: safetyQuery.isPending,
  };
  const step = noticeEmailStep({ inWords, adopted: adoptedNow, safety, email: emailQuery.data });
  // Judged by the query's own last read, as its poll is: never by a clock read here.
  const waiting = noticeWaiting(pollUntilMs, lastReadAtMs(safetyQuery));
  const gate = beforeSignature({ read, noticePending, step });
  // The presence check in World App, beside the notice, where the steps ask for it. The check this
  // visit opened is held here, so the card, closed and opened again, follows the same one.
  const [presenceCheck, setPresenceCheck] = useState<OpenPresenceCheck | null>(null);
  const presenceOn = presenceAsked({ inWords, adopted: adoptedNow, safety });
  // Wherever a step is asked, the signature waits for the server's `ready`.
  const signature = signatureGate({
    read,
    noticePending,
    notice: step,
    presence: presenceOn,
    ready: safetyQuery.data?.ready === true,
  });

  /** A refusal at an adoption door, as the notice reads it: a changed notice goes to the step,
   *  a pending notice starts the wait, a missing address reads the address again. */
  function noticeRefused(outcome: NoticeDoorOutcome) {
    if (outcome.kind === "notice_again") {
      onNoticeOutdated(outcome.sentence);
      return;
    }
    if (outcome.kind === "wait") setPollUntilMs(Date.now() + NOTICE_WAIT_MS);
    if (outcome.kind === "address") void emailQuery.refetch();
    setNoticeSaid(outcome);
  }

  /** The address typed, or the one proposed, recorded: a click each. Answers whether it was. */
  async function recordAddress(email: string): Promise<boolean> {
    if (noticeInFlight.current) return false;
    noticeInFlight.current = true;
    setNoticeBusy(true);
    setAddressSaid(null);
    setNoticeSaid(null);
    try {
      // The hook reads the address and this order's steps again as it settles.
      await recordEmail.mutateAsync(email);
      return true;
    } catch (e) {
      setAddressSaid(noticeSentenceOf(e));
      return false;
    } finally {
      noticeInFlight.current = false;
      setNoticeBusy(false);
    }
  }

  function recordProposed() {
    if (step.kind === "address" && step.proposed !== null) void recordAddress(step.proposed);
  }

  /** The notice asked for at the adoption-message door, with the version of the Guardian's notice
   *  on screen. An answer of 200 is thrown away: the message signed is always one the adopt click
   *  asked for. The steps are then read again, on every answer. */
  async function sendNotice() {
    if (noticeInFlight.current) return;
    noticeInFlight.current = true;
    setNoticeBusy(true);
    setNoticeSaid(null);
    setAddressSaid(null);
    try {
      await adoptionMessage.mutateAsync(guardianNoticeEcho(agreement));
    } catch (e) {
      noticeRefused(noticeDoorOutcome(e));
    } finally {
      noticeInFlight.current = false;
      setNoticeBusy(false);
      void safetyQuery.refetch();
    }
  }

  /** The steps read again, and the wait started again. */
  function checkAgain() {
    setPollUntilMs(Date.now() + NOTICE_WAIT_MS);
    void safetyQuery.refetch();
  }

  /** The presence card's click answered. Where the notice is required, the request queued it: the
   *  wait for it starts with that click, as for the card's own send. */
  function presenceRequested() {
    setNoticeSaid(null);
    if (safetyQuery.data?.notice.required === true) setPollUntilMs(Date.now() + NOTICE_WAIT_MS);
  }

  /** A presence check opened by the card's click, in World App: followed by the card. */
  function presenceOpened(opened: OpenPresenceCheck) {
    setPresenceCheck(opened);
    presenceRequested();
  }

  async function signAdoption() {
    if (!signature.adopt || adopting || adoptedNow || noticePending) return;
    setAdopting(true);
    setAdoptSaid(null);
    setNoticeSaid(null);
    try {
      const outcome = await adoptWithWallet({
        order,
        agreement,
        sessionAddress,
        message: (echo) => adoptionMessage.mutateAsync(echo),
        switchChain: (chainId) => switchChainAsync({ chainId }),
        // Both branches are the same call, written twice so wagmi infers each form's own types
        // from the narrowed argument.
        sign: (typedData) =>
          typedData.primaryType === CHARTER_ADOPTION_TYPE
            ? signTypedDataAsync(typedData)
            : signTypedDataAsync(typedData),
        adopt: (body) => adopt.mutateAsync(body),
      });
      if (outcome.kind === "adopted") setAdopted(true);
      else if (outcome.kind === "refused")
        setAdoptSaid({ sentence: A.adoptRefused, problem: outcome.problem });
      else setAdoptSaid({ sentence: A.adoptDeclined, problem: null });
    } catch (e) {
      // Under the Charter, a refusal of the notice's goes to the card first: a notice pending
      // (an address changed after the notice went) starts the wait again.
      const outcome = inWords ? noticeDoorOutcome(e) : null;
      if (outcome !== null && outcome.kind !== "said") {
        noticeRefused(outcome);
        void safetyQuery.refetch();
        return;
      }
      // A refusal of the presence step, or a message a newer confirmation made stale: the steps
      // are read again, so the cards follow them, and the next click asks for a new message.
      if (inWords && readsStepsAgain(e)) void safetyQuery.refetch();
      setAdoptSaid({
        sentence: e instanceof ApiError ? e.message : "The agreement was not adopted.",
        problem: null,
      });
    } finally {
      setAdopting(false);
    }
  }

  return (
    <>
      {charterNotice !== null && (
        <Callout tone="info" className="mb-6">
          {charterNotice}
        </Callout>
      )}
      <Card className="p-6">
        <div className="flex flex-wrap items-center gap-3">
          <SectionTitle>{inWords ? A.inWords.termsHeading : A.termsHeading}</SectionTitle>
          <span className="font-mono text-[11px] text-muted-2">{shown.wordingVersion}</span>
          {shown.draft && <AmberPill size="sm">{A.draftWording}</AmberPill>}
        </div>
        <div className="mt-4 max-h-[28rem] overflow-y-auto pr-2">
          <LegalText text={agreement.termsDoc} />
        </div>
      </Card>

      <Card className="mt-6 p-6">
        <SectionTitle>{A.hashLabel}</SectionTitle>
        <p className="mt-2 break-all font-mono text-[12px] text-ink">{agreement.manifestHash}</p>
        <p className="mt-1 text-[12px] text-muted-2">{A.hashNote}</p>
        <div className="mt-5 flex flex-col gap-2">
          <p className="text-[13px] leading-[1.6] text-muted">{delayLine(facts)}</p>
          {expiry && <p className="text-[13px] leading-[1.6] text-muted">{expiry}</p>}
        </div>
      </Card>

      <label className="mt-6 flex cursor-pointer items-start gap-3 text-[13px] text-ink">
        <input
          type="checkbox"
          checked={read}
          onChange={(e) => setRead(e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 rounded border bg-paper-2 accent-[var(--accent)]"
        />
        <span className="text-muted">{A.readCheckbox}</span>
      </label>

      {notice && (
        <GuardianNoticeBox notice={notice} heading={A.guardianNoticeHeading} className="mt-6" />
      )}

      {gate.card && (
        <NoticeEmailCard
          step={step}
          said={noticeSaid}
          addressSaid={addressSaid}
          waiting={waiting}
          busy={noticeBusy}
          onRecord={recordAddress}
          onUseProposed={recordProposed}
          onSend={() => void sendNotice()}
          onCheckAgain={checkAgain}
          onRetry={() => void safetyQuery.refetch()}
          mode={noticeCardMode(safetyQuery.data)}
        />
      )}

      {signature.presenceCard && (
        <PresenceCheck
          orderId={order.id}
          agreement={agreement}
          inWords={inWords}
          adopted={adoptedNow}
          safety={safety}
          check={presenceCheck}
          onOpened={presenceOpened}
          onAdmitted={presenceRequested}
          onNoticeOutdated={onNoticeOutdated}
          onAddressAgain={() => void emailQuery.refetch()}
        />
      )}

      {inWords && (
        <Card className="mt-6 p-6">
          <SectionTitle>{A.inWords.statementHeading}</SectionTitle>
          <p className="mt-3 whitespace-pre-wrap text-[13.5px] leading-[1.6] text-ink">
            {agreement.adoptionStatement}
          </p>
        </Card>
      )}

      {adoptSaid && (
        <Callout tone="warn" className="mt-6">
          {adoptSaid.sentence}
          {adoptSaid.problem !== null && (
            <>
              {" "}
              <span className="font-mono text-[11px] text-muted-2">({adoptSaid.problem})</span>
            </>
          )}
        </Callout>
      )}
      <StepNav>
        {noticePending ? (
          <Button
            onClick={() => {
              setNoticeRead(true);
              onNoticeContinued();
            }}
          >
            {A.guardianNoticeContinue}
          </Button>
        ) : (
          <>
            {!adoptedNow && (
              <Button
                onClick={() => void signAdoption()}
                disabled={!signature.adopt}
                loading={adopting}
              >
                {A.adopt}
              </Button>
            )}
            <Button onClick={onContinue} disabled={!read || !canContinue || !adoptedNow}>
              {A.continue}
            </Button>
          </>
        )}
      </StepNav>
      <p className="mt-3 text-right text-[12px] text-muted-2">
        {inWords ? A.inWords.adoptSentence : A.adoptSentence}
      </p>
      {!canContinue && <p className="mt-3 text-right text-[12px] text-muted-2">{A.cannotContinue}</p>}
      {canChooseAgain({ inWords, adopted: adoptedNow }) && (
        <ChooseAgain orderId={order.id} onAbandoned={onAbandoned} />
      )}
    </>
  );
}

/**
 * The presence check's card, and the two requests behind it: the click that asks for a check, with
 * the version of the Guardian's notice on screen (`POST presence`), and the read of the check this
 * visit opened, every few seconds while its request waits (`GET presence/:checkId`). Rendered only
 * where the steps ask for the check, so these hooks run nowhere else. The check opened is the
 * agreement's (`check`, `onOpened`): a card closed by unticking the draft, then opened again,
 * follows the same check. The screen's clock is the latest of the click and the check's reads:
 * no timer runs for it. The QR code is drawn in the click, once the link is known. An answer for
 * an account Novi Corpus admits without World ID opens no check to follow (`onAdmitted`): the
 * request's hook reads the steps again, which then say passed.
 */
function PresenceCheck({
  orderId,
  agreement,
  inWords,
  adopted,
  safety,
  check,
  onOpened,
  onAdmitted,
  onNoticeOutdated,
  onAddressAgain,
}: {
  orderId: string;
  agreement: LegalBodyAgreement;
  inWords: boolean;
  adopted: boolean;
  safety: { data: GrantSafetyView | undefined; error: unknown; pending: boolean };
  check: OpenPresenceCheck | null;
  onOpened: (check: OpenPresenceCheck) => void;
  /** The request door passed the check at once, for an account Novi Corpus admits without World
   *  ID: there is no check to follow. */
  onAdmitted: () => void;
  /** The request door said the Guardian's notice on screen is not the one it asks for. */
  onNoticeOutdated: (sentence: string) => void;
  /** The request door found no address recorded: the address is read again. */
  onAddressAgain: () => void;
}) {
  const request = useRequestPresenceMutation(orderId);
  const statusQuery = usePresenceCheckQuery(orderId, check);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set and cleared inside the click: a second click before the first settles sends nothing.
  const inFlight = useRef(false);
  const step = presenceStep({
    inWords,
    adopted,
    safety,
    check,
    status: { data: statusQuery.data, error: statusQuery.error },
    nowMs: flowNowMs(check?.openedAtMs ?? 0, [lastReadAtMs(statusQuery)]),
  });

  /** The check asked for. The request door answers the order's open check again while its request
   *  waits, so a second press, or a press after a reload, follows the same check. */
  async function start() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setSaid(null);
    try {
      const answer = await request.mutateAsync(guardianNoticeEcho(agreement));
      const opened = await openedPresenceCheck(answer, presenceQrCode, Date.now);
      if (opened === null) onAdmitted();
      else onOpened(opened);
    } catch (e) {
      // The hook reads the steps again as it settles; a changed notice goes to the step, a missing
      // address reads the address again, and every refusal stands as served.
      const outcome = noticeDoorOutcome(e);
      if (outcome.kind === "notice_again") {
        onNoticeOutdated(outcome.sentence);
        return;
      }
      if (outcome.kind === "address") onAddressAgain();
      setSaid(presenceSentenceOf(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return <PresenceCard step={step} said={said} busy={busy} onStart={() => void start()} />;
}

/**
 * Abandon this draft to choose the grant again: its choices are frozen with it. Two clicks: the
 * first turns the button into its confirmation, the second abandons. A refusal shows the server's
 * sentence and changes nothing. On success the orders have been read again (the hook reads them
 * when it settles), so the abandoned draft is not offered back, and the step starts a new order.
 */
function ChooseAgain({ orderId, onAbandoned }: { orderId: string; onAbandoned: () => void }) {
  const abandon = useAbandonLegalBodyOrderMutation(orderId);
  const [confirming, setConfirming] = useState(false);
  const [abandoning, setAbandoning] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  // Set and cleared inside the click: a second click before the first settles sends nothing.
  const inFlight = useRef(false);

  async function onClick() {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    if (inFlight.current) return;
    inFlight.current = true;
    setAbandoning(true);
    setSaid(null);
    try {
      await abandon.mutateAsync();
    } catch (e) {
      // The server's sentence, as served; with no answer of the API's, the step's own. The draft
      // stays on screen: the orders read again as the click settled show it if it moved.
      setSaid(chooseAgainRefusalSentence(e));
      return;
    } finally {
      inFlight.current = false;
      setAbandoning(false);
    }
    onAbandoned();
  }

  return (
    <div className="mt-10 border-t hairline pt-6">
      <p className="text-[13px] leading-[1.6] text-muted">{A.grant.chooseAgainIntro}</p>
      {said && (
        <Callout tone="warn" className="mt-4">
          {said}
        </Callout>
      )}
      <Button
        variant={confirming ? "danger" : "ghost"}
        className="mt-4"
        onClick={() => void onClick()}
        loading={abandoning}
      >
        {confirming ? A.grant.chooseAgainConfirm : A.grant.chooseAgain}
      </Button>
    </div>
  );
}
