"use client";

import { useState } from "react";
import { mayInShort } from "@/lib/journey/card";
import { lockOf } from "@/lib/journey/locks";
import { draftOf } from "@/lib/journey/server";
import { charterIsRead, declarationIsRead } from "@/lib/journey/steps";
import { APPROVE, BUILT, DECLARE, PRICE, REVIEW } from "@/lib/journey/words";
import { Problem } from "../checks";
import { Question, type Act } from "../Question";
import { Recap } from "../Recap";
import { ToRead } from "../ToRead";
import { useApproval } from "../useApproval";
import type { JourneyActions } from "../useJourney";
import { useFounderLine } from "./ReviewScreen";

/** The review of a founder who already has the company. They read the Charter, and sign that they may
 *  act for the company. Nothing is paid here. Nothing moves here either. */
export function DeclareScreen({ journey }: { journey: JourneyActions }) {
  const { state, server } = journey;
  const way = state.account?.way ?? "faceId";
  const read = charterIsRead(state);
  const declared = declarationIsRead(state);
  const approval = useApproval(journey);
  const [sending, setSending] = useState(false);
  const founder = useFounderLine(journey);

  function sign() {
    approval.approve("declaration", (signature) => {
      setSending(true);
      void journey.after(server.sendDeclaration(signature), () => {
        setSending(false);
        journey.send({ type: "declared" });
      });
    });
  }

  const act: Act = {
    label: sending ? DECLARE.sending : approval.asking ? APPROVE.busy[way] : DECLARE.go[way],
    lock: read && declared ? null : lockOf(state),
    busy: sending || approval.asking,
    run: sign,
  };
  return (
    <Question journey={journey} act={act}>
      <Recap
        journey={journey}
        lines={[
          {
            label: REVIEW.lines.agent,
            says: state.agentName.trim(),
            more: [`${state.agentDoes.trim()}.`, `${mayInShort(state.permissions)}.`],
            opens: "name",
          },
          {
            label: REVIEW.lines.company,
            says: state.ownCompany.name.trim(),
            more: [`${BUILT.ownLine(state.ownCompany.number.trim())}.`, REVIEW.documentGiven],
            opens: "ownCompany",
          },
          founder,
        ]}
      />
      <ToRead
        title={REVIEW.charter}
        note={REVIEW.charterOwnNote}
        read={read}
        says={REVIEW.read}
        open={REVIEW.open}
        again={REVIEW.readAgain}
        confirm={REVIEW.confirm}
        first={!read}
        serve={() => server.readCharterPreview(draftOf(state))}
        onRead={() => journey.send({ type: "charterRead" })}
      >
        {state.charterReadOf !== null && !read && <p>{REVIEW.charterChanged}</p>}
      </ToRead>
      <ToRead
        title={DECLARE.title}
        note={DECLARE.note}
        read={declared}
        says={DECLARE.read}
        open={DECLARE.open}
        again={DECLARE.readAgain}
        confirm={DECLARE.confirm}
        first={read && !declared}
        serve={() => server.readDeclaration(draftOf(state))}
        onRead={() => journey.send({ type: "declarationRead" })}
      />
      {approval.closed && <Problem lead={DECLARE.closed} note={DECLARE.closedNote} />}
      <section className="j-price">
        <h2>{DECLARE.price}</h2>
        <p className="j-price-number">{PRICE}</p>
        <p>{DECLARE.priceNote}</p>
      </section>
    </Question>
  );
}
