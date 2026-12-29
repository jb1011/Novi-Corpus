"use client";

import { useEffect, useRef, type ReactNode } from "react";
import {
  Button,
  Callout,
  Card,
  Field,
  SectionTitle,
  Spinner,
  TextInput,
  Textarea,
} from "@/components/onboarding/primitives";
import type { Address, Hex } from "@/lib/api/types";
import { txUrl } from "@/lib/chain";
import {
  SET_AGENT_WALLET_FUNCTION,
  type AgentWalletChoice,
  type AgentWalletStage,
  type AgentWalletStepView,
} from "@/lib/legalBody/agentWalletStep";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import { stepLifetime } from "@/lib/legalBody/lifetime";
import { POINTER_WATCH_MS, pointerWatchInterval } from "@/lib/legalBody/paste";
import { CopyBox, FieldRows } from "./PasteLinkPanel";

/**
 * The agent's wallet step's panels (`AgentWalletStep.tsx`): what it draws from the view it is
 * given, and nothing it decides. The browser branch's cards, address, other accounts and message;
 * the paste branch's panel, whose timed reads of the registry are the step's `refresh`. No panel
 * reads the chain, signs or sends: every click is handed back to the step.
 */

const AW = LEGAL_BODY_COPY.agentWallet;
const P = LEGAL_BODY_COPY.paste;
const I = LEGAL_BODY_COPY.identity;

/** The browser branch: the three cards on the page, then a guide that opens on a choice and
 *  walks the address, the signature, and the write, one screen at a time. */
export function BrowserPanel({
  view,
  busy,
  choose,
  closeGuide,
  guideOpen,
  signConnected,
  switchWallet,
  address,
  message,
  txHash,
  lines,
  footer,
  stageAt,
}: {
  view: AgentWalletStepView;
  busy: boolean;
  choose: (choice: AgentWalletChoice) => void;
  closeGuide: () => void;
  guideOpen: boolean;
  signConnected: () => void;
  switchWallet: () => void;
  address: ReactNode;
  message: ReactNode;
  txHash: Hex | null;
  lines: readonly string[];
  footer: ReactNode;
  stageAt: AgentWalletStage["at"];
}) {
  const chosen = view.choices.find((c) => c.chosen) ?? null;
  const step = guideStepOf(stageAt, view);
  const words = guideWords(step);
  return (
    <>
      {view.choices.length > 0 && (
        <div className="flex flex-col gap-4">
          {view.choices.map((c) => (
            <ChoiceCard
              key={c.choice}
              title={c.title}
              body={c.line}
              chosen={c.chosen}
              disabled={busy}
              guideOpen={guideOpen}
              onChoose={() => choose(c.choice)}
            />
          ))}
        </div>
      )}

      <WalletGuide open={guideOpen} step={step} title={words.title} body={words.body} onClose={closeGuide} busy={busy}>
        {step === 1 && chosen?.choice === "no_key" && view.noKey && (
          <div className="mt-5 flex flex-col gap-2 text-[12.5px] leading-[1.6] text-muted">
            <p>{view.noKey.ask}</p>
            <p>{view.noKey.commandIntro}</p>
            <Command text={view.noKey.command} />
          </div>
        )}
        {step === 1 && view.addressField && address}
        {step === 2 && message}
        {step === 2 && view.browserSign && (
          <BrowserSign
            sign={view.browserSign}
            disabled={busy}
            onSign={signConnected}
            onSwitch={switchWallet}
          />
        )}
        {view.status && (
          <Callout tone={view.status.tone} className="mt-5">
            <span className="flex flex-col gap-2">
              <span className="flex items-center gap-2">
                {view.status.busy && <Spinner className="h-3.5 w-3.5" />}
                {view.status.text}
              </span>
              {txHash && <TxLink hash={txHash} />}
            </span>
          </Callout>
        )}
        {lines.length > 0 && (
          <Callout tone="warn" className="mt-5">
            <span className="flex flex-col gap-2">
              {lines.map((line) => (
                <span key={line}>{line}</span>
              ))}
            </span>
          </Callout>
        )}
        {footer && <div className="mt-5 flex flex-wrap items-center justify-end gap-3">{footer}</div>}
      </WalletGuide>
    </>
  );
}

function guideStepOf(stageAt: AgentWalletStage["at"], view: AgentWalletStepView): 1 | 2 | 3 {
  if (
    stageAt === "sending" ||
    stageAt === "waiting" ||
    stageAt === "no_receipt" ||
    stageAt === "reverted" ||
    stageAt === "would_revert"
  )
    return 3;
  if (view.sign) return 2;
  return 1;
}

function guideWords(step: 1 | 2 | 3): { title: string; body: string } {
  if (step === 2) return { title: AW.guideSignTitle, body: AW.guideSignBody };
  if (step === 3) return { title: AW.guideWriteTitle, body: AW.guideWriteBody };
  return { title: AW.guideAddressTitle, body: AW.guideAddressBody };
}

/** The step by step guide: one task on screen, and the next only after this one is done. */
function WalletGuide({
  open,
  step,
  title,
  body,
  onClose,
  busy,
  children,
}: {
  open: boolean;
  step: 1 | 2 | 3;
  title: string;
  body: string;
  onClose: () => void;
  busy: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  if (!open) return null;
  return (
    <dialog
      ref={ref}
      className="wallet-guide"
      aria-labelledby="wallet-guide-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="wallet-guide-body">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="wallet-guide-step">{fillCopy(AW.guideStep, { n: String(step) })}</p>
            <h2 id="wallet-guide-title">{title}</h2>
          </div>
          <button
            type="button"
            className="wallet-guide-close"
            onClick={onClose}
            disabled={busy}
            aria-label={AW.guideClose}
          >
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path
                d="M3.2 3.2 12.8 12.8M12.8 3.2 3.2 12.8"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
        <p className="mt-3 text-[13.5px] leading-[1.6] text-muted">{body}</p>
        {children}
      </div>
    </dialog>
  );
}

/** The address of the agent's wallet, typed. Enter prepares the message. */
export function AddressForm({
  value,
  problem,
  disabled,
  onChange,
  onSubmit,
}: {
  value: string;
  problem: string | null;
  disabled: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
}) {
  return (
    <form
      className="mt-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!disabled) onSubmit();
      }}
    >
      <Field label={AW.addressLabel} error={problem ?? undefined} htmlFor="legal-body-agent-wallet">
        <TextInput
          id="legal-body-agent-wallet"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          invalid={problem !== null}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          disabled={disabled}
          className="font-mono text-[12.5px]"
        />
      </Field>
    </form>
  );
}

/** Switch to the agent's wallet, sign with the connected account, then switch back. The paste
 *  field stays above, so this is the other way, never the only one. */
function BrowserSign({
  sign,
  disabled,
  onSign,
  onSwitch,
}: {
  sign: NonNullable<AgentWalletStepView["browserSign"]>;
  disabled: boolean;
  onSign: () => void;
  onSwitch: () => void;
}) {
  return (
    <div className="mt-5">
      <div className="text-[13px] font-medium text-ink">{sign.title}</div>
      <p className="mt-1 text-[12.5px] leading-[1.6] text-muted">{sign.body}</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button variant="ghost" disabled={disabled} onClick={onSwitch}>
          {sign.switchButton}
        </Button>
        <Button variant="ghost" disabled={disabled || !sign.ready} onClick={onSign}>
          {sign.button}
        </Button>
      </div>
      {sign.switchDeclined && (
        <Callout tone="warn" className="mt-3">
          {sign.switchDeclined}
        </Callout>
      )}
      {sign.declined && (
        <Callout tone="warn" className="mt-3">
          {sign.declined}
        </Callout>
      )}
      {sign.switchBack && (
        <Callout tone="warn" className="mt-3">
          {sign.switchBack}
        </Callout>
      )}
    </div>
  );
}

/** The prepared message to copy, the two ways to sign it, the countdown, and the signature. */
export function MessagePanel({
  view,
  text,
  signature,
  problem,
  disabled,
  onSignature,
}: {
  view: AgentWalletStepView;
  text: string;
  signature: string;
  problem: string | null;
  disabled: boolean;
  onSignature: (value: string) => void;
}) {
  if (!view.sign) return null;
  return (
    <>
      <Card className="mt-6 p-6">
        <p className="mb-4 text-[13.5px] leading-[1.6] text-muted">{view.sign.intro}</p>
        <CopyBox heading={view.sign.heading} text={text} />
        <div className="mt-5 flex flex-col gap-2 text-[12.5px] leading-[1.6] text-muted">
          <p>{view.sign.ask}</p>
          <p>{view.sign.commandIntro}</p>
          <Command text={view.sign.command} />
        </div>
        {view.countdown && <p className="mt-4 text-[12.5px] text-muted">{view.countdown}</p>}
      </Card>

      {view.signatureField && (
        <Card className="mt-6 p-6">
          <Field
            label={AW.signatureLabel}
            hint={P.signatureHint}
            error={problem ?? undefined}
            htmlFor="legal-body-agent-wallet-signature"
          >
            <Textarea
              id="legal-body-agent-wallet-signature"
              rows={3}
              value={signature}
              invalid={problem !== null}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              disabled={disabled}
              className="break-all font-mono text-[12px]"
              onChange={(e) => onSignature(e.target.value)}
            />
          </Field>
        </Card>
      )}
    </>
  );
}

/**
 * The paste branch: what the owning key must call, and the registry read again every 30 seconds
 * for two minutes from when the panel is shown. Reads only: no field, no wallet.
 */
export function ElsewherePanel({
  view,
  registry,
  agentId,
  refresh,
}: {
  view: AgentWalletStepView;
  registry: Address;
  agentId: string;
  refresh: () => Promise<void>;
}) {
  // The shell's read as it is now: a new function on each render of the shell, read when due.
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  });
  useEffect(() => {
    const watch = stepLifetime();
    const startedAtMs = Date.now();
    const read = () => {
      void latest.current();
      const next = pointerWatchInterval({ startedAtMs, nowMs: Date.now(), sent: false, seen: false });
      if (next !== false) watch.later(read, next);
    };
    watch.later(read, POINTER_WATCH_MS);
    return () => watch.end();
  }, []);

  const rows = [
    { label: P.rows.to, value: registry, note: P.notes.to },
    { label: P.rows.function, value: SET_AGENT_WALLET_FUNCTION, note: null },
    { label: P.rows.agentId, value: agentId, note: null },
  ];
  return (
    <>
      {view.status && <Callout tone={view.status.tone}>{view.status.text}</Callout>}
      <Card className="mt-6 p-6">
        <SectionTitle>{P.sendFromOwner}</SectionTitle>
        <FieldRows rows={rows} />
      </Card>
    </>
  );
}

/** One of the three cards: its name and what it means. The guide opens on Choose. */
function ChoiceCard({
  title,
  body,
  chosen,
  disabled,
  guideOpen,
  onChoose,
}: {
  title: string;
  body: string;
  chosen: boolean;
  disabled: boolean;
  guideOpen: boolean;
  onChoose: () => void;
}) {
  return (
    <Card className={chosen ? "p-6 ring-1 ring-accent/40" : "p-6"}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium text-ink">{title}</div>
          <p className="mt-1 text-[12.5px] leading-[1.6] text-muted">{body}</p>
        </div>
        {chosen && guideOpen ? (
          <span className="rounded-full border hairline-strong px-2.5 py-0.5 font-mono text-[11px] text-muted">
            {I.chosen}
          </span>
        ) : (
          <Button
            variant="subtle"
            onClick={onChoose}
            disabled={disabled}
            aria-label={`${chosen ? AW.guideContinue : I.choose}: ${title}`}
          >
            {chosen ? AW.guideContinue : I.choose}
          </Button>
        )}
      </div>
    </Card>
  );
}

/** A command to run where the agent runs, shown whole and selectable. */
function Command({ text }: { text: string }) {
  return (
    <code className="block select-all break-all rounded-lg border hairline bg-paper-2/60 px-3 py-2 font-mono text-[11.5px] text-ink">
      {text}
    </code>
  );
}

function TxLink({ hash }: { hash: Hex }) {
  return (
    <a
      href={txUrl(hash)}
      target="_blank"
      rel="noreferrer"
      className="break-all font-mono text-[11.5px] underline underline-offset-2"
    >
      {I.viewTransaction}: {hash}
    </a>
  );
}
