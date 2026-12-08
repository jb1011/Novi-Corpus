"use client";

import { AmberPill, Card, SectionTitle, cx } from "@/components/onboarding/primitives";
import type { GuardianNotice } from "@/lib/api/types";
import { termsParagraphs } from "@/lib/legalBody/agreement";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";

/**
 * The Guardian's notice, as the server served it, in a box of its own that scrolls: before the
 * declaration of where the Guardian lives, and before the adoption's signature. Its text is shown
 * word for word, as text, never parsed as markup; its version beside it, and the draft badge for a
 * wording that is not approved.
 */
export function GuardianNoticeBox({
  notice,
  heading,
  className,
}: {
  notice: GuardianNotice;
  heading: string;
  className?: string;
}) {
  return (
    <Card className={cx("p-6", className)}>
      <div className="flex flex-wrap items-center gap-3">
        <SectionTitle>{heading}</SectionTitle>
        <span className="font-mono text-[11px] text-muted-2">{notice.version}</span>
        {notice.status !== "approved" && (
          <AmberPill size="sm">{LEGAL_BODY_COPY.agreement.draftWording}</AmberPill>
        )}
      </div>
      <div className="mt-4 flex max-h-[20rem] flex-col gap-3 overflow-y-auto pr-2">
        {termsParagraphs(notice.text).map((p, i) => (
          // The notice of one version never changes: a paragraph's place is its identity.
          <p key={i} className="whitespace-pre-wrap text-[13px] leading-[1.6] text-ink">
            {p}
          </p>
        ))}
      </div>
    </Card>
  );
}
