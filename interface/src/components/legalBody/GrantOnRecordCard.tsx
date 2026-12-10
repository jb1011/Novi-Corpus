"use client";

import { Card, SectionTitle } from "@/components/onboarding/primitives";
import { useOrderGrantQuery } from "@/lib/api/legalBodyHooks";
import { utcMinute } from "@/lib/legalBody/agreement";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";
import { type GrantOnRecord, grantOnRecord } from "@/lib/legalBody/grantForm";
import { LegalText } from "./LegalText";

const G = LEGAL_BODY_COPY.done.grant;

/** The line where the grant stands, or null for a grant in force. A time the server gave in unix
 *  seconds is shown to the minute in UTC; one that cannot be read leaves the time out. */
function stateLine(shown: Extract<GrantOnRecord, { kind: "grant" }>): string | null {
  if (shown.state === "revoked") {
    const time = shown.revokedAt === null ? null : utcMinute(shown.revokedAt * 1000);
    return time === null ? G.revokedNoTime : fillCopy(G.revoked, { time });
  }
  return shown.state === "ended" ? G.ended : null;
}

/**
 * The done page's grant on record: what the agent may do in the company's name, in the words of
 * the order's frozen agreement (its Schedule A, as served), with one line under the title where the
 * grant was revoked or its last day has passed. The order's grant is read once, as the page shows
 * it (the pot's card reads the same answer). Nothing shows while the read is out, when it failed,
 * for an order whose agreement takes no grant, or for an answer that does not read as a grant
 * (`grantOnRecord`). Writes nothing.
 */
export function GrantOnRecordCard({ orderId }: { orderId: string }) {
  const query = useOrderGrantQuery(orderId, true);
  const shown = query.isError ? null : grantOnRecord(query.data);
  if (shown === null || shown.kind === "none") return null;
  const line = stateLine(shown);
  return (
    <Card className="mb-6 p-6">
      <SectionTitle>{G.title}</SectionTitle>
      {line !== null && <p className="mt-3 text-[13px] leading-[1.6] text-[#f3cd72]">{line}</p>}
      <LegalText text={shown.scheduleA} className="mt-4" />
    </Card>
  );
}
