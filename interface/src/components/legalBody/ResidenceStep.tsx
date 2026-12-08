"use client";

import { useRef, useState } from "react";
import {
  AmberPill,
  Button,
  Callout,
  Card,
  Field,
  SectionTitle,
  TextInput,
} from "@/components/onboarding/primitives";
import {
  useDeclareGuardianResidenceMutation,
  useGuardianResidenceQuery,
} from "@/lib/api/legalBodyHooks";
import type { DeclaredResidenceAnswer, GuardianNotice, ResidenceWording } from "@/lib/api/types";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import {
  OTHER_COUNTRY,
  RESIDENCE_COUNTRIES,
  US_STATES,
  choiceCountry,
  choiceOf,
  chosenPlace,
  declarationOf,
  placeInWords,
  residencePanel,
  residenceRefusalSentence,
  type ResidenceChoice,
  type ResidencePanel,
  type ResidencePlace,
} from "@/lib/legalBody/residence";
import { GuardianNoticeBox } from "./GuardianNoticeBox";

const R = LEGAL_BODY_COPY.residence;

const SELECT_CLASS =
  "w-full rounded-md border hairline bg-transparent px-3 py-2 text-[13px] text-ink";

/**
 * WHERE THE GUARDIAN LIVES: the rough step of the human step, before the identity card.
 *
 * It renders nothing unless `GET /guardian-residence` answers `required: true` and the person is
 * on record (`accepted`: the door asks for a real human first). Where it asks: the Guardian's
 * notice in a box that scrolls, the question and its help, every country and, for the United
 * States, every state, the statement with the chosen place repeated in words beside it, and
 * Continue, which posts the declaration. Then the answer: served, held with its sentence and no
 * way forward, or not served with its sentence and a way to change it. A refusal of the post shows
 * the door's sentence as served, whatever the door. What it shows is `residencePanel`'s answer.
 *
 * The declaration is posted by the click alone, once per click: never on mount, never in an
 * effect. This component has no effect at all.
 */
export function ResidenceStep({ accepted }: { accepted: boolean }) {
  const read = useGuardianResidenceQuery();
  const declare = useDeclareGuardianResidenceMutation();
  const [posted, setPosted] = useState<DeclaredResidenceAnswer | null>(null);
  const [changing, setChanging] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // Set and cleared inside the click: a second click before the first settles posts nothing.
  const inFlight = useRef(false);

  const panel = residencePanel({
    accepted,
    data: read.data,
    error: read.error,
    posted,
    changing,
  });

  async function onDeclare(place: ResidencePlace) {
    if (panel.kind !== "form" || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setSaid(null);
    try {
      const answer = await declare.mutateAsync(declarationOf(place, panel.wording, panel.notice));
      setPosted(answer);
      setChanging(false);
    } catch (e) {
      setSaid(residenceRefusalSentence(e));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  return (
    <ResidencePanelView
      panel={panel}
      said={said}
      sending={sending}
      onDeclare={(place) => void onDeclare(place)}
      onChange={() => {
        setSaid(null);
        setChanging(true);
      }}
      onRetry={() => void read.refetch()}
    />
  );
}

/** The step as `residencePanel` decided it. Exported for its render test. */
export function ResidencePanelView({
  panel,
  said,
  sending,
  onDeclare,
  onChange,
  onRetry,
}: {
  panel: ResidencePanel;
  /** A refusal of the post, as the door served it. */
  said: string | null;
  sending: boolean;
  onDeclare: (place: ResidencePlace) => void;
  onChange: () => void;
  onRetry: () => void;
}) {
  switch (panel.kind) {
    case "none":
      return null;
    case "unreadable":
      return (
        <Card className="p-6">
          <p className="text-[12.5px] leading-[1.6] text-muted">{R.unreadable}</p>
          <Button variant="subtle" className="mt-3" onClick={onRetry}>
            {R.retry}
          </Button>
        </Card>
      );
    case "answered":
      return <ResidenceAnswer panel={panel} onChange={onChange} />;
    case "form":
      return (
        <ResidenceForm
          // A new place given back starts the form again from it.
          key={panel.initial ? `${panel.initial.country}-${panel.initial.region ?? ""}` : "new"}
          wording={panel.wording}
          notice={panel.notice}
          initial={panel.initial}
          again={panel.again}
          said={said}
          sending={sending}
          onDeclare={onDeclare}
        />
      );
  }
}

function ResidenceAnswer({
  panel,
  onChange,
}: {
  panel: Extract<ResidencePanel, { kind: "answered" }>;
  onChange: () => void;
}) {
  const words = placeInWords(panel.place.country, panel.place.region);
  // A sentence served by this visit's post; read back after a reload, the state's own label.
  const label = panel.state === "held" ? R.held : panel.state === "not_served" ? R.notServed : null;
  return (
    <Card className="p-6">
      <div className="flex flex-wrap items-center gap-3">
        <SectionTitle>{R.heading}</SectionTitle>
        {panel.sentence === null && label !== null && <AmberPill size="sm">{label}</AmberPill>}
      </div>
      <p className="mt-3 text-[13px] leading-[1.6] text-ink">{fillCopy(R.answered, { place: words })}</p>
      {panel.sentence !== null && (
        <Callout tone="warn" className="mt-3">
          {panel.sentence}
        </Callout>
      )}
      {panel.canChange && (
        <Button variant="subtle" className="mt-3" onClick={onChange}>
          {R.change}
        </Button>
      )}
    </Card>
  );
}

function ResidenceForm({
  wording,
  notice,
  initial,
  again,
  said,
  sending,
  onDeclare,
}: {
  wording: ResidenceWording;
  notice: GuardianNotice | null;
  initial: ResidencePlace | null;
  again: boolean;
  said: string | null;
  sending: boolean;
  onDeclare: (place: ResidencePlace) => void;
}) {
  const [choice, setChoice] = useState<ResidenceChoice>(() => choiceOf(initial));
  const set = (over: Partial<ResidenceChoice>) => setChoice((c) => ({ ...c, ...over }));
  const country = choiceCountry(choice);
  const place = chosenPlace(choice);

  return (
    <div className="flex flex-col gap-4">
      {notice && <GuardianNoticeBox notice={notice} heading={R.noticeHeading} />}

      <Card className="p-6">
        <div className="flex flex-wrap items-center gap-3">
          <SectionTitle>{R.heading}</SectionTitle>
          <span className="font-mono text-[11px] text-muted-2">{wording.version}</span>
          {wording.status !== "approved" && (
            <AmberPill size="sm">{LEGAL_BODY_COPY.agreement.draftWording}</AmberPill>
          )}
          {again && <AmberPill size="sm">{R.again}</AmberPill>}
        </div>
        <p className="mt-4 text-[15px] text-ink">{wording.question}</p>
        <p className="mt-2 text-[12.5px] leading-[1.6] text-muted">{wording.help}</p>

        <div className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-2">
          <Field label={R.country} htmlFor="residence-country">
            <select
              id="residence-country"
              value={choice.country}
              onChange={(e) => set({ country: e.target.value, region: "" })}
              className={SELECT_CLASS}
            >
              <option value="">{R.chooseCountry}</option>
              {RESIDENCE_COUNTRIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
              <option value={OTHER_COUNTRY}>{R.otherCountry}</option>
            </select>
          </Field>

          {choice.country === OTHER_COUNTRY && (
            <Field label={R.otherCode} htmlFor="residence-other" hint={R.otherHint}>
              <TextInput
                id="residence-other"
                maxLength={3}
                className="max-w-[140px] uppercase"
                value={choice.other}
                onChange={(e) => set({ other: e.target.value.toUpperCase(), region: "" })}
              />
            </Field>
          )}

          {country === "USA" && (
            <Field label={R.state} htmlFor="residence-state">
              <select
                id="residence-state"
                value={choice.region}
                onChange={(e) => set({ region: e.target.value })}
                className={SELECT_CLASS}
              >
                <option value="">{R.chooseState}</option>
                {US_STATES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>

        <div className="mt-5 rounded-xl border hairline p-4">
          <p className="text-[13px] leading-[1.6] text-ink">{wording.statement}</p>
          {place && (
            <p className="mt-2 text-[13px] font-medium text-ink">
              {fillCopy(R.chosen, { place: placeInWords(place.country, place.region) })}
            </p>
          )}
        </div>

        {said && (
          <Callout tone="warn" className="mt-4">
            {said}
          </Callout>
        )}

        <Button
          className="mt-5"
          disabled={place === null}
          loading={sending}
          onClick={() => {
            if (place) onDeclare(place);
          }}
        >
          {R.confirm}
        </Button>
      </Card>
    </div>
  );
}
