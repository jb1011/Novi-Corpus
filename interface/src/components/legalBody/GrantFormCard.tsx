"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { StepNav } from "@/components/onboarding/OnboardingFlow";
import { Button, Callout, Card, SectionTitle } from "@/components/onboarding/primitives";
import { useGrantPreviewMutation } from "@/lib/api/legalBodyHooks";
import { orderGrantRefusal, orderRefusalOutcome } from "@/lib/legalBody/agreement";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import {
  ABOVE_VALUES,
  ACT_LINES,
  COUNTERPARTY_VALUES,
  DRAWN_FIELDS,
  FIXED_RULES,
  HEAVY_ACTS,
  HEAVY_MODES,
  counterpartyName,
  emptyGrantFormState,
  grantFromState,
  grantKey,
  lineName,
  orderCanBePlaced,
  problemsAt,
  problemsElsewhere,
  readServedGrant,
  settingName,
  type ActKey,
  type ActLineKind,
  type ActLineState,
  type FieldProblem,
  type GrantFormState,
  type HeavyAct,
  type HeavyLineState,
  type ServedGrant,
  type ServedGrantForm,
} from "@/lib/legalBody/grantForm";
import { LegalText } from "./LegalText";

const G = LEGAL_BODY_COPY.agreement.grant;

/** The colour the screens give a refusal's words. */
const REFUSED = "text-[#ff8a84]";
const CONTROL =
  "grant-control rounded-[10px] border hairline-strong bg-paper px-3 py-2 text-[13px] text-ink disabled:opacity-45";
/** One line of the form, and its name. */
const LINE = "grant-line min-w-0 border-b hairline pb-5 last:border-b-0 last:pb-0";
const LEGEND = "w-full p-0 text-[14px] font-medium leading-[1.4] text-ink";
const CHOICE =
  "grant-choice flex w-fit cursor-pointer items-start gap-2.5 text-[13px] leading-[1.45] text-ink";
const RADIO =
  "grant-choice grant-radio flex cursor-pointer items-start gap-3 text-[13px] leading-[1.45] text-ink";
const BOX = "grant-box mt-0.5 h-[18px] w-[18px] shrink-0";
const RADIO_BOX = "grant-box mt-0.5 h-4 w-4 shrink-0";

/** The first letter of a title, as a heading is written. */
function titleCase(name: string): string {
  return name.length === 0 ? name : name.charAt(0).toUpperCase() + name.slice(1);
}

/** A choice's words, with a capital first letter. A schema value such as `active_legal_body` stays. */
function choiceLabel(name: string): string {
  return name.includes("_") ? name : titleCase(name);
}

/** A whole number with a comma between groups of three digits, as the server writes amounts in
 *  Schedule A: `1,250,000`. Not `toLocaleString`, whose output depends on the machine. */
function groupDigits(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** The settings each kind of line of `acts` draws a field for besides its box. */
const AMOUNT_FIELDS: Record<ActLineKind, readonly string[]> = {
  act: ["perAct", "above"],
  flag: [],
  spend: ["perAct", "per30Days", "above"],
};

/**
 * The grant's form, drawn from the served form and the form's state. It holds no state and sends
 * nothing: every change goes to `onChange`.
 *
 * Nothing is filled in. Each line of `acts` opens not allowed, its box unticked, and its amounts
 * and its setting above them are drawn only while the box is ticked. Each act of section 5.6
 * opens on `not_allowed`, which the server offers for every one of them, shows the settings it
 * offers in the order served, and draws its amount only on `alone`. No counterparty and no end
 * is chosen. An amount is the text typed, with no placeholder and no bounds of the page's. A line
 * is named by the server's words for it, or by its path in the grant, and a setting or a
 * counterparty likewise. The three rules that never vary stand beside their fields, in the
 * server's words, also while a field is closed.
 *
 * Every problem the server named is shown once: under its field while the field is open; under
 * its line's name when it is the line's own (`acts.buy`) or its field is closed at this moment,
 * with the field as served; above the form, with the field as served, when the form draws no field
 * for it (`problemsElsewhere`).
 */
export function GrantFormCard({
  form,
  state,
  onChange,
  problems,
  disabled,
}: {
  form: ServedGrantForm;
  state: GrantFormState;
  onChange: (next: GrantFormState) => void;
  /** The `{ field, problem }` rows of the server's refusal of these choices. */
  problems: readonly FieldProblem[];
  disabled: boolean;
}) {
  const id = useId();
  const elsewhere = problemsElsewhere(problems, DRAWN_FIELDS);
  const setAct = (key: ActKey, patch: Partial<ActLineState>) =>
    onChange({ ...state, acts: { ...state.acts, [key]: { ...state.acts[key], ...patch } } });
  const setHeavy = (act: HeavyAct, patch: Partial<HeavyLineState>) =>
    onChange({
      ...state,
      heavyActs: { ...state.heavyActs, [act]: { ...state.heavyActs[act], ...patch } },
    });

  return (
    <Card className="grant-form p-6">
      {elsewhere.length > 0 && (
        <ul className={`mb-5 flex flex-col gap-1 text-[12px] leading-[1.5] ${REFUSED}`}>
          {elsewhere.map((row, i) => (
            <li key={i}>
              <span className="font-mono">{row.field}</span>: {row.problem}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-5">
        {ACT_LINES.map(({ key, kind }) => (
          <ActLine
            key={key}
            id={`${id}-${key}`}
            form={form}
            lineKey={key}
            kind={kind}
            line={state.acts[key]}
            problems={problems}
            disabled={disabled}
            onChange={(patch) => setAct(key, patch)}
          />
        ))}
        {HEAVY_ACTS.map((act) => (
          <HeavyLine
            key={act}
            id={`${id}-${act}`}
            form={form}
            act={act}
            line={state.heavyActs[act]}
            problems={problems}
            disabled={disabled}
            onChange={(patch) => setHeavy(act, patch)}
          />
        ))}

        <fieldset className={LINE}>
          <LineTitle name={G.counterparties} help={G.help.counterparties} />
          <div className="grant-choices mt-3 flex flex-col gap-2">
            {COUNTERPARTY_VALUES.map((value) => (
              <label key={value} className={RADIO}>
                <input
                  type="radio"
                  className={RADIO_BOX}
                  name={`${id}-counterparties`}
                  value={value}
                  checked={state.counterparties === value}
                  disabled={disabled}
                  onChange={() => onChange({ ...state, counterparties: value })}
                />
                <span>{choiceLabel(counterpartyName(form, value))}</span>
              </label>
            ))}
          </div>
          <Problems rows={problemsAt(problems, "counterparties")} />
        </fieldset>

        <fieldset className={LINE}>
          <LineTitle name={G.end} help={G.help.endsOn} />
          <div className="grant-choices mt-3 flex flex-col gap-2">
            <label className={RADIO}>
              <input
                type="radio"
                className={RADIO_BOX}
                name={`${id}-end`}
                value="none"
                checked={state.ends === "none"}
                disabled={disabled}
                onChange={() => onChange({ ...state, ends: "none" })}
              />
              <span>{G.untilRevoked}</span>
            </label>
            <div className="grant-choice-stack">
              <label className={RADIO}>
                <input
                  type="radio"
                  className={RADIO_BOX}
                  name={`${id}-end`}
                  value="date"
                  checked={state.ends === "date"}
                  disabled={disabled}
                  onChange={() => onChange({ ...state, ends: "date" })}
                />
                <span id={`${id}-end-day`}>{G.untilDay}</span>
              </label>
              <input
                type="date"
                className={`${CONTROL} grant-date mt-2 w-full max-w-[12rem]`}
                aria-labelledby={`${id}-end-day`}
                aria-describedby={`${id}-end-rule`}
                value={state.endsOn}
                disabled={disabled || state.ends !== "date"}
                onChange={(e) => onChange({ ...state, endsOn: e.target.value })}
              />
              <Rule id={`${id}-end-rule`}>{FIXED_RULES.endsOn}</Rule>
            </div>
          </div>
          <Problems rows={problemsAt(problems, "endsOn")} />
        </fieldset>
      </div>
      <p className="mt-5 text-[12px] text-muted-2">
        {fillCopy(G.amounts, { max: groupDigits(form.amountMax) })}
      </p>
    </Card>
  );
}


/** The title of a line, with an info mark that explains it in plain words on hover or focus. */
function LineTitle({ name, help }: { name: string; help: string }) {
  return (
    <legend className={LEGEND}>
      <span className="flex items-start gap-1.5">
        <span className="min-w-0">{titleCase(name)}</span>
        <InfoHint text={help} />
      </span>
    </legend>
  );
}

function FieldTitle({
  htmlFor,
  name,
  help,
}: {
  htmlFor: string;
  name: string;
  help: string;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <label htmlFor={htmlFor} className="text-[12.5px] text-muted">
        {titleCase(name)}
      </label>
      <InfoHint text={help} />
    </div>
  );
}

function InfoHint({ text }: { text: string }) {
  const tipId = useId();
  return (
    <span className="grant-info group relative inline-flex shrink-0">
      <button
        type="button"
        className="mt-[-2px] inline-flex h-6 w-6 items-center justify-center rounded-full text-muted-2 transition-colors hover:bg-paper-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        aria-label={G.infoAbout}
        aria-describedby={tipId}
      >
        <InfoIcon />
      </button>
      <span
        id={tipId}
        role="tooltip"
        className="pointer-events-none absolute top-full right-0 z-20 mt-1.5 hidden w-[min(16rem,calc(100vw-3rem))] rounded-lg border hairline-strong bg-paper px-3 py-2 text-left text-[12px] font-normal leading-[1.5] text-ink shadow-[0_10px_30px_rgba(20,20,20,.12)] group-hover:block group-focus-within:block"
      >
        {text}
      </span>
    </span>
  );
}

function InfoIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      className="h-3.5 w-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden
    >
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 7.2v4" strokeLinecap="round" />
      <circle cx="8" cy="5.1" r="0.7" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** The server's words for a rule that never varies, beside its field. */
function Rule({ id, children }: { id?: string; children: string }) {
  return (
    <p id={id} className="mt-1.5 text-[11.5px] text-muted-2">
      {children}
    </p>
  );
}

/** The problems of one open field, under it. */
function Problems({ rows }: { rows: readonly string[] }) {
  return rows.map((problem, i) => (
    <p key={i} className={`mt-1 text-[11.5px] ${REFUSED}`}>
      {problem}
    </p>
  ));
}

/** The problems under a line's name: each with its field as served. */
function LineProblems({ rows }: { rows: readonly FieldProblem[] }) {
  return rows.map((row, i) => (
    <p key={i} className={`mt-1 text-[11.5px] ${REFUSED}`}>
      <span className="font-mono">{row.field}</span>: {row.problem}
    </p>
  ));
}

/** The problems a line shows under its name: at its own path, and at each of `closed`. */
function underName(
  problems: readonly FieldProblem[],
  path: string,
  closed: readonly string[],
): FieldProblem[] {
  return problems.filter((p) => p.field === path || closed.includes(p.field));
}

function Amount({
  id,
  label,
  value,
  disabled,
  onChange,
  problems,
  describedBy,
  children,
}: {
  id: string;
  label: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  problems: readonly string[];
  /** The id of the rule that stands beside the field, where there is one. */
  describedBy?: string;
  /** Under the field's problems: that rule. */
  children?: ReactNode;
}) {
  return (
    <div className="mt-3 flex flex-col">
      <FieldTitle htmlFor={id} name={label} help={label === G.per30Days ? G.help.per30Days : G.help.perAct} />
      <input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        className={`${CONTROL} mt-1.5 w-full max-w-[12rem]`}
        aria-describedby={describedBy}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
      <Problems rows={problems} />
      {children}
    </div>
  );
}

function ActLine({
  id,
  form,
  lineKey,
  kind,
  line,
  problems,
  disabled,
  onChange,
}: {
  id: string;
  form: ServedGrantForm;
  lineKey: ActKey;
  kind: ActLineKind;
  line: ActLineState;
  problems: readonly FieldProblem[];
  disabled: boolean;
  onChange: (patch: Partial<ActLineState>) => void;
}) {
  const path = `acts.${lineKey}`;
  const open = line.allowed;
  const closed = open ? [] : AMOUNT_FIELDS[kind].map((setting) => `${path}.${setting}`);
  const amounts = open && kind !== "flag";
  const per30Rule = kind === "spend" && <Rule id={`${id}-rule`}>{FIXED_RULES.per30Days}</Rule>;

  return (
    <fieldset className={LINE}>
      <LineTitle name={lineName(form, path)} help={G.help[path as keyof typeof G.help]} />
      <LineProblems rows={underName(problems, path, closed)} />
      <label className={`${CHOICE} mt-3 w-fit`}>
        <input
          type="checkbox"
          className={BOX}
          checked={line.allowed}
          disabled={disabled}
          aria-describedby={lineKey === "receivePayment" ? `${id}-rule` : undefined}
          onChange={(e) => onChange({ allowed: e.target.checked })}
        />
        <span>{G.allowed}</span>
      </label>
      <Problems rows={problemsAt(problems, `${path}.allowed`)} />
      {lineKey === "receivePayment" && <Rule id={`${id}-rule`}>{FIXED_RULES.receivePayment}</Rule>}

      {amounts && (
        <Amount
          id={`${id}-perAct`}
          label={G.perAct}
          value={line.perAct}
          disabled={disabled}
          onChange={(perAct) => onChange({ perAct })}
          problems={problemsAt(problems, `${path}.perAct`)}
        />
      )}
      {/* The thirty-day amount, with its rule under it; the rule stands there while it is closed. */}
      {amounts && kind === "spend" ? (
        <Amount
          id={`${id}-per30Days`}
          label={G.per30Days}
          value={line.per30Days}
          disabled={disabled}
          onChange={(per30Days) => onChange({ per30Days })}
          problems={problemsAt(problems, `${path}.per30Days`)}
          describedBy={`${id}-rule`}
        >
          {per30Rule}
        </Amount>
      ) : (
        per30Rule
      )}
      {amounts && (
        <div className="mt-3 flex flex-col">
          <FieldTitle htmlFor={`${id}-above`} name={G.above} help={G.help.above} />
          <select
            id={`${id}-above`}
            className={`${CONTROL} grant-select mt-1.5 max-w-full`}
            value={line.above}
            disabled={disabled}
            onChange={(e) =>
              onChange({ above: ABOVE_VALUES.find((v) => v === e.target.value) ?? "" })
            }
          >
            <option value="">{G.notChosen}</option>
            {ABOVE_VALUES.map((value) => (
              <option key={value} value={value}>
                {settingName(form, value)}
              </option>
            ))}
          </select>
          <Problems rows={problemsAt(problems, `${path}.above`)} />
        </div>
      )}
    </fieldset>
  );
}

function HeavyLine({
  id,
  form,
  act,
  line,
  problems,
  disabled,
  onChange,
}: {
  id: string;
  form: ServedGrantForm;
  act: HeavyAct;
  line: HeavyLineState;
  problems: readonly FieldProblem[];
  disabled: boolean;
  onChange: (patch: Partial<HeavyLineState>) => void;
}) {
  const path = `heavyActs.${act}`;
  const open = line.mode === "alone";
  const closed = open ? [] : [`${path}.perAct`];

  return (
    <fieldset className={LINE}>
      <LineTitle name={lineName(form, path)} help={G.help[path as keyof typeof G.help]} />
      <LineProblems rows={underName(problems, path, closed)} />
      <select
        aria-label={titleCase(lineName(form, path))}
        className={`${CONTROL} grant-select mt-3 max-w-full`}
        value={line.mode}
        disabled={disabled}
        onChange={(e) => {
          const mode = HEAVY_MODES.find((m) => m === e.target.value);
          if (mode !== undefined) onChange({ mode });
        }}
      >
        {form.heavyActModes[act].map((mode) => (
          <option key={mode} value={mode}>
            {settingName(form, mode)}
          </option>
        ))}
      </select>
      <Problems rows={problemsAt(problems, `${path}.mode`)} />
      {open && (
        <Amount
          id={`${id}-perAct`}
          label={G.perAct}
          value={line.perAct}
          disabled={disabled}
          onChange={(perAct) => onChange({ perAct })}
          problems={problemsAt(problems, `${path}.perAct`)}
        />
      )}
    </fieldset>
  );
}

/* ── The panel around it ──────────────────────────────────────────────────────────────────── */

/** The order's own refusal of a grant: its problems, with the `grantKey` of the grant placed. */
export type HeldProblems = { key: string; problems: readonly FieldProblem[] };

/** The preview's refusal: the server's sentence, and the fields it named where it named any. */
export type PreviewRefusal = { sentence: string; problems: FieldProblem[] };

/** The grant of the preview on screen: only one made for the choices now on the form (`key`),
 *  and only one whose answer reads as a grant. */
export function previewOnScreen(
  previewed: { key: string; answer: unknown } | null,
  key: string,
): ServedGrant | null {
  if (previewed === null || previewed.key !== key) return null;
  const grant = readServedGrant(previewed.answer);
  return grant === null || grant === "unreadable" ? null : grant;
}

/** The order's own problems, only while the form holds the choices that were placed. */
export function heldProblemsFor(held: HeldProblems | null, key: string): readonly FieldProblem[] {
  return held !== null && held.key === key ? held.problems : [];
}

/** A preview that did not come back as a grant: the server's sentence, with each field of
 *  `grant_not_valid`; or, with no answer of the API's (the order door's own test,
 *  `orderRefusalOutcome`), the step's own sentence. */
export function previewRefusalOf(e: unknown): PreviewRefusal {
  const grant = orderGrantRefusal(e);
  if (grant?.kind === "grant_not_valid") return { sentence: grant.sentence, problems: grant.problems };
  const outcome = orderRefusalOutcome(e);
  return {
    sentence: outcome.kind === "no_answer" ? G.previewNoAnswer : outcome.sentence,
    problems: [],
  };
}

/**
 * The form with what stands around it before the order: the Charter's notice as served, the
 * card, the preview, Schedule A as served, and the order's button.
 *
 * The preview is asked by its button alone, with the choices on the form. Schedule A stands only
 * while the form holds the choices it was asked for (by their key, never by an effect), and the
 * order can be placed only then (`orderCanBePlaced`). The order's button appears only after a
 * preview has come back as a grant, and stays beside the preview so the choices can be read again.
 * A change to the form clears the preview's refusal and closes the order again. The order's own
 * problems (`problems`, held by the step with the key of the grant it placed) stand on the card
 * only while the form holds that grant. The panel sends nothing but the preview: the order is the
 * step's (`onPlace`).
 */
export function GrantOrderPanel({
  form,
  companyId,
  busy,
  problems,
  onPlace,
  routeSignIn,
}: {
  form: ServedGrantForm;
  companyId: string | null;
  /** The order is being placed. */
  busy: boolean;
  problems: HeldProblems | null;
  onPlace: (grant: Record<string, unknown>) => void;
  /** The shell's: a refusal that means "sign in" goes to the sign-in step, never shown. */
  routeSignIn: (e: unknown) => boolean;
}) {
  const preview = useGrantPreviewMutation();
  const [state, setState] = useState<GrantFormState>(emptyGrantFormState);
  // The last preview that came back: the key of the choices it was asked for, and the answer.
  const [previewed, setPreviewed] = useState<{ key: string; answer: unknown } | null>(null);
  /** True after a preview of some choices came back as a grant. Later edits keep both buttons. */
  const [reviewed, setReviewed] = useState(false);
  const [refusal, setRefusal] = useState<PreviewRefusal | null>(null);
  const [previewing, setPreviewing] = useState(false);
  // Set and cleared inside the click: a second click before the first settles asks nothing.
  const inFlight = useRef(false);

  const grant = grantFromState(state);
  const key = grantKey(grant);
  const shown = previewOnScreen(previewed, key);
  const canPlace = orderCanBePlaced({ companyId, read: { kind: "form", form }, key, previewed });
  const cardProblems =
    refusal !== null && refusal.problems.length > 0 ? refusal.problems : heldProblemsFor(problems, key);

  function change(next: GrantFormState) {
    setState(next);
    setRefusal(null);
  }

  async function onPreview() {
    if (inFlight.current) return;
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
      <GrantFormCard
        form={form}
        state={state}
        onChange={change}
        problems={cardProblems}
        disabled={busy || previewing}
      />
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
      {!canPlace && (
        <p className="mt-6 text-[13px] leading-[1.5] text-muted">{G.previewHint}</p>
      )}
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
    </>
  );
}
