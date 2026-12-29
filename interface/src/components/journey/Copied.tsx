"use client";

import { useRef, useState } from "react";
import { WAIT } from "@/lib/journey/words";
import { TickIcon } from "./icons";

/** Something to carry somewhere else, whole, with the button that copies it. Where the browser
 *  refuses to copy, it is selected instead, for the founder's own keys. */
export function Copied({ text, first }: { text: string; first?: boolean }) {
  const shown = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      if (shown.current) getSelection()?.selectAllChildren(shown.current);
    }
  }

  return (
    <div className="j-carry">
      <code ref={shown}>{text}</code>
      <button type="button" data-first={first || undefined} onClick={() => void copy()}>
        {copied && <TickIcon size={14} />}
        <span role="status">{copied ? WAIT.copied : WAIT.copy}</span>
      </button>
    </div>
  );
}
