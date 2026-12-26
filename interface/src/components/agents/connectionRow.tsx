"use client";

import type { Capability } from "@/lib/api/types";
import { cx } from "@/components/onboarding/primitives";

const CAP_STYLE: Record<Capability, string> = {
  read: "text-muted-2",
  earn: "text-accent",
  spend: "text-[#ff8a84]",
  provision: "text-[#ff8a84]",
};

/** A read/earn/spend chip, tiered by privilege. */
export function CapabilityBadge({
  capability,
  look = "app",
}: {
  capability: Capability;
  look?: "app" | "dash";
}) {
  if (look === "dash") {
    const kind = capability === "spend" || capability === "provision" ? "attention" : capability === "earn" ? "ok" : "";
    return <span className={kind ? `badge ${kind}` : "badge"}>{capability}</span>;
  }
  return (
    <span
      className={cx(
        "shrink-0 rounded-full border hairline px-2 py-0.5 text-[10px] uppercase tracking-[0.12em]",
        CAP_STYLE[capability],
      )}
    >
      {capability}
    </span>
  );
}

/** Shared revoke text-button; runs an optional window.confirm before revoking. */
export function RevokeButton({
  onRevoke,
  disabled,
  confirmMessage,
  look = "app",
}: {
  onRevoke: () => void;
  disabled?: boolean;
  confirmMessage?: string;
  look?: "app" | "dash";
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => {
        if (confirmMessage && !window.confirm(confirmMessage)) return;
        onRevoke();
      }}
      className={
        look === "dash"
          ? "revoke"
          : "shrink-0 text-[11.5px] text-[#ff8a84] underline-offset-2 hover:underline disabled:opacity-50"
      }
    >
      Revoke
    </button>
  );
}
