import { PotContractsNotVerifiedError } from "../adapters/arc/safePotChain";
import { opsLog } from "../observability/opsLog";

/**
 * WHETHER THIS PROCESS OFFERS THE COMPANY'S POT (Rulings R1 and R11): one live flag, set only when
 * a check of the seven contracts the pot is built from resolves (`assertPotContracts`). The flag
 * decides both `/config.legalBodies.pot` and whether the pot's note door and the agent's two pot
 * tools answer: they are mounted at boot and answer `pot_not_offered` while it is off. The
 * Guardian's read of the body's notes and the off-record door take no flag (Rulings R27 and R15 a):
 * neither reads a chain, and a pot on the record can always be taken off it.
 *
 * The check never stops the server: it is started, never awaited, so legal bodies, formation and
 * everything else boot and run in every outcome, and the pot alone stays off. ANY error turns the
 * pot off, and EVERY failed check is tried again; the flag turns on only through a check in which
 * all seven hashes verify. The error's class and reason choose the log lines and when the next
 * check starts:
 *  - `PotContractsNotVerifiedError` with reason `unreadable` (a node that could not be read):
 *    tried again once a minute;
 *  - with reason `mismatch` (a contract holds no code or other code, or the check was handed a
 *    table it cannot use), and any other error (a bug included): every ten minutes.
 *
 * Two kinds of line. The console boot line is the error's message, which names contracts,
 * addresses and hashes; it goes to the boot log only, never into an answer (a door answers the
 * fixed sentence of `pot_not_offered`). The ops line (`opsLog`) holds a level, a code and counts,
 * nothing else; a CRITICAL one is what the API's forwarder posts to the alert channel:
 *  - `legal_body_pot_off`, `code: "mismatch"` or `"unexpected"`: CRITICAL at each such check;
 *  - `legal_body_pot_off`, `code: "unreadable"`, `consecutive: n` (the failed reads in a row): a
 *    warning, CRITICAL from the `POT_UNREADABLE_CRITICAL_FROM`th; any other outcome (a mismatch,
 *    another error, a check that verifies) starts the count again;
 *  - `legal_body_pot_on`, `afterFailures: n` (the failed checks before it): the check resolved.
 *
 * A process told to keep the pot off (`LEGAL_BODY_POT=off`) takes `potGateOff`: no check, never
 * offered, one boot line and one warning (`code: "setting"`), and nothing alerts.
 */

/** How long after a check that could not read the node the next one starts. */
export const POT_CONTRACTS_RETRY_MS = 60_000;
/** How long after a mismatch, or any other error, the next check starts. */
export const POT_CONTRACTS_SLOW_RETRY_MS = 600_000;
/** How many checks in a row that could not read the node before their line is CRITICAL. */
export const POT_UNREADABLE_CRITICAL_FROM = 5;

/** A flag over a check of pinned contracts, and its retry. */
export interface ContractsGate {
  /** True only once a check has resolved: every contract holds the pinned code. */
  offered(): boolean;
  /** Settles when the first check has, whichever way: never rejects. */
  readonly firstCheck: Promise<void>;
  /** Ends the retry: no check starts after it (shutdown). */
  stop(): void;
}

/** The pot's flag, and its retry. */
export type PotContractsGate = ContractsGate;

/** What a gate calls itself, and how it knows its own check's error. */
export interface ContractsGateNames {
  /** The contracts, as the boot lines say them: "pot contracts". */
  contracts: string;
  /** How many the check reads, for the verified line. */
  count: number;
  /** The ops line of a check that did not resolve, and of the one that did. */
  offEvent: string;
  onEvent: string;
  /** The named error the check throws, whose `reason` chooses the lines and the next check. */
  isNotVerified(err: unknown): err is Error & { reason: "unreadable" | "mismatch" };
}

const POT_GATE: ContractsGateNames = {
  contracts: "pot contracts",
  count: 7,
  offEvent: "legal_body_pot_off",
  onEvent: "legal_body_pot_on",
  isNotVerified: (err) => err instanceof PotContractsNotVerifiedError,
};

type Log = (level: "info" | "error", line: string) => void;
/** Where the gate's ops lines go: the process's `opsLog` unless a test gives its own. */
type OpsWrite = (event: string, fields: Record<string, unknown>) => void;

const consoleLog: Log = (level, line) => {
  if (level === "error") console.error(line);
  else console.log(line);
};

/** What a failed check found, as the ops line's `code` says it. */
type Failure = "unreadable" | "mismatch" | "unexpected";

function failureOf(err: unknown, names: ContractsGateNames): Failure {
  return names.isNotVerified(err) ? err.reason : "unexpected";
}

/** The boot line of a check that did not resolve: the named error's own message (it begins with its
 *  reason), or the name and first line of any other. */
function notVerifiedLine(err: unknown, names: ContractsGateNames): string {
  const why = names.isNotVerified(err)
    ? err.message
    : err instanceof Error
      ? `unexpected ${err.name}: ${err.message.split("\n")[0]}`
      : "unexpected: the check threw something that is not an error";
  return `[boot] ${names.contracts} NOT verified: ${why}`;
}

/** The fields of a failed check's ops line: a code and a count, never the error. */
function offFields(failure: Failure, unreadableInARow: number): Record<string, unknown> {
  if (failure !== "unreadable") return { level: "error", severity: "CRITICAL", code: failure };
  return unreadableInARow >= POT_UNREADABLE_CRITICAL_FROM
    ? { level: "error", severity: "CRITICAL", code: failure, consecutive: unreadableInARow }
    : { level: "warn", code: failure, consecutive: unreadableInARow };
}

/** What a gate is started with. `check` is the start-up check of the contracts on `chainId`'s
 *  table; `log` writes the boot lines (the console unless given), `ops` the ops lines (`opsLog`
 *  unless given); the retries are `retryMs` after a node that could not be read (once a minute
 *  unless given) and `slowRetryMs` after anything else (ten minutes unless given). */
type GateStart = {
  check: () => Promise<void>;
  chainId: number;
  log?: Log;
  ops?: OpsWrite;
  retryMs?: number;
  slowRetryMs?: number;
};

/** The pot's gate: starts the check at once and answers the flag. */
export function startPotContractsGate(p: GateStart): PotContractsGate {
  return startContractsGate({ ...p, names: POT_GATE });
}

/**
 * The gate itself, for the pot and for any other feature built from pinned contracts
 * (`guardianAccount/accountGate.ts`): the same retries, lines and alert rule, under each one's own
 * names. Starts the check at once and answers the flag. The retry's timer never keeps the process
 * alive.
 */
export function startContractsGate(p: GateStart & { names: ContractsGateNames }): ContractsGate {
  const log = p.log ?? consoleLog;
  const ops = p.ops ?? opsLog;
  const retryMs = p.retryMs ?? POT_CONTRACTS_RETRY_MS;
  const slowRetryMs = p.slowRetryMs ?? POT_CONTRACTS_SLOW_RETRY_MS;
  let verified = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The failed checks since the process started, of every kind. */
  let failures = 0;
  /** The checks in a row that could not read the node. */
  let unreadableInARow = 0;

  const attempt = async (): Promise<void> => {
    try {
      await p.check();
    } catch (err) {
      const failure = failureOf(err, p.names);
      failures += 1;
      unreadableInARow = failure === "unreadable" ? unreadableInARow + 1 : 0;
      log("error", notVerifiedLine(err, p.names));
      ops(p.names.offEvent, offFields(failure, unreadableInARow));
      if (!stopped) {
        timer = setTimeout(
          () => {
            timer = undefined;
            void attempt();
          },
          failure === "unreadable" ? retryMs : slowRetryMs,
        );
        timer.unref?.();
      }
      return;
    }
    verified = true;
    unreadableInARow = 0;
    log(
      "info",
      `[boot] ${p.names.contracts} verified on-chain: ${p.names.count} code hashes on chain ${p.chainId}`,
    );
    ops(p.names.onEvent, { level: "info", afterFailures: failures });
  };

  return {
    offered: () => verified,
    firstCheck: attempt(),
    stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}

/**
 * The gate of a process told to keep the pot off (`LEGAL_BODY_POT=off`): never checks, never
 * offers. It writes one boot line and one warning (`code: "setting"`, not CRITICAL: an operator's
 * choice is no alert). The pot's deps are still built over it, so the notes' read, the take off the
 * record and the website's exit card work as they do while the pot is off.
 */
export function potGateOff(p: { log?: Log; ops?: OpsWrite } = {}): PotContractsGate {
  const log = p.log ?? consoleLog;
  const ops = p.ops ?? opsLog;
  log("info", "[boot] pot kept off by LEGAL_BODY_POT=off: its seven contracts are not checked");
  ops(POT_GATE.offEvent, { level: "warn", code: "setting" });
  return {
    offered: () => false,
    firstCheck: Promise.resolve(),
    stop() {},
  };
}
