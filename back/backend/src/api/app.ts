import { Hono } from "hono";
import { cors } from "hono/cors";
import type { AccessDeps } from "../access/access";
import type { DoolaEnvironment } from "../adapters/doola/types";
import type { AuthVars } from "../auth/middleware";
import { requireAuth, sessionAuthOf } from "../auth/middleware";
import { DEFAULT_FORMATION_FILING_WORKING_DAYS } from "../config/env";
import type { EmailDeps } from "../email/outbox";
import { COMPANY_REUSE_DISCLOSURE, PARK_COPY, SSN_COPY } from "../formation";
import { formedCapReached, formedDoorEnvironment } from "../formation/formedDoor";
import type { FounderDeps } from "../founder/finishSignIn";
import type { FoundingDeps } from "../founding/config";
import type { GuardianResidenceDoorDeps } from "../identity/residenceDoors";
import type { IdentitySessionDeps } from "../identity/sessions";
import type { IdentityDeps } from "../identity/state";
import type { CharterRecordDeps } from "../legalBody/charterRecord";
import type { CustomerCompanyDeps } from "../legalBody/customerCompany";
import type { EvidenceDeps } from "../legalBody/evidence";
import type { GasSeedDeps } from "../legalBody/gasSeed";
import type { GuardianEmailDeps } from "../legalBody/guardianEmail";
import { DEFAULT_LINK_TTL_SECONDS, MAX_SERVED_LINK_TTL_SECONDS } from "../legalBody/link";
import { MIN_SERVED_LINK_TTL_SECONDS } from "../legalBody/linkDoor";
import type { LegalBodyOrderDeps } from "../legalBody/orders";
import type { LegalBodyPotDeps } from "../legalBody/pot";
import type { LegalBodyStatementDeps } from "../legalBody/statements";
import type { LegalTextSet } from "../legalBody/texts/sets";
import type { LegalBodyTreasuryDeps } from "../legalBody/treasury";
import { mountMcpRoute } from "../mcp/transport";
import type { CompanyCheckRepository } from "../persistence/companyCheckRepository";
import type { CompanyDeclarationRepository } from "../persistence/companyDeclarationRepository";
import type { HeaderBearing } from "./callerAddress";
import { apiOnError } from "./errors";
import { mountAgentBookRoutes } from "./routes/agentBook";
import { mountApiKeyRoutes } from "./routes/apiKeys";
import { mountAuthRoutes } from "./routes/auth";
import { mountComplianceRoutes } from "./routes/compliance";
import { mountConnectionRoutes } from "./routes/connection";
import { mountCustomerCompanyRoutes } from "./routes/customerCompanies";
import { mountDocumentRoutes } from "./routes/documents";
import { type DoolaWebhookDeps, mountDoolaWebhookRoutes } from "./routes/doolaWebhook";
import { mountEmailWebhookRoutes } from "./routes/emailWebhook";
import { mountEnsGatewayRoutes } from "./routes/ensGateway";
import { type ExternalRecordDeps, mountExternalRecordRoutes } from "./routes/externalRecord";
import { mountFormationRulesRoutes } from "./routes/formationRules";
import { type FounderDoorDeps, mountFounderRoutes } from "./routes/founder";
import { mountFoundingRoutes } from "./routes/founding";
import { mountGuardianEmailRoutes } from "./routes/guardianEmail";
import {
  mountGuardianNoticeRoutes,
  mountGuardianResidenceRoutes,
} from "./routes/guardianResidence";
import { mountIdentityCheckRoutes } from "./routes/identityCheck";
import { mountJobRoutes } from "./routes/jobs";
import { mountLegalBodyRoutes } from "./routes/legalBodies";
import { mountLegalBodyActFormRoutes } from "./routes/legalBodyActForm";
import { mountLegalBodyCharterRoutes } from "./routes/legalBodyCharter";
import { type GrantNoticeDoorDeps, mountLegalBodyNoticeRoutes } from "./routes/legalBodyNotices";
import { mountLegalBodyOrderRoutes } from "./routes/legalBodyOrders";
import { mountLegalBodyStatementRoutes } from "./routes/legalBodyStatements";
import { mountMetadataRoutes } from "./routes/metadata";
import { mountProtectedRoutes } from "./routes/onboard";
import { mountPasskeyRoutes } from "./routes/passkey";
import { mountPerTxCapRoutes } from "./routes/perTxCap";
import { type PilotCaseDeps, mountPilotCaseRoutes } from "./routes/pilotCases";
import { mountPolicyRoutes } from "./routes/policy";
import { mountProfileRoutes } from "./routes/profile";
import { mountReputationRoutes } from "./routes/reputation";
import { mountRunsRoutes } from "./routes/runs";
import { mountSchemaRoutes } from "./routes/schema";
import {
  type StripeIdentityWebhookDeps,
  mountStripeIdentityWebhookRoutes,
} from "./routes/stripeIdentityWebhook";
import { mountTransparencyRoutes } from "./routes/transparency";
import { mountTreasuryRoutes } from "./routes/treasury";
import { mountTrustPolicyRoutes } from "./routes/trustPolicy";
import { mountVerifyRoutes } from "./routes/verify";
import { mountWorldIdRoutes } from "./routes/worldId";
import { mountX402DemoRoutes } from "./routes/x402Demo";
import type { EntityViewDeps } from "./views";
import { callerAddressWithoutSecret } from "./websiteCaller";

/**
 * Dependencies for the REST API.
 *
 * It EXTENDS `EntityViewDeps` (C8) rather than restating its fields: the same object is handed to
 * `buildMcpServer`, so a view dependency cannot exist on one surface and not the other. Both of
 * those fields are wired on any box that ever formed anything — they are plain SQL over the same
 * database, not part of the `formation` CAPABILITY — because a deployment that has lost its doola
 * credentials must still be able to describe and serve the entities it already filed, rather than
 * report them as unformed.
 */
export interface ApiDeps extends EntityViewDeps {
  /**
   * WHO IS CALLING (`callerAddress.ts`): the one reader of a caller's address, for every limit and
   * count kept per caller: the new accounts a network may open, the founder doors' challenges, the
   * sign-ins that name an organization, the founding applications, the allowance the public lookups
   * and the paid verification share, the notice doors' budget, and the statement read record. Built
   * once where the server starts (`websiteCallerAddress`), over the secret the website signs with.
   * An app a test builds without one reads every caller as a reader with no secret does
   * (`buildApiApp`).
   */
  callerAddress: (c: HeaderBearing) => string;
  /** The FULL document index: the view reads two methods off it, the download route also needs
   *  `findOwned` to re-assert which COMPANY a document belongs to. */
  documents?: import("../persistence/documentIndexRepository").DocumentIndexRepository;
  /** The company store. Wired on any box with a database — like `documents` and `formationSteps`
   *  it is plain SQL, not part of the doola CAPABILITY, because a box that has lost its
   *  credentials must still describe the filings it already made. */
  companies?: import("../persistence/companyRepository").CompanyRepository;
  /**
   * What a customer's own company is described by: its declaration and the operator's checks.
   * Wired on every deployment, like `companies` and for the same reason: plain SQL over the same
   * database, so a customer's company keeps its view when the legal-body feature is switched off.
   * The company views read it for customer companies only.
   *
   * `hasLinkedLegalBody` answers whether one of the company's legal bodies is linked. It is wired
   * only where the legal-body feature is on, and the payment doors read it: a customer company is
   * quoted and settled only once one of its legal bodies is linked, so without it, never.
   */
  customerFacts?: {
    declarations: CompanyDeclarationRepository;
    checks: CompanyCheckRepository;
    hasLinkedLegalBody?: (companyId: string) => boolean;
    /** Whether a declaration made under this wording version takes an order on this deployment:
     *  `declarationAccepted` of the pair served. The company views read it. */
    declarationAccepted?: (wordingVersion: string) => boolean;
  };
  /**
   * The customer company DOORS (declare, abandon, upload evidence). Present only where
   * `customerDoorsEnabled(cfg)`: the legal-body factory is set and, on a production deployment, the
   * deployment charges. Absent, the doors are not mounted at all.
   *
   * Its `documents` and `docStore` are the SAME instances as the `documents` and `docStore` of these
   * deps: an upload is written through them and downloaded through the document routes, which read
   * those.
   */
  customerCompanies?: CustomerCompanyDeps & EvidenceDeps;
  /**
   * The legal-body order doors (order, list, read, read the agreement, abandon). Present only
   * where the legal-body feature is on: the factory set, and with it the controller every call to
   * it is relayed through. Absent, the doors are not mounted and their prefix is not protected, so
   * every one of them is a 404.
   */
  legalBodyOrders?: LegalBodyOrderDeps;
  /**
   * The gas seed's door, beside the order doors and mounted with them: present wherever
   * `legalBodyOrders` is, and its `orders` is that same object (the composition root builds both).
   * Its amount is 0, and the door answers 409 `gas_seed_disabled`, unless the deployment sets one.
   */
  legalBodyGasSeed?: GasSeedDeps;
  /**
   * The treasury of record: the record of what each linked body's guardian declared about the
   * wallet its agent pays from, and the registry a declaration is checked against. Its door is
   * mounted beside the order doors, and only with them; the two public lookup answers read its
   * record for the `treasury` block they serve beside a signed statement. Absent, the door is a 404
   * and every such block is null.
   */
  legalBodyTreasury?: LegalBodyTreasuryDeps;
  /**
   * The company's pot: the guardian's notes of a linked body's pot, the registry and the chain a
   * note is checked against, and whether this process offers the pot now (its seven contracts'
   * code verified, `potOffer.ts`). Its doors (the note, its read, and taking it off the record) are
   * mounted beside the order doors, and only with them; they answer `pot_not_offered` while it is
   * not offered. Absent (a chain with no pot table), the doors are a 404.
   * `/config.legalBodies.pot` is whether they answer. The agent's two MCP tools (`get_pot`,
   * `prepare_pot_take`) run over the same object, under the same flag.
   */
  legalBodyPot?: LegalBodyPotDeps;
  /**
   * The Guardian's recorded email address, where the notice sent before a grant is served for
   * signature goes, and the parties a formed company's address is proposed from. Its two doors
   * (`GET` and `PUT /guardian-email`) are mounted beside the order doors, over their deps, and only
   * with them, under a session protection of their own. Absent, both are a 404.
   */
  legalBodyGuardianEmail?: GuardianEmailDeps;
  /**
   * The three doors of the link in a notice to the Guardian's recorded email address (read,
   * cancel, report, `/legal-body-notices/*`): over the order doors' deps and the notices' links,
   * with a budget of their own by caller address. Public, outside the session protection, as the
   * token after the link's `#` is their one credential. Wired wherever the order doors are; absent,
   * the three are a 404.
   */
  legalBodyNotices?: GrantNoticeDoorDeps;
  webOrigin: string;
  nonceStore: import("../auth/nonceStore").NonceStore;
  /**
   * The accounts and their wallets (`accountRepository.ts`): `POST /auth/verify` finds the
   * account of the wallet that signs in, or opens one, and a session counts only while its wallet
   * is a current wallet of its account.
   */
  accounts: import("../persistence/accountRepository").AccountRepository;
  /** The sessions (`sessionStore.ts`): one row per sign-in, ended at `POST /auth/sign-out`. */
  sessions: import("../persistence/sessionStore").SessionStore;
  /**
   * The new accounts a network may open (`newAccountLimiter`, `src/auth/accountLimiter.ts`): false
   * when the caller's key has no token left. Asked only for a wallet no account holds.
   */
  newAccountLimiter: (caller: string) => boolean;
  /**
   * The founders' Face ID sign-in: its rows, and Turnkey where it is configured. Wired on every box,
   * because `POST /auth/verify` asks it about every wallet (`founderSignInCheck`); absent (a test
   * app), a wallet signs in by its account alone.
   */
  founder?: FounderDeps;
  /** The doors of the sign-up, `/founder/*`, beside `founder`. Present only where guardian accounts
   *  are on; absent, every one of them is a 404. */
  founderDoors?: FounderDoorDeps;
  /**
   * The funnel's "signed in" stage: `POST /auth/verify` records an account's first sign-in here.
   * Wired on every box with a database; absent (a test app), a sign-in records nothing.
   */
  tenantFirstSeen?: import("../persistence/tenantFirstSeenRepository").TenantFirstSeenRepository;
  /**
   * The funnel's "statement reads" stage: the by-agent route records each read of a body's
   * statement here, its caller kept only as a hash salted with `salt` (FUNNEL_SALT). Present only
   * where FUNNEL_SALT is set: without the salt no read is recorded at all.
   */
  statementReads?: {
    repo: import("../persistence/statementReadRepository").StatementReadRepository;
    salt: string;
    /** The route's once-a-minute lines (a failed write, a dropped one). The composition root
     *  hands the same object to the shutdown, which prints any count they still hold; absent, the
     *  route makes its own. */
    lines?: import("./routes/legalBodyStatements").StatementReadLines;
  };
  siweDomain: string;
  chainId: number;
  /**
   * The ERC-8004 identity registry an agent id lives in, from `cfg.identityRegistry`.
   *
   * Beside `chainId` and NOT inside `ens`, deliberately (design Component 5): the ENS gateway is
   * an optional capability, and reading the registry off it would leave a paying buyer of
   * `/verify` holding an `agentId` with no registry to resolve it in on every deployment that
   * never configured a gateway. The registry is a fact about this chain, not about ENS.
   */
  identityRegistry: import("../types").Address;
  jwtSecret: string;
  jwtTtlSec: number;
  /** Audit fix C: the platform/manager account address (Factory owner + setAgentWallet caller,
   *  see `managerAccount`). Force-set into `roles.manager` on onboarding so an agent-first caller
   *  never needs to know or guess it — a wrong guess would burn the entity name on bind failure. */
  platformManagerAddress: string;
  /** Address the ENS apex resolves to, ALREADY checksum-normalized. REQUIRED so the resolution is
   *  decided in exactly one place (main.ts: ENS_APEX_RESOLVES_TO ?? the signing key) — a second
   *  fallback here defaulted to `platformManagerAddress`, which in controller mode is the
   *  CONTROLLER CONTRACT: the exact address the NoviController design (§5) says the apex must never
   *  inherit by accident. Normalizing here (once) keeps it off the gateway's per-request path. */
  ensApexAddress: string;
  /** Injectable clock (ms) for tests; defaults to Date.now. */
  now?: () => number;
  repo: import("../persistence/entityRepository").EntityRepository;
  docStore: import("../persistence/documentStore").DocumentStore;
  runner: import("../workflow/runner").OnboardingRunner;
  passkeyRpId: string;
  apiKeys: import("../persistence/apiKeyStore").ApiKeyStore;
  passkeys: import("../persistence/passkeyStore").PasskeyStore;
  challenges: import("../persistence/challengeStore").ChallengeStore;
  /** The job ROWS — always wired: reading jobs already recorded needs SQLite and no key. */
  jobs: import("../jobs/jobRepository").JobRepository;
  /** The three below are the job CLIENT half, optional exactly like `pocketFunding`: present iff
   *  `JOB_CLIENT_PRIVATE_KEY` is configured, because the client creates the job and funds the
   *  escrow and there is no other identity that may stand in for it. Absent -> POST
   *  /entities/:id/jobs answers 503 naming the var, while the read-only job routes keep working. */
  jobRunner?: import("../jobs/jobRunner").JobRunner;
  jobClientAddress?: string;
  jobEvaluatorAddress?: string;
  /** Get one job's escrow back (`jobs/refund.ts`) — the same optional half: a refund is a
   *  transaction, so with no job client key there is no key to send it with. */
  refundJob?: (jobKey: string) => Promise<import("../jobs/refund").RecoverOutcome>;
  /** Audit fix A: caps on run_job to stop an earn-capability agent from draining the platform's
   *  job-funding wallet via a loop of large-budget or many-in-flight jobs. */
  maxJobBudget: bigint;
  maxInflightJobsPerTenant: number;
  arc: import("../adapters/arc/arcAdapter").ArcAdapter;
  agentRuns: import("../persistence/agentRunStore").AgentRunStore;
  mcpPublicUrl: string;
  /** This API's own public origin (PUBLIC_API_URL), for links a stranger's x402 client is given:
   *  the paid check's quote names its address on it. Absent, the request's own URL is used. */
  publicApiUrl?: string;
  /** Tier-0 custody: the platform default for new agents ("turnkey" until P4) + whether circle
   *  provisioning is configured on this deployment (credentials + wallet set). The /onboard
   *  route and the MCP onboard_agent tool refuse a circle request when unavailable. */
  walletProviderDefault: "turnkey" | "circle";
  circleCustodyAvailable: boolean;
  /** Mirror flag for turnkey: false on deployments (e.g. mainnet) that ship no Turnkey config. */
  turnkeyCustodyAvailable: boolean;
  /** Whether this deployment has the full-product factory (FACTORY_ADDRESS). False on a
   *  Minimal-only box: POST /onboard refuses before any claim, and the MCP onboard_agent tool is
   *  not registered, because the entity it would create can never reach the chain and a failed
   *  entity row stops every later boot. */
  fullProductAvailable: boolean;
  /** doola formation (design §2). ONE optional object, not a bag of parallel flags: an
   *  "available" boolean and an environment that could disagree is exactly the drift the honesty
   *  invariant forbids, so availability is DERIVED from the object's presence at the route.
   *  Optional so every existing caller — and every credential-less deployment — builds unchanged;
   *  absent reads as "no formation on this box".
   *
   *  `required` joins it in PR 2, together with the door gate that enforces it: advertising a
   *  requirement nothing enforces would be a claim the deployment cannot keep. The repositories
   *  travel in here too, so a deployment that forms nothing has no PII surface at all — the
   *  route and the tool are gated on this one object's presence. */
  formation?: {
    environment: DoolaEnvironment;
    required: boolean;
    /** Refuse real PII and file with the labeled sandbox fixture instead (§3, audit H7). */
    sandboxSyntheticPii: boolean;
    maxPerTenant: number;
    dailyCeiling: number;
    /** FORMATION_MAX_AGENTS_PER_COMPANY. Each attached agent is an anchor sequence per late fact,
     *  sponsored on-chain through its own timelock, so the fan-out has to be bounded. */
    maxAgentsPerCompany: number;
    parties: import("../persistence/formationPartyRepository").FormationPartyRepository;
    requests: import("../persistence/formationRepository").FormationRepository;
    /** The company store again, non-optional here: a deployment that FORMS must be able to mint
     *  and read companies, where a deployment that merely describes old ones need not. */
    companies: import("../persistence/companyRepository").CompanyRepository;
    /** The deployment's pin, copied onto every company this box mints. */
    pin: { provider: string; environment: DoolaEnvironment };
    /**
     * The compliance-calendar reader — the FIRST consumption of `getComplianceCalendar` (§7).
     *
     * Narrowed to the ONE method at the seam, so this dependency cannot become a general-purpose
     * doola handle sitting on the API deps. It lives under `formation` because reading it needs
     * the credentials, and it is optional so every existing test wiring builds unchanged; absent
     * reads as "this box cannot ask", which the route answers 503 to rather than pretending the
     * calendar is empty.
     */
    compliance?: import("./routes/compliance").ComplianceReader;
    /**
     * The `createCompany` dependency set, built ONCE by the composition root (§7).
     *
     * REST `POST /companies`, MCP `create_company` and the A1 onboard shim all call the same
     * domain function, and each of them used to assemble this object for itself — complete with
     * its own fallbacks for limits the config already defaults. Only `transaction` is supplied
     * per call site, because that is the only thing that legitimately differs.
     */
    companyDeps: Omit<import("../formation/company").CreateCompanyDeps, "transaction">;
    /**
     * FORMATION PAYMENTS (§6) — present on EVERY deployment, with `required` inside it as the
     * switch (finding B8).
     *
     * It carries the payment repository, the fee, the Ledger revenue address and (only where the
     * box charges) the USDC domain READ AND PINNED at boot, so the quote route, the settle route
     * and the sweeper all build the same message from the same facts. Optional in the TYPE so
     * every existing test wiring builds unchanged; the composition root always supplies it, which
     * is what keeps a payment already taken readable after the flag is rolled back.
     */
    payment?: import("../formation/payment").FormationPaymentConfig;
    /**
     * The fee in whole USDC, served on `/config` WHETHER OR NOT this deployment charges.
     *
     * Separate from `payment.feeUsdc` above, and that separation is the point: during the beta
     * nothing quotes, but the wizard still says "included during the beta, normally $399" — and
     * that number has to come from the box that would charge it, not from the browser bundle, or
     * the sentence on screen drifts from the price the backend would actually quote.
     *
     * REQUIRED, not optional: a deployment that forms companies has a price for doing so even
     * when it is not collecting it, and an optional field here would let a wiring omit it and
     * serve `null` — which the wizard renders as a beta sentence with no number, silently.
     */
    feeUsdc: number;
    /**
     * The EXECUTOR — the platform EOA that submits the guardian's authorization, and the clients
     * it needs. Present with `payment` and absent without it, so a box that does not charge has
     * no settle path wired at all rather than one that would refuse at the last moment.
     */
    paymentExecutor?: import("../payments/formationSettle").FormationExecutorDeps;
    /**
     * FORMATION_FILING_WORKING_DAYS: what the formed door's waiting screen says a filing usually
     * takes, served on `/config.legalBodies.filingWorkingDays`. Absent reads as
     * DEFAULT_FORMATION_FILING_WORKING_DAYS, the setting's own default.
     */
    filingWorkingDays?: number;
  };

  /**
   * The inbound doola webhook receiver (design §6). Present only where the doola block is
   * configured — a credential-less deployment has NO such route, which is the honest answer for a
   * box that could not verify a signature if one arrived.
   *
   * Separate from `formation` above on purpose: `formation` is the DOOR capability (quotas, PII
   * intake, the required-flag), while this is the inbound channel and its secrets. A box could in
   * principle receive events for entities it no longer files for, and conflating the two would
   * make that unrepresentable.
   */
  doola?: DoolaWebhookDeps;
  linkCodes: import("../persistence/linkCodeStore").LinkCodeStore;
  /** Per-entity payment service (status/pay), used by the MCP treasury_status/pay tools. Optional
   *  so deployments without POCKET_MASTER_SEED configured still build; the tools then return
   *  "payments unavailable" instead of throwing. */
  payments?: import("../payments/entityPayment").EntityPaymentService;
  /** Explicit treasury->pocket Gateway top-up (fund_pocket tool/route). Optional for the same
   *  reason as `payments`: deployments without POCKET_MASTER_SEED/Turnkey configured still build,
   *  and the tool/route then report "unavailable" instead of throwing. */
  pocketFunding?: import("../payments/pocketFunding").PocketFundingFn;
  /** Optional flag-gated x402 demo seller (Leg 3 smoke target). Present only when
   *  ENABLE_X402_DEMO is set; absent -> route not mounted (404). */
  x402Demo?: import("./routes/x402Demo").X402DemoDeps;
  /** Optional ENS CCIP-Read gateway (serves `*.<parent>.eth` records). Present only when
   *  ENS_GATEWAY_SIGNER_KEY is set; absent -> route not mounted (404). */
  ens?: import("./routes/ensGateway").EnsGatewayDeps;
  /** Optional World ID guardian gate (proof-of-personhood). Present only when the WORLD_*
   *  portal credentials are set; absent -> routes not mounted and onboarding is ungated. */
  worldId?: import("./routes/worldId").WorldIdDeps;
  /**
   * The guardian identity record (who the guardian is; World ID proves one real person). Present
   * wherever the PII key is set, since the names of record are encrypted under it; absent on a box
   * without the key (the testnet box), where `/world-id/me` answers the block with state `none`
   * and `assertIdentityVerified` refuses a production door with `identity_unavailable`.
   */
  identity?: IdentityDeps;
  /**
   * The door checks of company names and wallets (`screening/wiring.ts`): the same object every
   * gated door reads, built once by the composition root. `/world-id/me` answers the account's
   * hold from it in its `review` block, the state only. Absent (a test app), the block reads
   * `none`; on a sandbox with the test switch off it reads `none` whatever the table says.
   */
  screening?: import("../screening/wiring").ScreeningDeps;
  /**
   * The email system: the outbox every email is enqueued to, the sender its delivery job sends
   * with, and what every email is built with (the link base, the postal address, the marketing
   * segment). Present only where `cfg.email` is, which is only where PUBLIC_APP_URL is set; absent
   * on a box that configures no email (the testnet box), which then sends nothing.
   */
  email?: EmailDeps;
  /**
   * The automatic identity check (the guardian's identity step in the browser): the session
   * service, its provider and its screener. Present only where the provider's block is configured.
   * Its `identity` must be the record above, the same object, so that a check it completes is the
   * one `/world-id/me` and the gate read. Absent, the three `/identity-check` routes answer 404
   * `identity_check_not_offered`, `/config.legalBodies.identityCheckAutomatic` is false, and the
   * record is written by the operator's commands alone.
   */
  identityCheck?: IdentitySessionDeps;
  /**
   * Where the Guardian lives: the Guardian's declarations, the World deps and the identity record
   * they are read with, the pair's needs and the switch that decide whether anything is asked, and
   * the blocked set the identity record reads. Wired on every deployment: where nothing is asked,
   * `GET /guardian-residence` says so and `POST` answers 409 `residence_not_asked`. Its two doors
   * are mounted under a session protection of their own, and the notice's public door
   * (`GET /legal-bodies/texts/guardian-notice`) beside the act form's. Absent (a test app), all
   * three are a 404.
   */
  guardianResidence?: GuardianResidenceDoorDeps;
  /**
   * The Stripe Identity webhook's signing secrets (`cfg.stripeIdentity`) and this deployment's
   * environment, which must be the identity check's. The route is mounted only where this and
   * `identityCheck` are both set; the secrets are revealed only for the HMAC.
   */
  stripeIdentity?: StripeIdentityWebhookDeps;
  /**
   * The access list (`src/access/access.ts`), with `required`, the ACCESS_LIST_REQUIRED switch:
   * built once by the composition root and handed, as this same object, to every mounted door that
   * holds its gate (`assertAccessWired` refuses to build the app otherwise). Where it is not
   * required or absent, a production deployment never offers the formed door
   * (`/config.legalBodies.formedDoor` reads `hidden`), as the create door refuses it.
   */
  access?: AccessDeps;
  /** AgentBook (design 2026-08-25 v3). Present wherever the World Chain READ config is, which is
   *  everywhere — reading "is this agent human-backed?" needs nothing but an RPC URL. Its
   *  `registrar` is the optional WRITE half, present iff `canRegisterAgentBook(cfg)`; that
   *  predicate is the single definition, and `/config` plus the write routes' 503 are both
   *  projections of it, so the boot gate and what we advertise cannot drift. */
  agentBook?: import("./routes/agentBook").AgentBookDeps;
  /**
   * The public legal-body lookup (design 2026-09-10 D3). Optional, like every other capability
   * here: absent, `GET /legal-bodies/:address` is not mounted at all, which is the honest answer
   * for a deployment that cannot ask the chain — and it keeps every existing wiring (and every
   * credential-less test app) building unchanged.
   *
   * It carries the SAME resolver instance the buyer dial and the `legal-bodies-only` seller
   * policy hold (D1), so a suspension means one thing on every surface.
   */
  legalBody?: import("./routes/legalBodies").LegalBodyLookupDeps;
  /**
   * The public legal-body STATEMENT: `GET /legal-bodies/by-agent/:agentId`, and the lookup's
   * answer for a Minimal legal body by address. Present only where the legal-body feature is on
   * (the factory and the controller) AND the attestation key is set. Absent, the by-agent route is
   * not mounted (404) and the lookup answers exactly as it does without it.
   *
   * Its `readBudget` is the lookup's shared read budget, the same instance, and both routes draw
   * on the one per-client limiter of these deps.
   */
  legalBodyStatements?: LegalBodyStatementDeps;
  /**
   * The Charter in the public record: the record the two public lookups read for the `charter`
   * block they serve beside a signed statement, and the Charter's text door reads. Built wherever
   * `legalBodyStatements` is. Absent, no answer carries the key, and neither the door nor the
   * form's address is mounted.
   */
  legalBodyCharter?: CharterRecordDeps;
  /**
   * The dispute pilot's cases, public and read only: `GET /pilot/cases` and
   * `GET /pilot/cases/:caseId`. Present only on a box with the pilot block or the Kleros block;
   * absent, neither route is mounted (404).
   */
  pilotCases?: PilotCaseDeps;
  /**
   * The Hedera rail (design 2026-09-10). Present exactly when `HEDERA_ENABLED` produced a whole
   * `cfg.hedera` block; absent, the three MCP tools are NOT REGISTERED at all — not registered
   * and refusing, which would still advertise a capability this deployment does not have.
   */
  hedera?: import("../hedera/policy").HederaDeps;
  /**
   * The external track record on the guardian's settings screen (design 2026-10-23). Present only
   * where `cfg.externalRecord` is configured (testnet only); absent, the route is not mounted
   * (404) and `/config.externalRecord.available` is false, so the card never renders.
   */
  externalRecord?: ExternalRecordDeps;
  /**
   * Founding 5 applications. Always wired on the API process (it is a table and a form, not a
   * chain capability). Absent in tests that build an app without it, in which case the routes
   * are not mounted.
   */
  founding?: FoundingDeps;
  /** S2 standing-float-ceiling reads for GET /entities/:id/treasury (dashboard). `read` is the same
   *  wiring as entityPayment.status()'s `standing` (payments/standingExposure.ts#buildReadExposure);
   *  `ceilingAtomic` is the configured MAX_POCKET_FLOAT_USDC, atomic USDC string. Optional for the
   *  same reason as `payments`: absent when POCKET_MASTER_SEED isn't configured, in which case the
   *  route reports zeroed standing. */
  standingExposure?: {
    read: (
      entity: import("../types").EntityRecord,
    ) => Promise<import("../payments/standingExposure").StandingExposure>;
    ceilingAtomic: string;
  };
}

/**
 * What `/config` says about legal bodies on customer-owned identities: whether this deployment
 * offers them, and the facts a client needs before sign-in to follow an order to its link.
 *
 * Every field is a projection of the deps that mount the doors, so the answer cannot offer a door
 * that is not there. Public facts only: the chain id, and the identity registry and the factory,
 * which every manifest and signed statement already carries; one price, what a declared company
 * costs; and no key, no URL, no attestor.
 */
export type LegalBodyConfig =
  | { available: false }
  | {
      available: true;
      /** The customer company doors (declare, abandon, upload evidence) are mounted. */
      declarations: boolean;
      /** The public statement by agent is mounted: it needs the attestation key. */
      statements: boolean;
      environment: "sandbox" | "production";
      chainId: number;
      identityRegistry: import("../types").Address;
      factory: import("../types").Address;
      /** The gas seed's amount is above zero. */
      gasSeedOffered: boolean;
      /** A new customer company lands `draft` and owes a payment. */
      paymentRequired: boolean;
      /**
       * What a declared company costs, in whole USDC: the fee its quote asks, read from the
       * payment config the quote reads. Null where no price is set, and where this deployment
       * has no payment config. Served whether or not the deployment charges: `paymentRequired`
       * says whether it is owed.
       */
      declaredCompanyFeeUsdc: number | null;
      /** The guardian must pass the identity check before a door files: on production only. */
      identityRequired: boolean;
      /**
       * The identity check runs automatically on this deployment (its provider is configured): the
       * web app offers the identity step rather than leaving the record to an operator. Required on
       * production (`identityRequired`); on a sandbox it is offered as a test, and the gate stays
       * skipped.
       */
      identityCheckAutomatic: boolean;
      /**
       * The access list is required on this deployment: only an account on it starts anything,
       * and every other account is answered `access_by_invitation`. Readable before sign-in, so
       * the web app can say which wallet to sign in with.
       */
      accessListRequired: boolean;
      /**
       * The company's pot is offered: its doors are mounted and this process has verified the code
       * of its seven contracts. The web app offers nothing of the pot unless this is true.
       */
      pot: boolean;
      /**
       * Whether the web app shows the door that forms a company through doola: `offered`;
       * `cap_reached`, when the deployment has taken all the formed companies it takes and every
       * other gate holds; `hidden` otherwise. See `formedDoorOf`.
       */
      formedDoor: FormedDoor;
      /** How many working days the formed door's waiting screen says a filing usually takes. */
      filingWorkingDays: number;
      /** The link window a client may ask for, in seconds, counted from the chain's clock. */
      linkTtl: { min: number; max: number; default: number };
    };

/** The three words `/config.legalBodies.formedDoor` answers. */
export type FormedDoor = "offered" | "cap_reached" | "hidden";

/** What the formed door's answer reads off the deps. */
type FormedDoorDeps = Pick<ApiDeps, "formation" | "identity" | "access">;

/**
 * Whether the formed door is offered on a deployment of this legal-body environment.
 *
 * The door's environment is `formedDoorEnvironment` of doola's pin and this one, the rule
 * `createCompany` applies: production when either is. Under sandbox it is offered wherever doola
 * and World ID are both configured: the door's first gate is a real human (`assertRealHuman`), so
 * on a box without World every create answers 503. It reads the World deps the create door is
 * given (`formation.companyDeps.world`), so the two cannot disagree. Under production it is offered
 * only when every gate holds: doola pinned to production, a deployment that charges, both texts
 * of the pair the order doors serve (`texts`) approved, the guardian identity record wired, the
 * access list required, and the formed legal-body companies below the total cap (World is a boot
 * invariant of production formation).
 * It reads `cap_reached` when the cap is the only gate that fails, and `hidden` otherwise. The
 * cap is `formedCapReached` over the create door's own deps (`companyDeps.companies` and
 * `companyDeps.maxTotal`, FORMATION_MAX_TOTAL), the rule and the figure `createCompany` refuses
 * by, read last and only under production: a sandbox is never capped.
 */
function formedDoorOf(
  deps: FormedDoorDeps,
  environment: "sandbox" | "production",
  texts: LegalTextSet,
): FormedDoor {
  const formation = deps.formation;
  const door = formedDoorEnvironment(formation?.pin.environment ?? environment, environment);
  if (door === "sandbox") return formation?.companyDeps.world ? "offered" : "hidden";
  const gated =
    formation !== undefined &&
    formation.pin.environment === "production" &&
    formation.payment?.required === true &&
    texts.agreement.text.status === "approved" &&
    texts.declaration.status === "approved" &&
    deps.identity !== undefined &&
    deps.access?.required === true;
  if (!gated) return "hidden";
  const create = formation.companyDeps;
  return formedCapReached(create.companies, create.maxTotal, door) ? "cap_reached" : "offered";
}

/** The `/config.legalBodies` answer of these deps. */
export function legalBodyConfigOf(
  deps: Pick<
    ApiDeps,
    | "legalBodyOrders"
    | "customerCompanies"
    | "legalBodyStatements"
    | "legalBodyGasSeed"
    | "identityCheck"
    | "legalBodyPot"
  > &
    FormedDoorDeps,
): LegalBodyConfig {
  const orders = deps.legalBodyOrders;
  if (!orders) return { available: false };
  // The fee the declared company's quote asks (`feeAtomicFor`), in the whole USDC the quote
  // shows (`quoteOf`): one source, one conversion.
  const declaredFee = deps.formation?.payment?.byoFeeAtomic;
  return {
    available: true,
    declarations: Boolean(deps.customerCompanies),
    statements: Boolean(deps.legalBodyStatements),
    environment: orders.environment,
    chainId: orders.deployment.chainId,
    identityRegistry: orders.identityRegistry,
    factory: orders.deployment.factory,
    gasSeedOffered: (deps.legalBodyGasSeed?.amountWei ?? 0n) > 0n,
    paymentRequired: deps.customerCompanies?.paymentRequired ?? false,
    declaredCompanyFeeUsdc: declaredFee === undefined ? null : Number(declaredFee / 1_000_000n),
    identityRequired: orders.environment === "production",
    identityCheckAutomatic: deps.identityCheck !== undefined,
    accessListRequired: deps.access?.required === true,
    // Read on every answer: the flag turns on once the check resolves, and never before.
    pot: deps.legalBodyPot?.offered() === true,
    formedDoor: formedDoorOf(deps, orders.environment, orders.texts),
    filingWorkingDays: deps.formation?.filingWorkingDays ?? DEFAULT_FORMATION_FILING_WORKING_DAYS,
    linkTtl: {
      min: Number(MIN_SERVED_LINK_TTL_SECONDS),
      max: Number(MAX_SERVED_LINK_TTL_SECONDS),
      default: Number(DEFAULT_LINK_TTL_SECONDS),
    },
  };
}

/** Where the access list is on, the app's or a mounted door's, every mounted door that holds its
 *  gate was built with the app's own list: throws otherwise, naming the door, so a wiring slip
 *  cannot leave a door open, nor a list the app does not hold go unseen. */
function assertAccessWired(
  deps: Pick<
    ApiDeps,
    "access" | "customerCompanies" | "legalBodyOrders" | "formation" | "identityCheck"
  >,
): void {
  // Each door that holds the gate, by name, with the list it was built with; an absent door is
  // not mounted and asks nothing.
  const doors: [name: string, door: { access?: AccessDeps } | undefined][] = [
    ["customerCompanies", deps.customerCompanies],
    ["legalBodyOrders", deps.legalBodyOrders],
    ["formation.companyDeps", deps.formation?.companyDeps],
    ["identityCheck", deps.identityCheck],
  ];
  for (const [name, door] of doors) {
    if (door === undefined || door.access === deps.access) continue;
    if (deps.access?.required === true || door.access?.required === true)
      throw new Error(
        `access list: the list is required, and the door ${name} was built without this list`,
      );
  }
}

/** Build the wizard REST API app: CORS + error envelope + /healthz. Routes mounted by later tasks. */
export function buildApiApp(deps: ApiDeps) {
  assertAccessWired(deps);
  // An app a test builds without a reader of who is calling gets one that holds no secret: every
  // caller is then the address the reverse proxy wrote, and no line is written. It is set on the
  // object itself, so every mount and the MCP server read the one object (`createClientLimiter`
  // keeps one limiter per such object, and that limiter keys its buckets by the caller's address
  // this reader gives). The API's start always hands its own (`main.ts`).
  deps.callerAddress ??= callerAddressWithoutSecret;
  const app = new Hono<{ Variables: AuthVars }>();
  app.use(
    "*",
    cors({
      origin: (_origin, c) =>
        c.req.path.startsWith("/metadata/") ||
        c.req.path.startsWith("/ensgateway") ||
        c.req.path === "/transparency" ||
        // The legal-body lookup (D3): a seller's own page, on a domain we will never know, has to
        // be able to ask. Same class of surface as `/transparency` — it publishes nothing that is
        // not already on it.
        c.req.path.startsWith("/legal-bodies/") ||
        // The pilot's cases, read by a page that may sit on another origin: test data that is
        // public on purpose, read only, with no credential.
        c.req.path === "/pilot/cases" ||
        c.req.path.startsWith("/pilot/cases/") ||
        // The link in a notice to the Guardian's recorded email address: its three doors take no
        // session and no cookie, only the token in the body, so any origin may ask, as for the
        // lookups, and the page works from whatever host the website is served on.
        c.req.path.startsWith("/legal-body-notices/")
          ? "*"
          : deps.webOrigin,
      allowHeaders: ["authorization", "content-type"],
    }),
  );
  app.onError(apiOnError);
  app.get("/healthz", (c) => c.json({ ok: true }));
  // Public deployment capabilities (Tier-0 P4). The wizard reads this BEFORE auth so it can
  // preselect the platform's custody default and refuse to offer an option this deployment
  // cannot serve — without it, a UI defaulting to `circle` would 400 at submit on every
  // credential-less deployment (local dev, contributors, self-hosts). Booleans only: no
  // secrets, no addresses, nothing a caller couldn't learn by attempting an onboard.
  // The `legalBodies` section departs from this on purpose: it carries the chain id and two public
  // contract addresses, the identity registry and the factory, which every manifest and signed
  // statement already carries, and otherwise only booleans, the environment and the link window;
  // one price, what a declared company costs; and no key, no URL, no attestor.
  app.get("/config", (c) =>
    c.json({
      walletProviderDefault: deps.walletProviderDefault,
      circleCustodyAvailable: deps.circleCustodyAvailable,
      turnkeyCustodyAvailable: deps.turnkeyCustodyAvailable,
      // False on a Minimal-only deployment: the wizard must not offer full-product onboarding,
      // which this box refuses at the door.
      fullProductAvailable: deps.fullProductAvailable,
      // Formation (design §2). Both fields are projections of ONE dep, so "available with no
      // environment" — a sandbox filing renderable without its "demo" qualifier — is not a state
      // this route can produce. The wizard labels a sandbox filing amber off this value.
      formationAvailable: Boolean(deps.formation),
      formationEnvironment: deps.formation?.environment ?? null,
      // Whether onboard will REFUSE without a companyId. The wizard needs it to know whether the
      // legal-body phase is a step or an option. (It said "without a partyId" until A3 removed
      // the shim; the FLAG is unchanged, what satisfies it is now a company handle.)
      formationRequired: Boolean(deps.formation?.required),
      /**
       * PAYMENTS (§6.8) — the second deliberate departure from this route's booleans-only rule,
       * and the same one `formationCopy` makes: public PRICING.
       *
       * The wizard needs both before auth: `formationPaymentRequired` decides whether the payment
       * step exists at all, and `formationFeeUsdc` is the number in the beta sentence
       * ("included during the beta, normally $399") on every deployment where it is FALSE. A fee
       * bundled into the browser build would drift from the fee the backend actually quotes,
       * silently, which is the same failure `formationCopy` exists to prevent. The declared
       * company's price is served for the same reason, in `legalBodies.declaredCompanyFeeUsdc`,
       * beside the flag that says whether it is owed.
       *
       * ⚠ The REVENUE ADDRESS stays off this route. It is not secret, but this document is public
       * and unauthenticated, and the payee belongs on the QUOTE — which is authenticated, and
       * carries it as `payTo` beside the exact amount and nonce it is bound to.
       */
      formationPaymentRequired: Boolean(deps.formation?.payment?.required),
      formationFeeUsdc: deps.formation?.feeUsdc ?? null,
      /**
       * PRODUCT COPY the wizard and the Companies section render verbatim (§7) — a deliberate
       * departure from this route's booleans-only rule, and the same one §6.7 makes for the fee.
       *
       * Every sentence in here makes a CLAIM about what this system does: that an SSN is deleted
       * when the company id is recorded, that one edit buys one retry, that two agents sharing a
       * company are publicly linkable. A claim that lives in the browser bundle drifts from the
       * code that keeps it — silently, and in the direction of the older promise. Serving it from
       * the box that implements the behaviour is what keeps the two together.
       *
       * Public-safe by inspection: three constants of prose, no addresses, no prices, no
       * per-tenant anything. The revenue address stays off this route (§6.7) and so does
       * everything else that is not a capability or a sentence about one.
       */
      formationCopy: { ssn: SSN_COPY, park: PARK_COPY, reuseDisclosure: COMPANY_REUSE_DISCLOSURE },
      // Whether this deployment can WRITE an AgentBook registration — the REGISTRAR, not the
      // deps object, because the read side is wired everywhere and only the write side needs a
      // funded submitter key. Without it the dashboard still RENDERS the vouch button, disabled
      // and carrying the reason — a control that quietly disappears reads as a missing feature,
      // while a box with no key must not take the guardian through the whole World App flow and
      // then have nothing to broadcast.
      agentBookRegistrationAvailable: Boolean(deps.agentBook?.registrar),
      // Whether and how this deployment offers legal bodies on customer-owned identities: a
      // client learns the chain, the registry, the factory and the link window from here rather
      // than from its own build. See `legalBodyConfigOf`.
      legalBodies: legalBodyConfigOf(deps),
      // Whether the settings screen shows the external track record, and the provider's one word
      // for it. A boolean and a public name, within this route's rule: the poster, the tags and
      // the record API stay on the box.
      externalRecord: {
        available: Boolean(deps.externalRecord),
        providerName: deps.externalRecord?.providerName ?? null,
      },
    }),
  );
  mountSchemaRoutes(app);
  // Public, like `/schema` and for the same reason: a build-time reference table the wizard's
  // create-company form reads, carrying nothing about this deployment. See the route for why it
  // is not a `/config` field.
  mountFormationRulesRoutes(app);
  // PUBLIC, and necessarily so: doola authenticates with an HMAC over the body, not with our JWT.
  // Mounted BEFORE the /entities auth middleware for the same reason every other public route is,
  // and gated on the credentials that make verification possible at all.
  if (deps.doola) mountDoolaWebhookRoutes(app, { ...deps, doola: deps.doola });
  // PUBLIC for the same reason: the email provider signs its delivery events (Svix), and the
  // signature is the authentication. Mounted only where the email system is wired with the
  // provider's sender, which is what carries the webhook secret: a console box has no secret (the
  // boot refuses one there) and a box with no email system (the testnet box) has neither, so on
  // both the path is not mounted and answers 404.
  if (deps.email?.webhookSecret)
    mountEmailWebhookRoutes(
      app,
      { ...deps.email, webhookSecret: deps.email.webhookSecret },
      deps.now ?? Date.now,
    );
  // PUBLIC for the same reason: Stripe authenticates with an HMAC over the body. Mounted only where
  // the identity check runs and the webhook's secrets are set.
  if (deps.identityCheck && deps.stripeIdentity)
    mountStripeIdentityWebhookRoutes(app, {
      identityCheck: deps.identityCheck,
      stripeIdentity: deps.stripeIdentity,
    });
  mountMetadataRoutes(app, deps);
  // The HCS-11 profile beside the metadata it cross-links, public for the same reason: it is what
  // a Hedera account's `hcs-11:` memo points at, read by agents holding no key of ours (task 11).
  mountProfileRoutes(app, deps);
  mountTransparencyRoutes(app, deps);
  // The pilot's cases: public and unauthenticated like `/transparency`, outside `protect()` below,
  // and mounted only where the pilot deps are wired.
  mountPilotCaseRoutes(app, deps);
  // Public and unauthenticated for the same reason `/transparency` is, and mounted here so it is
  // outside `protect()` below: the caller is a seller that has never heard of us.
  mountLegalBodyRoutes(app, deps);
  // The signed statement by agent, beside the lookup by address and public for the same reason.
  // Mounted only where the statement is wired.
  mountLegalBodyStatementRoutes(app, deps);
  // The adopted Charter's text by agent, beside the statement it is checked against and public for
  // the same reason. Mounted only where the statement and the Charter record are both wired.
  mountLegalBodyCharterRoutes(app, deps);
  // The form of an agent's signed act, at the address the Charter block names: one fixed document,
  // public for the same reason, and mounted wherever the Charter record is wired.
  mountLegalBodyActFormRoutes(app, deps);
  // The Guardian's notice, beside the act form and public for the same reason: the words a
  // residence door shows, served to anyone, whatever the origin. Mounted wherever the residence
  // doors' deps are wired.
  mountGuardianNoticeRoutes(app, deps.guardianResidence);
  // The PAID standing check, settled on Hedera (task 6). Public and unauthenticated for the same
  // reason the free lookup above is, and mounted beside it so both sit outside `protect()`.
  mountVerifyRoutes(app, deps);
  // The link in a notice to the Guardian's recorded email address: public and unauthenticated, as
  // the page that calls them holds no session, only the token after the link's `#`. Outside
  // `protect()` for that reason, with a budget of their own by caller address, and mounted only
  // where the deployment wires them.
  mountLegalBodyNoticeRoutes(app, deps.legalBodyNotices, deps.callerAddress);
  mountEnsGatewayRoutes(app, deps);
  if (deps.x402Demo) mountX402DemoRoutes(app, deps.x402Demo);
  // Public apply form. It stays outside protect(): a blanket guard would close the form.
  if (deps.founding) {
    mountFoundingRoutes(app, { founding: deps.founding, callerAddress: deps.callerAddress });
  }
  mountAuthRoutes(app, deps);
  mountPasskeyRoutes(app, deps);
  // A founder's sign-up with Face ID, open as the sign-in is, and their recovery kit and guardian
  // accounts, each behind its own session: only where guardian accounts are on.
  if (deps.founder && deps.founderDoors)
    mountFounderRoutes(app, deps, deps.founder, deps.founderDoors);
  /**
   * REQUIRE AUTH ON A PREFIX — the bare path AND everything under it, always both.
   *
   * Hono's `use` on a bare path matches THAT PATH ONLY. The list here was written by hand and had
   * already drifted into three shapes — some prefixes with `/*`, some without, one pair added
   * later — and every missing `/*` is a route somebody adds next month that answers without a
   * tenant. `PATCH /companies/:companyId` was exactly that: A2's edit-and-retry, the second door
   * that can carry an SSN, unauthenticated because `/companies` had no `/*` beside it.
   *
   * A helper rather than a list of pairs, so the question "is this prefix protected?" has one
   * answer per prefix instead of two that can disagree. Registration order still matters: this
   * runs after the public routes are mounted and before the protected ones, which is why the call
   * sites stay here rather than moving next to each `mount*`.
   */
  const session = requireAuth(sessionAuthOf(deps));
  const protect = (path: string) => {
    app.use(path, session);
    app.use(`${path}/*`, session);
  };
  protect("/onboard");
  protect("/formation-party");
  // A3's document routes live under `/companies` too, and inherit this.
  protect("/companies");
  protect("/entities");
  protect("/jobs");
  protect("/api-keys");
  protect("/connection-package");
  protect("/bootstrap-connection");
  // The identity check's routes: mounted on every deployment, so one that does not run the check
  // answers its own 404 `identity_check_not_offered`, and only to a signed-in caller.
  protect("/identity-check");
  mountIdentityCheckRoutes(app, deps);
  // Where the Guardian lives, asked with the identity step: its protection and its two doors
  // together, wherever the deployment wires them.
  if (deps.guardianResidence) {
    protect("/guardian-residence");
    mountGuardianResidenceRoutes(app, deps.guardianResidence, deps.access);
  }
  mountWorldIdRoutes(app, deps); // routes carry their own requireAuth (like /passkey)
  // AgentBook session/register/status. Mounted only where `agentBook` is wired, which is the same
  // boolean `/config` advertises above.
  mountAgentBookRoutes(app, deps);
  mountApiKeyRoutes(app, deps);
  mountConnectionRoutes(app, deps);
  mountProtectedRoutes(app, deps);
  // A customer's own company: under the `/companies/*` requireAuth above, and only where the
  // deployment wires the doors.
  // The abandon door among them takes a company formed for a legal body too, with the formed
  // door's own deps and the entity repository's transaction, the one the formed create takes,
  // which takes the write lock at BEGIN (IMMEDIATE).
  if (deps.customerCompanies)
    mountCustomerCompanyRoutes(
      app,
      deps.customerCompanies,
      deps.formation && {
        companyDeps: deps.formation.companyDeps,
        transaction: (fn) => deps.repo.transaction(fn),
      },
    );
  // The legal-body order doors: their protection and their routes together, and only where the
  // deployment wires the feature.
  if (deps.legalBodyOrders) {
    protect("/legal-body-orders");
    mountLegalBodyOrderRoutes(
      app,
      deps.legalBodyOrders,
      deps.legalBodyGasSeed,
      deps.legalBodyTreasury,
      deps.legalBodyPot,
    );
    // The Guardian's recorded email address: its protection and its two doors together, beside
    // the order doors and over their deps.
    if (deps.legalBodyGuardianEmail) {
      protect("/guardian-email");
      mountGuardianEmailRoutes(app, deps.legalBodyOrders, deps.legalBodyGuardianEmail);
    }
  }
  // After the `/companies/*` requireAuth line above, so both document routes inherit auth.
  mountDocumentRoutes(app, deps);
  // …and the compliance calendar, which is company-scoped for the same reason and inherits the
  // same auth. Mounted always: it answers 503 where the deployment cannot ask doola anything.
  mountComplianceRoutes(app, deps);
  mountTreasuryRoutes(app, deps);
  mountPolicyRoutes(app, deps);
  mountPerTxCapRoutes(app, deps);
  mountTrustPolicyRoutes(app, deps);
  mountRunsRoutes(app, deps);
  mountJobRoutes(app, deps);
  mountReputationRoutes(app, deps);
  // Under the `/entities/*` auth above, and only where the deployment configures a provider.
  if (deps.externalRecord)
    mountExternalRecordRoutes(app, { ...deps, externalRecord: deps.externalRecord });
  mountMcpRoute(app, deps);
  return app;
}
