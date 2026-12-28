"use client";

import { useRef, useState, type MouseEvent, type ReactNode } from "react";
import { CloseIcon } from "./icons";

/** A panel that opens over the page from an edge of a phone. The browser's own dialog: it keeps
 *  the focus inside, closes on Escape and gives the focus back. */
export function Sheet({
  side,
  label,
  openLabel,
  closeLabel,
  trigger,
  className,
  children,
}: {
  side: "top" | "bottom";
  label: string;
  openLabel: string;
  closeLabel: string;
  trigger: ReactNode;
  className: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  /** What is inside is drawn only while the panel is open. */
  const [open, setOpen] = useState(false);
  const close = () => dialog.current?.close();
  /** A press beside the panel closes it, and so does a button that goes somewhere. */
  const closeOnPress = (event: MouseEvent<HTMLDialogElement>) => {
    const pressed = event.target as Element;
    if (pressed === event.currentTarget || pressed.closest("[data-goes]")) close();
  };
  return (
    <>
      <button
        type="button"
        className={className}
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        {trigger}
        <span className="j-sr">{openLabel}</span>
      </button>
      <dialog
        ref={dialog}
        className="j-sheet"
        data-side={side}
        aria-label={label}
        onClick={closeOnPress}
        onClose={() => setOpen(false)}
      >
        <div className="j-sheet-body">
          <button type="button" className="j-sheet-close" aria-label={closeLabel} onClick={close}>
            <CloseIcon />
          </button>
          {open && children}
        </div>
      </dialog>
    </>
  );
}
