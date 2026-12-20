import { isAddressEqual } from "viem";
import type { CreateAdoption, SubmitCreateResult } from "../adapters/arc/legalBodyChain";
import type { AgreementAdoption } from "../persistence/legalBodyAdoptionRepository";
import type { LegalBodyRecord } from "../persistence/legalBodyRepository";
import type { LegalBodyLink } from "./link";
import type { LegalBodyOrderDeps } from "./orders";

/**
 * THE CREATE: the one way a create transaction is submitted for a reserved order. The link door
 * calls it right after the reserve; the resolver calls it to submit again. It imports neither.
 *
 * NOTHING IS SENT THAT WAS NOT RECORDED. The chain signs the create inside the executor's sender
 * lock and hands it to `record` before anything goes on the wire; it sends only when `record`
 * answered true. `record` writes the submission (hash, raw bytes, nonce) to the order's event log,
 * so the order can always be settled from the chain afterwards, whatever happens to this process.
 *
 * THE GUARDIAN'S ADOPTION GOES WITH THE LINK. The create carries the adoption stored for the order,
 * in the factory's form (`adoptionOfRow`). The factory takes the agent's key as the guardian signed
 * it and does not ask the registry for it, so this module asks: before anything is counted or
 * recorded, the registry's wallet for the order's agent must still be the key the guardian adopted
 * with, else `AgentKeyChangedError`, and nothing is asked of the chain beyond that read.
 *
 * THE PLATFORM'S SPEND IS BOUNDED three ways, reverted and re-sent creates included:
 *  - at most `MAX_CREATE_SUBMISSIONS_PER_ORDER` submissions per order, ever;
 *  - the tenant's `maxCreatesPerTenantPerDay`, over the last 24 hours;
 *  - the deployment's `maxCreatesPerDay`, over the last 24 hours.
 * They are counted twice. Once before the create is asked of the chain: a cap reached then is a
 * `CreateCapError`, and no create is simulated or signed. Then again inside `record`, in one
 * synchronous step and one database transaction with the write of the submission: that count is
 * the one that holds, since whatever was recorded in between (another order's create, a concurrent
 * process) is in it. A cap reached there answers false: nothing is recorded and nothing is sent.
 */

/** The most create submissions one order may ever make. */
export const MAX_CREATE_SUBMISSIONS_PER_ORDER = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

/** A create cap is reached, and nothing was asked of the chain: the order's own submissions, the
 *  tenant's creates over 24 hours, or the deployment's. */
export class CreateCapError extends Error {
  constructor(readonly kind: "order" | "tenant" | "deployment") {
    super(`the ${kind} cap on legal-body creates is reached: nothing was submitted`);
    this.name = "CreateCapError";
  }
}

/** The registry names another wallet for the order's agent than the key the guardian adopted
 *  with. Nothing was counted, recorded or sent. */
export class AgentKeyChangedError extends Error {
  constructor() {
    super(
      "the agent's wallet in the registry is not the key the guardian adopted with: nothing was submitted",
    );
    this.name = "AgentKeyChangedError";
  }
}

/** The adoption as the create carries it, from an adoption stored in the factory's form. An
 *  adoption in an earlier form, which the factory does not take, throws. */
export function createAdoptionOf(adoption: AgreementAdoption): CreateAdoption {
  const { factory, statement } = adoption;
  if (factory === null || statement === null)
    throw new Error(
      `legal body ${adoption.legalBodyId}: its adoption is in an earlier form, which the factory does not take`,
    );
  return {
    statement,
    agentKey: factory.agentKey,
    version: BigInt(factory.startVersion),
    issuedAt: BigInt(adoption.issuedAt),
    signature: adoption.signature,
  };
}

/** The guardian's adoption an order's row is created with, as the create carries it. A row with no
 *  adoption stored, or with one in an earlier form, throws. */
export function adoptionOfRow(
  deps: Pick<LegalBodyOrderDeps, "adoptions">,
  row: LegalBodyRecord,
): CreateAdoption {
  const adoption = deps.adoptions.find(row.legalBodyId);
  if (adoption === undefined) throw new Error(`legal body ${row.legalBodyId} holds no adoption`);
  return createAdoptionOf(adoption);
}

/** The link an order's row describes, rebuilt for a re-check or a re-submit. A row that holds no
 *  link (a draft, or an abandoned one) throws. */
export function linkOfRow(row: LegalBodyRecord): LegalBodyLink {
  const { agentId, oaManifestHash, linkDeadline } = row;
  if (agentId === null || oaManifestHash === null || linkDeadline === null)
    throw new Error(`legal body ${row.legalBodyId} holds no link`);
  return {
    agentId: BigInt(agentId),
    guardian: row.guardian,
    amendmentDelay: BigInt(row.amendmentDelay),
    operatingAgreementHash: oaManifestHash,
    deadline: BigInt(linkDeadline),
  };
}

/** The first cap the order's create would pass, in this order: the order's, the tenant's, the
 *  deployment's. `undefined` when there is room in all three. */
function capReached(
  deps: LegalBodyOrderDeps,
  row: LegalBodyRecord,
): CreateCapError["kind"] | undefined {
  const since = (deps.now ?? Date.now)() - DAY_MS;
  if (deps.repo.listDeploySubmissions(row.legalBodyId).length >= MAX_CREATE_SUBMISSIONS_PER_ORDER)
    return "order";
  if (deps.repo.countCreatesByTenant(row.tenantId, since) >= deps.maxCreatesPerTenantPerDay)
    return "tenant";
  if (deps.repo.countCreatesSince(deps.deployment, since) >= deps.maxCreatesPerDay)
    return "deployment";
  return undefined;
}

/**
 * Submit a create for a reserved row, recording first. The ONE way a create is submitted.
 *
 *  1. The row's link, its signature and the guardian's adoption (`adoptionOfRow`); then the
 *     registry's wallet for the row's agent, at the latest block: a wallet that is not the
 *     adoption's key, compared as an address, throws `AgentKeyChangedError`.
 *  2. The three caps: the first one reached throws its `CreateCapError`, and no create is asked of
 *     the chain.
 *  3. `chain.submitCreate` with the row's own link, signature and adoption. Its `record`, in one
 *     database transaction: with `onlyAtNonce` given, a create signed at any other nonce answers
 *     false; then the three caps are counted again, and one reached answers false; then the
 *     submission is written, and only while the row is still `reserved`.
 *
 * `not_recorded` means nothing was recorded and nothing was sent. Every throw from the chain means
 * nothing was sent (see `LegalBodyChain.submitCreate`); this function adds none after a send.
 */
export async function submitCreateFor(
  deps: LegalBodyOrderDeps,
  row: LegalBodyRecord,
  opts: { onlyAtNonce?: number } = {},
): Promise<SubmitCreateResult> {
  // 1.
  const link = linkOfRow(row);
  const signature = row.linkSignature;
  if (signature === null) throw new Error(`legal body ${row.legalBodyId} holds no link signature`);
  const adoption = adoptionOfRow(deps, row);
  const agentWallet = await deps.chain.agentWallet(link.agentId);
  if (!isAddressEqual(agentWallet, adoption.agentKey)) throw new AgentKeyChangedError();

  // 2.
  const reached = capReached(deps, row);
  if (reached !== undefined) throw new CreateCapError(reached);

  // 3.
  const id = row.legalBodyId;
  return deps.chain.submitCreate({
    link,
    signature,
    adoption,
    record: (signed) =>
      deps.transaction((): boolean => {
        if (opts.onlyAtNonce !== undefined && signed.nonce !== opts.onlyAtNonce) return false;
        if (capReached(deps, row) !== undefined) return false;
        return deps.repo.recordDeploySubmission(id, signed);
      }),
  });
}
