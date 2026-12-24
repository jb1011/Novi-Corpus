"use client";

import { useState } from "react";
import { useSignTypedData, useSwitchChain } from "wagmi";
import { Button, Callout } from "@/components/onboarding/primitives";
import {
  useGrantRevocationMessageMutation,
  useReadOrderGrantNow,
  useRevokeOrderGrantMutation,
  useWalletNow,
} from "@/lib/api/legalBodyHooks";
import { ApiError, type Address, type LegalBodyOrderView } from "@/lib/api/types";
import { utcMinute } from "@/lib/legalBody/agreement";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import { declinedSentence, statementWalletSentence } from "@/lib/legalBody/declaration";
import type { GrantOnRecord } from "@/lib/legalBody/grantForm";
import {
  NO_ANSWER_STATUSES,
  grantRevocationSignGate,
  postRevocation,
  revocationPostFailure,
  revokeOffered,
  revokeWithWallet,
  type GrantRevocationGateContext,
  type RevokeOutcome,
  type SignedRevocation,
  type WagmiGrantRevocation,
} from "@/lib/legalBody/grantRevocation";
import { potCardLockCore } from "@/lib/legalBody/safePotActions";

const R = LEGAL_BODY_COPY.done.grant.revoke;

/** What the last press said: a sentence, and after it the gate's problem where the gate refused. */
export type RevokeSaid = { sentence: string; problem: string | null };

/** The grant as the review checked it: the card's at the first press. */
type ReviewedGrant = GrantRevocationGateContext["grant"];

/**
 * Where the panel stands:
 *  - `closed`: the button, and what the last press said;
 *  - `review`: the checked message on screen (the gate's typed data, and the card's grant it was
 *    checked against), before the signature;
 *  - `unsent`: signed, and no answer came back: the signed body is kept, to be sent again as it is;
 *  - `done`: the revocation was taken, at the door's time in unix seconds (null where it gave none).
 */
export type GrantRevokeState =
  | { at: "closed"; said: RevokeSaid | null }
  | { at: "review"; typedData: WagmiGrantRevocation; grant: ReviewedGrant; said: RevokeSaid | null }
  | { at: "unsent"; body: SignedRevocation; sentence: string }
  | { at: "done"; revokedAt: number | null };

/** What the panel works on: the order on the page, the wallet in session, the deployment's network,
 *  and the shell's way to sign-in. */
export type GrantRevokeContext = {
  order: LegalBodyOrderView;
  sessionAddress: Address;
  config: Parameters<typeof declinedSentence>[1];
  /** The shell's: true when a refusal meant "sign in" and the flow went there. */
  routeSignIn: (e: unknown) => boolean;
};

const CLOSED: GrantRevokeState = { at: "closed", said: null };

const saying = (sentence: string, problem: string | null = null): RevokeSaid => ({ sentence, problem });

/** A refusal's sentence as the server sent it; one that is not the API's error says no answer
 *  came back. */
function servedSentence(e: unknown, otherwise: string): string {
  return e instanceof ApiError ? e.message : otherwise;
}

/**
 * The message door refused, or no answer came back (a refusal that means "sign in" is the shell's,
 * asked before this): the server's sentence as sent, or `notRead` when there was no answer. Where
 * the server says the grant is revoked, the grant is read again, and the button goes with it.
 */
export function messageDoorFailure(e: unknown): { said: RevokeSaid; readAgain: boolean } {
  if (!(e instanceof ApiError) || NO_ANSWER_STATUSES.includes(e.status))
    return { said: saying(R.notRead), readAgain: false };
  return { said: saying(e.message), readAgain: e.code === "grant_revoked" };
}

/**
 * The gate refused the message, so the wallet was asked nothing:
 *  - `grant`: the card's grant is not the one served; it is read again and the panel closes;
 *  - `statement_changed`: the words served are not the ones read; the review is drawn again from
 *    the new message;
 *  - any other problem: `refused`, with the problem's code after it, and the panel closes.
 */
export function gateRefusal(problem: string): {
  said: RevokeSaid;
  then: "read_again" | "review_again" | "close";
} {
  if (problem === "grant") return { said: saying(R.grantMoved), then: "read_again" };
  if (problem === "statement_changed") return { said: saying(R.wordsMoved), then: "review_again" };
  return { said: saying(R.refused, problem), then: "close" };
}

/**
 * A signed revocation whose post failed (a refusal that means "sign in" is the shell's, asked
 * before this). Where no answer came back, or the server asked for time (429), the signed body is
 * kept, with `noAnswer` (for 429, the server's sentence), to be sent again as it is. Otherwise the
 * body is dropped and the panel closes with the server's sentence, and where the grant was revoked
 * or changed meanwhile it is read again.
 */
export function postFailure(
  body: SignedRevocation,
  error: unknown,
): { state: GrantRevokeState; readAgain: boolean } {
  const next = revocationPostFailure(error);
  if (next === "send_again") {
    const sentence = error instanceof ApiError && error.status === 429 ? error.message : R.noAnswer;
    return { state: { at: "unsent", body, sentence }, readAgain: false };
  }
  return {
    state: { at: "closed", said: saying(servedSentence(error, R.noAnswer)) },
    readAgain: next === "read_again",
  };
}

/**
 * The Guardian's revocation of the agent's grant, on the grant card: the button, the review of the
 * checked message, the signature, and the answer. Every call is a press's own: nothing is asked
 * when the panel is drawn.
 *
 * The first press asks the server for the message (it writes nothing), checks it against the order,
 * the wallet in session and the grant on the card (`grantRevocationSignGate`), and shows it. The
 * second press asks a fresh message, holds it to the same grant and the words read, moves the
 * wallet to the legal body's network, asks for the one signature and sends it
 * (`revokeWithWallet`). Before either, the wallet's account now is held to the session. One lock
 * (`potCardLockCore`): a press takes it before its first await and gives it back when it ends, and
 * every button is off meanwhile, so a double press makes one revocation.
 *
 * A post with no answer keeps the signed body on the page, sent again by "Send it again" and never
 * signed twice. After the server's answer, the grant is read again now and becomes the card's and
 * the pot card's data (`useReadOrderGrantNow`, with the door's time where that read fails), and
 * `onRevoked` reads the public record again. The done lines stay though the grant then reads
 * revoked, and so does what the last press said with the panel closed (the server's sentence where
 * the grant turned out revoked), with no button; otherwise the panel shows only while
 * `revokeOffered` says so.
 */
export function GrantRevokePanel({
  grant,
  context,
  onRevoked,
}: {
  /** The grant as the card shows it. */
  grant: Extract<GrantOnRecord, { kind: "grant" }>;
  context: GrantRevokeContext;
  /** After the revocation was taken: the page reads the public record again. */
  onRevoked: () => void;
}) {
  const { order, sessionAddress, config, routeSignIn } = context;
  const askMessage = useGrantRevocationMessageMutation(order.id);
  const sendRevocation = useRevokeOrderGrantMutation(order.id);
  const readGrantNow = useReadOrderGrantNow(order.id);
  // The connected account and network at the moment of asking, never the render's.
  const walletNow = useWalletNow();
  const { switchChainAsync } = useSwitchChain();
  const { signTypedDataAsync } = useSignTypedData();
  const [state, setState] = useState<GrantRevokeState>(CLOSED);
  const [busy, setBusy] = useState(false);
  const [lock] = useState(() => potCardLockCore(setBusy));

  const offered = revokeOffered({ grant, order, sessionAddress });
  const onCard: ReviewedGrant = {
    number: grant.number,
    version: grant.version,
    digest: grant.digest,
    scheduleA: grant.scheduleA,
  };

  /** The wallet's account now, held to the session: null when it is the session's; otherwise the
   *  sentence, and nothing is asked. */
  function notTheSession(): string | null {
    return statementWalletSentence(walletNow().address ?? undefined, sessionAddress);
  }

  /** The gate's context for a message checked against `checked`, the grant on screen. */
  function gateContext(checked: ReviewedGrant) {
    return { order, grant: checked, sessionAddress };
  }

  /** The grant read again now; where the read fails, the door's time (if any) is written into the
   *  kept answer. Never throws. */
  async function readAgain(revokedAt: number | null = null) {
    await readGrantNow(revokedAt);
  }

  /** The server took the revocation: the done lines, then the grant and the public record read
   *  again. */
  async function revoked(revokedAt: number | null) {
    setState({ at: "done", revokedAt });
    await readAgain(revokedAt);
    onRevoked();
  }

  /** A post that failed: a refusal that means "sign in" is the shell's, asked first, and then
   *  nothing is set here; otherwise `postFailure` says the state and whether the grant is read
   *  again. */
  async function failedPost(body: SignedRevocation, error: unknown) {
    if (routeSignIn(error)) return;
    const next = postFailure(body, error);
    setState(next.state);
    if (next.readAgain) await readAgain();
  }

  /** Press 1: the message asked for, checked, and shown. */
  async function onOpen() {
    if (!lock.take()) return;
    try {
      const notSession = notTheSession();
      if (notSession !== null) {
        setState({ at: "closed", said: saying(notSession) });
        return;
      }
      let served: unknown;
      try {
        served = await askMessage.mutateAsync();
      } catch (e) {
        if (routeSignIn(e)) return;
        const failed = messageDoorFailure(e);
        setState({ at: "closed", said: failed.said });
        if (failed.readAgain) await readAgain();
        return;
      }
      const gate = grantRevocationSignGate(served, gateContext(onCard));
      if (!gate.ok) {
        const refusal = gateRefusal(gate.problem);
        setState({ at: "closed", said: refusal.said });
        if (refusal.then === "read_again") await readAgain();
        return;
      }
      setState({ at: "review", typedData: gate.typedData, grant: onCard, said: null });
    } finally {
      lock.release();
    }
  }

  /** Press 2: a fresh message, held to the grant reviewed and the words read, then the wallet, then
   *  the revocation sent. */
  async function onSign() {
    if (state.at !== "review") return;
    const review = state;
    if (!lock.take()) return;
    try {
      const notSession = notTheSession();
      if (notSession !== null) {
        setState({ ...review, said: saying(notSession) });
        return;
      }
      // The last message served, so a review drawn again shows its words.
      let served: unknown;
      let outcome: RevokeOutcome;
      try {
        outcome = await revokeWithWallet({
          ...gateContext(review.grant),
          reviewed: { statement: review.typedData.message.statement },
          message: async () => {
            served = await askMessage.mutateAsync();
            return served;
          },
          switchChain: (chainId) => switchChainAsync({ chainId }),
          sign: (typedData) => signTypedDataAsync(typedData),
          revoke: (body) => sendRevocation.mutateAsync(body),
        });
      } catch (e) {
        // Only the message door throws through `revokeWithWallet`.
        if (routeSignIn(e)) return;
        const failed = messageDoorFailure(e);
        setState(failed.readAgain ? { at: "closed", said: failed.said } : { ...review, said: failed.said });
        if (failed.readAgain) await readAgain();
        return;
      }
      if (outcome.kind === "revoked") await revoked(outcome.revokedAt);
      else if (outcome.kind === "unsent") await failedPost(outcome.body, outcome.error);
      else if (outcome.kind === "declined")
        setState({ ...review, said: saying(declinedSentence(walletNow().chainId, config)) });
      else {
        const refusal = gateRefusal(outcome.problem);
        if (refusal.then === "review_again") {
          // Every rule before the words passed, so the new message opens the gate without them.
          const again = grantRevocationSignGate(served, gateContext(review.grant));
          setState(
            again.ok
              ? { at: "review", typedData: again.typedData, grant: review.grant, said: refusal.said }
              : { at: "closed", said: saying(R.refused, again.problem) },
          );
          return;
        }
        setState({ at: "closed", said: refusal.said });
        if (refusal.then === "read_again") await readAgain();
      }
    } finally {
      lock.release();
    }
  }

  /** The signed body kept after a post with no answer, posted again as it is. */
  async function onSendAgain() {
    if (state.at !== "unsent") return;
    const kept = state.body;
    if (!lock.take()) return;
    try {
      const outcome = await postRevocation(kept, (body) => sendRevocation.mutateAsync(body));
      if (outcome.kind === "revoked") await revoked(outcome.revokedAt);
      else if (outcome.kind === "unsent") await failedPost(outcome.body, outcome.error);
    } finally {
      lock.release();
    }
  }

  function onKeep() {
    if (lock.held()) return;
    setState(CLOSED);
  }

  return (
    <GrantRevokePanelView
      state={state}
      offered={offered}
      busy={busy}
      onOpen={() => void onOpen()}
      onSign={() => void onSign()}
      onKeep={onKeep}
      onSendAgain={() => void onSendAgain()}
    />
  );
}

/** What the last press said, under the panel's buttons. */
function SaidLine({ said }: { said: RevokeSaid | null }) {
  if (said === null) return null;
  return (
    <Callout tone="warn" className="mt-4">
      {said.sentence}
      {said.problem !== null && (
        <>
          {" "}
          <span className="font-mono text-[11px] text-muted-2">{`(${said.problem})`}</span>
        </>
      )}
    </Callout>
  );
}

/**
 * The panel as drawn from its state. For a grant the card does not offer to revoke: the done lines
 * where the revocation was just taken, as they stay though the grant now reads revoked; closed with
 * something said, that line alone, with no button; nothing otherwise. `busy` turns every button
 * off. Exported for its render test.
 */
export function GrantRevokePanelView({
  state,
  offered,
  busy,
  onOpen,
  onSign,
  onKeep,
  onSendAgain,
}: {
  state: GrantRevokeState;
  offered: boolean;
  busy: boolean;
  onOpen: () => void;
  onSign: () => void;
  onKeep: () => void;
  onSendAgain: () => void;
}) {
  if (state.at === "done") {
    const time = state.revokedAt === null ? null : utcMinute(state.revokedAt * 1000);
    return (
      <div className="mt-5 border-t hairline pt-5">
        <p className="text-[13.5px] leading-[1.6] text-ink">
          {time === null ? R.doneNoTime : fillCopy(R.done, { time })}
        </p>
        <p className="mt-2 text-[13px] leading-[1.6] text-muted">{R.tell}</p>
      </div>
    );
  }
  // Not offered: what the last press said stays alone, with no button (the server's sentence where
  // the grant turned out revoked); nothing otherwise.
  if (!offered) return state.at === "closed" ? <SaidLine said={state.said} /> : null;

  if (state.at === "closed")
    return (
      <div className="mt-5">
        <Button variant="danger" onClick={onOpen} loading={busy}>
          {R.open}
        </Button>
        <SaidLine said={state.said} />
      </div>
    );

  if (state.at === "unsent")
    return (
      <div className="mt-5 border-t hairline pt-5">
        <Callout tone="warn">{state.sentence}</Callout>
        <Button variant="danger" className="mt-4" onClick={onSendAgain} loading={busy}>
          {R.sendAgain}
        </Button>
      </div>
    );

  const m = state.typedData.message;
  return (
    <div className="mt-5 border-t hairline pt-5">
      <p className="break-all text-[13.5px] leading-[1.6] text-ink">
        {fillCopy(R.grantLine, {
          legalBody: m.legalBody,
          number: m.grantNumber.toString(),
          version: m.fromVersion.toString(),
        })}
      </p>
      <p className="mt-3 text-[12px] text-muted-2">{R.digestLabel}</p>
      <p className="mt-1 break-all font-mono text-[12px] text-ink">{m.fromDigest}</p>

      <h4 className="mt-5 text-[13px] font-medium text-ink">{R.wordsHeading}</h4>
      <p className="mt-2 whitespace-pre-wrap rounded-xl border hairline bg-paper-2/70 px-4 py-3 text-[13.5px] leading-[1.6] text-ink">
        {m.statement}
      </p>

      <h4 className="mt-5 text-[13px] font-medium text-ink">{R.beforeHeading}</h4>
      <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5 text-[13px] leading-[1.6] text-muted">
        <li>{R.final}</li>
        <li>{R.noUndoing}</li>
        <li>{R.noWayBack}</li>
      </ul>
      <p className="mt-4 text-[13px] leading-[1.6] text-[#f3cd72]">{R.pot}</p>
      <p className="mt-4 text-[13px] leading-[1.6] text-muted">{R.wallet}</p>

      <div className="mt-5 flex flex-wrap gap-3">
        <Button variant="danger" onClick={onSign} loading={busy}>
          {R.sign}
        </Button>
        <Button variant="ghost" onClick={onKeep} disabled={busy}>
          {R.keep}
        </Button>
      </div>
      <SaidLine said={state.said} />
    </div>
  );
}
