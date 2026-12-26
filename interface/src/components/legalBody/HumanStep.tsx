"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { GetWorldIdHelp } from "@/components/guardian/GetWorldIdHelp";
import { PersonhoodSeal } from "@/components/guardian/PersonhoodSeal";
import {
  useWorldIdGate,
  WorldIdStatusRow,
} from "@/components/guardian/WorldIdGate";
import { useAuth } from "@/components/onboarding/AuthProvider";
import { StepNav } from "@/components/onboarding/OnboardingFlow";
import {
  Button,
  Callout,
  Card,
  Spinner,
  StepHeader,
} from "@/components/onboarding/primitives";
import { useGuardianResidenceQuery } from "@/lib/api/legalBodyHooks";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import {
  humanErrorSentence,
  humanStepView,
  identityBlocksGate,
} from "@/lib/legalBody/gates";
import {
  identityCardOffersStart,
  type IdentityReturnPath,
} from "@/lib/legalBody/identityCheck";
import { residenceBlocksGate } from "@/lib/legalBody/residence";
import {
  skipWorldIdForNow,
  useWorldIdSkipped,
} from "@/lib/legalBody/worldIdSkip";
import { isNoviException } from "@/lib/worldIdCredential";
import { GuardianIdentityCard } from "./GuardianIdentityCard";
import { ResidenceStep } from "./ResidenceStep";
import { useIdentityCheck } from "./useIdentityCheck";

const H = LEGAL_BODY_COPY.human;

/**
 * The human gate of the legal-body flow: a person the server's real-human check accepts must be on
 * record, and no waiver counts here.
 *
 * What the screen shows is `humanStepView`'s answer over the World ID gate's state, under this
 * product's rule (`requireRealHuman`, `forceRequired`). A refused record shows the flow's own
 * sentence, never the record line. `onEngage` tells the flow the person is acting on this gate, so
 * it stays on screen through the verification until Continue.
 *
 * Where the server asks where the Guardian lives, that step stands before the identity card
 * (`ResidenceStep`), and Continue waits for an answer the beta serves (`residenceBlocksGate`)
 * while a door that reads it is still ahead of the thread (`residenceAhead`). The same doors read
 * the identity record, so Continue waits for a record that counts on the same condition
 * (`humanStepView`): a record that expires or is revoked never holds a thread that names an order.
 *
 * Under the World ID card, the identity check card (`useIdentityCheck`), where the deployment
 * requires the record or runs the check automatically. `returnPath` is the page hosting the step:
 * the provider sends the person back there. While the check is under way (`cardUnderWay`), the
 * step calls `onEngage` once, so the page holds it and the result shows here until Continue,
 * even where nothing else would hold it once the check passes.
 */
export function HumanStep({
  residenceAhead = true,
  onEngage,
  onContinue,
  onBack,
  returnPath,
}: {
  /** Whether a door that reads where the Guardian lives, and the identity record, is still ahead
   *  of the thread: false once the thread names an order, and then Continue is never held for
   *  either. */
  residenceAhead?: boolean;
  onEngage: () => void;
  onContinue: () => void;
  onBack: () => void;
  /** The page hosting the step, where the identity check's provider sends the person back. */
  returnPath: IdentityReturnPath;
}) {
  const { address } = useAuth();
  const { state, me, begin, busy, error, widget, refetch, struck } =
    useWorldIdGate({
      requireRealHuman: true,
      forceRequired: true,
    });
  const skipped = useWorldIdSkipped(address);
  const view = humanStepView(state, me?.identity, me?.access, residenceAhead);
  const accepted = view.title === "accepted";
  const passed = accepted || skipped;
  const identityHolds = residenceAhead && identityBlocksGate(me?.identity);
  /** An account Novi Corpus admits without World ID, accepted: said so, never as World ID. */
  const admitted = accepted && isNoviException(me?.credential);
  const problem = humanErrorSentence(error);
  const residence = useGuardianResidenceQuery();
  const residenceHolds = residenceAhead && residenceBlocksGate(residence.data);
  const identityCheck = useIdentityCheck({
    identity: me?.identity,
    access: me?.access,
    worldAccepted: passed,
    returnPath,
  });
  const identityCard = identityCheck.view;

  // Once per mount. Each page's `onEngage` sets its view to this step, a constant: called again it
  // changes nothing, and a click that leaves the step unmounts it first.
  const engagedForCheck = useRef(false);
  useEffect(() => {
    if (!identityCheck.underWay || engagedForCheck.current) return;
    engagedForCheck.current = true;
    onEngage();
  }, [identityCheck.underWay, onEngage]);

  return (
    <div>
      <StepHeader
        eyebrow={LEGAL_BODY_COPY.rail.labels.human}
        title={accepted ? H.titleAccepted : H.titleAsk}
        intro={
          accepted ? (admitted ? H.introAdmitted : H.introAccepted) : H.product
        }
      />

      <Card className="p-6">
        <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:gap-8">
          <div className="mx-auto h-[124px] w-[124px] shrink-0 sm:mx-0">
            <PersonhoodSeal
              seed={me?.nullifier ?? address ?? "novi-corpus"}
              verified={accepted}
              struck={struck}
            />
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-4">
            {view.line === "checking" && (
              <div className="flex items-center gap-2 text-[12.5px] text-muted">
                <Spinner className="h-3.5 w-3.5" /> {H.checking}
              </div>
            )}
            {view.line === "unavailable" && (
              <p className="text-[12.5px] leading-[1.6] text-muted">
                {H.unavailable}
              </p>
            )}
            {view.line === "unreadable" && (
              <p className="text-[12.5px] leading-[1.6] text-muted">
                {H.unreadable}
              </p>
            )}
            {view.line === "record" && (
              <WorldIdStatusRow
                state={state}
                notAcceptedSentence={H.notAccepted}
                acceptedLine={(credential) => fillCopy(H.verifiedAs, { credential })}
              />
            )}
            {skipped && !accepted && (
              <p className="text-[12.5px] leading-[1.6] text-muted">
                {H.skipped}
              </p>
            )}
            <ResidenceStep
              accepted={passed}
              checkAhead={
                identityBlocksGate(me?.identity) ||
                identityCardOffersStart(identityCard)
              }
            />

            {view.points && (
              <>
                <ul className="flex flex-col gap-2 text-[12.5px] leading-[1.6] text-muted">
                  {H.points.map((point) => (
                    <Point key={point}>{point}</Point>
                  ))}
                </ul>
                <GetWorldIdHelp
                  showWaiver={false}
                  comeBackSentence={H.comeBack}
                />
              </>
            )}

            {problem && <Callout tone="warn">{problem}</Callout>}
          </div>
        </div>
      </Card>

      {identityCard.kind !== "hidden" && (
        <div className="mt-4">
          <GuardianIdentityCard
            view={identityCard}
            admitted={admitted}
            busy={identityCheck.busy}
            leaving={identityCheck.leaving}
            problem={identityCheck.problem}
            longWait={identityCheck.longWait}
            canCheckAgain={identityCheck.canCheckAgain}
            onStart={identityCheck.start}
            onCheckAgain={identityCheck.checkAgain}
            onRetryRead={identityCheck.retryRead}
          />
        </div>
      )}

      <StepNav onBack={onBack} backLabel={H.back}>
        {view.retry && (
          <Button variant="subtle" onClick={refetch}>
            {H.retry}
          </Button>
        )}
        {view.verify && (
          <Button
            onClick={() => {
              onEngage();
              void begin();
            }}
            loading={busy}
          >
            {H.verify}
          </Button>
        )}
        {(view.continue || (skipped && !identityHolds)) && !residenceHolds && (
          <Button onClick={onContinue}>{H.continue}</Button>
        )}
        {!passed && state.kind !== "loading" && address && (
          <Button
            variant="subtle"
            className="px-3 py-1.5 text-[12px]"
            onClick={() => {
              skipWorldIdForNow(address);
              if (!identityHolds && !residenceHolds) onContinue();
            }}
          >
            {H.skip}
          </Button>
        )}
      </StepNav>

      {widget}
    </div>
  );
}

function Point({ children }: { children: ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <span
        aria-hidden
        className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-muted-2"
      />
      <span>{children}</span>
    </li>
  );
}
