"use client";

import { useState } from "react";
import { useWorldIdWaiverMutation } from "@/lib/api/hooks";
import { cx } from "@/components/onboarding/primitives";

/** The line under the two routes, as the wizard has always shown it. */
const COME_BACK =
  "Come back to this page once World App shows your World ID and tap Verify \u2014 we keep your place.";

/**
 * The path for someone who has no World ID yet.
 *
 * Guardian verification is enforced, so this is the difference between a dead end and a
 * conversion: without it, scanning the QR sends people to World's generic download page with no
 * idea why Novi Corpus asked, and no way back. Present but quiet — a disclosure under the
 * action, not a banner competing with it.
 */
export function GetWorldIdHelp({
  className,
  defaultOpen = false,
  showWaiver = true,
  comeBackSentence = COME_BACK,
  look = "app",
}: {
  className?: string;
  defaultOpen?: boolean;
  /** False where a waiver is not accepted, so none is offered. */
  showWaiver?: boolean;
  /** A flow's own words for the line under the two routes. Without it, the line reads as it always
   *  has. */
  comeBackSentence?: string;
  look?: "app" | "dash";
}) {
  const [open, setOpen] = useState(defaultOpen);

  if (look === "dash") {
    return (
      <div className={cx("world-help", className)}>
        <button type="button" className="world-help-toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          Don&apos;t have a World ID?
        </button>
        {open ? (
          <div className="world-help-body">
            <p>Two ways to get one:</p>
            <p>
              <b>Tap your passport in World App</b>
              <span>No Orb needed. Install World App, open World ID, and add a passport credential by tapping your phone to your passport.</span>
              <a href="https://support.world.org/hc/en-us/articles/34408020222099-What-are-World-ID-Credentials-and-how-do-I-use-them" target="_blank" rel="noreferrer">
                Supported passports
              </a>
            </p>
            <p>
              <b>Or verify at an Orb</b>
              <span>A one time in person scan. Orbs are in most major cities.</span>
              <a href="https://world.org/find-orb" target="_blank" rel="noreferrer">
                Find an Orb
              </a>
            </p>
            <p>
              {comeBackSentence.includes("\u2014")
                ? "Come back to this page once World App shows your World ID and tap Verify. We keep your place."
                : comeBackSentence}
            </p>
            {showWaiver ? <WaiverRedeem look="dash" /> : null}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className={cx("flex flex-col gap-3", className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex items-center gap-1.5 self-start text-[12px] text-muted-2 transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
      >
        <Chevron open={open} />
        Don&apos;t have a World ID?
      </button>

      {open && (
        <div className="flex flex-col gap-3 rounded-xl border hairline bg-paper/50 px-4 py-3.5 text-[12.5px] leading-[1.6] text-muted">
          {/* The legal "why" is already stated directly above this on both surfaces — repeating
              it here would be the third time on one screen. Lead with the how. */}
          <p className="text-[12px] text-muted-2">Two ways to get one:</p>

          <div className="flex flex-col gap-2.5">
            <Route
              title="Tap your passport in World App"
              detail="No Orb needed. Install World App, open World ID, and add a passport credential by tapping your phone to your passport."
              href="https://support.world.org/hc/en-us/articles/34408020222099-What-are-World-ID-Credentials-and-how-do-I-use-them"
              linkLabel="Supported passports"
            />
            <Route
              title="Or verify at an Orb"
              detail="A one-time in-person scan. Orbs are in most major cities."
              href="https://world.org/find-orb"
              linkLabel="Find an Orb"
            />
          </div>

          <p className="text-[11.5px] text-muted-2">{comeBackSentence}</p>

          {/* Neither route exists everywhere: Orbs are not in every country, and the passport
              route covers only some. The waiver is the honest fallback: admin-issued,
              single-use, and recorded as a waiver, never presented as proof of personhood. */}
          {showWaiver && <WaiverRedeem />}
        </div>
      )}
    </div>
  );
}

function WaiverRedeem({ look = "app" }: { look?: "app" | "dash" }) {
  const waiverMutation = useWorldIdWaiverMutation();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function redeem() {
    setError(null);
    try {
      await waiverMutation.mutateAsync(code.trim());
    } catch (e) {
      setError((e as Error).message || "This code cannot be redeemed.");
    }
  }

  if (look === "dash") {
    return (
      <div className="world-help-waiver">
        <b>Neither works where you live?</b>
        <span>
          Ask the team for a one time waiver code. Your agents will show a waiver on record instead
          of a verified human until you can verify for real.
        </span>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void redeem();
          }}
        >
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="nvw_…"
            spellCheck={false}
            autoComplete="off"
          />
          <button type="submit" className="btn sm" disabled={!code.trim() || waiverMutation.isPending}>
            {waiverMutation.isPending ? "Redeeming…" : "Redeem"}
          </button>
        </form>
        {error ? <span className="note warn">{error}</span> : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 border-l hairline-strong pl-3">
      <span className="text-[12.5px] text-ink">Neither works where you live?</span>
      <span>
        Ask the team for a one-time waiver code. Your agents will show a waiver on record instead
        of a verified human until you can verify for real.
      </span>
      <form
        className="flex items-center gap-2 pt-1"
        onSubmit={(e) => {
          e.preventDefault();
          void redeem();
        }}
      >
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="nvw_…"
          spellCheck={false}
          autoComplete="off"
          className="w-44 rounded-lg border hairline bg-transparent px-2.5 py-1.5 text-[12px] text-ink placeholder:text-muted-2 focus:outline-none focus:ring-2 focus:ring-accent/50"
        />
        <button
          type="submit"
          disabled={!code.trim() || waiverMutation.isPending}
          className="rounded-lg border hairline-strong px-2.5 py-1.5 text-[12px] text-ink transition-opacity disabled:opacity-40"
        >
          {waiverMutation.isPending ? "Redeeming…" : "Redeem"}
        </button>
      </form>
      {error && <span className="text-[11.5px] text-red-400">{error}</span>}
    </div>
  );
}

function Route({
  title,
  detail,
  href,
  linkLabel,
}: {
  title: string;
  detail: string;
  href: string;
  linkLabel: string;
}) {
  return (
    <div className="flex flex-col gap-0.5 border-l hairline-strong pl-3">
      <span className="text-[12.5px] text-ink">{title}</span>
      <span>{detail}</span>
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="self-start text-[11.5px] text-accent-soft underline-offset-2 hover:underline"
      >
        {linkLabel} →
      </a>
    </div>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" aria-hidden>
      <path
        d="M6 4l4 4-4 4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={cx("origin-center transition-transform", open && "rotate-90")}
      />
    </svg>
  );
}
