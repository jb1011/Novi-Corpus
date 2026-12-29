"use client";

import { useEffect, useState, type ReactNode } from "react";
import { AGENT_TOOLS, type AgentTool } from "@/lib/journey/agent";
import type { AgentCode } from "@/lib/journey/server";
import { isFiled } from "@/lib/journey/state";
import { APPROVE, LOCKS, NAV, PREVIEW, WAIT } from "@/lib/journey/words";
import { Problem } from "./checks";
import { Clock, useRanOut } from "./clock";
import { Copied } from "./Copied";
import { SmallMark } from "./Engraving";
import { Segments } from "./fields";
import type { Act } from "./Question";
import { SampleButton } from "./sample";
import { useApproval } from "./useApproval";
import { useByHand } from "./useByHand";
import type { JourneyActions } from "./useJourney";
import { WalletAddress } from "./wallet";

/** A part of the wait: what it shows, and what the main button does for it. With no `act` the
 *  button is the screen's own, and says what the wait is on. */
export type Part = { act?: Act; body: ReactNode };

/**
 * The agent connects: it gets one line, it proves its wallet by itself, and one approval of the
 * founder writes that wallet on its identity. Or the founder carries the message by hand.
 *
 * The proof holds for a few minutes. While the founder has not approved, an agent whose proof runs
 * out is asked again by the page; a proof carried by hand is carried again.
 */
export function useConnect(journey: JourneyActions): Part {
  const { state } = journey;
  const [byHand, setByHand] = useState(false);
  const [proof, setProof] = useProof(journey, byHand);
  const line = useLine(journey, () => setByHand(true));
  const answered = useAnswered(journey, proof ?? null);
  const hand = useByHand(journey, {
    ranOut: state.agentWallet !== null && proof === null,
    onAnswer: setProof,
    onBack: () => setByHand(false),
  });

  if (state.walletWritten) return { body: <Connected journey={journey} /> };
  if (state.agentWallet === null) return byHand ? hand : line;
  if (proof !== null || answered.act?.busy) return answered;
  if (byHand) return hand;
  return {
    act: { label: NAV.nextOn.wait!, lock: LOCKS.agentAgain(state.agentName), run: () => {} },
    body: (
      <>
        <div className="j-reading" role="status">
          <span className="j-spin" aria-hidden="true" />
          <div>
            <p className="j-check-lead">{WAIT.askingAgain(state.agentName)}</p>
            <p className="j-hint">{WAIT.askingAgainNote}</p>
          </div>
        </div>
        <button type="button" className="j-quiet" onClick={() => setByHand(true)}>
          {WAIT.byHand}
        </button>
      </>
    ),
  };
}

/** Until when the agent's proof holds. Null once it has run out, undefined before it is read. */
function useProof(journey: JourneyActions, byHand: boolean) {
  const { server, state } = journey;
  const [until, setUntil] = useState<number | null | undefined>(undefined);
  const waits = state.agentWallet !== null && !state.walletWritten;
  useEffect(() => {
    if (!waits) return;
    let on = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      const answer = await server.readAgentAnswer();
      if (!on) return;
      setUntil(answer?.expiresAt ?? null);
      if (answer === null && !byHand) await server.askAgentAgain();
      if (on) timer = setTimeout(read, 1000);
    };
    void read();
    return () => {
      on = false;
      clearTimeout(timer);
    };
  }, [waits, byHand, server]);
  return [until, setUntil] as const;
}

/** The line to give to the agent, for as long as it holds. */
function useLine(journey: JourneyActions, onByHand: () => void): Part {
  const { server, controls, state } = journey;
  const agent = state.agentName;
  const [given, setGiven] = useState<AgentCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [tool, setTool] = useState<AgentTool>("claudeCode");
  const ranOut = useRanOut(given?.expiresAt ?? null);

  function get() {
    setBusy(true);
    void journey.after(server.issueAgentCode(), (code) => {
      setBusy(false);
      setGiven(code);
    });
  }

  const byHand = (
    <button type="button" className="j-quiet" onClick={onByHand}>
      {WAIT.byHand}
    </button>
  );
  if (given === null || ranOut)
    return {
      act: { label: busy ? WAIT.getBusy : ranOut ? WAIT.getNew : WAIT.get, busy, run: get },
      body: (
        <>
          <p>{WAIT.lead(agent)}</p>
          {ranOut ? <Problem lead={WAIT.ranOut} note={WAIT.ranOutNote} /> : <p>{WAIT.ready}</p>}
          {byHand}
        </>
      ),
    };
  return {
    body: (
      <>
        <Segments
          legend={WAIT.toolsLabel}
          options={AGENT_TOOLS.map((value) => ({ value, label: WAIT.tools[value] }))}
          value={tool}
          onChange={setTool}
        />
        <p>{WAIT.paste[tool]}</p>
        <Copied key={given.line} text={given.line} first />
        <div className="j-heard">
          <p>
            {WAIT.code}
            <strong className="j-code">{given.code}</strong>
          </p>
          <Clock key={given.expiresAt} expiresAt={given.expiresAt} />
        </div>
        <div className="j-listens">
          <p className="j-waits" role="status">
            <span className="j-spin" aria-hidden="true" />
            {WAIT.listening(agent)}
          </p>
          <p className="j-hint">{WAIT.stay}</p>
        </div>
        <div className="j-check-ways">
          <SampleButton onClick={() => controls.agentAnswers()}>
            {PREVIEW.sampleAnswers}
          </SampleButton>
          {byHand}
        </div>
      </>
    ),
  };
}

/** The agent has proved its wallet, and the founder's one approval writes it on its identity. */
function useAnswered(journey: JourneyActions, proof: number | null): Part {
  const { server, state } = journey;
  const agent = state.agentName;
  const approval = useApproval(journey);
  const [writing, setWriting] = useState(false);

  function approve() {
    approval.approve("agentWallet", (signature) => {
      setWriting(true);
      void journey.after(server.writeAgentWallet(signature), () => {
        setWriting(false);
        journey.send({ type: "walletWritten" });
      });
    });
  }

  return {
    act: {
      label: writing ? APPROVE.writing : approval.label,
      busy: writing || approval.asking,
      run: approve,
    },
    body: (
      <>
        <div className="j-answered">
          <SmallMark name={agent} filled={false} />
          <div>
            <p className="j-check-lead" role="status">
              {WAIT.answered(agent)}
            </p>
            <p className="j-label">{WAIT.itsWallet}</p>
            <WalletAddress address={state.agentWallet ?? ""} />
          </div>
        </div>
        <p>{WAIT.approve(agent)}</p>
        {approval.closed && <Problem lead={WAIT.closed} note={WAIT.closedNote} />}
        {proof !== null && (
          <div className="j-heard">
            <p className="j-hint">{WAIT.again(agent)}</p>
            <Clock key={proof} expiresAt={proof} />
          </div>
        )}
      </>
    ),
  };
}

/** Its wallet is on its identity. */
function Connected({ journey: { state } }: { journey: JourneyActions }) {
  const agent = state.agentName;
  const brought = state.identityOwner !== null;
  return (
    <>
      <div className="j-answered">
        <SmallMark name={agent} filled />
        <div>
          <p className="j-check-lead" role="status">
            {WAIT.connected(agent)}
          </p>
          <p>{brought ? WAIT.brought(agent) : WAIT.connectedNote}</p>
        </div>
      </div>
      <dl className="j-wallet-lines">
        <div>
          <dt>{WAIT.itsWallet}</dt>
          <dd>
            <WalletAddress address={state.agentWallet ?? ""} />
          </dd>
        </div>
        {state.identityOwner !== null && (
          <div>
            <dt>{WAIT.owner}</dt>
            <dd>
              <WalletAddress address={state.identityOwner} />
            </dd>
          </div>
        )}
      </dl>
      {brought && <p>{WAIT.broughtNote}</p>}
      {!isFiled(state) && <p className="j-note">{WAIT.away}</p>}
    </>
  );
}
