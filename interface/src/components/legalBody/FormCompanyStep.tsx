"use client";

import { useMemo, useRef, useState } from "react";
import { StepNav } from "@/components/onboarding/OnboardingFlow";
import {
  emptyParty,
  isPartyValid,
  toFormationPartyInput,
  validateParty,
  type FormationParty,
} from "@/components/onboarding/types";
import { CompanyIntakeFields } from "@/components/onboarding/steps/CompanyIntakeFields";
import { PartyFields } from "@/components/onboarding/steps/PartyFields";
import {
  AmberPill,
  Button,
  Callout,
  Card,
  StepHeader,
} from "@/components/onboarding/primitives";
import {
  useCreateCompanyMutation,
  useCreateFormationPartyMutation,
  useFormationRulesQuery,
  usePublicConfigQuery,
  useWorldIdMeQuery,
} from "@/lib/api/hooks";
import { ApiError } from "@/lib/api/types";
import { formationCopyOf } from "@/lib/formation/copy";
import {
  emptyCompanyIntake,
  industryIndex,
  intakeRulesOf,
  isCompanyIntakeValid,
  validateCompanyIntake,
  type CompanyIntakeForm,
} from "@/lib/formation/companyIntake";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import {
  SIMPLIFIED_INDUSTRY,
  simplifiedCompanyIntake,
  withSimplifiedFirstName,
} from "@/lib/legalBody/formMode";
import { SwitchToPro } from "./FormModeChoice";
import {
  formedCreateControls,
  runFormedCreate,
  type FormedCreateAttempt,
} from "@/lib/legalBody/formedCreate";
import type { LegalBodyStepKit } from "./LegalBodyFlow";

const C = LEGAL_BODY_COPY.company.formed;

/**
 * The formed door's company step. Production names are read from the identity record and are not
 * sent. Sandbox sends a synthetic party and collects no name and no tax number. The marketing box
 * is production only: testnet does not store the consent. One company per mount: see
 * `formedCreate`.
 */
export function FormCompanyStep({ kit }: { kit: LegalBodyStepKit }) {
  const production = kit.config.environment === "production";
  const me = useWorldIdMeQuery();
  const identity = me.data?.identity;
  const names =
    identity?.state === "verified" && identity.firstName && identity.lastName
      ? { first: identity.firstName, last: identity.lastName }
      : null;
  const configQuery = usePublicConfigQuery();
  const rulesQuery = useFormationRulesQuery();
  const createParty = useCreateFormationPartyMutation();
  const createCompany = useCreateCompanyMutation({ rereadCompanies: true });
  const [party, setParty] = useState<FormationParty>(emptyParty);
  const simplified = kit.formMode === "simplified";
  const [intake, setIntake] = useState<CompanyIntakeForm>(() =>
    kit.formMode === "simplified"
      ? simplifiedCompanyIntake(emptyCompanyIntake(), new Set())
      : emptyCompanyIntake(),
  );
  const [industryTouched, setIndustryTouched] = useState(false);
  const [ssn, setSsn] = useState("");
  const [marketing, setMarketing] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  // The click's attempt (`runFormedCreate`); `created` is the same fact for the render.
  const attempt = useRef<FormedCreateAttempt>("idle");
  const [created, setCreated] = useState(false);

  const rules = intakeRulesOf(rulesQuery.data);
  const industries = useMemo(
    () => industryIndex(rulesQuery.data?.industries),
    [rulesQuery.data?.industries],
  );
  const partyErrors = validateParty(party, { names: !production });
  const intakeShown: CompanyIntakeForm = simplified
    ? {
        ...intake,
        industryLabel:
          industryTouched || intake.industryLabel.trim() !== ""
            ? intake.industryLabel
            : industries.known.has(SIMPLIFIED_INDUSTRY)
              ? SIMPLIFIED_INDUSTRY
              : "",
      }
    : intake;
  const intakeErrors = validateCompanyIntake(intakeShown, rules, industries.known);
  const copy = formationCopyOf(configQuery.data);
  const controls = formedCreateControls({
    created,
    pending: createParty.isPending || createCompany.isPending,
    namesMissing: production && !names,
  });
  const usa = party.country.trim().toUpperCase() === "USA";
  const fee = configQuery.data?.formationFeeUsdc;

  function setPartyField<K extends keyof FormationParty>(key: K, value: FormationParty[K]) {
    setParty((current) => ({ ...current, [key]: value }));
  }

  function onIntake(next: CompanyIntakeForm) {
    if (!simplified) {
      setIntake(next);
      return;
    }
    if (next.industryLabel !== intakeShown.industryLabel) setIndustryTouched(true);
    if ((next.names[0] ?? "") !== (intake.names[0] ?? "")) {
      setIntake(
        withSimplifiedFirstName(
          { ...next, names: [intake.names[0] ?? "", next.names[1] ?? "", next.names[2] ?? ""] },
          next.names[0] ?? "",
          rules,
        ),
      );
      return;
    }
    setIntake(next);
  }

  function create() {
    return runFormedCreate(attempt, createOnce);
  }

  /** The click's chain: the checks, the party, the company, then the memory. */
  async function createOnce(hold: () => void) {
    setShowErrors(true);
    setSaid(null);
    if (!isCompanyIntakeValid(intakeShown, rules, industries.known)) return;
    if (production && !names) {
      setSaid(C.identity);
      return;
    }
    if (production && !isPartyValid(party, { names: false })) return;
    let companyId: string;
    try {
      const { partyId } = await createParty.mutateAsync(
        production
          ? toFormationPartyInput(party, {
              omitNames: true,
              marketingConsent: marketing,
            })
          : { synthetic: true },
      );
      ({ companyId } = await createCompany.mutateAsync({
        partyId,
        names: intakeShown.names.map((name) => name.trim()),
        businessPurpose: intakeShown.businessPurpose.trim(),
        industryLabel: intakeShown.industryLabel,
        for: "legal_body",
        ...(production && usa && ssn.trim() ? { ssn: ssn.trim() } : {}),
        ...(!production ? { synthetic: true as const } : {}),
      }));
    } catch (e) {
      setSaid(sentenceOf(e));
      return;
    }
    // The company exists: held first, then the lock and the memory in this one continuation, so
    // React renders them together and the created sentence shows only on a page that stays.
    hold();
    setSsn("");
    setCreated(true);
    kit.remember({ companyId, orderId: null });
  }

  return (
    <div>
      <StepHeader
        eyebrow={LEGAL_BODY_COPY.rail.labels.company}
        title={C.title}
        intro={
          simplified
            ? LEGAL_BODY_COPY.formMode.companyIntro
            : production
              ? C.intro
              : C.sandboxIntro
        }
      />
      {!production && (
        <div className="mb-5">
          <AmberPill size="label">{LEGAL_BODY_COPY.company.testLabel}</AmberPill>
        </div>
      )}
      <fieldset disabled={controls.fieldsDisabled} className="m-0 min-w-0 border-0 p-0">
        <Card className="flex flex-col gap-5 p-6">
          <CompanyIntakeFields
            key={simplified ? intakeShown.industryLabel || "simplified-industry" : "formed-intake"}
            form={intakeShown}
            errors={intakeErrors}
            showErrors={showErrors}
            industries={industries}
            loading={rulesQuery.isPending}
            idPrefix="formed-company"
            nameHint="DAO LLC is added at filing"
            onChange={onIntake}
          />
        </Card>
        {production && (
          <div className="mt-6">
            <PartyFields
              party={party}
              errors={showErrors ? partyErrors : {}}
              set={setPartyField}
              readOnlyNames={names ?? undefined}
              namesNote={C.namesNote}
              ssn={usa ? ssn : undefined}
              onSsn={setSsn}
              ssnCopy={copy.ssn}
            />
            {!usa && party.country.trim() !== "" && (
              <p className="mt-3 text-[12.5px] leading-[1.6] text-muted">{C.nonUs}</p>
            )}
            <label className="mt-5 flex cursor-pointer items-start gap-3 text-[13px] text-ink">
              <input
                type="checkbox"
                checked={marketing}
                onChange={(e) => setMarketing(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
              />
              <span className="text-muted">{C.marketing}</span>
            </label>
          </div>
        )}
      </fieldset>
      {production && typeof fee === "number" && kit.config.paymentRequired && (
        <p className="mt-4 text-[12.5px] leading-[1.6] text-muted">
          {fillCopy(C.fee, { fee: String(fee) })}
        </p>
      )}
      {said && (
        <Callout tone="warn" className="mt-6">
          {said}
        </Callout>
      )}
      {controls.createdSentence && (
        <Callout tone="info" className="mt-6">
          {C.created}
        </Callout>
      )}
      <StepNav>
        <Button
          onClick={() => void create()}
          loading={controls.loading}
          disabled={controls.disabled}
        >
          {C.create}
        </Button>
      </StepNav>
      {simplified && <SwitchToPro onSwitch={() => kit.remember({ formMode: "pro" })} />}
    </div>
  );
}

function sentenceOf(e: unknown): string {
  if (!(e instanceof ApiError)) return "Could not create the company.";
  if (e.code === "formation_cap_reached") return C.cap;
  if (e.code === "guardian_identity_not_verified") return C.identity;
  if (e.code === "legal_text_not_approved") return C.texts;
  return e.message;
}
