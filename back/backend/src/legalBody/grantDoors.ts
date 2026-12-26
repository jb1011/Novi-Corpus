import type { Address, Hex } from "viem";
import type { AccountId } from "../accounts/accountId";
import { assertRealHuman } from "../api/routes/worldId";
import { agreementNotice, readVerifiedAgreement } from "./agreement";
import { assertDraftsServable } from "./draftTextRefusal";
import {
  GRANT_AMOUNT_MAX,
  GRANT_SCHEMA,
  type Grant,
  type GrantChoices,
  type GrantFormWords,
  type GrantHeavyAct,
  type GrantHeavyMode,
  SCHEDULE_A_WORDING,
  grantEndedAt,
  grantFormWords,
} from "./grant";
import { GRANT_HEAVY_MODES_OFFERED, grantOfNewOrder, readOrderGrant } from "./orderGrant";
import { type LegalBodyOrderDeps, requireOwnedOrder } from "./orders";
import { refusal } from "./sentences";
import type { LegalTextStatus } from "./texts/index";

/**
 * THE GRANT DOORS: three doors that only read. What the form of a grant must hold on this
 * deployment (`grantForm`), a grant as the Charter would state it (`previewGrant`), and an order's
 * grant (`orderGrant`).
 *
 * Each starts with the real-human check (a verified credential, never a waiver). None writes
 * anything, and none takes a token, as the agreement's read and the adoption message take none.
 * None proposes a value: the form serves the rules a grant is held to and the names of its lines,
 * and the values are the Guardian's. On an agreement that takes a grant, the form and the preview
 * refuse a draft text on a production deployment as the order does (`assertDraftsServable`), next
 * after the real-human check.
 */

/** A grant as a door shows it. */
export interface GrantView {
  number: number;
  version: number;
  digest: Hex;
  /** The id of the Schedule A wording. */
  wording: string;
  choices: GrantChoices;
  /** Schedule A as the Charter states it, word for word. */
  scheduleA: string;
}

export function toGrantView(grant: Grant): GrantView {
  return {
    number: grant.value.number,
    version: grant.value.version,
    digest: grant.digest,
    wording: SCHEDULE_A_WORDING,
    choices: grant.value.choices,
    scheduleA: grant.scheduleA,
  };
}

/** What the form of a grant must hold on this deployment. It proposes no value. */
export type GrantFormView =
  | { takesGrant: false }
  | {
      takesGrant: true;
      text: { id: string; version: string; status: LegalTextStatus };
      schema: typeof GRANT_SCHEMA;
      /** The greatest amount a line takes, in whole US dollars. */
      amountMax: number;
      /** The settings offered for each act of section 5.6. */
      heavyActModes: Readonly<Record<GrantHeavyAct, readonly GrantHeavyMode[]>>;
      /** The notice the served agreement states before its first section, or null. */
      notice: string | null;
      /** The names of the lines, settings and counterparties, in the words Schedule A is written
       *  with. The settings `not_allowed` and `guardian_signature` are also the words of the
       *  setting above an amount on a line of section 5.2. Names only: no value. */
      words: GrantFormWords;
    };

/** The rules of the form on the agreement this deployment serves (`deps.texts`): none where that
 *  agreement takes no grant. Where it takes one, a draft text on a production deployment is the
 *  refusal `legal_text_not_approved` (503). */
export function grantForm(deps: LegalBodyOrderDeps, tenantId: AccountId): GrantFormView {
  assertRealHuman(deps.world, tenantId, deps.environment);
  const agreement = deps.texts.agreement;
  if (agreement.kind === "plain") return { takesGrant: false };
  assertDraftsServable(deps.environment, [agreement.text]);
  const { id, version, status } = agreement.text;
  return {
    takesGrant: true,
    text: { id, version, status },
    schema: GRANT_SCHEMA,
    amountMax: GRANT_AMOUNT_MAX,
    heavyActModes: GRANT_HEAVY_MODES_OFFERED,
    notice: agreementNotice(agreement.text.template),
    words: grantFormWords(),
  };
}

/**
 * The grant an order placed now with `input.grant` would be placed with: the same checks as the
 * order's (`grantOfNewOrder`), the same refusal, and the grant numbered as the order would number
 * it. Where the agreement this deployment serves takes no grant, the refusal `grant_not_taken`
 * (400), whatever the input; where it takes one, a draft text on a production deployment is the
 * refusal `legal_text_not_approved` (503), whatever the input.
 */
export function previewGrant(
  deps: LegalBodyOrderDeps,
  tenantId: AccountId,
  input: { grant?: unknown },
): { grant: GrantView } {
  assertRealHuman(deps.world, tenantId, deps.environment);
  const agreement = deps.texts.agreement;
  if (agreement.kind === "plain") throw refusal("grant_not_taken", 400);
  assertDraftsServable(deps.environment, [agreement.text]);
  const nowMs = (deps.now ?? Date.now)();
  return { grant: toGrantView(grantOfNewOrder(input?.grant, nowMs)) };
}

/** An order's grant as it stands, as `orderGrant` answers it. */
export interface OrderGrantView {
  /** The current version: the Guardian's last narrowing, or the grant as adopted. Null for an
   *  agreement that takes no grant, or a row with no frozen agreement. */
  grant: GrantView | null;
  /** When the Guardian revoked the grant, in unix seconds, or null. */
  revokedAt: number | null;
  /** Whether the current version's last day (UTC) is over at the server's clock (`grantEndedAt`):
   *  never for a grant with no end, and false where `grant` is null. Read beside `revokedAt`, never
   *  in its place: a revoked grant past its last day answers both. */
  ended: boolean;
}

/** The answer for an order that has no grant. */
const NO_GRANT: OrderGrantView = { grant: null, revokedAt: null, ended: false };

/**
 * The grant the tenant's order states as it stands, read back from its rows and checked against
 * its frozen agreement, every change and its signature included (`readOrderGrant`): its current
 * version (the Guardian's last narrowing, or the grant as adopted), when the Guardian revoked it,
 * or null, and whether its last day is over at the server's clock (`grantEndedAt` over the
 * current version's choices, read in whole seconds as the record and the pot read it). `grant` is
 * null for an agreement that takes no grant, or a row with no frozen agreement; `revokedAt` is
 * then null and `ended` false. One 404 for unknown and not-yours. It reads an order in any state,
 * and one of another deployment: a read. It says nothing of the grant's standing: it never says
 * "in force".
 */
export async function orderGrant(
  deps: LegalBodyOrderDeps,
  tenantId: AccountId,
  id: string,
): Promise<OrderGrantView> {
  assertRealHuman(deps.world, tenantId, deps.environment);
  const row = requireOwnedOrder(deps, tenantId, id);
  const hash = row.oaManifestHash;
  if (hash === null) return { ...NO_GRANT };
  // A failure has already written its error line, naming the order and a fixed reason.
  const verified = readVerifiedAgreement(deps.docStore, row.legalBodyId, hash);
  if (verified === undefined) throw refusal("agreement_unreadable", 500);
  // As above: a grant that does not check has written its error line.
  const read = await readOrderGrant(deps, row, verified);
  if (read === null) return { ...NO_GRANT };
  const nowSec = Math.floor((deps.now ?? Date.now)() / 1000);
  return {
    grant: toGrantView(read.grant),
    revokedAt: read.revokedAt,
    ended: grantEndedAt(read.grant.value.choices, nowSec),
  };
}
