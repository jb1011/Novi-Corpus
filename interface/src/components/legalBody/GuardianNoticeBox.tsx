"use client";

import { AmberPill, Card, SectionTitle, cx } from "@/components/onboarding/primitives";
import type { GuardianNotice } from "@/lib/api/types";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";
import { LegalText } from "./LegalText";

/**
 * The Guardian's notice, as the server served it, in a box of its own that scrolls: before the
 * declaration of where the Guardian lives, and before the adoption's signature. Its text is shown
 * word for word and formatted by `LegalText`, never read as HTML; its version beside it, and the
 * draft badge for a wording that is not approved.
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
      <div className="mt-4 max-h-[20rem] overflow-y-auto pr-2">
        <LegalText text={notice.text} />
      </div>
    </Card>
  );
}
