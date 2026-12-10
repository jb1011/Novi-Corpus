/**
 * WHERE THE GUARDIAN LIVES, for the tests of the doors that check it: a declaration written as the
 * residence door writes one, an operator's decision on the tenant's latest declaration, an
 * operator's exception for a named account and its withdrawal, and a record every read of which
 * throws, to show that a door never read it.
 *
 * Every place is a code, every reason a made-up one that names nobody.
 */
import { residenceServed } from "../../src/identity/residence";
import { GUARDIAN_PRIVACY_NOTICE } from "../../src/legalBody/texts/guardianNotice";
import { GUARDIAN_RESIDENCE_DECLARATION } from "../../src/legalBody/texts/residenceDeclaration";
import type {
  ResidenceDecision,
  ResidenceDeclaration,
  ResidenceException,
  ResidenceRepository,
} from "../../src/persistence/residenceRepository";

/** A place as a declaration names it: `USA` with a state, any other country alone. */
export interface DeclaredPlace {
  country: string;
  region?: string | null;
}

/**
 * The tenant's declaration of `place`, as the residence door writes one: its flag by this build's
 * scope, the words and the notice of this build, the nullifier of the tenant's World row (null for
 * none), on `environment` (production unless told otherwise), at `at`.
 */
export function declareResidence(
  repo: ResidenceRepository,
  tenantId: string,
  place: DeclaredPlace,
  o: { nullifier: string | null; at: number; environment?: "sandbox" | "production" },
): ResidenceDeclaration {
  const region = place.region ?? null;
  return repo.appendDeclaration({
    tenantId,
    nullifier: o.nullifier,
    country: place.country,
    region,
    served: residenceServed(place.country, region),
    wordingVersion: GUARDIAN_RESIDENCE_DECLARATION.version,
    noticeVersion: GUARDIAN_PRIVACY_NOTICE.version,
    environment: o.environment ?? "production",
    declaredAt: o.at,
  });
}

/** An operator's decision on the tenant's latest declaration, as the two commands write it. */
export function decideResidence(
  repo: ResidenceRepository,
  tenantId: string,
  decision: "accepted" | "refused",
  at: number,
): ResidenceDecision {
  const latest = repo.declarations(tenantId).at(-1);
  if (latest === undefined) throw new Error("no declaration to decide on");
  return repo.appendDecision({
    tenantId,
    declarationId: latest.declarationId,
    decision,
    reason: decision === "accepted" ? "a slip in the first answer" : "the answers do not agree",
    operator: "ops.example",
    operatorOsUser: "ops",
    decidedAt: at,
  });
}

/**
 * An operator's exception for the tenant and exactly `place`, or with `act` "withdrawn" its
 * withdrawal, as the two commands write them: on `environment` (production unless told otherwise),
 * at `at` (8 December 2026, 12:00 UTC, unless told otherwise).
 */
export function recordException(
  repo: ResidenceRepository,
  tenantId: string,
  place: DeclaredPlace,
  act: "granted" | "withdrawn" = "granted",
  o: { at?: number; environment?: "sandbox" | "production" } = {},
): ResidenceException {
  return repo.appendException({
    tenantId,
    country: place.country,
    region: place.region ?? null,
    act,
    reason: act === "granted" ? "an account let through for this place" : "no longer needed",
    operator: "ops.example",
    operatorOsUser: "ops",
    environment: o.environment ?? "production",
    decidedAt: o.at ?? Date.UTC(2026, 11, 8, 12),
  });
}

/** A record of where the Guardian lives every member of which throws when read, the methods of
 *  the exceptions included: a door handed it and never reading it passes. */
export function unreadResidences(): ResidenceRepository {
  return new Proxy({} as ResidenceRepository, {
    get: (_target, member) => {
      throw new Error(`the record of where the Guardian lives was read: ${String(member)}`);
    },
  });
}
