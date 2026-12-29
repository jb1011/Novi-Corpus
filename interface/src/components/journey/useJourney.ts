"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import { journeyAt, startOf, typedBefore, type WayThrough } from "@/lib/journey/samples";
import { createSampleServer, type SampleReturn } from "@/lib/journey/sampleServer";
import { sampleWalk } from "@/lib/journey/sampleWalk";
import {
  agentSays,
  draftOf,
  type SignBackIn,
  type SignBackInResult,
  type SignInRequest,
  type SignInResult,
} from "@/lib/journey/server";
import {
  newJourney,
  type JourneyEvent,
  type JourneyState,
  type Screen,
} from "@/lib/journey/state";
import { advance, goNext, goTo, openScreen } from "@/lib/journey/steps";
import { save } from "@/lib/journey/storage";
import { oneMoreAgent, oneMoreCompany, type FounderCompany } from "@/lib/journey/ways";

type Action =
  | { do: "event"; event: JourneyEvent }
  | { do: "go"; screen: Screen }
  | { do: "next" }
  /** Another journey: one the founder left, a new one, or one that the preview puts them in. */
  | { do: "open"; state: JourneyState };

/** How the founder came to the question they are on, when they did not come from the one before.
 *  `found`: this browser had kept it. `landed`: they signed in again. `known`: they had an account
 *  already when they came to save. */
export type Landing = "found" | "landed" | "known";

function reduce(state: JourneyState, action: Action): JourneyState {
  switch (action.do) {
    case "event":
      return advance(state, action.event);
    case "go":
      return goTo(state, action.screen);
    case "next":
      return goNext(state);
    case "open":
      return action.state;
  }
}

/** How often the page asks how the filing and the agent stand. */
const ASK_EVERY = 1000;
/** How long the founder stops typing before what they prepared is saved. */
const SAVE_AFTER = 400;

export function useJourney(initial: JourneyState, found = false) {
  const [state, act] = useReducer(reduce, initial);
  const [{ server, wallets, approver, kits, controls }] = useState(() => createSampleServer(initial));
  const [busy, setBusy] = useState(false);
  const [landed, setLanded] = useState<Landing | null>(found ? "found" : null);
  /** An answer that arrives after the founder went somewhere else is dropped. */
  const turn = useRef(0);

  useEffect(() => save(state), [state]);

  // Once there is an account, what the founder prepared is kept by the server, until it is paid for.
  const saving = state.account !== null && state.paymentReference === null;
  useEffect(() => {
    if (!saving) return;
    const timer = setTimeout(() => void server.saveDraft(draftOf(state)), SAVE_AFTER);
    return () => clearTimeout(timer);
  }, [saving, state, server]);

  // The sample server learns the journey from the page. The real one has it already.
  useEffect(() => {
    if (state.account !== null && state.screen !== "comeBack") controls.remember(state);
  }, [state, controls]);

  const waiting = (state.paymentReference !== null || state.way === "agentOnly") && !state.live;
  useEffect(() => {
    if (!waiting) return;
    let asking = true;
    const timer = setInterval(async () => {
      const [filing, answer] = await Promise.all([server.readFiling(), server.readAgentAnswer()]);
      if (!asking) return;
      act({ do: "event", event: { type: "filing", ...filing } });
      if (answer) act({ do: "event", event: { type: "agentAnswered", ...agentSays(answer) } });
    }, ASK_EVERY);
    return () => {
      asking = false;
      clearInterval(timer);
    };
  }, [waiting, server]);

  async function giveSample() {
    const mine = ++turn.current;
    setBusy(true);
    await follow(sampleWalk(state, server, controls, approver), (event) =>
      act({ do: "event", event }),
    );
    if (turn.current === mine) setBusy(false);
  }

  /** Makes the account, or says why there is none. Null when the founder left in the meantime. */
  async function signIn(request: SignInRequest): Promise<SignInResult | null> {
    const mine = ++turn.current;
    const result = await server.signIn(request);
    if (turn.current !== mine) return null;
    if (result.kind === "signedIn") {
      const { account, known } = result;
      act({ do: "event", event: { type: "signedIn", account, known } });
      if (known) setLanded("known");
    }
    return result;
  }

  /** The founder signs in again, and lands on their open step. With nothing open they choose what is
   *  next, on the same screen. */
  async function signBackIn(request: SignBackIn): Promise<SignBackInResult | null> {
    const mine = ++turn.current;
    const result = await server.signBackIn(request);
    if (turn.current !== mine) return null;
    if (result.kind !== "signedIn") return result;
    const { account } = result;
    const [has, { place }] = await Promise.all([server.readMine(), server.readFounder()]);
    if (turn.current !== mine) return null;
    if (has.open !== null) {
      open({ ...has.open, account, screen: openScreen(has.open) });
      setLanded("landed");
    } else {
      const taxNumber = place?.country === "USA" ? "asked" : "form";
      open({ ...oneMoreCompany({ account, taxNumber }), screen: "comeBack" });
    }
    return result;
  }

  function leaveTurn() {
    turn.current++;
    setBusy(false);
    setLanded(null);
  }

  /** Runs `then` with an answer, unless the founder went somewhere else in the meantime. */
  async function after<T>(answer: Promise<T>, then: (answer: T) => void) {
    const mine = turn.current;
    const given = await answer;
    if (turn.current === mine) then(given);
  }

  /** The same for answers that come one after another: it stops where the founder left. */
  async function follow<T>(answers: AsyncIterable<T>, each: (answer: T) => void) {
    const mine = turn.current;
    for await (const answer of answers) {
      if (turn.current !== mine) return;
      each(answer);
    }
  }

  function open(next: JourneyState) {
    leaveTurn();
    controls.match(next);
    act({ do: "open", state: next });
  }

  return {
    state,
    busy,
    landed,
    server,
    wallets,
    approver,
    kits,
    controls,
    after,
    follow,
    signIn,
    signBackIn,
    send: (event: JourneyEvent) => act({ do: "event", event }),
    go: (screen: Screen) => {
      leaveTurn();
      act({ do: "go", screen });
    },
    next: () => {
      leaveTurn();
      act({ do: "next" });
    },
    addCompany: () => open(oneMoreCompany(state)),
    addAgent: (company: FounderCompany) => open(oneMoreAgent(state, company)),
    giveSample,
    /** The preview's jump keeps what the founder typed before that screen. */
    jump: (screen: Screen) => open(journeyAt(screen, typedBefore(screen, state))),
    /** The preview opens another way through, on its first question. */
    takeWay: (way: WayThrough) => open(startOf(way)),
    /** The preview closes the page, and the founder comes back to it signed out. */
    comeBackTo: (what: SampleReturn) => {
      controls.accountHas(what);
      open({ ...newJourney(), screen: "comeBack" });
    },
    startOver: () => open(newJourney()),
  };
}

export type JourneyActions = ReturnType<typeof useJourney>;
