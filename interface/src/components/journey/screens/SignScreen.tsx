"use client";

import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import {
  APPROVAL_STAGES,
  promptsOf,
  runApproval,
  type ApprovalMove,
  type Prompt,
} from "@/lib/journey/approval";
import { draftOf, type ApprovalStage, type FinalCharter } from "@/lib/journey/server";
import { isFiled, ownsCompany, type JourneyState } from "@/lib/journey/state";
import { APPROVE, LOCKS, SIGN } from "@/lib/journey/words";
import { Problem } from "../checks";
import { TickIcon } from "../icons";
import { Question, type Act } from "../Question";
import { Reader } from "../Reader";
import type { JourneyActions } from "../useJourney";
import { WorldCode, useWorldApp } from "../WorldApp";
import { OtherName } from "./WaitScreen";

/** Where the last approval stands: the part it is at, the prompt that is open, and whether the
 *  founder closed one. */
type Run = { stage: ApprovalStage | null; asks: number | null; closed: boolean };

function moved(run: Run | null, move: ApprovalMove): Run {
  const stage = run?.stage ?? null;
  switch (move.kind) {
    case "stage":
      return { stage: move.stage, asks: null, closed: false };
    case "asks":
      return { stage, asks: move.at, closed: false };
    case "closed":
      return { stage, asks: null, closed: true };
  }
}

/** The last approval: what it does, what comes before it, then its real stages. Nothing moves
 *  here. */
export function SignScreen({ journey }: { journey: JourneyActions }) {
  const { state, server } = journey;
  const way = state.account?.way ?? "faceId";
  const prompts = promptsOf(state);
  const [run, setRun] = useState<Run | null>(null);
  const [absent, setAbsent] = useState(false);
  const world = useWorldApp(journey, "presence", (reading) => {
    if (reading === "passed") journey.send({ type: "presenceConfirmed" });
    else setAbsent(true);
  });

  /** The final text is held from here on, and its notice goes to the founder's email. */
  const [charter, setCharter] = useState<FinalCharter | null>(null);
  const freeze = useEffectEvent(() => server.freezeCharter(draftOf(state)));
  useEffect(() => {
    let on = true;
    void freeze().then((text) => {
      if (on) setCharter(text);
    });
    return () => {
      on = false;
    };
  }, []);

  function approve() {
    setRun({ stage: run?.stage ?? null, asks: null, closed: false });
    void journey.follow(runApproval(prompts, server, journey.approver), (move) => {
      if (move.kind === "stage" && move.stage === "live") journey.send({ type: "live" });
      else setRun((before) => moved(before, move));
    });
  }

  if (run !== null) {
    const asked = run.asks === null ? null : prompts[run.asks];
    return (
      <Question
        journey={journey}
        act={{
          label: run.closed ? APPROVE.go[way] : asked ? askedOf(asked, way) : SIGN.working,
          busy: !run.closed,
          run: approve,
        }}
      >
        <Stages agent={state.agentName} run={run} prompts={prompts} />
      </Question>
    );
  }

  const act: Act = !state.finalCharterRead
    ? { label: APPROVE.go[way], lock: LOCKS.finalCharter, run: approve }
    : world.request !== null
      ? { label: APPROVE.go[way], lock: LOCKS.presence, run: approve }
      : !state.presenceConfirmed
        ? {
            label: world.asking ? SIGN.presenceBusy : SIGN.presence,
            busy: world.asking,
            run: () => {
              setAbsent(false);
              world.ask();
            },
          }
        : {
            label: APPROVE.go[way],
            lock: charter?.noticeSent ? null : LOCKS.notice,
            run: approve,
          };

  return (
    <Question journey={journey} act={act}>
      {state.way === "agentFirst" && <OtherName state={state} />}
      <Approved state={state} prompts={prompts} />
      <section className="j-before">
        <h2>{SIGN.before}</h2>
        <ul>
          <Before done={isFiled(state)} says={ownsCompany(state) ? SIGN.list.accepted : SIGN.list.filed} />
          <Before done={state.walletWritten} says={SIGN.list.agent(state.agentName)} />
          <Before done={state.finalCharterRead} says={SIGN.list.charter}>
            {charter !== null && charter.changed.length > 0 && (
              <div className="j-changed">
                <p className="j-label">{SIGN.changed}</p>
                <ul>
                  {charter.changed.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            )}
            <Reader
              label={state.finalCharterRead ? SIGN.readAgain : SIGN.open}
              title={SIGN.charter}
              first={!state.finalCharterRead}
              read={async () => charter ?? server.freezeCharter(draftOf(state))}
              confirm={SIGN.confirm}
              onConfirm={() => journey.send({ type: "finalCharterRead" })}
            />
          </Before>
          <Before done={charter?.noticeSent === true} says={SIGN.list.notice} />
          <Before done={state.presenceConfirmed} says={SIGN.list.presence}>
            {absent && <Problem lead={SIGN.presenceFailed} note={SIGN.presenceFailedNote} />}
            {world.request !== null && (
              <WorldCode journey={journey} check="presence" request={world.request} />
            )}
          </Before>
        </ul>
      </section>
      <p className="j-note">{SIGN.sitting}</p>
    </Question>
  );
}

const askedOf = (prompt: Prompt, way: keyof typeof APPROVE.busy): string =>
  prompt.by === "you" ? APPROVE.busy[way] : APPROVE.busyOther;

/** The three things the approval does, and how many times the founder is asked. */
function Approved({ state, prompts }: { state: JourneyState; prompts: readonly Prompt[] }) {
  const other = state.identityOwner !== null;
  return (
    <section className="j-approves">
      <h2>{SIGN.does}</h2>
      <ol>
        {prompts.flatMap(({ by, covers }) =>
          covers.map((part) => (
            <li key={part}>
              <span className="j-approves-says">{SIGN.parts[part](state.agentName)}</span>
              {other && <span className="j-label">{SIGN.by[by]}</span>}
            </li>
          )),
        )}
      </ol>
      <p>
        {other ? SIGN.other(state.agentName) : prompts.length > 1 ? SIGN.three : SIGN.once}
      </p>
    </section>
  );
}

function Before({ done, says, children }: { done: boolean; says: string; children?: ReactNode }) {
  return (
    <li data-done={done}>
      <span className="j-dot">{done && <TickIcon size={14} />}</span>
      <div>
        <p>
          {says}
          <span className="j-sr">{done ? SIGN.done : SIGN.notYet}</span>
        </p>
        {children}
      </div>
    </li>
  );
}

/** The stages as they come, for the seconds they take. */
function Stages({ agent, run, prompts }: { agent: string; run: Run; prompts: readonly Prompt[] }) {
  const at = run.stage === null ? 0 : APPROVAL_STAGES.indexOf(run.stage);
  return (
    <div className="j-run">
      {run.asks !== null && prompts.length > 1 && (
        <p className="j-check-lead" role="status">
          {SIGN.prompt(run.asks + 1, prompts.length)}
        </p>
      )}
      <ol>
        {APPROVAL_STAGES.flatMap((stage, i) =>
          stage === "live"
            ? []
            : [
                <li key={stage} data-kind={i < at ? "done" : i === at ? "now" : "next"}>
                  <span className="j-dot">{i < at && <TickIcon size={14} />}</span>
                  <span>{SIGN.stages[stage](agent)}</span>
                  <span className="j-label">
                    {i < at ? SIGN.done : i === at && !run.closed ? SIGN.now : ""}
                  </span>
                </li>,
              ],
        )}
      </ol>
      {run.closed && <Problem lead={SIGN.closed} note={SIGN.closedNote} />}
    </div>
  );
}
