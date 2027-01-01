"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { PREVIEW } from "@/lib/journey/words";
import { CloseIcon } from "./icons";

/** Does by hand what somebody else does in the product. It looks like the preview's own controls. */
export function SampleButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="j-sample" onClick={onClick}>
      {children}
    </button>
  );
}

/** The same for somebody who can decide more than one thing. */
export function SampleChoice({
  who,
  can,
}: {
  who: string;
  can: readonly { says: string; run: () => void }[];
}) {
  return (
    <div className="j-sample-choice" role="group" aria-label={who}>
      <span>{who}</span>
      {can.map(({ says, run }) => (
        <SampleButton key={says} onClick={run}>
          {says}
        </SampleButton>
      ))}
    </div>
  );
}

/** Stands where Stripe's own page opens. It asks for nothing. */
export function StripeWindow({
  says,
  done,
  onDone,
  onClose,
}: {
  says: string;
  done: string;
  onDone: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const open = dialog.current;
    open?.showModal();
    return () => open?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="j-window"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <button type="button" className="j-sheet-close" aria-label={PREVIEW.stripeClose} onClick={onClose}>
        <CloseIcon />
      </button>
      <h2 id={id}>{PREVIEW.stripe}</h2>
      <p>{says}</p>
      <div className="j-window-ways">
        <SampleButton onClick={onDone}>{done}</SampleButton>
      </div>
    </dialog>
  );
}
