"use client";

import { useRef, useState } from "react";
import { StepNav } from "@/components/onboarding/OnboardingFlow";
import { Button, Callout, Card, Field, SectionTitle, TextInput } from "@/components/onboarding/primitives";
import { useGrantPreviewMutation } from "@/lib/api/legalBodyHooks";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";
import {
  simplifiedCapProblem,
  simplifiedGrantState,
} from "@/lib/legalBody/formMode";
import {
  grantFromState,
  grantKey,
  orderCanBePlaced,
  type FieldProblem,
  type ServedGrantForm,
} from "@/lib/legalBody/grantForm";
import {
  heldProblemsFor,
  previewOnScreen,
  previewRefusalOf,
  type HeldProblems,
  type PreviewRefusal,
} from "./GrantFormCard";
import { LegalText } from "./LegalText";
import { SwitchToPro } from "./FormModeChoice";

const G = LEGAL_BODY_COPY.agreement.grant;
const C = LEGAL_BODY_COPY.formMode;

/**
 * The simplified grant: the common case preset, one cap, then the same preview and Schedule A
 * as the full form. Nothing is placed until the preview of these choices is on screen.
 */
export function SimplifiedGrantPanel({
  form,
  companyId,
  busy,
  problems,
  onPlace,
  routeSignIn,
  onSwitchToPro,
}: {
  form: ServedGrantForm;
  companyId: string | null;
  busy: boolean;
  problems: HeldProblems | null;
  onPlace: (grant: Record<string, unknown>) => void;
  routeSignIn: (e: unknown) => boolean;
  onSwitchToPro: () => void;
}) {
  const preview = useGrantPreviewMutation();
  const [cap, setCap] = useState("");
  const [showCapError, setShowCapError] = useState(false);
  const [previewed, setPreviewed] = useState<{ key: string; answer: unknown } | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [refusal, setRefusal] = useState<PreviewRefusal | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const inFlight = useRef(false);

  const capProblem = simplifiedCapProblem(cap, form.amountMax);
  const state = simplifiedGrantState(cap);
  const grant = grantFromState(state);
  const key = grantKey(grant);
  const shown = previewOnScreen(previewed, key);
  const canPlace =
    capProblem === null &&
    orderCanBePlaced({ companyId, read: { kind: "form", form }, key, previewed });
  const cardProblems: readonly FieldProblem[] =
    refusal !== null && refusal.problems.length > 0 ? refusal.problems : heldProblemsFor(problems, key);

  function changeCap(next: string) {
    setCap(next);
    setRefusal(null);
    setShowCapError(false);
  }

  async function onPreview() {
    if (inFlight.current) return;
    setShowCapError(true);
    if (capProblem !== null) return;
    inFlight.current = true;
    setPreviewing(true);
    setRefusal(null);
    try {
      const answer = await preview.mutateAsync(grant);
      setPreviewed({ key, answer });
      if (previewOnScreen({ key, answer }, key) !== null) setReviewed(true);
    } catch (e) {
      setPreviewed(null);
      if (routeSignIn(e)) return;
      setRefusal(previewRefusalOf(e));
    } finally {
      inFlight.current = false;
      setPreviewing(false);
    }
  }

  return (
    <>
      {form.notice !== null && (
        <Callout tone="info" className="mb-6">
          {form.notice}
        </Callout>
      )}
      <Card className="flex flex-col gap-4 p-6">
        <ul className="flex flex-col gap-2">
          {C.grantLines.map((line) => (
            <li key={line} className="text-[13.5px] leading-[1.6] text-ink">
              {line}
            </li>
          ))}
        </ul>
        <Field
          label={C.grantCap}
          hint={C.grantCapHint}
          error={showCapError ? (capProblem ?? undefined) : undefined}
          htmlFor="simplified-grant-cap"
        >
          <TextInput
            id="simplified-grant-cap"
            inputMode="numeric"
            autoComplete="off"
            value={cap}
            invalid={showCapError && capProblem !== null}
            disabled={busy || previewing}
            onChange={(e) => changeCap(e.target.value)}
          />
        </Field>
        {cardProblems.length > 0 && (
          <ul className="flex flex-col gap-1 text-[12px] leading-[1.5] text-[#ff8a84]">
            {cardProblems.map((row, i) => (
              <li key={i}>
                {row.field}: {row.problem}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {refusal !== null && (
        <Callout tone="warn" className="mt-6">
          {refusal.sentence}
        </Callout>
      )}
      {shown !== null && (
        <Card className="mt-6 p-6">
          <SectionTitle>{G.scheduleAHeading}</SectionTitle>
          <LegalText text={shown.scheduleA} className="mt-4" />
        </Card>
      )}
      {!canPlace && <p className="mt-6 text-[13px] leading-[1.5] text-muted">{G.previewHint}</p>}
      <StepNav className="grant-actions">
        <Button
          variant="ghost"
          className="grant-preview"
          onClick={() => void onPreview()}
          loading={previewing}
          disabled={busy}
        >
          {G.preview}
        </Button>
        {reviewed && (
          <Button onClick={() => onPlace(grant)} loading={busy} disabled={!canPlace || previewing}>
            {G.place}
          </Button>
        )}
      </StepNav>
      <SwitchToPro onSwitch={onSwitchToPro} />
    </>
  );
}
