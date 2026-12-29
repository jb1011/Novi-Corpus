"use client";

import { useEffect, useState } from "react";
import type { SignBackIn } from "@/lib/journey/server";
import type { FounderCompany } from "@/lib/journey/ways";
import { BACK, QUESTIONS, SAVE } from "@/lib/journey/words";
import { Problem } from "../checks";
import { SmallMark } from "../Engraving";
import { useFocusNext } from "../fields";
import { NotYet } from "../NotYet";
import { namesIn } from "../Question";
import { Face } from "../SignIn";
import type { JourneyActions } from "../useJourney";
import { WalletAddress, WalletList } from "../wallet";

/** Where a founder who has an account comes in: from the arrival, from the button in an email, or on
 *  another device. Signed in, they land on their open step. This screen stays only for a founder who
 *  has nothing open, and asks what is next. */
export function ComeBackScreen({ journey }: { journey: JourneyActions }) {
  return journey.state.account === null ? (
    <SignBack journey={journey} />
  ) : (
    <WhatIsNext journey={journey} />
  );
}

type Way = SignBackIn["way"];

/** The same sign-in as when the account was made, with no code to type. */
function SignBack({ journey }: { journey: JourneyActions }) {
  const { title, line } = QUESTIONS.comeBack;
  const names = namesIn(journey.state);
  const [way, setWay] = useState<Way>("faceId");
  const [address, setAddress] = useState<string | null>(null);
  const [busy, setBusy] = useState<"connecting" | "signing" | null>(null);
  const [problem, setProblem] = useState<"noAccount" | "cancelled" | null>(null);
  const [form, focusForm] = useFocusNext<HTMLDivElement>();

  function change(to: Way) {
    setWay(to);
    setAddress(null);
    setProblem(null);
    focusForm();
  }

  async function signIn(request: SignBackIn) {
    if (busy !== null) return;
    setProblem(null);
    setBusy("signing");
    const result = await journey.signBackIn(request);
    // Signed in, the founder is on another screen already.
    if (result === null || result.kind === "signedIn") return;
    setBusy(null);
    setProblem(result.kind);
  }

  async function connect(id: string) {
    setProblem(null);
    setBusy("connecting");
    const given = await journey.wallets.connect(id);
    setBusy(null);
    if (given === null) setProblem("cancelled");
    else {
      setAddress(given);
      focusForm();
    }
  }

  const signs: SignBackIn | null =
    way === "faceId" ? { way } : address === null ? null : { way, address };
  return (
    <div className="j-arrive j-back-in">
      <h1 data-part tabIndex={-1}>
        {title(names)}
      </h1>
      <p className="j-lead" data-part>
        {line?.(names)}
      </p>
      <div ref={form} className="j-signin" data-part tabIndex={-1}>
        <Face way={way} state={busy === null ? "idle" : "looking"} />
        <div key={way} className="j-signin-form j-appear">
          {signs === null ? (
            <WalletList
              journey={journey}
              lead={BACK.walletLead}
              busy={busy !== null}
              onChoose={(id) => void connect(id)}
            />
          ) : (
            <>
              {address !== null && <WalletAddress address={address} />}
              <button
                type="button"
                className="j-go"
                data-first
                aria-busy={busy !== null}
                aria-disabled={busy !== null}
                onClick={() => void signIn(signs)}
              >
                <span>{saysOf(way, busy !== null)}</span>
                {busy !== null && <span className="j-spin" aria-hidden="true" />}
              </button>
            </>
          )}
          {problem === "cancelled" && (
            <p className="j-problem" role="alert">
              {BACK.cancelled}
            </p>
          )}
          {problem === "noAccount" && <Problem {...BACK.noAccount[way]} />}
          <button
            type="button"
            className="j-quiet"
            disabled={busy !== null}
            onClick={() => change(way === "faceId" ? "wallet" : "faceId")}
          >
            {way === "faceId" ? BACK.wallet : BACK.useFace}
          </button>
        </div>
      </div>
      <div className="j-arrive-doors" data-part>
        <button type="button" className="j-quiet" onClick={() => journey.go("arrive")}>
          {BACK.startNew}
        </button>
        <NotYet door="lostSignIn" />
      </div>
    </div>
  );
}

const saysOf = (way: Way, busy: boolean): string => {
  if (way === "faceId") return busy ? SAVE.faceBusy : BACK.face;
  return busy ? SAVE.walletSigning : SAVE.walletSign;
};

/** Nothing is open: the founder's companies, each with a place for one more agent, and one more
 *  company. */
function WhatIsNext({ journey }: { journey: JourneyActions }) {
  const { server } = journey;
  const [companies, setCompanies] = useState<readonly FounderCompany[] | null>(null);
  useEffect(() => {
    let on = true;
    void server.readMine().then((mine) => {
      if (on) setCompanies(mine.companies);
    });
    return () => {
      on = false;
    };
  }, [server]);
  return (
    <div className="j-arrive j-back-in">
      <h1 data-part tabIndex={-1}>
        {BACK.nothingOpen}
      </h1>
      <p className="j-lead" data-part>
        {BACK.nothingOpenLine}
      </p>
      <section className="j-mine" aria-label={BACK.companies} aria-busy={companies === null} data-part>
        {companies === null && (
          <p className="j-hint" role="status">
            {BACK.reading}
          </p>
        )}
        {companies?.map((company) => (
          <article key={company.name}>
            <h2>{company.name}</h2>
            <p className="j-hint">{company.number}</p>
            <div className="j-mine-agents">
              {company.agents.map((agent) => (
                <span key={agent}>
                  <SmallMark name={agent} filled />
                  {agent}
                </span>
              ))}
              <button
                type="button"
                className="j-open-place"
                aria-label={BACK.addAgentTo(company.name)}
                onClick={() => journey.addAgent(company)}
              >
                {BACK.addAgent}
              </button>
            </div>
          </article>
        ))}
        {companies !== null && (
          <button type="button" className="j-open-place j-one-more" onClick={journey.addCompany}>
            <span>
              {BACK.addCompany}
              <span className="j-hint">{BACK.addCompanyNote}</span>
            </span>
          </button>
        )}
      </section>
    </div>
  );
}
