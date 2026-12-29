"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { WAYS_THROUGH, wayThrough } from "@/lib/journey/samples";
import { REFUSED_FOR, agentMayConnect, isFiled, ownsCompany } from "@/lib/journey/state";
import {
  PAYMENTS,
  RETURNS,
  SIGN_INS,
  type SamplePayment,
  type SampleSignIn,
} from "@/lib/journey/sampleServer";
import { isDone, screensOf } from "@/lib/journey/steps";
import { PAGE, PREVIEW } from "@/lib/journey/words";
import { MoonIcon, SunIcon } from "./icons";
import type { JourneyActions } from "./useJourney";

type Theme = "light" | "dark";
/** The site's own setting: the page's script reads it before the first paint. */
const THEME_NAME = "novi-mock-theme";

const themeNow = (): Theme =>
  document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";

function watchTheme(changed: () => void): () => void {
  const watcher = new MutationObserver(changed);
  watcher.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => watcher.disconnect();
}

function chooseTheme(theme: Theme) {
  document.documentElement.setAttribute("data-theme", theme);
  try {
    localStorage.setItem(THEME_NAME, theme);
  } catch {
    // A private window: the choice holds for this page.
  }
}

export function TopBar({ journey }: { journey: JourneyActions }) {
  const theme = useSyncExternalStore(watchTheme, themeNow, (): Theme => "light");
  return (
    <header className="j-top">
      <div className="j-top-in">
        <Link href="/" className="j-brand" aria-label={PAGE.home}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/home/lockup.svg" alt="" />
        </Link>
        <span className="j-badge">{PAGE.setUp}</span>
        <button type="button" className="j-pill" popoverTarget="j-preview">
          {PREVIEW.pill}
        </button>
        <div className="j-switch" role="group" aria-label={PAGE.theme}>
          <button
            type="button"
            aria-label={PAGE.light}
            aria-pressed={theme === "light"}
            onClick={() => chooseTheme("light")}
          >
            <SunIcon />
          </button>
          <button
            type="button"
            aria-label={PAGE.dark}
            aria-pressed={theme === "dark"}
            onClick={() => chooseTheme("dark")}
          >
            <MoonIcon />
          </button>
        </div>
      </div>
      <PreviewControls journey={journey} />
    </header>
  );
}

function Choice<T extends string | boolean>({
  label,
  options,
  value,
  onChoose,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChoose: (value: T) => void;
}) {
  return (
    <div className="j-preview-row" role="group" aria-label={label}>
      <span>{label}</span>
      {options.map(([option, says]) => (
        <button
          key={says}
          type="button"
          className="j-chip"
          aria-pressed={value === option}
          onClick={() => onChoose(option)}
        >
          {says}
        </button>
      ))}
    </div>
  );
}

type Chip = { says: string; open: boolean; run: () => void };
/** Things that happen when they are pressed. */
function Chips({ label, chips }: { label: string; chips: readonly Chip[] }) {
  return (
    <div className="j-preview-row" role="group" aria-label={label}>
      <span>{label}</span>
      {chips.map(({ says, open, run }) => (
        <button key={says} type="button" className="j-chip" disabled={!open} onClick={run}>
          {says}
        </button>
      ))}
    </div>
  );
}

/** What stands in for Stripe, Wyoming and the agent, and a way to any screen. */
function PreviewControls({ journey }: { journey: JourneyActions }) {
  const { state, controls } = journey;
  const [signIn, setSignIn] = useState<SampleSignIn>("works");
  const [checkPasses, setCheckPasses] = useState(true);
  const [payment, setPayment] = useState<SamplePayment>("works");
  const [addresses, setAddresses] = useState(true);
  const [approval, setApproval] = useState(true);
  const paid = state.paymentReference !== null && !state.live;
  const connects = agentMayConnect(state) && !state.live;
  const waitsForAgent = connects && state.agentWallet === null;
  const files = paid && !ownsCompany(state) && !isFiled(state) && state.filing !== "refused";
  const world: Chip[] = [
    { says: PREVIEW.agentAnswers, open: waitsForAgent, run: () => controls.agentAnswers() },
    { says: PREVIEW.agentBrings, open: waitsForAgent, run: () => controls.agentAnswers("own") },
    {
      says: PREVIEW.proofRunsOut,
      open: connects && state.agentWallet !== null && !state.walletWritten,
      run: controls.proofRunsOut,
    },
    {
      says: PREVIEW.documentsAreIn,
      open: paid && !ownsCompany(state) && state.filing === "filed",
      run: controls.documentsAreIn,
    },
  ];
  const wyoming: Chip[] = [
    ...PREVIEW.files.map((says, i) => ({
      says,
      open: files,
      run: () => controls.wyomingFiles(i),
    })),
    { says: PREVIEW.refusesAll, open: files, run: controls.wyomingRefuses },
  ];
  const waitsForUs = state.ourCheck === "sent";
  const ourCheck: Chip[] = [
    { says: PREVIEW.accepts, open: waitsForUs, run: () => controls.weAnswer() },
    ...REFUSED_FOR.map((why) => ({
      says: PREVIEW.refusals[why],
      open: waitsForUs,
      run: () => controls.weAnswer(why),
    })),
  ];
  const signsIn = state.screen === "comeBack" && state.account === null;
  return (
    <section id="j-preview" popover="auto" className="j-preview" aria-label={PREVIEW.heading}>
      <h2>{PREVIEW.heading}</h2>
      <p className="j-hint">{PREVIEW.note}</p>
      <button
        type="button"
        className="j-ghost"
        aria-busy={journey.busy}
        disabled={journey.busy || (!signsIn && isDone(state, state.screen))}
        onClick={() =>
          void (signsIn ? journey.signBackIn({ way: "faceId" }) : journey.giveSample())
        }
      >
        {PREVIEW.fill}
      </button>
      <Choice
        label={PREVIEW.way}
        options={WAYS_THROUGH.map((way) => [way, PREVIEW.ways[way]])}
        value={wayThrough(state)}
        onChoose={journey.takeWay}
      />
      <p className="j-label">{PREVIEW.jump}</p>
      <div className="j-chips">
        {screensOf(state).map((screen) => (
          <button
            key={screen}
            type="button"
            className="j-chip"
            aria-pressed={state.screen === screen}
            onClick={() => journey.jump(screen)}
          >
            {PREVIEW.screens[screen]}
          </button>
        ))}
      </div>
      <Chips
        label={PREVIEW.back}
        chips={RETURNS.map((what) => ({
          says: PREVIEW.returns[what],
          open: true,
          run: () => journey.comeBackTo(what),
        }))}
      />
      <Choice
        label={PREVIEW.signIn}
        options={SIGN_INS.map((how) => [how, PREVIEW.signIns[how]])}
        value={signIn}
        onChoose={(how) => {
          setSignIn(how);
          controls.setNextSignIn(how);
        }}
      />
      <Choice
        label={PREVIEW.checks}
        options={[
          [true, PREVIEW.passes],
          [false, PREVIEW.fails],
        ]}
        value={checkPasses}
        onChoose={(passes) => {
          setCheckPasses(passes);
          controls.setNextCheck(passes);
        }}
      />
      <Choice
        label={PREVIEW.addresses}
        options={[
          [true, PREVIEW.answer],
          [false, PREVIEW.silent],
        ]}
        value={addresses}
        onChoose={(answer) => {
          setAddresses(answer);
          controls.setAddresses(answer);
        }}
      />
      <Choice
        label={PREVIEW.payment}
        options={PAYMENTS.map((how) => [how, PREVIEW.payments[how]])}
        value={payment}
        onChoose={(how) => {
          setPayment(how);
          controls.setNextPayment(how);
        }}
      />
      <Choice
        label={PREVIEW.approval}
        options={[
          [true, PREVIEW.approvals.works],
          [false, PREVIEW.approvals.closed],
        ]}
        value={approval}
        onChoose={(goesThrough) => {
          setApproval(goesThrough);
          controls.setNextApproval(goesThrough);
        }}
      />
      <Chips label={PREVIEW.world} chips={world} />
      <Chips label={PREVIEW.wyoming} chips={wyoming} />
      <Chips label={PREVIEW.weAnswer} chips={ourCheck} />
      <button type="button" className="j-ghost" onClick={journey.startOver}>
        {PREVIEW.startOver}
      </button>
    </section>
  );
}
