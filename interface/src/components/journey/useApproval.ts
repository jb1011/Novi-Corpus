"use client";

import { useState } from "react";
import type { ApprovalOf } from "@/lib/journey/approval";
import { APPROVE } from "@/lib/journey/words";
import type { JourneyActions } from "./useJourney";

/** One approval by the founder's own sign-in: what the button says for it, whether it is open, and
 *  whether the founder closed it. */
export function useApproval(journey: JourneyActions) {
  const way = journey.state.account?.way ?? "faceId";
  const [asking, setAsking] = useState(false);
  const [closed, setClosed] = useState(false);

  function approve(of: ApprovalOf, then: (signature: string) => void) {
    setClosed(false);
    setAsking(true);
    void journey.after(journey.approver.approve({ of, by: "you" }), (signature) => {
      setAsking(false);
      if (signature === null) setClosed(true);
      else then(signature);
    });
  }

  return { approve, asking, closed, label: asking ? APPROVE.busy[way] : APPROVE.go[way] };
}
