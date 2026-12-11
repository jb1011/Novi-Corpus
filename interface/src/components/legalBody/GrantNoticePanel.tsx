import Link from "next/link";
import { Button, Card, Spinner } from "@/components/onboarding/primitives";
import type { GrantNoticeView } from "@/lib/api/types";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";
import { NOTICE_ACTION_LABELS, type NoticeAction, noticeScreen } from "@/lib/legalBody/grantNotice";
import { LegalText } from "./LegalText";

/** What a button of the panel asks the page to do: every action but the link to sign in. */
export type NoticeClick = Exclude<NoticeAction, "revoke">;

/**
 * What the notice page shows, from what the page knows: reading, a link that names no working
 * notice, a failure the server or the network answered (its sentence as served), or the notice as
 * read, with the button a click is on (the one clicked) and the sentence of a click the server
 * refused.
 */
export type GrantNoticePageState =
  | { kind: "reading" }
  | { kind: "not_found" }
  | { kind: "failed"; message: string }
  | { kind: "read"; view: GrantNoticeView; busy: NoticeClick | null; error: string | null };

const W = LEGAL_BODY_COPY.grantNotice;

/** Where the Guardian signs in and reaches the legal body's own page ("My agents", behind sign-in,
 *  whose row of the legal body opens it): the signed revocation of the grant is the Guardian
 *  Wallet's, on the Guardian's own screens. */
export const SIGNED_IN_HOME = "/agents";

const TEXT = "text-[14px] leading-[1.6] text-ink";
const LINK_BUTTON =
  "inline-flex items-center justify-center gap-2 rounded-full bg-ink px-5 py-2.5 text-[13.5px] font-medium text-paper transition-colors hover:bg-ink-hover";

/** The notice page's panel. Rough on purpose: its words are the design's, its layout is plain. A
 *  button that tells Novi Corpus hands the page the action it was rendered for (`tell` or
 *  `cannotSign`), so the page marks that very button busy. */
export function GrantNoticePanel({
  page,
  onCancel,
  onReport,
}: {
  page: GrantNoticePageState;
  onCancel: () => void;
  onReport: (action: "tell" | "cannotSign") => void;
}) {
  return <Card className="p-6 sm:p-8">{body(page, onCancel, onReport)}</Card>;
}

function body(
  page: GrantNoticePageState,
  onCancel: () => void,
  onReport: (action: "tell" | "cannotSign") => void,
) {
  switch (page.kind) {
    case "reading":
      return <Spinner />;
    case "not_found":
      return (
        <p className={TEXT}>
          {W.notFound}{" "}
          <Link href={SIGNED_IN_HOME} className="underline underline-offset-2">
            {W.signIn}
          </Link>
        </p>
      );
    case "failed":
      return <p className={TEXT}>{page.message}</p>;
    case "read": {
      const screen = noticeScreen(page.view);
      return (
        <div className="flex flex-col gap-5">
          {screen.sentences.map((sentence) => (
            <p key={sentence} className={TEXT}>
              {sentence}
            </p>
          ))}
          {/* The grant's Schedule A, as served. The notice's answer is typed, not read: only a text
              goes to the renderer. */}
          {typeof screen.grant === "string" && (
            <div className="rounded-xl border hairline bg-paper px-4 py-3">
              <LegalText text={screen.grant} />
            </div>
          )}
          {screen.actions.length > 0 && (
            <div className="flex flex-wrap gap-3">
              {screen.actions.map((action) =>
                action === "revoke" ? (
                  <Link key={action} href={SIGNED_IN_HOME} className={LINK_BUTTON}>
                    {NOTICE_ACTION_LABELS.revoke}
                  </Link>
                ) : (
                  <Button
                    key={action}
                    variant={action === "cancel" ? "danger" : action === "tell" ? "primary" : "ghost"}
                    loading={page.busy === action}
                    disabled={page.busy !== null}
                    onClick={action === "cancel" ? onCancel : () => onReport(action)}
                  >
                    {NOTICE_ACTION_LABELS[action]}
                  </Button>
                ),
              )}
            </div>
          )}
          {page.error !== null && <p className="text-[13px] text-[#ff8a84]">{page.error}</p>}
        </div>
      );
    }
  }
}
