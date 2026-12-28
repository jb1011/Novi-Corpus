"use client";

import { useState } from "react";
import { NOT_YET } from "@/lib/journey/words";

/** A door to a screen nobody has drawn yet. It says so instead of leading nowhere. */
export function NotYet({ door }: { door: keyof typeof NOT_YET }) {
  const [open, setOpen] = useState(false);
  const { door: label, says } = NOT_YET[door];
  return (
    <span className="j-not-yet">
      <button type="button" className="j-quiet" aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && (
        <span className="j-hint j-appear" role="status">
          {says}
        </span>
      )}
    </span>
  );
}
