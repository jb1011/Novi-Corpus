"use client";

import { useEffect, useRef, useState } from "react";
import type { SignInRequest } from "@/lib/journey/server";
import type { Account } from "@/lib/journey/state";
import { shortAddress } from "@/lib/journey/wallets";
import { SAVE } from "@/lib/journey/words";
import { Reveal, useFocusNext } from "./fields";
import { FaceDrawing, TickIcon, WalletIcon } from "./icons";
import type { JourneyActions } from "./useJourney";

type Way = SignInRequest["way"];
type Problem = "missing" | "notInvited" | "cancelled";

/**
 * How the founder makes their account: Face ID with an invitation code, or a wallet of their own.
 *
 * The code stays in the memory of this part and is sent once. Nothing else is asked for here.
 */
export function SignIn({ journey }: { journey: JourneyActions }) {
  const { account, agentName } = journey.state;
  const [way, setWay] = useState<Way>("faceId");
  const [invitation, setInvitation] = useState("");
  const [address, setAddress] = useState<string | null>(null);
  const [busy, setBusy] = useState<"connecting" | "signing" | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const code = useRef<HTMLInputElement>(null);
  const made = useRef<HTMLDivElement>(null);
  const [justMade, setJustMade] = useState(false);
  const [form, focusForm] = useFocusNext<HTMLDivElement>();

  // The button that was pressed is gone, so the focus goes to what replaced it.
  useEffect(() => {
    if (justMade && account !== null) made.current?.focus({ preventScroll: true });
  }, [justMade, account]);

  function change(to: Way) {
    setWay(to);
    setAddress(null);
    setProblem(null);
    focusForm();
  }

  async function signIn(request: SignInRequest) {
    if (busy !== null) return;
    if (request.way === "faceId" && request.invitation.trim() === "") {
      setProblem("missing");
      code.current?.focus();
      return;
    }
    setProblem(null);
    setBusy("signing");
    const result = await journey.signIn(request);
    setBusy(null);
    if (result === null) return;
    if (result.kind === "signedIn") {
      setInvitation("");
      setJustMade(true);
    } else setProblem(result.kind);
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

  function leave() {
    journey.send({ type: "accountLeft" });
    setJustMade(false);
    change("wallet");
  }

  if (account !== null)
    return (
      <div ref={made} className="j-signin j-made" role="status" tabIndex={-1}>
        <Face way={account.way} state="known" />
        <Made account={account} onLeave={leave} />
      </div>
    );

  const says = problem !== null && (
    <div className="j-problem" role="alert">
      {problem === "missing" && <p>{SAVE.invitationMissing}</p>}
      {problem === "cancelled" && <p>{SAVE.cancelled}</p>}
      {problem === "notInvited" && (
        <>
          <p>
            <strong>{SAVE.notInvited[way].lead}</strong>
          </p>
          <p>{SAVE.notInvited[way].rest(agentName)}</p>
        </>
      )}
    </div>
  );

  return (
    <div ref={form} className="j-signin" tabIndex={-1}>
      <Face way={way} state={busy === null ? "idle" : "looking"} />
      {way === "faceId" ? (
        <div key="faceId" className="j-signin-form j-appear">
          <label className="j-field">
            <span>{SAVE.invitation}</span>
            <input
              ref={code}
              data-first
              type="text"
              value={invitation}
              maxLength={40}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              aria-invalid={problem === "missing" || problem === "notInvited" || undefined}
              onChange={(event) => {
                setInvitation(event.target.value);
                setProblem(null);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                void signIn({ way: "faceId", invitation });
              }}
            />
            <span className="j-hint">{SAVE.invitationNote}</span>
          </label>
          {says}
          <button
            type="button"
            className="j-ink"
            aria-busy={busy !== null}
            aria-disabled={busy !== null}
            onClick={() => void signIn({ way: "faceId", invitation })}
          >
            {busy !== null && <span className="j-spin" aria-hidden="true" />}
            {busy !== null ? SAVE.faceBusy : SAVE.faceTitle}
          </button>
          <p className="j-hint">{SAVE.faceNote}</p>
          <button
            type="button"
            className="j-quiet"
            disabled={busy !== null}
            onClick={() => change("wallet")}
          >
            {SAVE.useWallet}
          </button>
        </div>
      ) : (
        <div key="wallet" className="j-signin-form j-appear">
          {address === null ? (
            <div className="j-wallets" role="group" aria-label={SAVE.walletLead}>
              <p>
                <strong>{SAVE.walletLead}</strong>
              </p>
              {journey.wallets.list().map(({ id, name }, i) => (
                <button
                  key={id}
                  type="button"
                  data-first={i === 0 || undefined}
                  disabled={busy !== null}
                  onClick={() => void connect(id)}
                >
                  <WalletIcon />
                  {name}
                </button>
              ))}
              <p className="j-hint">{busy === null ? SAVE.walletSample : SAVE.walletBusy}</p>
            </div>
          ) : (
            <>
              <Address address={address} />
              <p>{SAVE.walletLinks}</p>
            </>
          )}
          {says}
          {address !== null && (
            <>
              <button
                type="button"
                className="j-ink"
                data-first
                aria-busy={busy !== null}
                aria-disabled={busy !== null}
                onClick={() => void signIn({ way: "wallet", address })}
              >
                {busy !== null && <span className="j-spin" aria-hidden="true" />}
                {busy !== null ? SAVE.walletSigning : SAVE.walletSign}
              </button>
              <p className="j-hint">{SAVE.walletSignNote}</p>
            </>
          )}
          <div className="j-doors">
            {address !== null && (
              <button
                type="button"
                className="j-quiet"
                disabled={busy !== null}
                onClick={() => change("wallet")}
              >
                {SAVE.walletAnother}
              </button>
            )}
            <button
              type="button"
              className="j-quiet"
              disabled={busy !== null}
              onClick={() => change("faceId")}
            >
              {SAVE.useFace}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Face({ way, state }: { way: Way; state: "idle" | "looking" | "known" }) {
  return (
    <div className="j-signin-face" data-state={state}>
      {way === "faceId" ? (
        <FaceDrawing state={state} />
      ) : (
        <>
          <WalletIcon size={64} />
          {state === "known" && (
            <span className="j-signin-tick">
              <TickIcon size={16} />
            </span>
          )}
        </>
      )}
    </div>
  );
}

function Address({ address }: { address: string }) {
  return (
    <p className="j-address" title={address}>
      <span className="j-sr">{address}</span>
      <span aria-hidden="true">{shortAddress(address)}</span>
    </p>
  );
}

function Made({ account, onLeave }: { account: Account; onLeave: () => void }) {
  return (
    <div className="j-signin-form">
      <p className="j-made-lead">{SAVE.made}</p>
      {account.way === "faceId" ? (
        account.keptOn !== null && (
          <p data-care={account.keptOn === "thisDevice"} className="j-kept-on">
            {SAVE.keptOn[account.keptOn]}
          </p>
        )
      ) : (
        <>
          {account.address !== null && <Address address={account.address} />}
          <p>
            {SAVE.walletMade} {SAVE.walletLinks}
          </p>
          <button type="button" className="j-quiet" onClick={onLeave}>
            {SAVE.walletAnother}
          </button>
        </>
      )}
    </div>
  );
}

/** The sign-in where it is still missing at the end of the chapter. */
export function SignInIfMissing({ journey, lead }: { journey: JourneyActions; lead: string }) {
  const [asked] = useState(journey.state.account === null);
  if (!asked) return null;
  return (
    <section className="j-late-save">
      <Reveal open={journey.state.account === null}>
        <h2>{lead}</h2>
      </Reveal>
      <SignIn journey={journey} />
    </section>
  );
}
