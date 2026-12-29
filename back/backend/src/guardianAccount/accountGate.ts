import { AccountContractsNotVerifiedError } from "../adapters/arc/guardianAccountChain";
import { type ContractsGateNames, startContractsGate } from "../legalBody/potOffer";

/**
 * WHETHER THIS PROCESS OFFERS GUARDIAN ACCOUNTS: one live flag, set only when a check of the seven
 * contracts an account is built from resolves (`assertAccountContracts`). It is the pot's gate
 * (`legalBody/potOffer.ts`, `startContractsGate`): the same retries, the same boot lines and the
 * same rule for what is CRITICAL, with ops lines of its own, `guardian_account_gate_off` and
 * `guardian_account_gate_on`. The check never stops the server: while the flag is off, the doors
 * that write to a guardian account are closed, and nothing else is.
 */

/** The guardian accounts' flag, and its retry. */
export interface AccountGate {
  /** True only once a check has resolved: the seven contracts hold the pinned code. */
  offered(): boolean;
  /** Settles when the first check has, whichever way: never rejects. */
  readonly firstCheck: Promise<void>;
  /** Ends the retry: no check starts after it (shutdown). */
  stop(): void;
}

const NAMES: ContractsGateNames = {
  contracts: "guardian account contracts",
  count: 7,
  offEvent: "guardian_account_gate_off",
  onEvent: "guardian_account_gate_on",
  isNotVerified: (err) => err instanceof AccountContractsNotVerifiedError,
};

/** Starts the check at once and answers the flag. `check` is the check of the seven contracts on
 *  `chainId`'s table. */
export function startAccountGate(p: { check: () => Promise<void>; chainId: number }): AccountGate {
  return startContractsGate({ ...p, names: NAMES });
}
