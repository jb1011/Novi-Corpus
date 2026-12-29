import { shortAddress } from "@/lib/journey/wallets";
import { SAVE } from "@/lib/journey/words";
import { WalletIcon } from "./icons";
import type { JourneyActions } from "./useJourney";

/** The wallets this browser offers, to choose one. */
export function WalletList({
  journey,
  lead,
  busy,
  onChoose,
}: {
  journey: JourneyActions;
  lead: string;
  busy: boolean;
  onChoose: (id: string) => void;
}) {
  return (
    <div className="j-wallets" role="group" aria-label={lead}>
      <p>
        <strong>{lead}</strong>
      </p>
      {journey.wallets.list().map(({ id, name }, i) => (
        <button
          key={id}
          type="button"
          data-first={i === 0 || undefined}
          disabled={busy}
          onClick={() => onChoose(id)}
        >
          <WalletIcon />
          {name}
        </button>
      ))}
      <p className="j-hint">{busy ? SAVE.walletBusy : SAVE.walletSample}</p>
    </div>
  );
}

export function WalletAddress({ address }: { address: string }) {
  return (
    <p className="j-address" title={address}>
      <span className="j-sr">{address}</span>
      <span aria-hidden="true">{shortAddress(address)}</span>
    </p>
  );
}
