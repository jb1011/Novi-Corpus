"use client";

import { useState, type ReactNode } from "react";
import type { PaymentProblem } from "@/lib/journey/server";
import { ownsCompany } from "@/lib/journey/state";
import { CHECKOUT, LOCKS, PREVIEW, PRICE } from "@/lib/journey/words";
import { Problem } from "../checks";
import { useFocusNext } from "../fields";
import { Question, type Act } from "../Question";
import { StripeWindow } from "../sample";
import { useAnswer } from "../useAnswer";
import type { JourneyActions } from "../useJourney";
import { WalletAddress, WalletList } from "../wallet";

/** The payment, by card or in USDC. Nothing moves here, and nothing is filed until it is in. */
export function CheckoutScreen({ journey }: { journey: JourneyActions }) {
  return journey.state.payMethod === "usdc" ? (
    <PayInUsdc journey={journey} />
  ) : (
    <PayByCard journey={journey} />
  );
}

/** A payment that was opened and has not ended. It ends as the server says, never as the page
 *  believes. */
function usePayment(journey: JourneyActions) {
  const { server } = journey;
  const [checkout, setCheckout] = useState<string | null>(null);
  const [failed, setFailed] = useState<PaymentProblem | null>(null);
  useAnswer(
    checkout !== null,
    async () => {
      const reading = await server.readPayment(checkout!);
      return reading.kind === "running" ? null : reading;
    },
    (reading) => {
      setCheckout(null);
      if (reading.kind === "paid") journey.send({ type: "paid", reference: reading.reference });
      else setFailed(reading.why);
    },
  );
  return { waiting: checkout !== null, failed, setFailed, watch: setCheckout };
}

function Bill({ journey, children }: { journey: JourneyActions; children: ReactNode }) {
  return (
    <div className="j-bill">
      <p>
        <span>{ownsCompany(journey.state) ? CHECKOUT.itemOwn : CHECKOUT.item}</span>
        <strong>{PRICE}</strong>
      </p>
      {children}
    </div>
  );
}

function Failed({ journey, why }: { journey: JourneyActions; why: PaymentProblem }) {
  const note = ownsCompany(journey.state) ? CHECKOUT.nothingOwn : CHECKOUT.nothing;
  return <Problem lead={CHECKOUT.failed[why]} note={note} />;
}

function Other({ says, busy, onClick }: { says: string; busy: boolean; onClick: () => void }) {
  return (
    <button type="button" className="j-quiet j-other-way" disabled={busy} onClick={onClick}>
      {says}
    </button>
  );
}

function PayByCard({ journey }: { journey: JourneyActions }) {
  const { server, controls } = journey;
  const { waiting, failed, setFailed, watch } = usePayment(journey);
  const [opening, setOpening] = useState(false);
  const [away, setAway] = useState(false);
  const busy = opening || waiting;

  function open() {
    setFailed(null);
    setOpening(true);
    void journey.after(server.openCheckout("card"), ({ checkout }) => {
      setOpening(false);
      setAway(true);
      watch(checkout);
    });
  }
  function leaveStripe(pays: boolean) {
    controls.cardPays(pays);
    setAway(false);
  }

  const act: Act = { label: busy ? CHECKOUT.card.busy : CHECKOUT.card.go, busy, run: open };
  return (
    <Question journey={journey} act={act}>
      <Bill journey={journey}>
        <p className="j-hint">{CHECKOUT.card.line}</p>
      </Bill>
      {failed !== null && <Failed journey={journey} why={failed} />}
      <Other
        says={CHECKOUT.card.other}
        busy={busy}
        onClick={() => journey.send({ type: "payMethod", value: "usdc" })}
      />
      {away && (
        <StripeWindow
          says={PREVIEW.stripeCard}
          done={PREVIEW.stripeCardDone}
          onDone={() => leaveStripe(true)}
          onClose={() => leaveStripe(false)}
        />
      )}
    </Question>
  );
}

function PayInUsdc({ journey }: { journey: JourneyActions }) {
  const { server, wallets } = journey;
  const { waiting, failed, setFailed, watch } = usePayment(journey);
  const [payer, setPayer] = useState<{ id: string; address: string } | null>(null);
  const [doing, setDoing] = useState<"connecting" | "paying" | null>(null);
  const [closed, setClosed] = useState(false);
  const [chosen, focusChosen] = useFocusNext<HTMLDivElement>();
  const busy = doing !== null || waiting;

  function connect(id: string) {
    setClosed(false);
    setDoing("connecting");
    void journey.after(wallets.connect(id), (address) => {
      setDoing(null);
      if (address === null) setClosed(true);
      else {
        setPayer({ id, address });
        focusChosen();
      }
    });
  }

  function pay(from: string) {
    setFailed(null);
    setDoing("paying");
    void journey.after(server.openCheckout("usdc"), ({ checkout }) =>
      journey.after(wallets.pay(from, checkout), (signed) => {
        setDoing(null);
        if (signed) watch(checkout);
        else setFailed("closed");
      }),
    );
  }

  const act: Act = {
    label: doing === "paying" || waiting ? CHECKOUT.usdc.busy : CHECKOUT.usdc.go,
    busy: doing === "paying" || waiting,
    lock: payer === null ? LOCKS.payer : null,
    run: () => payer !== null && pay(payer.id),
  };
  return (
    <Question journey={journey} act={act}>
      <Bill journey={journey}>
        <p className="j-hint">{CHECKOUT.usdc.only}</p>
      </Bill>
      {payer === null ? (
        <>
          <WalletList
            journey={journey}
            lead={CHECKOUT.usdc.lead}
            busy={doing === "connecting"}
            onChoose={connect}
          />
          {closed && (
            <p className="j-problem" role="alert">
              {CHECKOUT.walletClosed}
            </p>
          )}
        </>
      ) : (
        <div ref={chosen} className="j-payer" tabIndex={-1}>
          <span>{CHECKOUT.usdc.from}</span>
          <WalletAddress address={payer.address} />
          <button
            type="button"
            className="j-quiet"
            disabled={busy}
            onClick={() => {
              setPayer(null);
              setFailed(null);
            }}
          >
            {CHECKOUT.usdc.another}
          </button>
        </div>
      )}
      {failed !== null && <Failed journey={journey} why={failed} />}
      <Other
        says={CHECKOUT.usdc.other}
        busy={busy}
        onClick={() => journey.send({ type: "payMethod", value: "card" })}
      />
    </Question>
  );
}
