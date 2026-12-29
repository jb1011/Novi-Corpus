"use client";

import { useId, useRef, useState } from "react";
import { LegalText } from "@/components/legalBody/LegalText";
import type { LegalTextReading } from "@/lib/journey/server";
import { REVIEW } from "@/lib/journey/words";
import { CloseIcon } from "./icons";

/**
 * A long legal text behind a button. It is read in a panel of its own, and the button that confirms
 * it stands at the end of the text, so the way to it goes past every line.
 */
export function Reader({
  label,
  title,
  first,
  read,
  confirm,
  onConfirm,
}: {
  label: string;
  title: string;
  first: boolean;
  read: () => Promise<LegalTextReading>;
  confirm: string;
  onConfirm: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const [reading, setReading] = useState<LegalTextReading | null>(null);

  async function open() {
    setReading(null);
    dialog.current?.showModal();
    page.current?.focus();
    const served = await read();
    // Closed before the text arrived: the next opening asks for it again.
    if (dialog.current?.open) setReading(served);
  }

  return (
    <>
      <button
        type="button"
        className="j-ghost"
        data-first={first || undefined}
        onClick={() => void open()}
      >
        {label}
      </button>
      <dialog
        ref={dialog}
        className="j-reader"
        aria-labelledby={id}
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close();
        }}
      >
        <div className="j-reader-in">
          <header>
            <h2 id={id}>{reading?.title ?? title}</h2>
            <button
              type="button"
              className="j-sheet-close"
              aria-label={REVIEW.close}
              onClick={() => dialog.current?.close()}
            >
              <CloseIcon />
            </button>
          </header>
          {/* It takes the focus, so that the keys scroll it. */}
          <div ref={page} className="j-reader-text" tabIndex={0} role="region" aria-labelledby={id}>
            {reading === null ? (
              <p className="j-hint" role="status">
                {REVIEW.reading}
              </p>
            ) : (
              <>
                <LegalText text={reading.text} />
                <button
                  type="button"
                  className="j-ink"
                  onClick={() => {
                    dialog.current?.close();
                    onConfirm();
                  }}
                >
                  {confirm}
                </button>
              </>
            )}
          </div>
        </div>
      </dialog>
    </>
  );
}
