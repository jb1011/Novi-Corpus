"use client";

/**
 * The account's open hold said out loud, in amber, above the flow, the start and the agents pages.
 * The lines are `reviewBannerLines`' answer for the account; none, nothing.
 */
export function ReviewBanner({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <div
      role="status"
      className="mb-6 flex flex-col gap-1 rounded-xl border border-[#febc2e]/30 bg-[#febc2e]/[0.07] px-4 py-3 text-[12.5px] leading-[1.5] text-[#f3cd72]"
    >
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}
