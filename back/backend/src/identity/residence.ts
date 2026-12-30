import { accountTag } from "../accounts/accountId";
import { ISO3166_ALPHA2_TO_ALPHA3 } from "../adapters/stripe/countries";
import type { WorldIdDeps } from "../api/routes/worldId";
import {
  type GuardianScopeMode,
  guardianScopeMode,
  servedGuardianNotice,
} from "../legalBody/guardianScope";
import { refusal } from "../legalBody/sentences";
import type { LegalTextSet } from "../legalBody/texts/sets";
import { opsLog } from "../observability/opsLog";
import type { GuardianIdentityCheck, IdentityRepository } from "../persistence/identityRepository";
import type {
  ResidenceDeclaration,
  ResidenceException,
  ResidenceRepository,
} from "../persistence/residenceRepository";
import { agreesWithWorld } from "./state";

/**
 * WHERE THE GUARDIAN LIVES: the places the beta serves, the Guardian's current declaration, the
 * hold on a served answer that follows one that was not, an operator's exception for a named
 * account and its exact place, and the one gate a door calls. The rows are the Guardian's
 * declarations, the operator's decisions on a held answer, and the operator's exceptions and their
 * withdrawals (`persistence/residenceRepository.ts`; the tables `guardian_residence_declarations`,
 * `guardian_residence_decisions` and `guardian_residence_exceptions` in db.ts).
 *
 * The gate reads the scope of the running build and the account's exception, never a row's stored
 * `served`: a place this build does not serve is refused, whatever the build that took the
 * declaration said of it, unless the account holds a live exception for exactly that place
 * (`declarationStanding`). The stored flag is what the build answered for the place when the
 * Guardian declared, and the hold reads that.
 *
 * Whether a door asks at all is `guardianScopeMode` (`legalBody/guardianScope.ts`): the door hands
 * the gate its `residence` as `required`. The gate writes nothing and asks no provider; the lines
 * an operator must read are written by the residence door. The identity check's start reads the
 * gate and two rules of its own (`assertResidenceAtIdentityStart`), and an identity row written
 * with a document country is compared with the declaration (`logResidenceDiffers`), one warning
 * when they differ and nothing else. The doors that create a company or an order call the gate
 * right after their identity gate (`assertGuardianResidenceAtDoor`). The address typed for a
 * filing is read against the declaration by `readPartyAddress`, a pure reading that changes
 * nothing of what was typed; the two party doors read it once the party is written and write one
 * line, ids only, when it is not in the declared place (`logPartyAddress`).
 */

export type { ResidenceDeclaration, ResidenceDecision } from "../persistence/residenceRepository";

/**
 * THE SCOPE OF THE BETA: the countries it serves, and the states of a served country it does not.
 * Changed only by a reviewed pull request that changes the docs' lines with them; a test pins
 * both. The territories of the United States, the Crown dependencies and the British overseas
 * territories each have a country code of their own, and none of them is here.
 */
export const RESIDENCE_SERVED_COUNTRIES: ReadonlySet<string> = new Set(["USA", "GBR"]);
export const RESIDENCE_EXCLUDED_REGIONS: Readonly<Record<string, ReadonlySet<string>>> =
  Object.freeze({ USA: new Set(["NC"]) });

/**
 * The fifty states of the United States and the District of Columbia: the regions a declaration
 * that names `USA` may name, and the only ones. Written out, and pinned by a test that counts
 * them. The names here are comments for a reviewer; the names a filing's address is read by are
 * `US_STATE_CODE_BY_NAME`, below.
 */
export const US_STATE_CODES: ReadonlySet<string> = new Set([
  "AK", // Alaska
  "AL", // Alabama
  "AR", // Arkansas
  "AZ", // Arizona
  "CA", // California
  "CO", // Colorado
  "CT", // Connecticut
  "DC", // District of Columbia
  "DE", // Delaware
  "FL", // Florida
  "GA", // Georgia
  "HI", // Hawaii
  "IA", // Iowa
  "ID", // Idaho
  "IL", // Illinois
  "IN", // Indiana
  "KS", // Kansas
  "KY", // Kentucky
  "LA", // Louisiana
  "MA", // Massachusetts
  "MD", // Maryland
  "ME", // Maine
  "MI", // Michigan
  "MN", // Minnesota
  "MO", // Missouri
  "MS", // Mississippi
  "MT", // Montana
  "NC", // North Carolina
  "ND", // North Dakota
  "NE", // Nebraska
  "NH", // New Hampshire
  "NJ", // New Jersey
  "NM", // New Mexico
  "NV", // Nevada
  "NY", // New York
  "OH", // Ohio
  "OK", // Oklahoma
  "OR", // Oregon
  "PA", // Pennsylvania
  "RI", // Rhode Island
  "SC", // South Carolina
  "SD", // South Dakota
  "TN", // Tennessee
  "TX", // Texas
  "UT", // Utah
  "VA", // Virginia
  "VT", // Vermont
  "WA", // Washington
  "WI", // Wisconsin
  "WV", // West Virginia
  "WY", // Wyoming
]);

/**
 * The names in full of the 51 places of `US_STATE_CODES`, each to its code: what `readUsState`
 * reads besides the two letters. Written out in the codes' order, with "Washington DC" as the one
 * second name; a test pins 52 entries for exactly the 51 codes, and that each name reads its own.
 */
export const US_STATE_CODE_BY_NAME: ReadonlyMap<string, string> = new Map([
  ["Alaska", "AK"],
  ["Alabama", "AL"],
  ["Arkansas", "AR"],
  ["Arizona", "AZ"],
  ["California", "CA"],
  ["Colorado", "CO"],
  ["Connecticut", "CT"],
  ["District of Columbia", "DC"],
  ["Washington DC", "DC"],
  ["Delaware", "DE"],
  ["Florida", "FL"],
  ["Georgia", "GA"],
  ["Hawaii", "HI"],
  ["Iowa", "IA"],
  ["Idaho", "ID"],
  ["Illinois", "IL"],
  ["Indiana", "IN"],
  ["Kansas", "KS"],
  ["Kentucky", "KY"],
  ["Louisiana", "LA"],
  ["Massachusetts", "MA"],
  ["Maryland", "MD"],
  ["Maine", "ME"],
  ["Michigan", "MI"],
  ["Minnesota", "MN"],
  ["Missouri", "MO"],
  ["Mississippi", "MS"],
  ["Montana", "MT"],
  ["North Carolina", "NC"],
  ["North Dakota", "ND"],
  ["Nebraska", "NE"],
  ["New Hampshire", "NH"],
  ["New Jersey", "NJ"],
  ["New Mexico", "NM"],
  ["Nevada", "NV"],
  ["New York", "NY"],
  ["Ohio", "OH"],
  ["Oklahoma", "OK"],
  ["Oregon", "OR"],
  ["Pennsylvania", "PA"],
  ["Rhode Island", "RI"],
  ["South Carolina", "SC"],
  ["South Dakota", "SD"],
  ["Tennessee", "TN"],
  ["Texas", "TX"],
  ["Utah", "UT"],
  ["Virginia", "VA"],
  ["Vermont", "VT"],
  ["Washington", "WA"],
  ["Wisconsin", "WI"],
  ["West Virginia", "WV"],
  ["Wyoming", "WY"],
]);

/**
 * The letters of a typed text, upper case, or undefined when the text holds a letter that is not
 * A to Z. The text is first taken apart (Unicode NFKD): a full-width or other look-alike form of a
 * letter becomes the plain letter ("Ｔｘ" is "Tx"), and an accent comes apart from its letter. Then
 * accents and other marks, modifier letters (the okina in "Hawaiʻi"), and everything that is not
 * a letter (spaces, dots, digits) are dropped. If a letter other than A to Z is left (a Cyrillic or
 * Greek letter, a dotless i), the text reads nothing: a letter is never dropped. A sign that is not
 * a letter and does not come apart into one (an emoji letter, a currency sign) is dropped with the
 * dots, so this reading is not a control: it reads what an honest Guardian types, and a state asked
 * as two letters at the door is what would make it exact. Upper-cased last, once only A to Z is
 * left, so no case mapping can make a letter.
 */
const lettersOf = (text: string): string | undefined => {
  // Marks are not letters, so `\P{L}` drops them with the spaces, dots and digits.
  const letters = text.normalize("NFKD").replace(/[\P{L}\p{Lm}]/gu, "");
  return /^[A-Za-z]*$/.test(letters) ? letters.toUpperCase() : undefined;
};

/** `US_STATE_CODE_BY_NAME` keyed by each name's letters, the form `readUsState` reads in. Every
 *  name is plain A to Z and spaces, so each reads; one that did not would stop the module loading
 *  rather than leave a state unread. */
const US_STATE_CODE_BY_LETTERS: ReadonlyMap<string, string> = new Map(
  [...US_STATE_CODE_BY_NAME].map(([name, code]): [string, string] => {
    const letters = lettersOf(name);
    if (letters === undefined)
      throw new Error("US_STATE_CODE_BY_NAME holds a name that reads nothing");
    return [letters, code];
  }),
);

/** The 249 assigned ISO 3166-1 alpha-3 codes, upper case: the table the identity record reads. */
const COUNTRY_CODES: ReadonlySet<string> = new Set(Object.values(ISO3166_ALPHA2_TO_ALPHA3));

/** Whether `country` is a country a declaration may name: one of the 249 assigned ISO 3166-1
 *  alpha-3 codes, upper case. */
export function isResidenceCountry(country: string): boolean {
  return COUNTRY_CODES.has(country);
}

/**
 * Whether `country` and `region` are a place a declaration may name, spelt as a row stores it: a
 * country of `isResidenceCountry`; with `USA` a region of `US_STATE_CODES`, and with any other
 * country no region at all.
 */
export function isResidencePlace(country: string, region: string | null): boolean {
  if (!isResidenceCountry(country)) return false;
  return country === "USA" ? region !== null && US_STATE_CODES.has(region) : region === null;
}

/** Whether this build's scope serves the place: one a declaration may name (`isResidencePlace`),
 *  in a served country, and not in a region of it left out. */
export function residenceServed(country: string, region: string | null): boolean {
  if (!isResidencePlace(country, region) || !RESIDENCE_SERVED_COUNTRIES.has(country)) return false;
  const excluded = Object.hasOwn(RESIDENCE_EXCLUDED_REGIONS, country)
    ? RESIDENCE_EXCLUDED_REGIONS[country]
    : undefined;
  return region === null || excluded === undefined || !excluded.has(region);
}

/** What the gate reads: the rows, and the deployment they are read on. */
export interface ResidenceDeps {
  repo: ResidenceRepository;
  /** The deployment's environment, the one its rows are written with. Only rows written with it
   *  are read: a row written on a sandbox reads as none on production, as the identity record
   *  reads a test record there. The formed door and its party doors pass the network's
   *  environment here (`legalBodyEnvironmentOf`), never their own mode, which is production on a
   *  box with the formation provider's production pin on a test network: there the identity gate
   *  before this one reads every record as a test record and closes the door, so the rows are
   *  never read under a mode they were not written with. */
  environment: "sandbox" | "production";
}

/**
 * The Guardian's current declaration: the tenant's latest row written on this deployment's
 * environment, while its nullifier, when it holds one, is that of the tenant's current World row
 * for the guardian action (`agreesWithWorld`: a second person who verified World ID on the account
 * since did not make the first person's declaration). Else undefined, and no earlier row stands in
 * for it. `tenantId` is spelt as the session spells it, the spelling the World row is read under.
 */
export function currentDeclaration(
  deps: ResidenceDeps,
  world: WorldIdDeps | undefined,
  tenantId: string,
): ResidenceDeclaration | undefined {
  const latest = deps.repo.latestDeclaration(tenantId, deps.environment);
  return latest !== undefined && agreesWithWorld(latest, world, tenantId) ? latest : undefined;
}

/**
 * Where a declaration stands with the hold: `not_held` when no answer that was not served comes
 * before it; else `held` until an operator decides, then `accepted` or `refused` as the latest
 * decision since says.
 */
export type ResidenceHold = "not_held" | "held" | "accepted" | "refused";

/**
 * THE HOLD (decided 7 December): a served declaration that follows one that was not served waits
 * for an operator's decision. Take the tenant's latest declaration before `declaration`, on this
 * deployment's environment, whose stored `served` is false (what the Guardian was answered then);
 * the tenant's latest decision taken on a later declaration decides. "Later" is read from the ids,
 * never from a clock: a decision counts when its declaration id is greater than that answer's. So
 * a decision taken before the served answer existed decides nothing, and a Guardian accepted, who
 * then answers a place that is not served and then a served one again, is held again. An
 * acceptance covers the later moves between served places. A first declaration that is served,
 * and a tenant with no answer out of scope, are never held.
 */
export function residenceHold(
  deps: ResidenceDeps,
  declaration: ResidenceDeclaration,
): ResidenceHold {
  const notServed = deps.repo.latestNotServed(
    declaration.tenantId,
    deps.environment,
    declaration.declarationId,
  );
  if (notServed === undefined) return "not_held";
  const decision = deps.repo.latestDecisionAfter(declaration.tenantId, notServed.declarationId);
  return decision === undefined ? "held" : decision.decision;
}

/**
 * Whether the Guardian must confirm where they live again before an identity check starts: the
 * tenant holds a passed identity row completed at or after `declaration` (each identity check
 * starts with the place confirmed for it, so this bites at a renewal only). Read from the
 * tenant's latest passed row, whatever came after it; false without the identity record.
 */
export function residenceToConfirm(
  identity: Pick<IdentityRepository, "latestPassed"> | undefined,
  declaration: ResidenceDeclaration,
  tenantId: string,
): boolean {
  const pass = identity?.latestPassed(tenantId);
  if (pass === undefined) return false;
  return (pass.completedAt ?? pass.startedAt) >= declaration.declaredAt;
}

/** What the Guardian's declarations add up to, as the gate reads them: derived, never stored. */
export type ResidenceState = "none" | "not_served" | "held" | "refused" | "served";

/**
 * The state, and the current declaration it rests on (none only with `none`). `excepted` is true
 * only with `served`, when this build's scope does not serve the place and the account's live
 * exception for it lets it through (`declarationStanding`).
 */
export type ResidenceStanding =
  | { state: "none"; declaration: undefined }
  | {
      state: Exclude<ResidenceState, "none">;
      declaration: ResidenceDeclaration;
      excepted: boolean;
    };

/**
 * The account's live exception for exactly this place, on this deployment's environment: the
 * tenant's latest exception row for the place (`latestException`, the region compared as stored,
 * so `USA` with `NC` is not `USA` with another state), only while its act is `granted`. A
 * withdrawal, a row for another place, and a row written on another environment let nothing
 * through.
 */
export function residenceException(
  deps: ResidenceDeps,
  tenantId: string,
  place: Pick<ResidenceDeclaration, "country" | "region">,
): ResidenceException | undefined {
  const latest = deps.repo.latestException(tenantId, deps.environment, place.country, place.region);
  return latest?.act === "granted" ? latest : undefined;
}

/**
 * A declaration read against the scope, the account's exception and the hold. A place this
 * build's scope serves (`residenceServed`): the hold decides (`residenceHold`), `held` while an
 * operator has not decided, `refused` once one refused, and `served` when not held or accepted;
 * never excepted. Else, a live exception for exactly the declared place (`residenceException`):
 * `served` and excepted, and the hold is not read, since the exception is itself an operator's
 * decision on that account and that place. Else `not_served`.
 */
export function declarationStanding(
  deps: ResidenceDeps,
  declaration: ResidenceDeclaration,
): { state: Exclude<ResidenceState, "none">; excepted: boolean } {
  if (residenceServed(declaration.country, declaration.region)) {
    const hold = residenceHold(deps, declaration);
    if (hold === "held" || hold === "refused") return { state: hold, excepted: false };
    return { state: "served", excepted: false };
  }
  if (residenceException(deps, declaration.tenantId, declaration) !== undefined)
    return { state: "served", excepted: true };
  return { state: "not_served", excepted: false };
}

/**
 * The Guardian's standing: `none` without a current declaration (`currentDeclaration`, so a second
 * person on the account is `none`, exception or not); else the current declaration's
 * (`declarationStanding`).
 */
export function residenceStanding(
  deps: ResidenceDeps,
  world: WorldIdDeps | undefined,
  tenantId: string,
): ResidenceStanding {
  const declaration = currentDeclaration(deps, world, tenantId);
  if (declaration === undefined) return { state: "none", declaration };
  return { ...declarationStanding(deps, declaration), declaration };
}

/**
 * The Guardian's current declaration, in scope. Reads nothing and returns undefined where not
 * required: `required` is the door's `guardianScopeMode(...).residence`.
 *
 * The answers, by the standing (`residenceStanding`): no current declaration is 409
 * `residence_not_declared`; a place the running build does not serve (read against this build's
 * scope, not the row's stored flag) is 403 `residence_not_served`, unless the account holds a live
 * exception for exactly that place, when the declaration is returned as a served one is; a served
 * declaration held for an operator is 409 `residence_under_review`, and one an operator refused is
 * 403 `residence_not_served`. Each answer carries its fixed sentence (`legalBody/sentences.ts`).
 * Writes nothing and asks no provider.
 */
export function assertGuardianResidence(
  deps: ResidenceDeps,
  world: WorldIdDeps | undefined,
  tenantId: string,
  required: boolean,
): ResidenceDeclaration | undefined {
  if (!required) return undefined;
  const standing = residenceStanding(deps, world, tenantId);
  switch (standing.state) {
    case "none":
      throw refusal("residence_not_declared", 409);
    case "not_served":
    case "refused":
      throw refusal("residence_not_served", 403);
    case "held":
      throw refusal("residence_under_review", 409);
    case "served":
      return standing.declaration;
    default: {
      // A state added to the type without its case here stops this line compiling.
      const unreachable: never = standing;
      throw new Error(`unhandled residence state ${(unreachable as ResidenceStanding).state}`);
    }
  }
}

/**
 * Where the Guardian lives, as a door that creates a company or an order holds it: the record of
 * declarations the residence doors write, and LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX. The pair whose
 * needs say whether the door asks is the door's own. `main.ts` builds one record and hands the
 * doors the object it builds for the identity check, so every door reads the same record and the
 * same switch.
 */
export interface GuardianScopeDoorDeps {
  residences: ResidenceRepository;
  onSandbox: boolean;
}

/** The modes a door hands the gate: `door`, the one it hands its identity gate, which says whether
 *  it asks; `environment`, the deployment's, which the rows are read on (`ResidenceDeps`). */
export interface ResidenceDoorModes {
  door: "sandbox" | "production";
  environment: "sandbox" | "production";
}

/**
 * THE GATE AT THE DOORS THAT CREATE A COMPANY OR AN ORDER (the formed door, its two party doors,
 * the declared door's two entries and the order door), each calling it right after its identity
 * gate and before the drafts' check and the door checks. The payment of a formed company calls
 * it too, first, with the formed door's mode and pair and with no identity gate before it
 * (`assertFormedPaymentResidence` in `workflow/formationPayment.ts`). It asks where
 * `guardianScopeMode` over the door's pair (`set`), its mode (`modes.door`) and the switch says
 * the door asks (`residence`), and then answers as `assertGuardianResidence` does, the rows read
 * on `modes.environment`. Where the door asks nothing it reads nothing and returns undefined.
 *
 * Where the door asks and holds no record of declarations (`scope` absent), a wiring fault: it
 * throws rather than let anyone through. `main.ts` hands every door the record. Writes nothing and
 * asks no provider.
 */
export function assertGuardianResidenceAtDoor(
  scope: GuardianScopeDoorDeps | undefined,
  set: Pick<LegalTextSet, "productionNeeds">,
  world: WorldIdDeps | undefined,
  tenantId: string,
  modes: ResidenceDoorModes,
): ResidenceDeclaration | undefined {
  if (!guardianScopeMode(set, modes.door, scope?.onSandbox ?? false).residence) return undefined;
  if (scope === undefined)
    throw new Error(
      "guardian scope: this door asks where the Guardian lives and holds no record of the declarations",
    );
  return assertGuardianResidence(
    { repo: scope.residences, environment: modes.environment },
    world,
    tenantId,
    true,
  );
}

/**
 * RULE 1b OF THE IDENTITY CHECK'S START, read after rule 2's first read (so a Guardian already
 * verified is told that first) and before the names are read. `mode` is the start's own
 * (`guardianScopeMode` over the identity check's environment).
 *
 * Where `mode.residence`: the gate (`assertGuardianResidence`: 409 `residence_not_declared`, 403
 * `residence_not_served`, 409 `residence_under_review`); then 409 `residence_to_confirm` when the
 * tenant holds a passed identity row as new as the declaration or newer (`residenceToConfirm`: each
 * identity check starts with the place confirmed for it, so this bites at a renewal only). Where
 * `mode.notice`: the notice the declaration was made with is the one served, else 409
 * `guardian_notice_outdated`. The notice is read off the declaration the gate took, the row of
 * what the screen showed, so where no declaration is asked there is none to read. Writes nothing
 * and asks no provider.
 */
export function assertResidenceAtIdentityStart(
  deps: ResidenceDeps,
  world: WorldIdDeps | undefined,
  identity: Pick<IdentityRepository, "latestPassed">,
  tenantId: string,
  mode: GuardianScopeMode,
): void {
  const declaration = assertGuardianResidence(deps, world, tenantId, mode.residence);
  if (declaration === undefined) return;
  if (residenceToConfirm(identity, declaration, tenantId))
    throw refusal("residence_to_confirm", 409);
  const notice = servedGuardianNotice(mode);
  if (notice !== null && declaration.noticeVersion !== notice.version)
    throw refusal("guardian_notice_outdated", 409);
}

/**
 * Whether the declaration names another country than the identity document's: null without a
 * document country, or without a declaration. Countries only: the document gives its issuing
 * country and nothing of an address.
 */
export function residenceDiffersFromDocument(
  declaration: Pick<ResidenceDeclaration, "country"> | undefined,
  documentCountry: string | null,
): boolean | null {
  if (declaration === undefined || documentCountry === null) return null;
  return declaration.country !== documentCountry;
}

/** The state of a United States address as it was typed for a filing, read as a code of
 *  US_STATE_CODES: two letters, or the state's name in full. Undefined when it cannot be read.
 *
 *  Read from the typed text's letters (`lettersOf`): taken apart first, so a full-width letter is
 *  its plain letter; marks, modifier letters and everything that is not a letter dropped; then
 *  upper-cased. "tx", "T.X." and "Texas" read `TX`, "N.C." and "North Carolina" read `NC`,
 *  "Hawaiʻi" reads `HI`. Anything else is not read: a territory's code or name, a blank, a word not
 *  in `US_STATE_CODE_BY_NAME`, and any text left with a letter other than A to Z. The text typed
 *  is never changed: the filing carries it as it was typed. */
export function readUsState(region: string | null): string | undefined {
  if (region === null) return undefined;
  const letters = lettersOf(region);
  if (letters === undefined) return undefined;
  return US_STATE_CODES.has(letters) ? letters : US_STATE_CODE_BY_LETTERS.get(letters);
}

export type PartyAddressReading = "same" | "differs" | "not_served";

/** A filing's address read against the Guardian's declaration. `state` is the code read, or null.
 *
 *  `same` first, when the address is in the declared place, whatever the place: the same country
 *  and, both being the United States, the state read (`readUsState`) equal to the declared one.
 *  Else `not_served` when the address is not in a place this build serves (`residenceServed`): a
 *  country outside the scope, a state left out of it, or a United States address whose state
 *  cannot be read, which the build cannot say is in a served place. Else `differs`: another
 *  country or, both being the United States, another state. `not_served` wins over `differs`.
 *
 *  Reading `same` first is safe because a door hands this only a declaration its gate let
 *  through: one of a place the build serves, where an address in that place is served anyway and
 *  the order changes nothing; or one of a place the account's live exception lets through, where
 *  an address in that place is the Guardian's own answer and no alert. For an address outside
 *  the United States the typed region is not read, and `state` is null: a declaration names no
 *  region there. Pure: it reads only what it is given and changes none of it. */
export function readPartyAddress(
  declaration: Pick<ResidenceDeclaration, "country" | "region">,
  address: { country: string; region: string | null },
): { reading: PartyAddressReading; state: string | null } {
  const state = address.country === "USA" ? (readUsState(address.region) ?? null) : null;
  const inDeclaredPlace =
    address.country === declaration.country &&
    (address.country !== "USA" || (state !== null && state === declaration.region));
  if (inDeclaredPlace) return { reading: "same", state };
  if (!residenceServed(address.country, state)) return { reading: "not_served", state };
  return { reading: "differs", state };
}

/**
 * THE ADDRESS TYPED FOR A FILING, READ once a party door has written it (`createFormationParty`,
 * `updateCompanyParty`): only where the door's gate asked where the Guardian lives and returned
 * the declaration (else undefined, and nothing is read), and never for a test fixture party. The
 * reading (`readPartyAddress`) writes one line, ids only: `differs` writes
 * `guardian_residence_party_differs { level: "warn", tenant, partyId }`, `not_served` writes
 * `guardian_residence_party_not_served { level: "error", severity: "CRITICAL", tenant, partyId }`,
 * and `same` writes nothing. No line holds a country, a state or any word of the address. Nothing
 * is stored, the address stays as typed, and the door answers as it would without the reading.
 */
export function logPartyAddress(
  declaration: Pick<ResidenceDeclaration, "country" | "region"> | undefined,
  tenantId: string,
  party: { partyId: string; synthetic: boolean; country: string; region: string | null },
): void {
  if (declaration === undefined || party.synthetic) return;
  const { reading } = readPartyAddress(declaration, party);
  if (reading === "same") return;
  const ids = { tenant: accountTag(tenantId), partyId: party.partyId };
  if (reading === "differs") opsLog("guardian_residence_party_differs", { level: "warn", ...ids });
  else
    opsLog("guardian_residence_party_not_served", { level: "error", severity: "CRITICAL", ...ids });
}

/**
 * THE DOCUMENT'S COUNTRY COMPARED, once an identity row is written (the automatic completion,
 * `identity:record`): when the row has a document country and the tenant's current declaration
 * (`currentDeclaration`) names another, one line, `guardian_residence_differs { level: "warn",
 * tenant, checkId }`, with no country in it. Nothing else: the row is what it would have been, the
 * difference is no reason for a review, and no door reads it. A British passport holder who lives
 * in Texas passes untouched. `tenantId` is spelt as the writer spells it, the spelling the World
 * row is read under.
 */
export function logResidenceDiffers(
  deps: ResidenceDeps,
  world: WorldIdDeps | undefined,
  tenantId: string,
  row: Pick<GuardianIdentityCheck, "checkId" | "documentCountry">,
): void {
  const declaration = currentDeclaration(deps, world, tenantId);
  if (residenceDiffersFromDocument(declaration, row.documentCountry) !== true) return;
  opsLog("guardian_residence_differs", {
    level: "warn",
    tenant: accountTag(tenantId),
    checkId: row.checkId,
  });
}
