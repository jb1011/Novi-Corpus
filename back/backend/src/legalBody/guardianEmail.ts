import type { Address } from "viem";
import { type AccountId, accountTag, sameAccount } from "../accounts/accountId";
import { assertRealHuman } from "../api/routes/worldId";
import { opsLog } from "../observability/opsLog";
import type { FormationPartyRepository } from "../persistence/formationPartyRepository";
import {
  type GuardianEmail,
  type GuardianEmailRepository,
  previousAddressAt,
} from "../persistence/guardianEmailRepository";
import { FormationPartySchema } from "../policy/agentSpec";
import { type LegalBodyOrderDeps, takeDoorTokens } from "./orders";
import { CUSTOMER_PROVIDER } from "./provider";
import { refusal } from "./sentences";

/**
 * THE GUARDIAN'S RECORDED EMAIL ADDRESS, at its two doors: where the notice sent before a grant is
 * served for the Guardian Wallet's signature goes, whatever the door the company came through. The
 * Guardian records it before the adoption; the record, and the seven days a replaced address is
 * still told, are the repository's (`persistence/guardianEmailRepository.ts`).
 *
 *  - `readGuardianEmail` (`GET /guardian-email?orderId=<id>`): the address, when it was recorded,
 *    until when the previous address is told too, and, while none is recorded, the address
 *    `proposed` for the screen to offer: the party address of the company behind `orderId`, when
 *    that order is the tenant's own, the company was formed through Novi Corpus, and its party
 *    still holds an address the rule below takes. Only offered: it is recorded when the Guardian
 *    confirms it, at the other door, as any address is. An address is never taken silently from
 *    another record. An order that is not the tenant's reads as an unknown one: nothing is proposed;
 *  - `recordGuardianEmail` (`PUT /guardian-email` with `{ email }`): a real human, the doors'
 *    tokens, then the address, else 400 `guardian_email_not_valid`. The same address again writes
 *    nothing and answers as the record stands. A change of the address also spends a budget of its
 *    own, per Guardian, else 429 `guardian_email_too_many_changes`: each change can send the next
 *    notice to two addresses the caller chose.
 *
 * Both doors start with the real-human check. The address is the Guardian's own entry; it is shown
 * to the signed-in Guardian and is not confirmed by a code. No ops line holds an address: a write
 * is one line, `guardian_email_recorded`, with the version and the account's short tag
 * (`accountTag`).
 */

/** The address's deps beside the order doors': the record, the parties a formed company's
 *  address is proposed from, and the budget of changes. */
export interface GuardianEmailDeps {
  emails: GuardianEmailRepository;
  parties: Pick<FormationPartyRepository, "findByCompanyId">;
  /** The bucket of changes of the address of one Guardian, by the account id in lower case: a
   *  change takes one token; a first recording and the same address again take none. */
  changeBucket: (tenantId: string) => { take(): boolean };
}

/** What `GET /guardian-email` answers. Times are unix seconds. */
export interface GuardianEmailView {
  email: string | null;
  recordedAt: number | null;
  /** Until when the previous address is told too, that second excluded; null when none is. */
  alsoNotifiedUntil: number | null;
  /** The address offered for the Guardian to confirm, while none is recorded; else null. */
  proposed: string | null;
}

/** What `PUT /guardian-email` answers: the record as it stands after the write. */
export interface RecordedGuardianEmail {
  email: string;
  recordedAt: number;
  alsoNotifiedUntil: number | null;
}

/** The longest address the rule takes, in characters: the longest SMTP carries. The table's
 *  CHECK holds the same. */
const GUARDIAN_EMAIL_MAX_LENGTH = 254;

/**
 * `value` trimmed, when it is one email address by the rule the formation party's email already
 * passes at intake (the party schema's own check, reused as it is, so the two never drift) and at
 * most 254 characters; else undefined. That check takes one `@` between a dotted domain and a
 * local part of plain characters: no space, no angle bracket, no second address.
 */
export function guardianEmailOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const email = value.trim();
  if (email.length > GUARDIAN_EMAIL_MAX_LENGTH) return undefined;
  return FormationPartySchema.shape.email.safeParse(email).success ? email : undefined;
}

/** The clock of the order doors, in unix seconds. */
const nowSeconds = (orders: LegalBodyOrderDeps) => Math.floor((orders.now ?? Date.now)() / 1000);

/** Until when the previous address of `row` is told, read at `at`; null when it is not. */
function alsoNotifiedUntil(row: GuardianEmail, at: number): number | null {
  return previousAddressAt(row, at) === null ? null : row.previousUntil;
}

/**
 * The address offered for the tenant's own order `orderId` of a company formed through Novi
 * Corpus, whose party still holds an address the rule takes; null for anything else, an order of
 * another tenant's and an unknown one alike. A party labeled as a sandbox fixture holds an address
 * of ours, not the Guardian's: it is not offered.
 */
function proposedFor(
  orders: LegalBodyOrderDeps,
  deps: GuardianEmailDeps,
  tenantId: AccountId,
  orderId: string | undefined,
): string | null {
  if (orderId === undefined || orderId === "") return null;
  const order = orders.repo.findOwned(tenantId, orderId);
  if (order === undefined) return null;
  const company = orders.companies.find(order.companyId);
  if (company === undefined || company.provider === CUSTOMER_PROVIDER) return null;
  const party = deps.parties.findByCompanyId(company.companyId);
  if (
    party === undefined ||
    party.deletedAt !== null ||
    party.synthetic ||
    !sameAccount(party.tenantId, tenantId)
  )
    return null;
  return guardianEmailOf(party.email) ?? null;
}

/** `GET /guardian-email?orderId=<id>`: the real human first, then the record as it stands. */
export function readGuardianEmail(
  orders: LegalBodyOrderDeps,
  deps: GuardianEmailDeps,
  tenantId: AccountId,
  orderId: string | undefined,
): GuardianEmailView {
  assertRealHuman(orders.world, tenantId, orders.environment);
  const row = deps.emails.find(tenantId);
  if (row === undefined)
    return {
      email: null,
      recordedAt: null,
      alsoNotifiedUntil: null,
      proposed: proposedFor(orders, deps, tenantId, orderId),
    };
  return {
    email: row.email,
    recordedAt: row.recordedAt,
    alsoNotifiedUntil: alsoNotifiedUntil(row, nowSeconds(orders)),
    proposed: null,
  };
}

/**
 * `PUT /guardian-email` with `{ email }`, in this order: a real human (a verified credential, never
 * a waiver); the doors' tokens; the address by `guardianEmailOf`, else 400
 * `guardian_email_not_valid`; for a change of an address already recorded, a token of the
 * Guardian's bucket of changes, else 429 `guardian_email_too_many_changes` with nothing written.
 * Then the record (`GuardianEmailRepository.record`): the same address again writes nothing; any
 * other is a change, and the address it replaces is told for seven days.
 */
export function recordGuardianEmail(
  orders: LegalBodyOrderDeps,
  deps: GuardianEmailDeps,
  tenantId: AccountId,
  body: unknown,
): RecordedGuardianEmail {
  assertRealHuman(orders.world, tenantId, orders.environment);
  takeDoorTokens(orders, tenantId);
  const given =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as { email?: unknown }).email
      : undefined;
  const email = guardianEmailOf(given);
  if (email === undefined) throw refusal("guardian_email_not_valid", 400);
  // A change of the address (not a first recording, not the same address again) spends the
  // Guardian's own budget: each one can send the next notice to two addresses of the caller's
  // choosing.
  const recorded = deps.emails.find(tenantId);
  if (
    recorded !== undefined &&
    recorded.email !== email &&
    !deps.changeBucket(tenantId.toLowerCase()).take()
  )
    throw refusal("guardian_email_too_many_changes", 429);
  const at = nowSeconds(orders);
  const { row, written } = deps.emails.record(tenantId, email, at);
  if (written)
    opsLog("guardian_email_recorded", {
      level: "info",
      tenant: accountTag(tenantId),
      version: row.version,
    });
  return {
    email: row.email,
    recordedAt: row.recordedAt,
    alsoNotifiedUntil: alsoNotifiedUntil(row, at),
  };
}
