/**
 * THE DOOR CHECKS, ALWAYS CLEAR, for the tests whose subject is not the checks.
 *
 * A production door with no checks wired fails closed (503 `request_check_pending`), so a
 * production fixture that reaches a gated door is handed these: a real screenings table on the
 * test's own database, enforcing as a production deployment does, and screeners that answer clear
 * to every name and every wallet. The gate is not weakened: a door called through its wrapper
 * (`withScreening`, `screenAtDoor`) asks these screeners and reads the verdicts they leave; a
 * synchronous door a test calls bare reads the table only, so its fixture writes the clear
 * verdicts first (`clearedAtDoor`), as a door's checks would have. A hit an operator's check
 * writes on this table still holds the account.
 *
 * The checks themselves are tested in test/screening/.
 */
import type Database from "better-sqlite3";
import { companyNameOptions } from "../../src/formation/intake";
import { SqliteScreeningRepository } from "../../src/persistence/screeningRepository";
import type { MatchOutcome } from "../../src/screening/openSanctionsMatch";
import { type Subject, formedNamesOf, subjectKey } from "../../src/screening/subjects";
import type { ScreeningDeps } from "../../src/screening/wiring";

const DAY_MS = 24 * 60 * 60 * 1000;
const CLEAR: MatchOutcome = { verdict: "clear", matches: [], partial: false };

/** Production's checks over `db`, on the clock `now`, every answer clear. */
export function clearScreening(
  db: Database.Database,
  now: () => number = Date.now,
): ScreeningDeps & { repo: SqliteScreeningRepository } {
  return {
    repo: new SqliteScreeningRepository(db),
    names: { provider: "sandbox", scope: null, screenName: async () => CLEAR },
    wallets: { provider: "sandbox", scope: null, screenWallet: async () => CLEAR },
    environment: "production",
    enforce: true,
    // The settings' defaults: names every 30 days, wallets every day, six days' grace.
    recheckMs: { name: 30 * DAY_MS, wallet: DAY_MS },
    maxAgeMs: { name: 36 * DAY_MS, wallet: 7 * DAY_MS },
    now,
  };
}

/**
 * A clear verdict for each subject of the account, written now on `deps`' clock, at the moment
 * `door`: what a door's checks leave, for a synchronous door a test calls without its wrapper.
 */
export function clearedAtDoor(
  deps: ScreeningDeps,
  tenantId: string,
  subjects: readonly Subject[],
): void {
  const at = (deps.now ?? Date.now)();
  for (const s of subjects)
    deps.repo.appendScreened({
      tenantId,
      kind: s.kind,
      key: subjectKey(s),
      moment: "door",
      provider: "sandbox",
      providerScope: null,
      result: "clear",
      matches: [],
      partial: false,
      environment: deps.environment,
      at,
    });
}

/**
 * The subjects of a formed create of `names` (the candidates as typed, without an ending): the
 * Guardian's wallet, the account's address, and each candidate as it would be filed.
 */
export function formedCreateSubjects(tenantId: string, names: readonly string[]): Subject[] {
  return [
    { kind: "wallet", address: tenantId },
    ...formedNamesOf(companyNameOptions(...names)).map((name) => ({
      kind: "company_name" as const,
      name,
    })),
  ];
}
