"use client";

import { useState } from "react";
import { signatureIsWhole, walletProblem } from "@/lib/journey/agent";
import { SAMPLE } from "@/lib/journey/samples";
import { agentSays } from "@/lib/journey/server";
import { LOCKS, PREVIEW, WAIT } from "@/lib/journey/words";
import { Problem } from "./checks";
import { Clock, useRanOut } from "./clock";
import { Copied } from "./Copied";
import { SampleButton } from "./sample";
import type { Part } from "./useConnect";
import type { JourneyActions } from "./useJourney";
import { WalletAddress } from "./wallet";

const HAND = WAIT.hand;

/**
 * For an agent that cannot answer by itself: the founder gives its wallet, carries a message to it,
 * and brings the signature back. `ranOut` is a signature that was right and is too old by now.
 */
export function useByHand(
  journey: JourneyActions,
  {
    ranOut,
    onAnswer,
    onBack,
  }: { ranOut: boolean; onAnswer: (until: number) => void; onBack: () => void },
): Part {
  const { server, state } = journey;
  const [wallet, setWallet] = useState("");
  const [message, setMessage] = useState<{ text: string; expiresAt: number } | null>(null);
  const [signature, setSignature] = useState("");
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const old = useRanOut(message?.expiresAt ?? null);
  const missing = walletProblem(wallet, state.account?.address ?? null);

  function get() {
    setBusy(true);
    void journey.after(server.readHandMessage(wallet.trim()), (given) => {
      setBusy(false);
      setMessage(given);
      setSignature("");
      setWrong(false);
    });
  }

  function check() {
    setBusy(true);
    setWrong(false);
    void journey.after(server.answerByHand(wallet.trim(), signature.trim()), (answer) => {
      setBusy(false);
      if (answer === null) {
        setWrong(true);
        return;
      }
      setMessage(null);
      setSignature("");
      onAnswer(answer.expiresAt);
      journey.send({ type: "agentAnswered", ...agentSays(answer) });
    });
  }

  const back = (
    <button type="button" className="j-quiet" onClick={onBack}>
      {WAIT.byHandBack}
    </button>
  );
  const lead = (
    <div>
      <p className="j-check-lead">{HAND.lead}</p>
      <p className="j-hint">{HAND.note}</p>
    </div>
  );
  const late = (old || ranOut) && <Problem lead={HAND.ranOut} note={HAND.ranOutNote} />;

  if (message === null || old)
    return {
      act: {
        label: busy ? HAND.getBusy : HAND.get,
        lock: missing === null ? null : LOCKS.wallet[missing],
        busy,
        run: get,
      },
      body: (
        <>
          {lead}
          {late}
          <label className="j-field j-long-field">
            <span>{HAND.wallet}</span>
            <input
              data-first
              type="text"
              value={wallet}
              placeholder={HAND.walletHint}
              maxLength={60}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={missing === "yours" || undefined}
              onChange={(event) => setWallet(event.target.value)}
            />
          </label>
          <div className="j-check-ways">
            <SampleButton onClick={() => setWallet(SAMPLE.wallet)}>
              {PREVIEW.sampleWallet}
            </SampleButton>
            {back}
          </div>
        </>
      ),
    };

  return {
    act: {
      label: busy ? HAND.checking : HAND.check,
      lock: signatureIsWhole(signature) ? null : LOCKS.signature,
      busy,
      run: check,
    },
    body: (
      <>
        {lead}
        <div className="j-chosen">
          <WalletAddress address={wallet.trim()} />
          <button type="button" className="j-quiet" onClick={() => setMessage(null)}>
            {HAND.otherWallet}
          </button>
        </div>
        <p className="j-label">{HAND.message}</p>
        <Copied key={message.expiresAt} text={message.text} />
        <Clock key={`${message.expiresAt} left`} expiresAt={message.expiresAt} />
        <label className="j-field j-long-field">
          <span>{HAND.signature}</span>
          <input
            data-first
            type="text"
            value={signature}
            placeholder={HAND.signatureHint}
            maxLength={4000}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={wrong || undefined}
            onChange={(event) => {
              setSignature(event.target.value);
              setWrong(false);
            }}
          />
        </label>
        {wrong && <Problem lead={HAND.wrong} note={HAND.wrongNote} />}
        <div className="j-check-ways">
          <SampleButton onClick={() => setSignature(SAMPLE.signature)}>
            {PREVIEW.sampleSigns}
          </SampleButton>
          {back}
        </div>
      </>
    ),
  };
}
