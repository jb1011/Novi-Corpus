import { MAX_ENTRIES, type ScreeningProvider } from "../persistence/screeningRepository";
import type { MatchOutcome, OpenSanctionsMatch } from "./openSanctionsMatch";

/**
 * THE SCREENERS the gate and the daily re-check call: one for names (a company's name, or a
 * person's name without a birth date), one for wallet addresses. Each says which provider it is
 * and the scope its verdicts were reached against, so a row of the screenings table records both.
 *
 * - The OpenSanctions screeners are thin callers of one `OpenSanctionsMatch` each: the request,
 *   the error rules and the ops line are the client's. Each refuses a client that does not ask
 *   for `SCREENER_RESULT_LIMIT` results: one more than a hit keeps (`MAX_ENTRIES`), so one match
 *   more makes the hit partial instead of going unseen while the entries kept are carried as
 *   cleared. A name is sent as `{ name: [name] }`; an address as `{ publicKey: [address in lower
 *   case] }`. A blank name or an address that is not `0x` and 40 hex digits is an error and
 *   nothing is sent (the client's rule).
 * - The sandbox screeners call nobody, for a deployment that must show a hold without a key: a
 *   name containing `REVIEWTEST` (any case) is a hit on one invented entry, one containing
 *   `PENDINGTEST` (any case) is an error, an address ending in `0000dead` is a hit with no entry,
 *   and everything else is clear.
 */

/** The number of results the name and wallet screeners' client must ask for. */
export const SCREENER_RESULT_LIMIT = MAX_ENTRIES + 1;

export interface NameScreener {
  readonly provider: ScreeningProvider;
  readonly scope: string | null;
  screenName(q: { schema: "Company" | "Person"; name: string }): Promise<MatchOutcome>;
}

export interface WalletScreener {
  readonly provider: ScreeningProvider;
  readonly scope: string | null;
  screenWallet(address: string): Promise<MatchOutcome>;
}

export class OpenSanctionsNameScreener implements NameScreener {
  readonly provider: ScreeningProvider = "opensanctions";
  readonly scope: string;
  readonly #match: OpenSanctionsMatch;

  constructor(match: OpenSanctionsMatch) {
    this.#match = askingEnough(match);
    this.scope = match.scope;
  }

  screenName(q: { schema: "Company" | "Person"; name: string }): Promise<MatchOutcome> {
    return this.#match.match({ schema: q.schema, properties: { name: [q.name] } });
  }
}

export class OpenSanctionsWalletScreener implements WalletScreener {
  readonly provider: ScreeningProvider = "opensanctions";
  readonly scope: string;
  readonly #match: OpenSanctionsMatch;

  constructor(match: OpenSanctionsMatch) {
    this.#match = askingEnough(match);
    this.scope = match.scope;
  }

  screenWallet(address: string): Promise<MatchOutcome> {
    // A value that is not a string is passed on as it is: the client refuses it unsent.
    const key = typeof address === "string" ? address.toLowerCase() : address;
    return this.#match.match({ schema: "CryptoWallet", properties: { publicKey: [key] } });
  }
}

function askingEnough(match: OpenSanctionsMatch): OpenSanctionsMatch {
  if (match.limit !== SCREENER_RESULT_LIMIT)
    throw new Error(
      `a name or wallet screener's client must ask for ${SCREENER_RESULT_LIMIT} results`,
    );
  return match;
}

export function sandboxScreeners(): { names: NameScreener; wallets: WalletScreener } {
  return {
    names: {
      provider: "sandbox",
      scope: null,
      async screenName(q) {
        const name = String(q.name).toUpperCase();
        // The one invented entry a sandbox hit on a name carries.
        if (name.includes("REVIEWTEST"))
          return { verdict: "hit", matches: [{ id: "sandbox-entry", score: 1 }], partial: false };
        if (name.includes("PENDINGTEST")) return { verdict: "error", matches: [], partial: false };
        return { verdict: "clear", matches: [], partial: false };
      },
    },
    wallets: {
      provider: "sandbox",
      scope: null,
      async screenWallet(address) {
        if (String(address).toLowerCase().endsWith("0000dead"))
          return { verdict: "hit", matches: [], partial: false };
        return { verdict: "clear", matches: [], partial: false };
      },
    },
  };
}
