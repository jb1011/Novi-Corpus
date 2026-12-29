"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { SCREENS, isFiled, type Screen } from "@/lib/journey/state";
import {
  PAYMENTS,
  SIGN_INS,
  type SamplePayment,
  type SampleSignIn,
} from "@/lib/journey/sampleServer";
import { isDone } from "@/lib/journey/steps";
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

/** What stands in for Stripe, Wyoming and the agent, and a way to any screen. */
function PreviewControls({ journey }: { journey: JourneyActions }) {
  const { state, controls } = journey;
  const [signIn, setSignIn] = useState<SampleSignIn>("works");
  const [checkPasses, setCheckPasses] = useState(true);
  const [payment, setPayment] = useState<SamplePayment>("works");
  const [addresses, setAddresses] = useState(true);
  const [approval, setApproval] = useState(true);
  const paid = state.paymentReference !== null && !state.live;
  const waitsForAgent = paid && state.agentWallet === null;
  const world = [
    { says: PREVIEW.agentAnswers, open: waitsForAgent, run: () => controls.agentAnswers() },
    { says: PREVIEW.agentBrings, open: waitsForAgent, run: () => controls.agentAnswers("own") },
    {
      says: PREVIEW.proofRunsOut,
      open: paid && state.agentWallet !== null && !state.walletWritten,
      run: controls.proofRunsOut,
    },
    { says: PREVIEW.wyomingFiles, open: paid && !isFiled(state), run: controls.wyomingFiles },
    {
      says: PREVIEW.documentsAreIn,
      open: paid && state.filing === "filed",
      run: controls.documentsAreIn,
    },
  ];
  return (
    <section id="j-preview" popover="auto" className="j-preview" aria-label={PREVIEW.heading}>
      <h2>{PREVIEW.heading}</h2>
      <p className="j-hint">{PREVIEW.note}</p>
      <button
        type="button"
        className="j-ghost"
        disabled={journey.busy || isDone(state, state.screen)}
        onClick={journey.giveSample}
      >
        {PREVIEW.fill}
      </button>
      <p className="j-label">{PREVIEW.jump}</p>
      <div className="j-chips">
        {SCREENS.map((screen: Screen) => (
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
      <div className="j-preview-row">
        <span>{PREVIEW.world}</span>
        {world.map(({ says, open, run }) => (
          <button key={says} type="button" className="j-chip" disabled={!open} onClick={run}>
            {says}
          </button>
        ))}
      </div>
      <button type="button" className="j-ghost" onClick={journey.startOver}>
        {PREVIEW.startOver}
      </button>
    </section>
  );
}
