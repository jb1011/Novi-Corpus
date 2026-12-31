import "dotenv/config";
import { serve } from "@hono/node-server";
import { getAddress, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { accessDepsOf, accessListBootWarning } from "../access/access";
import { ArcAdapter } from "../adapters/arc/arcAdapter";
import {
  CONTROLLER_GRANTED_SELECTORS,
  CONTROLLER_PINNED_SELECTORS,
  LEGAL_BODY_CONTRACT_FACTS_PROVED,
  LEGAL_BODY_GRANTED_SELECTORS,
  assertControllerWiring,
  assertLegacyFactoryOwner,
  assertLegalBodyContractFacts,
  assertLegalBodyFactoryWiring,
  assertNoFullProductGrants,
  assertStartVersionOffered,
} from "../adapters/arc/bootVerify";
import {
  managerAccount,
  managerWalletClient,
  platformManagerAddress as platformManagerAddressOf,
  publicClientFor,
  sendClientFor,
  walletClientForKey,
} from "../adapters/arc/clients";
import { GuardianAccountChain, assertAccountContracts } from "../adapters/arc/guardianAccountChain";
import { LegalBodyChain } from "../adapters/arc/legalBodyChain";
import { SafePotChain, assertPotContracts } from "../adapters/arc/safePotChain";
import { readUsdcDomain } from "../adapters/arc/usdcToken";
import { assertNoWildcardHolder, wildcardLedgerLogLine } from "../adapters/arc/wildcardLedger";
import { withCircleRateLimit } from "../adapters/circle/circleRateLimit";
import {
  activateCircleSca,
  buildCircleWalletsApi,
  circleOperatorSigner,
  provisionCircleWallets,
} from "../adapters/circle/circleWallets";
import { buildDoolaApi } from "../adapters/doola/doolaClient";
import { buildTurnkeyProvisionDeps } from "../adapters/turnkey/clients";
import { buildOperatorSigner } from "../adapters/turnkey/operatorSigner";
import { type GuardianPasskey, provisionAgentVault } from "../adapters/turnkey/provisioner";
import { TurnkeySigner } from "../adapters/turnkey/turnkeySigner";
import { createAgentBookRegistrar } from "../adapters/worldid/agentBookRegistrar";
import { arcBatchingConfig } from "../adapters/x402/pocket";
import { derivePocketKey } from "../adapters/x402/pocketDerivation";
import { newAccountLimiter } from "../auth/accountLimiter";
import { SqliteNonceStore } from "../auth/nonceStore";
import { MULTICALL3_BY_CHAIN } from "../chains";
import { worldExceptionBootLine } from "../cli/worldException";
import {
  DEFAULT_BYO_MAX_OPEN_PER_TENANT,
  DEFAULT_LEGAL_BODY_SWEEP_INTERVAL_MS,
  LEGAL_BODY_FLOW_DEFAULTS,
  WORLD_CHAIN_DEFAULTS,
  canFormEntities,
  canProvisionTurnkey,
  canRegisterAgentBook,
  customerDoorsEnabled,
  legalBodyEnvironment,
  loadConfig,
} from "../config/env";
import { filingEmailDepsOf, queueFilingEmail } from "../email/filingEmail";
import { grantNoticeDepsOf } from "../email/grantNotice";
import { buildEmailDeps } from "../email/outbox";
import { resolveFormationDeployment } from "../formation";
import { createCompany } from "../formation/company";
import { newChainHeadCache } from "../formation/payment";
import { formationSummary } from "../formation/status";
import { platformAddresses } from "../founder/addressRoles";
import {
  founderDepsOf,
  founderFaceIdOf,
  guardianFactsOf,
  reportParentOrigins,
} from "../founder/wiring";
import { foundingFromEnv, foundingLimiter } from "../founding/config";
import { startAccountGate } from "../guardianAccount/accountGate";
import { accountAddresses } from "../guardianAccount/safeAccount";
import { HederaMirror } from "../hedera/mirror";
import type { GuardianResidenceDoorDeps } from "../identity/residenceDoors";
import type { IdentityGuardianScopeDeps } from "../identity/sessions";
import { automaticIdentityStands } from "../identity/state";
import { identityCheckBootLine, identityWiringOf } from "../identity/wiring";
import { buildJobDeps } from "../jobs/composition";
import type { CharterRecordDeps } from "../legalBody/charterRecord";
import { expireStaleCustomerCompanies } from "../legalBody/customerCompany";
import { expireEvidenceBytes } from "../legalBody/evidence";
import type { GasSeedDeps } from "../legalBody/gasSeed";
import { startGrantPresence } from "../legalBody/grantPresence";
import { assertGrantSafetyWiring } from "../legalBody/grantSafety";
import type { GuardianEmailDeps } from "../legalBody/guardianEmail";
import type { LegalBodyPotDeps } from "../legalBody/pot";
import { potGateOff, startPotContractsGate } from "../legalBody/potOffer";
import { potAddresses } from "../legalBody/safePot";
import type { LegalBodyStatementDeps } from "../legalBody/statements";
import {
  HOUSEKEEPING_BATCH,
  LEGAL_BODY_SWEEP_MAX_PER_TICK,
  LegalBodySweeper,
} from "../legalBody/sweeper";
import {
  PRODUCTION_NEEDS_BUILT,
  adoptionRuleOfVersion,
  assertAdoptionWordsServed,
  assertContractFactsProvable,
  assertProductionNeedsBuilt,
  assertSetUsable,
  assertStartVersionAllowed,
  declarationAccepted,
  legalTextsOf,
} from "../legalBody/texts/sets";
import type { LegalBodyTreasuryDeps } from "../legalBody/treasury";
import { startCriticalAlerts } from "../observability/criticalAlerts";
import { opsLog } from "../observability/opsLog";
import { AGENT_BOOK_CAIP2, createAgentBookReader } from "../payments/agentBookReader";
import { buildEntityPaymentService } from "../payments/entityPayment";
import { LOW_SUBMITTER_BALANCE_WEI } from "../payments/formationSettle";
import { PaymentLedger } from "../payments/ledger";
import { createLegalBodyResolver } from "../payments/legalBody";
import { buildOutflowMeter } from "../payments/outflowMeter";
import { buildPocketFunding } from "../payments/pocketFunding";
import { buildSellerTrust } from "../payments/sellerTrust";
import { buildReadExposure } from "../payments/standingExposure";
import { SqliteAccessListRepository } from "../persistence/accessListRepository";
import { SqliteAccountRepository } from "../persistence/accountRepository";
import { SqliteAgentBookRepository } from "../persistence/agentBookRepository";
import { SqliteAgentRunStore } from "../persistence/agentRunStore";
import { SqliteApiKeyStore } from "../persistence/apiKeyStore";
import { SqliteBridgeLegRepository } from "../persistence/bridgeLegRepository";
import { SqliteChallengeStore } from "../persistence/challengeStore";
import { SqliteCharterGrantChangeRepository } from "../persistence/charterGrantChangeRepository";
import { SqliteCharterGrantRepository } from "../persistence/charterGrantRepository";
import { SqliteCharterPublicationRepository } from "../persistence/charterPublicationRepository";
import { SqliteCompanyCheckRepository } from "../persistence/companyCheckRepository";
import { SqliteCompanyDeclarationRepository } from "../persistence/companyDeclarationRepository";
import { SqliteCompanyRepository } from "../persistence/companyRepository";
import { migrate, openDatabase } from "../persistence/db";
import { SqliteDocumentIndexRepository } from "../persistence/documentIndexRepository";
import { FileDocumentStore } from "../persistence/documentStore";
import { SqliteDoolaEventRepository } from "../persistence/doolaEventRepository";
import { SqliteEntityRepository } from "../persistence/entityRepository";
import { SqliteFormationPartyRepository } from "../persistence/formationPartyRepository";
import { SqliteFormationPaymentRepository } from "../persistence/formationPaymentRepository";
import { SqliteFormationRepository } from "../persistence/formationRepository";
import { SqliteGrantNoticeLinkRepository } from "../persistence/grantNoticeLinkRepository";
import { SqliteGrantPresenceCheckRepository } from "../persistence/grantPresenceCheckRepository";
import { SqliteGuardianAccountSendRepository } from "../persistence/guardianAccountSendRepository";
import { SqliteGuardianEmailRepository } from "../persistence/guardianEmailRepository";
import { SqliteGuardianWorldSessionRepository } from "../persistence/guardianWorldSessionRepository";
import { SqliteLegalBodyAdoptionRepository } from "../persistence/legalBodyAdoptionRepository";
import { SqliteLegalBodyNoticeCursorRepository } from "../persistence/legalBodyNoticeCursorRepository";
import { SqliteLegalBodyPotRepository } from "../persistence/legalBodyPotRepository";
import { SqliteLegalBodyRepository } from "../persistence/legalBodyRepository";
import { SqliteLegalBodyStatementRepository } from "../persistence/legalBodyStatementRepository";
import { SqliteLegalBodyTreasuryRepository } from "../persistence/legalBodyTreasuryRepository";
import { SqliteLinkCodeStore } from "../persistence/linkCodeStore";
import { SqliteOaAnchorRepository } from "../persistence/oaAnchorRepository";
import { SqlitePasskeyStore } from "../persistence/passkeyStore";
import { SqlitePaymentIdempotencyStore } from "../persistence/paymentIdempotencyStore";
import { SqliteResidenceRepository } from "../persistence/residenceRepository";
import { SqliteScheduledJobRunRepository } from "../persistence/scheduledJobRunRepository";
import { SqliteSessionStore } from "../persistence/sessionStore";
import { SqliteStatementReadRepository } from "../persistence/statementReadRepository";
import { SqliteTenantFirstSeenRepository } from "../persistence/tenantFirstSeenRepository";
import {
  assertCircleCoverage,
  assertFullProductCoverage,
  assertPaymentAddressSeparation,
  assertTurnkeyCoverage,
  backfillPocketAddresses,
} from "../persistence/tier0";
import { SqliteWorldIdExceptionRepository } from "../persistence/worldIdExceptionRepository";
import { SqliteWorldStore } from "../persistence/worldStore";
import { SqlitePilotCaseRepository } from "../pilot/casesRepository";
import { pilotExplorerBase, pilotLookupBase } from "../pilot/views";
import { usdToUnits } from "../policy/units";
import { buildScheduledJobs } from "../scheduler/jobs";
import { Scheduler } from "../scheduler/scheduler";
import { type RecheckDeps, screeningRecheckRuns } from "../screening/recheck";
import { tenantHoldOf } from "../screening/screen";
import { screeningBootLine, screeningWiringOf } from "../screening/wiring";
import { externalRecordDeps } from "../trackRecord/sources";
import type { Address } from "../types";
import { TaskTracker, settledAll } from "../util/taskTracker";
import { reconcileAgentBook } from "../workflow/agentBookReconcile";
import { processDoolaEvent } from "../workflow/formationProcessor";
import { FormationSweeper } from "../workflow/formationSweeper";
import { sweepUnresolvedFunding } from "../workflow/fundSubmissions";
import { runOnboarding } from "../workflow/onboarding";
import { OnboardingRunner, type RunSaga } from "../workflow/runner";
import { buildApiApp } from "./app";
import { ApiError } from "./errors";
import { TokenBucket } from "./routes/agentBook";
import type { GrantNoticeDoorDeps } from "./routes/legalBodyNotices";
import { bucketsByKey } from "./routes/legalBodyOrders";
import { StatementReadLines } from "./routes/legalBodyStatements";
import type { PilotCaseDeps } from "./routes/pilotCases";
import { type WorldIdDeps, buildWorldIdDeps, exceptionCountsInPublic } from "./routes/worldId";
import { buildX402DemoDeps } from "./routes/x402Demo";
import { installShutdownHandlers, shouldInstallSignalHandlers } from "./shutdown";
import { websiteCallerAddress } from "./websiteCaller";

/**
 * The legal-body factory's kind as the start check proved it: a number of versions, or `null` for
 * a factory proved to create fixed copies, which the start version's check then refuses, so a
 * running process holds a number. A deployment that builds the legal-body chain has run that
 * check (the config requires a controller with a legal-body factory), so a missing answer is a
 * fault of this start sequence, and nothing guesses one instead.
 */
function factoryKindProved(versionCount: bigint | null | undefined): bigint | null {
  if (versionCount === undefined)
    throw new Error(
      "boot: the legal-body factory's kind was not proved at start, so no legal body's code can be stated: the start sequence skipped assertLegalBodyFactoryWiring",
    );
  return versionCount;
}

async function main() {
  const cfg = loadConfig();
  console.log(`[boot] CRITICAL lines to the alert channel: ${startCriticalAlerts(cfg)}`);
  // The version of the legal body's code new legal bodies are offered (LEGAL_BODY_START_VERSION,
  // or the default when unset), read once, here: the pair's start version check below passes on
  // it, and the start version the factory is checked for and the legal-body chain is offered
  // (`legalBodyStartVersion`) is built from it, so the two are the same number.
  const legalBodyStartVersionSetting =
    cfg.legalBodyFlow?.startVersion ?? LEGAL_BODY_FLOW_DEFAULTS.startVersion;
  /**
   * The pair of legal texts this deployment serves, chosen once here by the setting
   * LEGAL_BODY_AGREEMENT_VERSION: the order doors and the formed door read its agreement, the
   * customer company doors its declaration, and the config answer the status of both. A name that
   * is not a selectable version, a pair no order can be placed on, a pair that describes a start on
   * another version of the legal body's code than LEGAL_BODY_START_VERSION, a pair a production
   * deployment cannot serve yet, a pair whose steps before a grant is served for signature this
   * production deployment cannot take (World ID set for production, the email provider's sender), a
   * pair whose contract facts have no legal-body factory to be proved against, or a pair with no
   * words of adoption the named legal-body factory takes stops the boot before the database is
   * opened.
   */
  const legalTexts = legalTextsOf(cfg.legalBodyAgreementVersion);
  assertSetUsable(legalTexts);
  assertStartVersionAllowed(legalTexts, legalBodyStartVersionSetting);
  assertProductionNeedsBuilt(legalTexts, legalBodyEnvironment(cfg), PRODUCTION_NEEDS_BUILT);
  assertGrantSafetyWiring(legalTexts, legalBodyEnvironment(cfg), cfg);
  assertContractFactsProvable(legalTexts, cfg.legalBodyFactory);
  assertAdoptionWordsServed(legalTexts, cfg.legalBodyFactory);
  console.log(
    `[boot] legal texts: agreement ${legalTexts.agreement.text.version} (${legalTexts.agreement.text.status}), declaration ${legalTexts.declaration.version} (${legalTexts.declaration.status})`,
  );
  // A full-product factory, a legal-body factory, or both. With only the legal-body factory this is
  // a Minimal-only deployment: the full product is off and the adapter refuses to create entities.
  if (!cfg.factoryAddress && !cfg.legalBodyFactory)
    throw new Error(
      "at least one of FACTORY_ADDRESS or LEGAL_BODY_FACTORY_ADDRESS is required to run the API server",
    );
  // Turnkey is now per-deployment (mirror of circle): a deployment shipping no TURNKEY_* is
  // turnkey-less by construction — the circle-only mainnet shape. The DB-coverage assert below
  // still refuses to boot if turnkey-custody agents exist that this deployment can't serve.
  const turnkeyServiceable = canProvisionTurnkey(cfg);
  if (cfg.turnkey && !turnkeyServiceable)
    console.warn(
      "[boot] TURNKEY_* core config is set but the delegated keypair is missing — per-agent vault provisioning is DISABLED (turnkeyCustodyAvailable=false). If this deployment should serve turnkey custody, set TURNKEY_DELEGATED_API_{PUBLIC,PRIVATE}_KEY.",
    );

  const db = openDatabase(cfg.dbPath);
  migrate(db);
  // Tier-0: refuse to boot with unserviceable circle-path agents; store pocket addresses once
  // so read paths can stop deriving from the master seed (spec audit items 1 + 7).
  assertCircleCoverage(db, cfg.circle);
  assertTurnkeyCoverage(db, turnkeyServiceable);
  assertFullProductCoverage(db, cfg.factoryAddress);
  if (cfg.pocketMasterSeed) backfillPocketAddresses(db, cfg.pocketMasterSeed);
  // ...and, AFTER the pocket backfill so every derived address is a row this can see: the DB half
  // of the payment-address separation invariants (2026-08-26 §6.6, B1 gate A2). env.ts checks the
  // fixed key set; only the database knows the fleet's operator and pocket addresses. A no-op on
  // every deployment that does not charge.
  // `formation` is optional in the TYPE only (test fixtures build Config literals); loadConfig
  // always populates it, and a fixture that does not simply has no payment to separate.
  if (cfg.formation) assertPaymentAddressSeparation(db, cfg.formation.payment);
  const repo = new SqliteEntityRepository(db);
  // Same db handle as `repo`, deliberately: the v1 anchor row is written INSIDE the entity row's
  // transaction at create-confirm, so the entity store and the anchor history can never disagree
  // about what the chain holds.
  const anchors = new SqliteOaAnchorRepository(db);
  // Same db handle again: the four formation step rows are claimed inside one transaction, the
  // spend-control counts JOIN `entities`, and the party bind commits with the entity claim.
  const formationRequests = new SqliteFormationRepository(db);
  const formationParties = new SqliteFormationPartyRepository(db);
  // Always constructed, credentials or not: `companies` is plain SQL over the same database, and
  // a box that has lost its doola block must still describe (and serve documents for) the filings
  // it already made.
  const companies = new SqliteCompanyRepository(db);
  // Always constructed too, for the same reason: a customer's own company is described by its
  // declaration and the operator's checks, and it keeps its view on a box where the customer doors
  // are off. Same db handle: a declaration is written in the transaction that creates its company.
  const companyDeclarations = new SqliteCompanyDeclarationRepository(db);
  const companyChecks = new SqliteCompanyCheckRepository(db);
  // Same db handle, and for the sharpest version of the reason: the `quoted` row is inserted in
  // the SAME TRANSACTION as the company it belongs to (§6.1), so a second handle would make that
  // impossible to express. Always constructed, like `companies` and for the same reason — a box
  // that stops charging must still be able to read the payments it already took.
  const formationPayments = new SqliteFormationPaymentRepository(db);
  // Same db handle again: a stored document's index row and the step it confirms have to commit
  // against the same database, and the webhook ledger is the sweeper's work queue.
  const formationDocuments = new SqliteDocumentIndexRepository(db);
  const doolaEvents = new SqliteDoolaEventRepository(db);
  const docStore = new FileDocumentStore(cfg.docStoreDir);
  const nonceStore = new SqliteNonceStore(db);
  const apiKeys = new SqliteApiKeyStore(db);
  const passkeys = new SqlitePasskeyStore(db);
  const challenges = new SqliteChallengeStore(db);
  const agentRuns = new SqliteAgentRunStore(db);
  // One account object for the whole boot: the executor/signing identity, used by the on-chain
  // verification below and by the ENS apex fallback further down.
  const executor = managerAccount(cfg);
  const publicClient = publicClientFor(cfg);
  const factoryAddress = cfg.factoryAddress;

  // Boot-time on-chain verification (design §5). loadConfig can only check the env against itself;
  // these are the relational facts that live on the chain, and every one of them otherwise fails at
  // the first onboarding instead of at boot. See adapters/arc/bootVerify.ts.
  if (cfg.controllerAddress) {
    if (factoryAddress) {
      await assertControllerWiring(publicClient, {
        controller: cfg.controllerAddress,
        factory: factoryAddress,
        identityRegistry: cfg.identityRegistry,
        executor: executor.address,
      });
      console.log(
        `[boot] controller wiring verified on-chain: factory owner, ${CONTROLLER_GRANTED_SELECTORS.length} executor grants, ${CONTROLLER_PINNED_SELECTORS.length} registry pins`,
      );
    } else {
      await assertNoFullProductGrants(publicClient, {
        controller: cfg.controllerAddress,
        executor: executor.address,
      });
      console.log(
        `[boot] Minimal-only controller verified on-chain: none of the ${CONTROLLER_GRANTED_SELECTORS.length} full-product executor grants, none of the ${CONTROLLER_PINNED_SELECTORS.length} registry pins`,
      );
    }
    const ledger = await assertNoWildcardHolder(publicClient, db, {
      controller: cfg.controllerAddress,
      chainId: cfg.chainId,
      deployTx: cfg.controllerDeployTx,
      deployBlock: cfg.controllerDeployBlock,
      executor: executor.address,
    });
    console.log(wildcardLedgerLogLine(ledger));
  } else if (factoryAddress) {
    await assertLegacyFactoryOwner(publicClient, {
      factory: factoryAddress,
      signer: executor.address,
    });
  }
  // The number of versions the legal-body factory lists, as the start check proved it, or unset
  // when no legal-body factory is wired. A factory with no list of versions (`null`, its legal
  // bodies fixed copies) stops the start at the start version's check below, so a running process
  // always holds a number. The public statement states each body's code from it for as long as
  // this process runs.
  let legalBodyFactoryVersionCount: bigint | null | undefined;
  // The version new legal bodies are offered (LEGAL_BODY_START_VERSION), from the one reading of
  // the setting at the top of the start, the number the pair's start version check passed on: one
  // number, the one the start checks below and the one the legal-body chain offers.
  const legalBodyStartVersion = BigInt(legalBodyStartVersionSetting);
  if (cfg.legalBodyFactory && cfg.controllerAddress) {
    const { versionCount } = await assertLegalBodyFactoryWiring(publicClient, {
      factory: cfg.legalBodyFactory,
      controller: cfg.controllerAddress,
      identityRegistry: cfg.identityRegistry,
      executor: executor.address,
      chainId: cfg.chainId,
    });
    console.log(
      `[boot] legal-body factory wiring verified on-chain: owner, registry, typed-data domain on chain ${cfg.chainId}, ${LEGAL_BODY_GRANTED_SELECTORS.length} pinned executor grants${
        versionCount === null
          ? ", a factory with no list of versions (its legal bodies are fixed copies): no start version can be offered on it"
          : `, ${versionCount} version(s) of the legal body's code listed, the 2 release selectors and the take-back selector pinned and not granted to the executor`
      }`,
    );
    legalBodyFactoryVersionCount = versionCount;
    // The version new legal bodies are offered is the setting's, never the latest the factory
    // lists: the factory must list it, not withdrawn, old enough and with the code the factory
    // recorded for it, or the start stops.
    const start = await assertStartVersionOffered(publicClient, {
      factory: cfg.legalBodyFactory,
      startVersion: legalBodyStartVersion,
    });
    console.log(`[boot] legal-body start version ${start.version} (${start.implementation})`);
    if (legalTexts.contractFacts !== null) {
      await assertLegalBodyContractFacts(publicClient, {
        factory: cfg.legalBodyFactory,
        facts: legalTexts.contractFacts,
        agreementVersion: legalTexts.agreement.text.version,
        start,
      });
      console.log(
        `[boot] legal-body contract facts verified on-chain for agreement ${legalTexts.agreement.text.version}: ${LEGAL_BODY_CONTRACT_FACTS_PROVED[legalTexts.contractFacts]}`,
      );
      // The agreement describes the version a legal body is created on, and a legal body is
      // created on the start version the setting names (LEGAL_BODY_START_VERSION), whatever has
      // been published since. The facts were proved on the first version's code, which every
      // legal body is created from, and on the start version's, which it runs. So a version the
      // list holds beyond those two does not stop the start: it is said, because the text served
      // was not read against it.
      const versionsProved = start.version > 1n ? 2n : 1n;
      if (versionCount !== null && versionCount > versionsProved)
        console.warn(
          `[boot] WARNING: the legal-body factory lists ${versionCount} versions of the legal body's code, and the contract facts of agreement ${legalTexts.agreement.text.version} were proved on ${start.version > 1n ? `the code of the first version and of the start version, ${start.version}` : "the code of the first version, the start version"} only. Read the agreement against each later version before a guardian is offered an upgrade to it.`,
        );
    }
  }

  // The contracts a guardian account is built from, only where the setting is on; the configuration
  // refuses it on a chain with no table. The one that creates an account is the only contract the
  // platform calls itself.
  const accountTable = cfg.guardianAccounts?.on ? accountAddresses(cfg.chainId) : null;
  const arc = new ArcAdapter({
    publicClient,
    managerWallet: managerWalletClient(cfg),
    // The two calls that happen inside the send lock, on their own bounded transport.
    sendClient: sendClientFor(cfg),
    chainId: cfg.chainId,
    factory: factoryAddress,
    identityRegistry: cfg.identityRegistry,
    controller: cfg.controllerAddress,
    ...(accountTable ? { directCallTargets: [accountTable.proxyFactory] } : {}),
  });
  const operatorSigner = await buildOperatorSigner(cfg);
  // S5: the platform-wide outflow brake — one meter, shared by every path in this process.
  const outflows = buildOutflowMeter(db, {
    ceilingAtomic: cfg.platformOutflowCeiling,
    windowMs: cfg.platformOutflowWindowMs,
  });
  // Tier-0: one rate-limited Circle client for every circle-custody surface in this process
  // (signing, funding bridge, job ops). Undefined on turnkey-only deployments — every consumer
  // fails with a named error if a circle-path agent appears without it (assertCircleCoverage
  // already refuses boot for that pairing).
  const circleApi = cfg.circle ? withCircleRateLimit(buildCircleWalletsApi(cfg.circle)) : undefined;
  const bridgeLegs = new SqliteBridgeLegRepository(db);
  // Audit fix C: the platform manager address, force-set into `roles.manager` on onboarding so an
  // agent-first caller never needs to know or guess it (see managerAccount doc).
  // NoviController (design §5): in controller mode this is the CONTROLLER contract — the signing
  // key above stays the executor/tx sender only. Unset => the signing key's address, as before.
  const platformManagerAddress = platformManagerAddressOf(cfg);
  if (cfg.controllerAddress)
    console.warn(
      `⚠ NoviController mode: manager identity = ${platformManagerAddress}, executor (signing key) = ${executor.address}, factory = ${factoryAddress ?? "none (Minimal only)"}`,
    );

  // The ONE resolver for the question "is this address a Novi legal body whose standing is
  // active?": built once, here, from the repository and the SAME two Arc reads the buyer
  // dial has always used, and shared by every surface that asks the question — the buyer dial
  // below today, the public lookup and the `legal-bodies-only` seller policy next. It holds no
  // state and caches nothing (D8), so sharing it costs nothing and guarantees that a suspension
  // means the same thing to every caller.
  // The public lookup (D3) receives THIS instance below, as `deps.legalBody.resolver`.
  const legalBody = createLegalBodyResolver({
    // Payer-keyed (D2): an AgentKit proof carries the pocket, not the treasury.
    findByPocketAddress: (addr) => repo.findByPocketAddress(addr),
    findByTreasury: (addr) => repo.findByTreasury(addr),
    legalStatus: (proxy) => arc.legalStatus(proxy),
    treasuryPaused: (treasury) => arc.treasuryPaused(treasury),
  });

  /**
   * The Hedera rail (design 2026-09-10), present exactly when HEDERA_ENABLED produced a whole
   * `cfg.hedera` block. Absent, the three MCP tools are not registered at all.
   *
   * `spendAllowlistThreshold` is COPIED from the same config field `entityPayment.ts` forwards to
   * `evaluatePolicy` for Arc, so one deployment cannot end up with two hybrid thresholds. The
   * ledger is a second handle on the SAME database — `PaymentLedger` holds no state of its own.
   */
  const hedera = cfg.hedera
    ? {
        cfg: cfg.hedera,
        mirror: new HederaMirror(cfg.hedera.mirrorUrl),
        ledger: new PaymentLedger(db),
        spendAllowlistThreshold: cfg.spendAllowlistThreshold,
      }
    : undefined;

  // Per-entity payment service (treasury_status/pay tools) needs a pocket-derivation seed; leave
  // it undefined on deployments that haven't set POCKET_MASTER_SEED so they keep working (the
  // tools then return "payments unavailable" instead of failing to boot).
  const payments = cfg.pocketMasterSeed
    ? buildEntityPaymentService(cfg, {
        reader: arc,
        ledger: new PaymentLedger(db),
        idempotency: new SqlitePaymentIdempotencyStore(db),
        // Buyer trust dial (X402_BUYER_TRUST_POLICY, default "open" = no-op): when strict, the
        // payee must be human-backed in AgentBook before anything is signed. Works without any
        // WORLD_* portal creds — the reader only needs the World Chain RPC + AgentBook address,
        // both of which have defaults. docs/design/2026-07-30-trust-policy-dials.md
        sellerTrust: buildSellerTrust({
          globalPolicy: cfg.x402BuyerTrustPolicy,
          store: new SqliteWorldStore(db),
          reader: createAgentBookReader({
            rpcUrl: cfg.worldChain?.rpcUrl ?? WORLD_CHAIN_DEFAULTS.rpcUrl,
            contractAddress: cfg.worldChain?.agentBook ?? WORLD_CHAIN_DEFAULTS.agentBook,
          }),
          // Legal-bodies tier: the shared resolver above — the same instance, and therefore the
          // same definition of standing, that the public lookup and the seller policy use.
          legalBody,
        }),
        circleApi,
      })
    : undefined;

  // Explicit treasury->pocket top-up (fund_pocket tool/route). Guard: the turnkey path needs
  // POCKET_MASTER_SEED + Turnkey config; the circle path needs only the Circle client — either
  // combination makes the tool available, and the per-entity dispatch names what's missing.
  const pocketFunding =
    (cfg.pocketMasterSeed && cfg.turnkey) || circleApi
      ? buildPocketFunding(
          cfg,
          outflows,
          circleApi ? { api: circleApi, legs: bridgeLegs } : undefined,
        )
      : undefined;

  // S2 standing-float-ceiling reads for the dashboard (GET /entities/:id/treasury). Same guard as
  // `payments`: undefined when POCKET_MASTER_SEED isn't configured, in which case the route
  // reports zeroed standing instead of failing to boot.
  const standingExposure = cfg.pocketMasterSeed
    ? {
        read: buildReadExposure(cfg, arc),
        ceilingAtomic: usdToUnits(cfg.maxPocketFloatUsdc).toString(),
      }
    : undefined;

  // Both seams are optional in the saga; on a turnkey-less deployment they stay undefined and the
  // onboard gates (REST + MCP) refuse `custody: "turnkey"` before any claim, while
  // assertTurnkeyCoverage above guarantees no existing row can need them.
  const provision = turnkeyServiceable
    ? (p: { subOrgName: string; guardianPasskey: GuardianPasskey; guardianEmail?: string }) =>
        provisionAgentVault(buildTurnkeyProvisionDeps(cfg), {
          ...p,
          delegatedApiPublicKey: cfg.turnkey!.delegatedApiPublicKey!,
        })
    : undefined;
  const signerForEntity = turnkeyServiceable
    ? (e: { subOrgId: string; operator: string }) => TurnkeySigner.forEntity(cfg, e)
    : undefined;

  // Tier-0 custody wiring. `ARC-TESTNET` is the Circle blockchain enum for chain 5042002 (the
  // only chain this deployment targets); mainnet lands with its own enum in P4.
  const CIRCLE_BLOCKCHAIN = "ARC-TESTNET";
  const circleWalletSetId = cfg.circle?.walletSetId;
  const provisionCircle =
    circleApi && circleWalletSetId
      ? async ({ entityKey }: { entityKey: string; name: string }) => {
          const { operator, pocket } = await provisionCircleWallets(circleApi, {
            walletSetId: circleWalletSetId,
            blockchain: CIRCLE_BLOCKCHAIN,
            entityKey,
          });
          // P2 probe A: Circle refuses ANY signature from an undeployed SCA, and the saga's next
          // SCA touch is the bind SIGNATURE — deploy it now with one sponsored no-op (~0.009
          // USDC, ~3s; probe B). Runs BEFORE the record persists, so a crash re-provisions
          // cleanly (documented orphan trade-off) rather than stranding an unactivated SCA.
          await activateCircleSca(circleApi, {
            operatorWalletId: operator.walletId,
            entityKey,
            usdc: cfg.usdc,
            gatewayWallet: arcBatchingConfig.verifyingContract,
            outflows,
          });
          return {
            operator: operator.address,
            operatorWalletId: operator.walletId,
            pocketWalletId: pocket.walletId,
            pocketAddress: pocket.address,
            walletSetId: circleWalletSetId,
          };
        }
      : undefined;
  const circleSignerForEntity = circleApi
    ? (e: { operatorWalletId: string; operator: string }) =>
        circleOperatorSigner(circleApi, { walletId: e.operatorWalletId, address: e.operator })
    : undefined;
  // Creation-time pocket address for turnkey/legacy agents (audit item 7 — new rows must not
  // re-open the master-seed read dependency the P1a backfill closed).
  const derivePocketAddress = cfg.pocketMasterSeed
    ? (entityKey: string) =>
        privateKeyToAccount(derivePocketKey(cfg.pocketMasterSeed!, entityKey)).address
    : undefined;

  // doola formation (design §2). ONE value, resolved once by the shared resolver every
  // composition root uses (api, cli, legacy onboarding server), and handed to BOTH the claim
  // (runner) and the saga — so the pin on a row and the client that would file for it can never
  // come from different places, and no door can pin differently from another. Null on a
  // credential-less deployment, and on one that has FORMATION_REQUIRED off = stub mode.
  const formationDeployment = resolveFormationDeployment(cfg);
  // Built from the SAME config block `canFormEntities` gates on, so the availability the door
  // advertises and the client that would actually file can never disagree.
  const doolaApi = cfg.doola
    ? buildDoolaApi({
        apiKey: cfg.doola.apiKey,
        baseUrl: cfg.doola.baseUrl,
        environment: cfg.doola.environment,
      })
    : undefined;
  if (doolaApi)
    console.warn(
      `⚠ doola formation ENABLED (${cfg.doola!.environment}, required=${cfg.formation?.required})`,
    );
  // C5. The opt-in shape, said out loud at boot. It is the shape the testnet box runs until the
  // PR-4 wizard collects a legal identity, and it is easy to mistake for "formation is off": the
  // credentials are loaded, the door advertises the capability, the receiver is mounted — and yet
  // an onboard that carries no partyId files nothing at all, forever. An operator who expected
  // every new entity to become a Wyoming LLC should learn that here, not from an empty
  // `formation_requests` table a week later.
  if (doolaApi && !cfg.formation?.required)
    console.warn(
      "⚠ FORMATION_REQUIRED=false — formation is AVAILABLE, not mandatory: an onboard is only pinned and filed when it carries a companyId, and the wizard offers a Skip that sends none (docs/runbooks/doola-deploy.md)",
    );

  const worldStore = new SqliteWorldStore(db);
  // ONE builder (§6.7). Spelled out inline here, this object silently dropped
  // `maxCompaniesPerHuman` — so the company ceiling the boot invariant demands for production
  // formation had no production caller at all.
  // The public surfaces that read these deps (the metadata, the transparency list, the paid
  // attestation) call an account Novi Corpus admits without World ID a verified human only where
  // `exceptionBacked` says so: on production, while its automatic identity check stands. It runs
  // at request time, so it may name the identity record built below.
  const worldId: WorldIdDeps | undefined = cfg.world
    ? buildWorldIdDeps(cfg.world, worldStore, (tenantId) =>
        exceptionCountsInPublic(
          legalBodyEnvironment(cfg),
          automaticIdentityStands(identity, worldId, tenantId, Date.now()),
        ),
      )
    : undefined;
  if (worldId)
    console.warn(
      `⚠ World ID guardian gate ENABLED (action ${worldId.cfg.action}, env ${worldId.cfg.environment}, enforce=${worldId.requireGuardian})`,
    );
  if (worldId?.cfg.attestAction)
    console.warn(
      `⚠ Identity attestation step-up ENABLED (action ${worldId.cfg.attestAction}, min age ${worldId.attestMinAge})`,
    );
  // The access list, built once and handed, as this one object, to every door that holds its gate
  // (the declared company, the order, the formed company and its party, the identity check) and to
  // the app, which refuses to build if a mounted door holds another: where it is required
  // (ACCESS_LIST_REQUIRED, on for mainnet unless set), only an account on the list starts anything.
  // The accounts and their wallets, one repository for every reader: the sign-in, the sessions,
  // the access list's gate and the re-check.
  const accounts = new SqliteAccountRepository(db);
  const accessList = new SqliteAccessListRepository(db);
  const access = accessDepsOf(cfg.accessList.required, accessList, accounts);
  opsLog("access_list_configured", { required: access.required });
  const accessWarning = accessListBootWarning(legalBodyEnvironment(cfg), access.required);
  if (accessWarning) console.warn(accessWarning);
  // The accounts Novi Corpus admits without World ID, counted on production (world-exception:list).
  const exceptionLine = worldExceptionBootLine(
    legalBodyEnvironment(cfg),
    new SqliteWorldIdExceptionRepository(db).countActive(),
  );
  if (exceptionLine) console.warn(exceptionLine);
  // The guardian identity record: World ID proves one real person; the identity check says who.
  // Built wherever the PII key is set, since the names of record are encrypted under it. A box
  // whose doola block is in sandbox may hold the key only with the Stripe Identity block
  // (`config/env.ts`); the testnet box has neither today, so it has no record, its `/world-id/me`
  // answers the block with state `none`, and its sandbox doors skip the check.
  //
  // With the Stripe block, the automatic identity check and its webhook are built with the record
  // (`identity/wiring.ts`): offered on a sandbox, where the gate stays skipped; required on
  // production. The webhook's reads run on their own tracker, drained on SIGTERM with doola's.
  const identityTasks = new TaskTracker("identity_webhook_task");
  /**
   * WHERE THE GUARDIAN LIVES: the Guardian's declarations, the operator's decisions on a held
   * answer and the operator's exceptions for a named account, one record over this db handle,
   * beside the identity record. The residence doors are wired on every deployment and read the mode
   * with the deployment's environment, the one rows are written with: a production deployment asks
   * what its pair of texts names, a test one only with LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX. A
   * declared home in a country of the blocked set the identity record reads is told on the alert
   * channel. The identity check reads the same record, pair and switch: its start asks for the
   * declaration, and its completion compares the document's country with it. The doors that create
   * a company or an order are handed the same object (`guardianScope` below: the formed door and
   * its party doors, the declared door and the order door), and each reads the mode with its own
   * pair and the mode it hands its identity gate.
   */
  const residences = new SqliteResidenceRepository(db);
  const identityGuardianScope: IdentityGuardianScopeDeps = {
    residences,
    texts: legalTexts,
    onSandbox: cfg.legalBodyGuardianScopeOnSandbox ?? false,
  };
  const { identity, identityCheck, stripeIdentity } = identityWiringOf(
    cfg,
    db,
    worldId,
    identityTasks,
    identityGuardianScope,
    access,
  );
  const identityLine = identityCheckBootLine(cfg);
  if (identityLine) console.warn(identityLine);
  const guardianResidence: GuardianResidenceDoorDeps = {
    repo: residences,
    environment: legalBodyEnvironment(cfg),
    world: worldId,
    identity,
    texts: legalTexts,
    onSandbox: cfg.legalBodyGuardianScopeOnSandbox ?? false,
    blockedCountries: cfg.identity.blockedCountries,
  };
  // The door checks of company names and wallets, built once (`screening/wiring.ts`) and read by
  // every gated door; the filers ask it for the account's hold. A sandbox with the switch off
  // enforces nothing, so `filingHeld` answers false there.
  const screening = screeningWiringOf(cfg, db);
  opsLog("screening_configured", screeningBootLine(cfg));
  const filingHeld = (tenantId: string): boolean =>
    tenantHoldOf(screening, screening.environment, tenantId) !== "none";
  // The email system: built only where `cfg.email` is, which is only where PUBLIC_APP_URL is set.
  // The testnet box sets none of the email settings, so it builds no sender, no outbox and no
  // delivery job, and sends nothing. Every email is enqueued to the outbox and sent by the
  // scheduler's `email_deliver` job, handed this same one below. The console sender writes one ops
  // line per email (never the address; the text body only with EMAIL_CONSOLE_SHOW_BODY, which
  // the provider sender refuses) and sends nothing; the provider sender sends. On mainnet the
  // sender is written out, so the console one there is never an accident.
  const email = buildEmailDeps(db, cfg);
  if (email)
    console.warn(
      `⚠ Email ENABLED (sender ${email.sender.kind}, website ${email.publicAppUrl}${email.marketingSegmentId ? ", marketing segment set" : ", no marketing segment: contact writes are skipped"}${cfg.email?.provider === "console" && cfg.email.consoleShowBody ? ", the console sender PRINTS each text body (EMAIL_CONSOLE_SHOW_BODY)" : ""})`,
    );
  // A customer company door needs a verified human behind the guardian. On testnet nothing else
  // stops the doors being mounted with no World block, and then every one of them refuses.
  if (cfg.legalBodyFactory && !cfg.world && legalBodyEnvironment(cfg) === "sandbox")
    console.warn(
      "⚠ LEGAL_BODY_FACTORY_ADDRESS is set but the World ID block is not (WORLD_APP_ID + WORLD_RP_ID + WORLD_RP_SIGNING_KEY): every customer company door will answer 503",
    );

  // `loadConfig` always populates this block — zod supplies every default — and the type is
  // optional only so a test fixture can build a Config literal without it. Named once so no call
  // site below re-invents a default the config already owns.
  const formationCfg = cfg.formation!;

  /**
   * The `createCompany` dependency set, built ONCE (design §7).
   *
   * THREE doors call `createCompany` — REST `POST /companies`, MCP `create_company` and the A1
   * onboard shim — and each of them used to spell this object out for itself, complete with its
   * own `?? 3` / `?? 10` fallbacks for limits zod has already defaulted. Three literals is three
   * ways for the surfaces to disagree about what a company costs, which is the exact drift the
   * one domain function exists to prevent. Only `transaction` differs per call site: the shim
   * already runs inside the claim's transaction, the two doors open their own.
   */
  /**
   * FORMATION PAYMENTS (§6.1) — assembled ONCE, and only where this deployment charges.
   *
   * The USDC EIP-712 domain is READ FROM THE CHAIN HERE, at boot, and pinned against the token's
   * own `DOMAIN_SEPARATOR()` (`readUsdcDomain` throws otherwise). Once, because it is four
   * constants about somebody else's predeploy: reading it per quote would put a chain round trip
   * — and a way to fail — on the hot path of every company creation, and hardcoding it would
   * produce signatures that revert only after a guardian has approved them.
   *
   * A box that cannot read the token therefore does not boot. That is the right direction: the
   * alternative is booting a deployment that will quote a price for a signature it cannot settle.
   */
  // The chain head, read once here and refreshed by the sweeper. Recorded on every quote as the
  // floor of the log window that resolves it later (B1 gate A3).
  const chainHead = newChainHeadCache(
    formationCfg.payment.required ? await publicClient.getBlockNumber().catch(() => null) : null,
  );
  /**
   * ALWAYS CONSTRUCTED (finding B8), and `required` inside it is the switch.
   *
   * It used to exist only where the deployment charges, which made every payment surface vanish
   * with the flag — including the READ ones. Turn charging off after taking money and the
   * settled rows become invisible: a guardian who paid 399 USDC sees no payment at all, and
   * support has nothing to point at. Rolling a flag back must not erase history.
   *
   * The DOMAIN is the one part that stays conditional: reading the token at boot is right for a
   * box that quotes (better to refuse to start than to quote a price for a signature it could not
   * settle) and wrong for one that does not, where a token it cannot see would be a boot failure
   * for a feature it does not use.
   */
  const formationPayment = {
    required: formationCfg.payment.required,
    feeAtomic: formationCfg.payment.feeAtomic,
    byoFeeAtomic: formationCfg.payment.byoFeeAtomic,
    feeUsdc: formationCfg.payment.feeUsdc,
    // Non-null WHEN REQUIRED, by the boot invariant in env.ts; the empty string is never read on
    // a deployment that does not charge, because nothing quotes.
    revenueAddress: (formationCfg.payment.revenueAddress ?? "0x") as Address,
    quoteTtlMs: formationCfg.payment.quoteTtlMs,
    settleGraceMs: formationCfg.payment.settleGraceMs,
    domain: formationCfg.payment.required
      ? await readUsdcDomain(publicClient, cfg.usdc, cfg.chainId)
      : undefined,
    chainHead: chainHead.get,
    noteChainHead: chainHead.set,
    payments: formationPayments,
  };
  if (formationPayment.required)
    console.warn(
      `⚠ FORMATION PAYMENTS ENABLED: $${formationPayment.feeUsdc} USDC to ${formationPayment.revenueAddress} (USDC domain "${formationPayment.domain?.name}" v${formationPayment.domain?.version}, pinned on-chain)`,
    );

  /**
   * THE SETTLE SUBMITTER's clients (B1 gate A2) — a DEDICATED EOA, not the platform key.
   *
   * `managerWalletClient` was the obvious choice and the wrong one. The platform key signs
   * registry writes, sweeps and job transactions, so sharing it means sharing a NONCE SPACE: a
   * guardian's settle can be starved or replaced by traffic that has nothing to do with them,
   * while they watch a spinner. It also means the gas float for settlements is not a number
   * anyone can look at. And it hands a gas-only job the factory owner's authority.
   *
   * So: its own key, its own nonce, its own USDC balance (on Arc the gas token IS USDC), and no
   * role anywhere else — enforced at boot by the invariants in `config/env.ts`, which refuse a
   * submitter that collides with the platform key, the revenue address or any other signer.
   */
  const formationExecutor = formationCfg.payment.submitterKey
    ? {
        publicClient,
        walletClient: walletClientForKey(cfg, formationCfg.payment.submitterKey),
        usdc: cfg.usdc,
        chainId: cfg.chainId,
      }
    : undefined;
  if (formationPayment.required && formationExecutor) {
    const submitter = formationExecutor.walletClient.account?.address as Address;
    // The gas float, read once and stated. It is USDC on Arc, so "low" is a number an operator
    // can act on directly — and a submitter that runs dry does not fail a settle loudly, it
    // leaves rows `settling` until somebody notices.
    const balance = await publicClient.getBalance({ address: submitter }).catch(() => null);
    console.warn(
      `⚠ FORMATION SETTLE SUBMITTER: ${submitter} (gas balance ${balance ?? "unknown"})`,
    );
    if (balance !== null && balance < LOW_SUBMITTER_BALANCE_WEI)
      console.warn(
        `⚠ FORMATION SETTLE SUBMITTER IS LOW ON GAS (${balance}) — top ${submitter} up with USDC, or settles will stall with guardians' authorizations already signed`,
      );
  }

  /**
   * THE LEGAL-BODY FLOW's dependencies, built ONCE and only where the feature is on: the factory
   * set, and the controller every call to it is relayed through (the config refuses the first
   * without the second). Absent, the order doors are not mounted and no customer company is ever
   * quoted (`customerFacts` below carries no linked-body read).
   *
   * One repository, over the same db handle as the company stores, whose own transaction an order
   * is written in. One chain, over this process's `ArcAdapter` and public client, so a create goes
   * out through the same platform key and send lock as every other platform transaction; it does
   * not believe a head more than two minutes old. The doors' own budget is shared with nothing
   * else, and the two bucket maps hold one bucket per tenant (5 in a burst, one more every 10
   * seconds) and one per identity and tenant (3 in a burst, one more every 20 seconds).
   */
  const legalBodies =
    cfg.legalBodyFactory && cfg.controllerAddress ? new SqliteLegalBodyRepository(db) : undefined;
  // The attestor's address is public: it is what a reader checks a statement's signature against.
  // With the legal-body feature on and no key, no statement can be signed (on mainnet the config
  // refuses to boot in that shape), and the boot says so.
  if (cfg.attestation) opsLog("attestation_key_loaded", { attestor: cfg.attestation.address });
  else if (legalBodies) opsLog("legal_body_statements_off", { reason: "no_attestation_key" });
  const legalBodyFlow = cfg.legalBodyFlow ?? LEGAL_BODY_FLOW_DEFAULTS;
  /**
   * THE GUARDIANS' RECORDED EMAIL ADDRESSES, over the same db handle, as the company stores the
   * order doors read are: one record, read by the adoption doors' steps (the order deps'
   * `grantSafety` below) and written by the address's own two doors (`legalBodyGuardianEmail`),
   * both wired only where the order doors are.
   */
  const guardianEmails = new SqliteGuardianEmailRepository(db);
  /**
   * THE LINKS OF THE GUARDIAN'S NOTICES, over the same db handle: one record, minted by the
   * notice's queue (the order deps' `grantSafety` below) and read, cancelled and reported by the
   * link's own three doors (`legalBodyNotices`), both wired only where the order doors are.
   */
  const grantNoticeLinks = new SqliteGrantNoticeLinkRepository(db);
  /**
   * The ONE chain of the legal-body feature, for the order doors, the public statement and the
   * reader of the factory's changes alike. None believes a head more than two minutes old: a
   * create is not sent on a stale view, a statement never signs one, and no window of changes is
   * read past one. A statement's snapshot reads through the Multicall3 listed for this chain, if
   * one is; every other read ignores it.
   */
  const legalBodyChain =
    legalBodies && cfg.legalBodyFactory
      ? new LegalBodyChain({
          publicClient,
          arc,
          chainId: cfg.chainId,
          factory: cfg.legalBodyFactory,
          identityRegistry: cfg.identityRegistry,
          maxHeadAgeSeconds: 120,
          multicall3: MULTICALL3_BY_CHAIN[cfg.chainId],
          factoryListsVersions: factoryKindProved(legalBodyFactoryVersionCount) !== null,
          startVersion: legalBodyStartVersion,
        })
      : undefined;
  const legalBodyOrders =
    legalBodies && cfg.legalBodyFactory && legalBodyChain
      ? {
          repo: legalBodies,
          // The guardians' adoptions of their orders' agreements: the link doors require one.
          adoptions: new SqliteLegalBodyAdoptionRepository(db),
          // The grants of orders on the Charter, over the same handle the order's transaction
          // writes through, so a grant is written in that transaction.
          grants: new SqliteCharterGrantRepository(db),
          // The Guardian's narrowings and revocations of those grants, over the same handle: every
          // reader of a created legal body's grant reads them with its versions.
          grantChanges: new SqliteCharterGrantChangeRepository(db),
          // The notes of the company's pot, built once here, over the same handle, and given to the
          // pot's deps below, which write them: the order's view says whether a pot was ever noted
          // for a body (`potNoted`), and "My agents" gives a replaced or superseded one a row.
          pots: new SqliteLegalBodyPotRepository(db),
          companies,
          declarations: companyDeclarations,
          checks: companyChecks,
          // The steps the attestation reads too: a formed company is eligible once its filing is
          // confirmed.
          formationSteps: (companyId: string) => formationRequests.stepsOf(companyId),
          world: worldId,
          // The guardian identity record built above: on production an order requires a verified
          // one, as the declared door does; a sandbox never reads it.
          identity,
          chain: legalBodyChain,
          // The agreements, in the file store every other document is in.
          docStore,
          deployment: { chainId: cfg.chainId, factory: cfg.legalBodyFactory },
          identityRegistry: cfg.identityRegistry,
          texts: legalTexts,
          environment: legalBodyEnvironment(cfg),
          // Where the Guardian lives: the record and the switch the identity check reads. The order
          // door asks the declaration where the pair's needs and the switch say; no other door of
          // an order does. The agreement's answer and the two adoption doors read the same switch
          // for the Guardian's notice, as the residence doors and the notice's public door do.
          guardianScope: identityGuardianScope,
          amendmentDelaySeconds: legalBodyFlow.amendmentDelaySeconds,
          maxOpenPerTenant: legalBodyFlow.maxOpenPerTenant,
          maxOrdersPerTenantPerDay: legalBodyFlow.maxOrdersPerTenantPerDay,
          maxCreatesPerTenantPerDay: legalBodyFlow.maxCreatesPerTenantPerDay,
          maxCreatesPerDay: legalBodyFlow.maxCreatesPerDay,
          adoptionMaxAgeSeconds: legalBodyFlow.adoptionMaxAgeSeconds,
          // The steps before a grant is served for signature, at the adoption doors: required on
          // production, and on a test deployment with LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX.
          grantSafety: {
            onSandbox: cfg.legalBodyGrantSafetyOnSandbox ?? false,
            emails: guardianEmails,
            // The notice's queue over the one database: the outbox of `email` was built over `db`
            // above, and the links and the transaction are this handle's, so a notice's emails and
            // its link are written all or nothing. None without an email system.
            notice: grantNoticeDepsOf(email, {
              emails: guardianEmails,
              links: grantNoticeLinks,
              transaction: <T>(fn: () => T) => legalBodies.transaction(fn),
            }),
            // The presence check, in World App: the Guardians' World ID sessions and the checks,
            // over the one database. Every check left pending by the last process is failed here,
            // as its request with World is gone. No opener or settler is wired yet, so for a World
            // ID Guardian the request door answers 503 presence_unavailable once its other steps
            // pass; an account Novi Corpus admits without World ID passes it with no World App.
            presence: startGrantPresence(
              {
                sessions: new SqliteGuardianWorldSessionRepository(db),
                checks: new SqliteGrantPresenceCheckRepository(db),
              },
              undefined,
            ),
          },
          doorBudget: new TokenBucket(20, 1),
          tenantBucket: bucketsByKey(5, 1 / 10),
          identityBucket: bucketsByKey(3, 1 / 20),
          transaction: <T>(fn: () => T) => legalBodies.transaction(fn),
          // The door checks built above: the order gates on the wallet and the name it prints; the
          // two adoption doors read the account's hold, where the grant needs the steps.
          screening,
          // The access list built above: the order's first gate.
          access,
          // An order still names the session's wallet as the Guardian, which is not a company's
          // guardian account: none is taken where companies have one. With the setting off again,
          // none for a company that has one, nor for a founder who signs in with Face ID.
          ordersNotOpen: accountTable !== null,
          guardianFacts: guardianFactsOf(db),
        }
      : undefined;

  /**
   * THE GAS SEED's dependencies, wherever the order doors' are, and over those same deps: a
   * one-time native amount an identity's owner pays its pointer transaction with. The amount is
   * LEGAL_BODY_GAS_SEED_USDC in wei (on Arc the native unit is USDC, with 18 decimals), 0 (off)
   * when unset. The owner's code and balance are read through the public client, and so is the
   * transfer's gas, estimated from the platform key's address, the one the adapter sends from. The
   * platform's outflow meter is asked before a seed is recorded and fed once it is sent, on the
   * `gas_seed` path the agent pockets' seeds count on too. The send is the adapter's native send
   * in its two halves: the transfer prepared with the gas limit the seed gives it and no lock
   * held, before the seed is recorded; then numbered, signed and broadcast through the one
   * chokepoint every platform-signed transaction shares, so a seed takes its nonce like any other.
   */
  const legalBodyGasSeed: GasSeedDeps | undefined = legalBodyOrders
    ? {
        orders: legalBodyOrders,
        amountWei: parseEther(cfg.legalBodyGasSeedUsdc ?? "0"),
        readCode: (address) => publicClient.getCode({ address }),
        readBalance: (address) => publicClient.getBalance({ address }),
        estimateTransferGas: (to, value) =>
          publicClient.estimateGas({ account: executor.address, to, value }),
        checkOutflow: (valueAtomic) => outflows.check(valueAtomic),
        prepareTransfer: (to, value, gas) => arc.prepareNativeAsPlatform(to, value, gas),
        sendPrepared: (prepared) => arc.sendPreparedAsPlatform(prepared),
        recordOutflow: (valueAtomic, hash) => outflows.record("gas_seed", valueAtomic, hash),
      }
    : undefined;

  /**
   * THE TREASURY OF RECORD's dependencies, wherever the order doors' are: the record, over the db
   * handle the legal-body store writes through (a declaration and its event are one transaction of
   * that store), and the registry a declaration is checked against, read through this process's
   * `ArcAdapter`: `getAgentWallet` on `cfg.identityRegistry`, the registry the statements read. The
   * public lookups read the same record for the block they serve beside a statement.
   */
  const legalBodyTreasury: LegalBodyTreasuryDeps | undefined = legalBodyOrders
    ? { repo: new SqliteLegalBodyTreasuryRepository(db), registry: arc }
    : undefined;

  /**
   * THE COMPANY'S POT, wherever the order doors are and this chain has the pot's table (Arc
   * mainnet and testnet). Its doors are mounted at boot, and answer only once this process has
   * verified the code of the seven contracts the pot is built from: the start-up check is STARTED
   * here and never awaited (Rulings R1 and R11), so the server boots and runs in every outcome of
   * it. Its flag (`potGate.offered`) decides both `/config.legalBodies.pot` and whether the doors
   * answer. A check that could not read the node is tried again once a minute; a mismatch, and any
   * other error, every ten minutes; the reason is in the boot log only, and an ops line says the
   * pot is off (CRITICAL, so on the alert channel, for a mismatch, another error, and the fifth
   * failed read in a row). With LEGAL_BODY_POT=off no check is started and the flag stays false;
   * the deps are built all the same, so what works while the pot is off still works.
   *
   * The notes are written over the db handle the legal-body store writes through (a note and its
   * event are one transaction of that store), through the one repository the order doors' deps
   * hold, so their view reads the same notes; the agent's key is read from the registry through
   * this process's `ArcAdapter` (`getAgentWallet` on `cfg.identityRegistry`, as the treasury of
   * record reads it); the code of a noted address through the public client; the grant that caps
   * the ceiling from the orders' grants, their changes and the agreements' store.
   */
  const potTable = potAddresses(cfg.chainId);
  const potGate =
    legalBodyOrders && potTable
      ? cfg.legalBodyPot === "off"
        ? potGateOff()
        : startPotContractsGate({
            check: () => assertPotContracts(publicClient, potTable),
            chainId: cfg.chainId,
          })
      : undefined;
  const legalBodyPot: LegalBodyPotDeps | undefined =
    legalBodyOrders && potTable && potGate
      ? {
          repo: legalBodyOrders.pots,
          registry: arc,
          bodies: legalBodyOrders.repo,
          chain: new SafePotChain({ publicClient, addresses: potTable }),
          chainId: cfg.chainId,
          now: Date.now,
          grants: legalBodyOrders.grants,
          grantChanges: legalBodyOrders.grantChanges,
          docStore,
          offered: potGate.offered,
        }
      : undefined;

  /**
   * WHETHER THIS PROCESS OFFERS GUARDIAN ACCOUNTS: the same check of pinned contracts, for the seven
   * an account is built from, started only where the setting is on.
   */
  const accountGate = accountTable
    ? startAccountGate({
        check: () => assertAccountContracts(publicClient, accountTable),
        chainId: cfg.chainId,
      })
    : undefined;
  const accountChain = accountTable
    ? new GuardianAccountChain({ publicClient, addresses: accountTable, chainId: cfg.chainId })
    : undefined;

  /**
   * THE FOUNDERS' FACE ID SIGN-IN: read by every sign-in, and by the doors of the sign-up where
   * guardian accounts are on. One limiter of new accounts for both ways to open one. The look at the
   * parent organization's origins is started here and never awaited: it writes lines and closes
   * nothing.
   */
  const limitNewAccounts = newAccountLimiter();
  const founderFaceId = founderFaceIdOf(cfg);
  if (founderFaceId) void reportParentOrigins(founderFaceId);
  const founder = founderDepsOf(db, {
    accounts,
    accessList,
    invitationRequired: access.required,
    newAccountLimiter: limitNewAccounts,
    platform: platformAddresses(cfg),
    faceId: founderFaceId,
    chainId: cfg.chainId,
    screening,
  });

  const companyDeps = formationDeployment
    ? {
        companies,
        parties: formationParties,
        requests: formationRequests,
        pin: formationDeployment,
        sandboxSyntheticPii: formationCfg.sandboxSyntheticPii,
        maxPerTenant: formationCfg.maxPerTenant,
        dailyCeiling: formationCfg.dailyCeiling,
        // FORMATION_MAX_TOTAL, the formed door's total cap on production. The config's formed
        // door reads it from here too (`formation.companyDeps`), so the two cannot differ.
        maxTotal: formationCfg.maxTotal,
        // The SSN keyring (§4.2). Absent everywhere except production doola, where it is a boot
        // invariant — and its absence makes the door REFUSE the field, never store it in clear.
        pii: formationCfg.pii,
        world: worldId,
        // The formed door's gates (`createCompany` step 0): the guardian identity record built
        // above, and the network's environment, which with doola's pin decides the door's own
        // (`formedDoorEnvironment`). The access list built above is its first gate and the party
        // intake's; where it is not required, a production formed door refuses.
        identity,
        access,
        legalBodyEnvironment: legalBodyEnvironment(cfg),
        // The formed door's draft gate reads the agreement of the pair the order doors serve, and
        // the formed door and the party doors its needs.
        legalTexts,
        // Where the Guardian lives: the record and the switch the identity check reads. The formed
        // door and the party doors ask the declaration where the pair's needs and the switch say.
        guardianScope: identityGuardianScope,
        // With payment on, `createCompany` lands the company `draft` and writes its quote in the
        // same transaction. Absent = the beta shape, where every company lands `ready`.
        payment: formationPayment,
        // The door checks: the formed create, its edit of the names and the settle gate on them.
        screening,
        // GUARDIAN_ACCOUNTS: the formed door binds an account to each company it creates. With the
        // setting off again, it makes none for a founder who signs in with Face ID.
        ...(accountGate ? { guardianAccounts: { founder, offered: accountGate.offered } } : {}),
        guardianFacts: guardianFactsOf(db),
      }
    : undefined;

  /**
   * THE GUARDIAN'S RECORDED EMAIL ADDRESS, wherever the order doors are: the record the adoption
   * doors read (`guardianEmails` above), and the formation parties, whose address a formed
   * company's Guardian is offered to confirm. Its two doors are mounted beside the order doors,
   * over their deps; a change of the address also spends a budget of its own.
   */
  const legalBodyGuardianEmail: GuardianEmailDeps | undefined = legalBodyOrders
    ? {
        emails: guardianEmails,
        parties: formationParties,
        // three changes in a burst, one more every hour, per Guardian
        changeBucket: bucketsByKey(3, 1 / 3600),
      }
    : undefined;

  /**
   * THE LINK IN A NOTICE TO THE GUARDIAN'S RECORDED EMAIL ADDRESS, wherever the order doors are:
   * its three public doors read, cancel and report over the order doors' deps and the links the
   * queue mints (`grantNoticeLinks` above), all on this db handle, so a cancel and its abandon are
   * one transaction. Their budget is their own, one bucket per caller address (10 in a burst, one
   * more every 6 seconds), shared with nothing else.
   */
  const legalBodyNotices: GrantNoticeDoorDeps | undefined = legalBodyOrders
    ? { orders: legalBodyOrders, links: grantNoticeLinks, callerBucket: bucketsByKey(10, 1 / 6) }
    : undefined;

  // Whether a company stands behind an open legal body created on this chain by `factory`, and by
  // no other: read for a sandbox company's abandon only. A missing store keeps every company, as
  // `hasOpenLegalBody` below does.
  const hasOpenLegalBodyOn = (factory: Address) => (companyId: string) =>
    legalBodies === undefined ||
    legalBodies.hasOpenForCompanyOn({ chainId: cfg.chainId, factory }, companyId, Date.now());

  /**
   * The CUSTOMER COMPANY doors' dependencies (declare an existing Wyoming LLC, abandon it, upload
   * its evidence), built ONCE and only where `customerDoorsEnabled`: the legal-body factory is set
   * and, on a production deployment, the deployment charges, so a body could never read `active`
   * for free. Absent, the doors are not mounted; the view facts (`customerFacts` in
   * `entityViewDeps`) are wired regardless.
   *
   * The repositories are the SAME instances the views read, over the same db handle the
   * transaction runs on, and the document index and file store are the ones the document routes
   * read, so a tenant downloads its upload where it downloads every document. Whether a company
   * stands behind an open legal body is read from the legal-body store above.
   */
  const customerCompanies =
    cfg.legalBodyFactory && customerDoorsEnabled(cfg)
      ? {
          companies,
          declarations: companyDeclarations,
          checks: companyChecks,
          world: worldId,
          chainId: cfg.chainId,
          // The statement's typed-data domain names this factory, so a statement signed for one
          // deployment is worth nothing on another.
          factory: cfg.legalBodyFactory,
          environment: legalBodyEnvironment(cfg),
          // The guardian identity record built above: on production the doors require a verified
          // one and write the declarant's name from it; a sandbox never reads it.
          identity,
          text: legalTexts.declaration,
          // Where the Guardian lives: the pair's needs, and the record and the switch the identity
          // check reads. Both doors ask the declaration where the needs and the switch say.
          productionNeeds: legalTexts.productionNeeds,
          guardianScope: identityGuardianScope,
          // What the adoption of the agreement served asks of the company, said with the statement
          // to sign: null where its adoption asks nothing in words.
          adoptionRule: adoptionRuleOfVersion(legalTexts.agreement.text.version),
          maxOpenPerTenant: cfg.formation?.byoMaxOpenPerTenant ?? DEFAULT_BYO_MAX_OPEN_PER_TENANT,
          // The switch of the payment config built above: charging, a new company lands `draft`.
          paymentRequired: formationPayment.required,
          // A draft under 24 hours old, or a reserved, deployed or linked body. The store is there
          // wherever these doors are (both need the factory); were it ever missing, every company
          // would read as standing behind one, which only keeps it from being abandoned.
          hasOpenLegalBody: (companyId: string) =>
            legalBodies === undefined || legalBodies.hasOpenForCompany(companyId, Date.now()),
          // The same, counting only the open legal bodies the factory above created.
          hasOpenLegalBodyHere: hasOpenLegalBodyOn(cfg.legalBodyFactory),
          transaction: <T>(fn: () => T) => repo.transaction(fn),
          // The evidence uploads, through the index and the file store the document routes read.
          documents: formationDocuments,
          docStore,
          // The door checks built above: the statement and the create gate on the wallet and the
          // declared name.
          screening,
          // The access list built above: the statement's and the create's first gate.
          access,
        }
      : undefined;

  const runSaga: RunSaga = (i) =>
    runOnboarding({
      spec: i.spec,
      idempotencyKey: i.idempotencyKey,
      repo,
      docStore,
      arc,
      operatorSigner,
      usdc: cfg.usdc,
      metadataBaseUrl: cfg.metadataBaseUrl,
      ensParentName: cfg.ens?.parentName,
      ownerTenantId: i.tenantId,
      specJson: i.specJson,
      fundAmount: i.fundAmount,
      guardianPasskey: i.guardianPasskey,
      provision,
      signerForEntity,
      outflows,
      custody: i.custody,
      provisionCircle,
      circleSignerForEntity,
      derivePocketAddress,
      anchors,
      // Formation (Step 9) — the pin and the filer as ONE object (M3), so this root cannot hand
      // the saga a provider to pin without also handing it the client and the repositories that
      // would file for it. `environment` is the DEPLOYMENT's, deliberately separate from
      // `pin.environment`: an entity pinned earlier still owes its filing a correctly-routed
      // call, whatever the config has since become.
      formation: doolaApi
        ? {
            doola: doolaApi,
            requests: formationRequests,
            parties: formationParties,
            companies,
            environment: cfg.doola!.environment,
            // The SSN keyring (§4.2): the create forwards it ONCE and deletes it in the
            // transaction that records the company id.
            pii: formationCfg.pii,
            // A held account's filing parks until an operator decides.
            filingHeld,
          }
        : undefined,
    });

  const runner = new OnboardingRunner({
    repo,
    runSaga,
    fundCaps: { perCall: cfg.maxTreasuryFund, perTenantTotal: cfg.maxTreasuryFundedPerTenant },
    outflows,
    // Formation, re-keyed to companies (2026-08-26 §3). Present only where a company could be
    // minted or attached: the pin is copied from the company ROW inside the claim, so this block
    // carries the stores rather than a deployment pin.
    formation: formationDeployment
      ? {
          companies,
          requests: formationRequests,
          maxAgentsPerCompany: formationCfg.maxAgentsPerCompany,
        }
      : undefined,
  });
  const resumed = runner.reconcileInFlight();
  if (resumed) console.log(`Resumed ${resumed} in-flight onboarding(s)`);

  // ── The formation loop (design §5/§6/§7) ─────────────────────────────────────────────────
  //
  // All three parts share ONE dependency object, deliberately: the webhook processor and the
  // sweeper's poll are the same fetch-and-advance, and giving them separate wiring would be the
  // first step toward them disagreeing about what "filed" means.
  //
  // Every piece is gated on `doolaApi`, so a credential-less deployment mounts no receiver,
  // starts no timer, and reconciles nothing — the stub shape stays exactly as it was.
  // ── The view dependencies (C8) ───────────────────────────────────────────────────────────
  //
  // Built ONCE and spread into `buildApiApp`, which hands the same object to the MCP server. The
  // two surfaces used to be wired separately and the MCP one was missing the document index, so
  // `get_entity` over MCP described an entity with no legal documents while `GET /entities/:id`
  // described the same entity with two. Nothing errored; the agent surface was quietly less true.
  //
  // Always wired, credentials or not: these are plain SQL over the same database, not part of the
  // doola capability, and an entity already filed must stay describable — and its PDFs
  // downloadable — on a box that has since lost its doola block.
  const entityViewDeps = {
    // Company-keyed since the re-key: one filing, one set of steps, however many agents share it.
    formationSteps: (companyId: string) => formationRequests.stepsOf(companyId),
    // The batched twin the list routes use: one read per page instead of two per entity (M5).
    formationStepsMany: (companyIds: string[]) => formationRequests.stepsOfMany(companyIds),
    company: (companyId: string) => companies.find(companyId),
    companyMany: (companyIds: string[]) => companies.findMany(companyIds),
    companies,
    // The §7 sharing label, on the authenticated surfaces only. The SAME store, narrowed to the
    // two counting reads by `EntityViewDeps` — `/transparency` and `/metadata` build their rows
    // from `formationSummary` and never receive this object.
    companyAgents: companies,
    documents: formationDocuments,
    // A customer company's view: its declaration and the operator's latest check, read for
    // customer companies only. Wired whatever the configuration, like everything else here.
    customerFacts: {
      declarations: companyDeclarations,
      checks: companyChecks,
      // The rule of the pair served, so a view says whether a declaration takes an order here.
      declarationAccepted: (wordingVersion: string) =>
        declarationAccepted(legalTexts, wordingVersion),
      // The one fact that is NOT wired whatever the configuration: whether one of the company's
      // legal bodies is linked, which the payment doors require before they quote or settle a
      // customer company. Only where the legal-body feature is on; absent, they never do.
      ...(legalBodies
        ? { hasLinkedLegalBody: (companyId: string) => legalBodies.hasLinkedForCompany(companyId) }
        : {}),
    },
  };

  const doolaTasks = new TaskTracker("doola_webhook_task");
  // The filing email's queue (formed door, PR N-A), over the one email system built above; none
  // where the deployment has no email system (the testnet box).
  const filingEmail = filingEmailDepsOf(email, companies, formationParties);
  const formationDeps = doolaApi && {
    repo,
    requests: formationRequests,
    parties: formationParties,
    companies,
    documents: formationDocuments,
    docStore,
    events: doolaEvents,
    doola: doolaApi,
    // The DEPLOYMENT's environment, which is what every entity's pin is compared against.
    environment: cfg.doola!.environment,
    // The SSN keyring (§4.2). The sweeper hands it to the filing step, which needs it to rebuild
    // a body it already sent, and to the TTL leg, which needs only to erase.
    pii: formationCfg.pii,
    // The eighth leg's wiring (§6.4) — the SAME payment config and executor the settle route
    // holds, so the sweeper and the route resolve one payment through one set of rules. Absent
    // where the deployment does not charge, and the leg is then a no-op.
    payment:
      formationPayment.required && formationExecutor
        ? {
            payment: formationPayment,
            executor: formationExecutor,
            transaction: <T>(fn: () => T) => repo.transaction(fn),
          }
        : undefined,
    // The refund-overdue leg (F-A-2a): FORMATION_REFUND_DAYS, and the payment repository wired
    // whether or not this deployment charges now, since a refund is owed on a payment already
    // taken.
    refundDays: formationCfg.refundDays,
    payments: formationPayments,
    intervalMs: cfg.formation?.sweepMs ?? 60_000,
    // The anchor sub-saga (design §7). The SAME `anchors` repo the saga writes the v1 row with
    // and the SAME `arc` adapter the saga mints through — a second adapter would be a second
    // manager identity, and a second repo would be a second opinion about what the chain holds.
    anchor: { anchors, arc, chainId: cfg.chainId },
    // The settling window the anchor gate folds late facts over (§3). The sweep interval IS the
    // window: facts that land inside one tick become one amendment cycle per attached agent.
    sweepIntervalMs: cfg.formation?.sweepMs ?? 60_000,
    // Asked after the filing step writes a fact, by the sweeper and the webhook alike: the
    // guardian's filing email is queued once the company holds the State's three facts, once per
    // company. The queue never throws.
    onFilingFacts: (companyId: string) => {
      queueFilingEmail(filingEmail, companyId);
    },
    // A held account's filing parks until an operator decides.
    filingHeld,
  };
  const formationSweeper = formationDeps ? new FormationSweeper(formationDeps) : undefined;

  /**
   * THE LEGAL-BODY SWEEPER, where the feature is on: the order doors' own dependencies, so the
   * loop settles orders through the same repository, chain and lock the doors use, and takes no
   * token from their budgets. On its first tick and every 120th after it, it also runs the
   * customer companies' housekeeping. The evidence bytes are deleted through the file store, which
   * can delete, and the index the document routes read. A stale company is abandoned only when the
   * legal-body store says no body or order of its own is open, inside that store's IMMEDIATE
   * transaction: a write made meanwhile by another connection (an operator's command) is waited
   * for, not turned into a skipped busy error. The same housekeeping clears the Guardians' previous
   * email addresses whose seven days are over, on the sweeper's clock.
   *
   * Where guardian accounts are on, every tick after the binding checks creates and reads back those
   * that are due: over the founders' own rows, through the platform key's adapter.
   *
   * Every tick, after that, it reads the factory's changes and tells each body's
   * Guardian of them, on every deployment with a legal-body factory, with no setting: through the
   * order doors' repository, the one chain and the same document store, the notice's queue the
   * change doors use (none without an email system: the notice is skipped with its line, a
   * CRITICAL one on a production deployment, and the change is still noted), and its cursor over
   * the same db handle, so the window's notes and the cursor's move are one transaction of that
   * handle.
   */
  const legalBodySweepMs = cfg.legalBodySweepIntervalMs ?? DEFAULT_LEGAL_BODY_SWEEP_INTERVAL_MS;
  const legalBodySweeper = legalBodyOrders
    ? new LegalBodySweeper({
        ...legalBodyOrders,
        intervalMs: legalBodySweepMs,
        maxPerTick: LEGAL_BODY_SWEEP_MAX_PER_TICK,
        guardianAccounts:
          accountGate && accountChain && cfg.guardianAccounts
            ? {
                accounts: founder.guardianAccounts,
                sends: new SqliteGuardianAccountSendRepository(db),
                companies,
                checks: companyChecks,
                chain: accountChain,
                relay: arc,
                chainId: cfg.chainId,
                offered: accountGate.offered,
                maxCreatesPerDay: cfg.guardianAccounts.maxCreatesPerDay,
                screening,
                transaction: legalBodyOrders.transaction,
              }
            : undefined,
        changeNotices: legalBodyChain
          ? {
              repo: legalBodyOrders.repo,
              chain: legalBodyChain,
              docStore,
              cursor: new SqliteLegalBodyNoticeCursorRepository(db),
              notice: legalBodyOrders.grantSafety?.notice,
              transaction: <T>(fn: () => T) => legalBodyOrders.repo.transaction(fn),
              environment: legalBodyEnvironment(cfg),
            }
          : undefined,
        housekeeping: {
          expireEvidence: () =>
            expireEvidenceBytes({ documents: formationDocuments, docStore }, HOUSEKEEPING_BATCH),
          expireStaleCompanies: () =>
            expireStaleCustomerCompanies(
              {
                companies,
                declarations: companyDeclarations,
                checks: companyChecks,
                hasOpenLegalBody: (companyId: string) =>
                  legalBodyOrders.repo.hasOpenForCompany(companyId, Date.now()),
                transaction: <T>(fn: () => T) => legalBodyOrders.repo.transaction(fn),
              },
              HOUSEKEEPING_BATCH,
            ),
          // The Guardians' previous email addresses are kept for their seven days only.
          clearExpiredPreviousEmails: legalBodyGuardianEmail
            ? (nowMs: number) =>
                legalBodyGuardianEmail.emails.clearExpiredPrevious(
                  Math.floor(nowMs / 1000),
                  HOUSEKEEPING_BATCH,
                )
            : undefined,
        },
      })
    : undefined;

  // The daily re-check of names and wallets (`screening/recheck.ts`), where it runs
  // (`screeningRecheckRuns`: the checks enforce and the legal-body feature is configured): the
  // door checks built above, the source tables the subjects in use are read from, the wallet
  // table each account's own wallets are read from, this deployment, and each agent's wallet read
  // now through the legal-body chain. `scheduler:list` names the job by the same predicate.
  const screeningRecheck: RecheckDeps | undefined =
    screeningRecheckRuns(cfg) && legalBodyOrders && legalBodyChain
      ? {
          screening,
          companies,
          declarations: companyDeclarations,
          bodies: legalBodyOrders.repo,
          pots: legalBodyOrders.pots,
          deployment: legalBodyOrders.deployment,
          agentWallet: (agentId: bigint) => legalBodyChain.agentWallet(agentId),
          accounts,
          ...(accountTable ? { guardianAccounts: founder.guardianAccounts } : {}),
        }
      : undefined;
  /**
   * THE IN-PROCESS SCHEDULER (src/scheduler): named periodic jobs, run inside this process so the
   * box needs no cron line. Built only when the deployment registers at least one job: the
   * identity sweep where the PII key is set, the identity check's session sync where the Stripe
   * block is set (with the session service built above), the email delivery where the email
   * system is (handed the one built above), and the re-check where its deps are built just above.
   * A box with none of them, as the testnet box today, starts none. Each job's last run is kept in
   * `scheduled_job_runs`, so the count of failures in a row survives a restart.
   */
  const scheduledJobs = buildScheduledJobs(db, cfg, {
    identitySessions: identityCheck,
    email,
    screening: screeningRecheck,
  });
  const scheduler =
    scheduledJobs.length > 0
      ? new Scheduler({ runs: new SqliteScheduledJobRunRepository(db) })
      : undefined;
  for (const job of scheduledJobs) scheduler?.register(job);

  const jobDeps = buildJobDeps(cfg, db, repo, docStore, circleApi);
  // Credential-less boot: a deployment with no JOB_CLIENT_PRIVATE_KEY still starts, and jobs are
  // simply unavailable. Said out loud here because there is no jobs enable flag to hang a boot
  // refusal on — the routes are mounted on every deployment, so an operator who forgot the var
  // would otherwise first learn about it from a 503 in front of a user.
  if (!jobDeps.jobRunner) {
    console.warn(
      "⚠ jobs UNAVAILABLE: JOB_CLIENT_PRIVATE_KEY is not set, so there is no escrow payer — " +
        "creating or running a job answers 503; reading jobs already recorded still works",
    );
  } else {
    const resumedJobs = jobDeps.jobRunner.reconcileInFlight();
    if (resumedJobs) console.log(`Resumed ${resumedJobs} in-flight job(s)`);
  }

  const x402Demo = buildX402DemoDeps(cfg);
  // World gate on the demo seller: authorize human-backed agents (AgentBook on World Chain)
  // before requiring payment. Settlement stays on Arc, untouched.
  if (x402Demo && cfg.worldChain) {
    const host = new URL(x402Demo.resourceUrl).hostname;
    x402Demo.agentkit = {
      domain: host,
      resourceUrl: x402Demo.resourceUrl,
      network: x402Demo.network,
      store: new SqliteWorldStore(db),
      allowancePerHuman: cfg.worldChain.allowancePerHuman,
      worldChainRpc: cfg.worldChain.rpcUrl,
      agentBookAddress: cfg.worldChain.agentBook,
      // One url per chain we advertise (design v3 D10): the verifier is handed the url for
      // whichever chain the inbound payload names — Arc for a client that signed against the paid
      // route, World Chain for one that signed against `eip155:480`. An EIP-191 proof needs
      // neither (the address is recovered locally); an ERC-1271 proof needs the url for the chain
      // its smart account lives on, since verifying it is a contract call there.
      rpcUrls: { [x402Demo.network]: cfg.rpcUrl, [AGENT_BOOK_CAIP2]: cfg.worldChain.rpcUrl },
      rateWindowMs: (cfg.worldRateWindowHours ?? 24) * 3_600_000,
    };
    x402Demo.proofAgentKey = cfg.x402ProofAgentKey;
  }
  // The configured policy is carried by `buildX402DemoDeps` itself and therefore reaches the
  // paywall whether or not the World config survived (final pass C3) — announced here, outside the
  // block above, for the same reason: a box running `legal-bodies-only` with no World credentials
  // must say so and refuse (503), not fall through to `open` in silence.
  if (x402Demo) {
    console.warn(`⚠ x402 demo seller ENABLED at /x402-demo/quote (payTo ${x402Demo.payTo})`);
    if (x402Demo.trustPolicy === "accountable-only")
      console.warn("⚠ x402 seller policy: ACCOUNTABLE-ONLY — anonymous agents are refused (403)");
    if (x402Demo.trustPolicy === "legal-bodies-only")
      console.warn(
        "⚠ x402 seller policy: LEGAL-BODIES-ONLY — only agents that a registered legal body stands behind, one whose standing Novi states as active, are served (403 otherwise)",
      );
  } else if (cfg.enableX402Demo) {
    // The flag is on and the deps came back empty, which can only be the missing payout address.
    // Said out loud because the alternative to this line is an operator who set the flag, gets a
    // 404 on the demo, and concludes the flag did not take. Production refuses to boot on this
    // combination (env.ts); everywhere else the demo is simply not mounted.
    console.warn(
      "⚠ x402 demo seller NOT mounted: ENABLE_X402_DEMO is on but X402_DEMO_PAYTO is unset — " +
        "there is no payout address, and the platform account's is not a substitute for one",
    );
  }

  // AgentBook (design 2026-08-25 v3), in two halves.
  //
  // READING is unconditional: "does a verified human answer for this agent?" needs nothing but an
  // RPC URL, both of which have defaults, and the seller/buyer trust dials already read exactly
  // this way. WRITING is the optional half — it needs a funded submitter key AND the World portal
  // block, which is precisely `canRegisterAgentBook`, the same predicate the env.ts invariants and
  // GET /config use, so the boot gate and the advertised availability cannot drift.
  //
  // ONE rpc/contract pair for both halves: a reader and a registrar pointed at two different
  // AgentBooks would confirm registrations the seller check can never see.
  const agentBookRpc = cfg.worldChain?.rpcUrl ?? WORLD_CHAIN_DEFAULTS.rpcUrl;
  const agentBookContract = cfg.worldChain?.agentBook ?? WORLD_CHAIN_DEFAULTS.agentBook;
  // Through the predicate, so the submitter block is only in hand when the World portal block is
  // there too (the Orb gate reads `WorldStore`) — and so the presence of THIS value, not a second
  // hand-written condition, is what the write half below is built from.
  const submitter = canRegisterAgentBook(cfg) ? cfg.agentBook : undefined;
  const agentBook = {
    repo: new SqliteAgentBookRepository(db),
    reader: createAgentBookReader({ rpcUrl: agentBookRpc, contractAddress: agentBookContract }),
    store: new SqliteWorldStore(db),
    network: cfg.arcNetwork ?? ("testnet" as const),
    caps: { perEntityLifetime: 3, perTenantPerHour: 5 },
    // Status reads: their own allowance, so a dashboard refresh storm cannot starve a vouch and a
    // vouch storm cannot blind the chip. Reads are cached, so this covers misses only.
    readBudget: new TokenBucket(60, 2),
    registrar: submitter
      ? createAgentBookRegistrar({
          submitterPrivateKey: submitter.submitterPrivateKey,
          readRpcUrl: agentBookRpc,
          writeRpcUrl: submitter.rpcUrl,
          contractAddress: agentBookContract,
        })
      : undefined,
    budget: submitter ? new TokenBucket(30, 0.5) : undefined,
  };
  if (submitter)
    console.warn("⚠ AgentBook registration ENABLED at /entities/:id/agentbook/session");

  const ens = cfg.ens
    ? {
        signer: privateKeyToAccount(cfg.ens.signerKey),
        parentName: cfg.ens.parentName,
        metadataBaseUrl: cfg.metadataBaseUrl,
        identityRegistry: cfg.identityRegistry,
        chainId: cfg.chainId,
        resolverAddress: cfg.ens.resolverAddress,
        labelAliases: cfg.ens.labelAliases,
        // Published on the apex: the address that signs the public statements, never its key.
        attestor: cfg.attestation?.address,
      }
    : undefined;
  if (ens) console.warn(`⚠ ENS gateway ENABLED at /ensgateway (parent ${ens.parentName})`);

  /**
   * Where the lookup points a seller for the human-readable version of the same facts.
   *
   * The transparency PAGE is on the web origin; a deployment with no explicit one (the dev
   * default, `*`) falls back to this API's own `/transparency`, which every deployment serves.
   * Wrapped because a misconfigured WEB_ORIGIN — anything `new URL` will not take — must cost a
   * less useful link and NEVER the API's ability to boot.
   */
  const transparencyLink = (() => {
    for (const base of [cfg.webOrigin, cfg.metadataBaseUrl]) {
      try {
        return new URL("/transparency", base).toString();
      } catch {
        // next candidate
      }
    }
    return `${cfg.metadataBaseUrl}/transparency`;
  })();

  // The legal-body half of the demo seller (design 2026-09-10 D4/D5). Wired HERE rather than up
  // in the x402 block because the refusal quotes `transparencyLink`, which is derived just above.
  //
  // The SAME resolver instance the buyer dial and the public lookup hold (D1), and the SAME base
  // url the lookup's own links are built from — a refusal that pointed a stranger's agent at a
  // different host, or at a second resolver, is how one suspension ends up meaning two things.
  if (x402Demo?.agentkit)
    x402Demo.legalBody = {
      resolver: legalBody,
      // The API's OWN origin when the deployment names one (PUBLIC_API_URL). On prod
      // METADATA_BASE_URL is the www/backend proxy, and that proxy's response allowlist drops
      // the CORS header and Cache-Control — so a browser-side seller following this link from a
      // refusal would get a CORS error instead of an answer.
      lookupBaseUrl: cfg.publicApiUrl ?? cfg.metadataBaseUrl,
      onboardUrl: "https://www.novicorpus.com/",
      transparencyUrl: transparencyLink,
    };

  /**
   * The SHARED public read budget of the two public legal-body routes, the lookup by address and
   * the statement by agent: 30 burst, 1 per second sustained, and spent only on a memo MISS. ONE
   * instance for both, so switching routes buys no second allowance on the RPC.
   *
   * Smaller than the AgentBook status budget on purpose: both routes are UNAUTHENTICATED, so
   * nothing else bounds how often they are asked, and every miss reads the chain over the same
   * RPC the trust dials and the sweeper share. A judge refreshing a page rides the memo.
   */
  const publicReadBudget = new TokenBucket(30, 1);

  /**
   * The public legal-body STATEMENT's dependencies (`GET /legal-bodies/by-agent/:agentId`, and the
   * lookup's answer for a Minimal legal body), only where the legal-body feature is on (its store
   * and its chain exist) AND the attestation key is set. Without the key no statement can be
   * signed, so there is no statement door at all, and the lookup answers as it does without it.
   *
   * The stores and World are the instances the customer company and order doors use, and the
   * chain is the order doors' own. The statement is signed with the attestation key, which holds
   * no other role on this box. It links to the transparency page the lookup links to, names the
   * lookup's network, and builds its own link on the API's public origin, as the lookup's paid
   * link is built.
   */
  const legalBodyStatements: LegalBodyStatementDeps | undefined =
    legalBodies && legalBodyChain && cfg.attestation
      ? {
          repo: legalBodies,
          statements: new SqliteLegalBodyStatementRepository(db),
          companies,
          checks: companyChecks,
          declarations: companyDeclarations,
          // The order doors' reader: whether the State filed a company Novi formed, and its EIN.
          formationSteps: (companyId: string) => formationRequests.stepsOf(companyId),
          world: worldId,
          // The guardian identity record built above: on production the lookup by agent states,
          // unsigned, whether it is verified; a sandbox never reads it.
          identity,
          chain: legalBodyChain,
          // The order doors' deployment: this chain id and the factory the chain reads.
          deployment: { chainId: cfg.chainId, factory: legalBodyChain.factory },
          identityRegistry: cfg.identityRegistry,
          environment: legalBodyEnvironment(cfg),
          signer: privateKeyToAccount(cfg.attestation.key),
          readBudget: publicReadBudget,
          network: agentBook.network,
          links: {
            transparency: transparencyLink,
            statementBase: `${(cfg.publicApiUrl ?? cfg.metadataBaseUrl).replace(/\/+$/, "")}/legal-bodies/by-agent/`,
            // The form of an agent's signed act, on the same base: the address the Charter block
            // names, served by `legalBodyActForm.ts` wherever the Charter record is wired.
            actForm: `${(cfg.publicApiUrl ?? cfg.metadataBaseUrl).replace(/\/+$/, "")}/legal-bodies/act-form/1`,
          },
        }
      : undefined;

  /**
   * THE CHARTER IN THE PUBLIC RECORD's dependencies, wherever the statement's are: the statement's
   * own legal-body store, the grants of orders on the Charter, their changes and the first
   * publications of a Charter, all over the db handle that store writes through, and the file store
   * every agreement is in. The two public lookups read it for the `charter` block they serve beside
   * a statement, and the Charter's text route reads it for the text.
   */
  const legalBodyCharter: CharterRecordDeps | undefined = legalBodyStatements
    ? {
        bodies: legalBodyStatements.repo,
        grants: new SqliteCharterGrantRepository(db),
        grantChanges: new SqliteCharterGrantChangeRepository(db),
        publications: new SqliteCharterPublicationRepository(db),
        docStore,
      }
    : undefined;

  /**
   * The dispute pilot's cases, public and read only (`GET /pilot/cases`), only on a box with the
   * pilot block or the Kleros block: elsewhere there is no pilot and both routes are a 404. The
   * table is read through the pilot's own repository (the API never writes it), and the stored
   * evidence text and lookup answers through this API's document store. The two link bases come
   * from the pilot's helpers, and the environment is the deployment's network, as the AgentBook
   * deps name it.
   */
  const pilotCases: PilotCaseDeps | undefined =
    cfg.pilot || cfg.kleros
      ? {
          cases: new SqlitePilotCaseRepository(db),
          docStore,
          explorerBase: pilotExplorerBase(cfg),
          lookupBase: pilotLookupBase(cfg),
          environment: cfg.arcNetwork ?? "testnet",
        }
      : undefined;

  // The statement reads' once-a-minute ops lines: built here so the shutdown below prints what
  // they still hold.
  const statementReadLines = cfg.funnel?.salt ? new StatementReadLines() : undefined;
  const foundingEnv = foundingFromEnv(process.env);
  // Who is calling, for every limit and count kept per caller: built once, over the secret the
  // website signs its visitor's address with. Its start line says whether this API holds one.
  const callerAddress = websiteCallerAddress({
    secrets: cfg.websiteCaller?.secrets ?? [],
    nowSec: () => Math.floor(Date.now() / 1000),
  });

  const app = buildApiApp({
    webOrigin: cfg.webOrigin,
    nonceStore,
    // A sign-in finds or opens the wallet's account, at most ten new ones an hour per network,
    // and each session is a row of its own.
    accounts,
    sessions: new SqliteSessionStore(db),
    newAccountLimiter: limitNewAccounts,
    founder,
    founderDoors:
      accountGate && accountChain
        ? { guardianAccountsOffered: accountGate.offered, accountChain }
        : undefined,
    // The funnel's first stage: every box records an account's first sign-in.
    tenantFirstSeen: new SqliteTenantFirstSeenRepository(db),
    // The funnel's last stage, only where FUNNEL_SALT is set: without the salt no statement read
    // is recorded (a production box cannot boot without it, `assertFunnelConfig`). The boot time
    // is kept as the day reads are recorded since, so the weeks before a first read print 0.
    statementReads: cfg.funnel?.salt
      ? {
          repo: new SqliteStatementReadRepository(db, { bootedAt: Date.now() }),
          salt: cfg.funnel.salt,
          lines: statementReadLines,
        }
      : undefined,
    siweDomain: cfg.siweDomain,
    chainId: cfg.chainId,
    identityRegistry: cfg.identityRegistry,
    jwtSecret: cfg.authJwtSecret,
    jwtTtlSec: cfg.authJwtTtlSec,
    platformManagerAddress,
    // Explicit apex target (design §5): unset keeps today's address — the platform signing key —
    // so controller mode never silently repoints the apex at a contract that cannot be paid.
    // Checksum-normalized ONCE here rather than on every gateway request (loadConfig already
    // validated the shape; this pins the canonical casing at the seam).
    ensApexAddress: getAddress(cfg.ensApexResolvesTo ?? executor.address),
    walletProviderDefault: cfg.walletProviderDefault,
    circleCustodyAvailable: Boolean(provisionCircle),
    // Minimal-only when FACTORY_ADDRESS is unset: the onboard doors refuse, and onboard_agent is
    // not advertised over MCP.
    fullProductAvailable: Boolean(cfg.factoryAddress),
    // One predicate shared with the env.ts boot invariant (canProvisionTurnkey) — the advertised
    // availability and what provisioning actually needs can never drift apart. A deployment that
    // ships no TURNKEY_* is turnkey-less by construction — the mainnet circle-only shape.
    turnkeyCustodyAvailable: turnkeyServiceable,
    // Formation (design §2). ONE object: `canFormEntities` — the same predicate the env.ts boot
    // invariants use, so the boot gate and the advertised availability cannot drift apart — and
    // the environment it is available IN, which the honesty invariant makes inseparable from it.
    // Availability is NOT the pin: a box with credentials but FORMATION_REQUIRED off still
    // advertises the capability while pinning nothing.
    formation:
      canFormEntities(cfg) && companyDeps
        ? {
            environment: cfg.doola!.environment,
            required: formationCfg.required,
            sandboxSyntheticPii: formationCfg.sandboxSyntheticPii,
            maxPerTenant: formationCfg.maxPerTenant,
            dailyCeiling: formationCfg.dailyCeiling,
            maxAgentsPerCompany: formationCfg.maxAgentsPerCompany,
            parties: formationParties,
            requests: formationRequests,
            companies,
            pin: { provider: "doola", environment: cfg.doola!.environment },
            // The ONE method the compliance route calls, narrowed here rather than handed the
            // whole client (§7). Present only with a client to call it on.
            compliance: doolaApi,
            // The same object the shim uses; the doors add only their own transaction.
            companyDeps,
            // …and the payment config the quote/settle/cancel routes read. The SAME object
            // `companyDeps` carries, so the door that quotes and the door that settles can never
            // disagree about the fee, the payee or the domain.
            payment: formationPayment,
            // …and the fee ITSELF, whether or not this box charges: the beta sentence quotes it.
            feeUsdc: formationCfg.payment.feeUsdc,
            // The submitter. Present only where the box CHARGES, so a deployment that has
            // stopped can still read its payments while having no settle path wired at all.
            paymentExecutor: formationPayment.required ? formationExecutor : undefined,
            // What the formed door's waiting screen says a filing usually takes.
            filingWorkingDays: formationCfg.filingWorkingDays,
          }
        : undefined,
    // The view dependencies, as ONE object shared with the MCP surface below (C8).
    ...entityViewDeps,
    // The customer company doors, where this deployment mounts them.
    customerCompanies,
    // The legal-body order doors, where the feature is on.
    legalBodyOrders,
    // …and the gas seed's door beside them.
    legalBodyGasSeed,
    // The public statement, where the feature is on and the attestation key is set.
    legalBodyStatements,
    // The treasury of record: its door beside the order doors, its record read by the lookups.
    legalBodyTreasury,
    // The company's pot: its two doors beside the order doors, answering once its contracts are
    // verified.
    legalBodyPot,
    // The Guardian's recorded email address: its two doors beside the order doors.
    legalBodyGuardianEmail,
    // The link in a notice to that address: its three public doors.
    legalBodyNotices,
    // The Charter in the public record, where the statement is: read by the two lookups and the
    // Charter's text route.
    legalBodyCharter,
    // The inbound receiver (design §6). Present only with credentials: a box that cannot verify a
    // signature has no business owning the URL.
    doola:
      doolaApi && formationDeps
        ? {
            environment: cfg.doola!.environment,
            webhookSecret: cfg.doola!.webhookSecret,
            webhookSecretPrevious: cfg.doola!.webhookSecretPrevious,
            events: doolaEvents,
            tasks: doolaTasks,
            // The receiver hands over ids; this is where they become a re-fetch (audit H2).
            process: (wake) => processDoolaEvent(formationDeps, wake),
          }
        : undefined,
    repo,
    docStore,
    runner,
    passkeyRpId: cfg.passkeyRpId,
    apiKeys,
    passkeys,
    challenges,
    arc,
    jobs: jobDeps.jobs,
    jobRunner: jobDeps.jobRunner,
    jobClientAddress: jobDeps.jobClientAddress,
    jobEvaluatorAddress: jobDeps.jobEvaluatorAddress,
    refundJob: jobDeps.refundJob,
    maxJobBudget: cfg.maxJobBudget,
    maxInflightJobsPerTenant: cfg.maxInflightJobsPerTenant,
    agentRuns,
    mcpPublicUrl: cfg.mcpPublicUrl,
    // The API's own public origin, only as the deployment names it: the paid check's quote names
    // its address on it. No fallback to METADATA_BASE_URL, which in production is a proxy that
    // drops the x402 headers and CORS; unset, the quote keeps the request's own URL, as before.
    publicApiUrl: cfg.publicApiUrl,
    linkCodes: new SqliteLinkCodeStore(db),
    // The external track record (design 2026-10-23), where a provider is configured: the same
    // read client and the same identity read the rest of the box uses.
    externalRecord: cfg.externalRecord
      ? externalRecordDeps({
          config: cfg.externalRecord,
          publicClient,
          registry: cfg.reputationRegistry,
          readMetadata: (agentId, key) => arc.getAgentMetadata(agentId, key),
        })
      : undefined,
    payments,
    pocketFunding,
    x402Demo,
    ens,
    worldId,
    identity,
    // The access list, the one object built above and handed to the doors: the app refuses to
    // build where it is required and a mounted door holds another.
    access,
    // The door checks, the one object built above: `/world-id/me` reads the account's hold off it.
    screening,
    email,
    // The automatic identity check and its webhook, where the Stripe block is set: the check's
    // record is `identity` above, and the two name one environment (the app's build refuses two).
    identityCheck,
    stripeIdentity,
    // Where the Guardian lives: its two doors with the identity step, and the notice's public door.
    guardianResidence,
    agentBook,
    /**
     * The public legal-body lookup, `GET /legal-bodies/:address` (design 2026-09-10 D3).
     *
     * The SAME resolver instance the buyer dial got above (D1) — not a second one built from the
     * same parts, which is how two surfaces end up disagreeing about one suspension.
     */
    hedera,
    legalBody: {
      resolver: legalBody,
      // The resolver's own two reads, UNWRAPPED — the Hedera `check_policy` tool holds an entity
      // record already, so it needs the reads and not the address lookup. Same `arc` adapter the
      // resolver above closes over, so the two can never answer differently about one suspension.
      chainReads: {
        legalStatus: (proxy) => arc.legalStatus(proxy),
        treasuryPaused: (treasury) => arc.treasuryPaused(treasury),
      },
      // The shared public read budget (above): the statement by agent spends the same one.
      readBudget: publicReadBudget,
      links: {
        transparency: transparencyLink,
        // The base the on-chain `metadataURI` is built from (workflow/onboarding.ts), so the link
        // a seller follows is the very document the chain points at.
        metadataBase: cfg.metadataBaseUrl,
        // …and the API's OWN origin for the PAID link that document publishes (the Hedera
        // `verifyUrl`), resolved exactly as the demo wall and `lookupBaseUrl` above resolve it.
        // The www proxy the metadata base names in production forwards no x402 header, so a
        // buyer following a paid url through it gets a 402 it cannot pay.
        publicApiBase: cfg.publicApiUrl ?? cfg.metadataBaseUrl,
      },
      // The SHARED projection, through the same two lookups `/transparency` reads (M5's
      // company-keyed pair), so a public surface cannot describe a filing differently from the
      // public surface next door.
      formationSummary: (companyId: string) =>
        formationSummary(
          entityViewDeps.company(companyId),
          entityViewDeps.formationSteps(companyId),
        ),
      // The AgentBook status route's derivation, verbatim — one deployment, one named chain.
      network: agentBook.network,
    },
    standingExposure,
    // The pilot's cases, where the pilot or the Kleros block is set.
    pilotCases,
    founding: { ...foundingEnv, db, take: foundingLimiter() },
    callerAddress,
  });

  const port = Number(process.env.PORT ?? 8789);
  const server = serve({ fetch: app.fetch, port });
  console.log(`Wizard API listening on :${port}`);

  // ── C4. The formation reconcile happens AFTER the socket is listening, never before it.
  //
  //    It used to be `await formationReconcile(sweeper)` up beside the other two reconcilers, and
  //    that put doola on the boot path: the reconcile fetch-and-advances every in-flight entity,
  //    each one a network round trip to a third party, before `serve()` was ever called. A doola
  //    outage or a slow morning therefore delayed the port opening — so /healthz did not answer,
  //    the load balancer marked the box down, and the deploy failed for a reason that has nothing
  //    to do with whether this process can serve requests. A formation provider must never be
  //    able to keep the API from starting.
  //
  //    `start()` runs its first loop iteration immediately, and that iteration IS the reconcile —
  //    which is why there is no separate tick here any more: the duplicate would have doubled
  //    every boot's doola traffic for nothing.
  if (formationSweeper) {
    formationSweeper.start();
    console.log(`Formation sweeper started (every ${formationDeps!.intervalMs}ms)`);
  }
  // The same rule for the legal-body sweeper: its first tick, run by `start()` at once, is the
  // reconcile of every order a restart interrupted, and a chain read must never hold up the port.
  if (legalBodySweeper) {
    legalBodySweeper.start();
    console.log(`Legal-body sweeper started (every ${legalBodySweepMs}ms)`);
  }
  // The scheduler after them: each job's first run starts 30 seconds after this, never on the
  // boot path.
  if (scheduler) {
    scheduler.start();
    console.log(
      `Scheduler started: ${scheduledJobs.map((j) => `${j.name} every ${j.everyMs}ms`).join(", ")}`,
    );
  }

  // ── Unresolved TREASURY TRANSFERS at boot (gate N2), after the socket for the reason C4 gives.
  //
  //    A fund broadcasts, records the hash, and then waits for a receipt — viem's default patience
  //    is 180 seconds. A deploy, an OOM kill or a `systemctl restart` inside that window leaves a
  //    `fundTreasury`/`submitted` row that nothing else would ever look at: `listInFlight` selects
  //    only the pre-`bound` statuses, so `reconcileInFlight` does not see a mid-fund entity. The
  //    entity would sit there, its treasury possibly funded, until a human pressed Retry.
  //
  //    One pass, one receipt read per outstanding transfer, and a no-op (with no RPC call at all)
  //    in the normal case where nothing is outstanding.
  //    `busy` is the runner's per-entity lock: the socket is already open, so a fund can arrive
  //    mid-sweep, and the sweep must never resolve a submission a saga is confirming.
  const funding = await sweepUnresolvedFunding({ repo, arc, busy: (key) => runner.isBusy(key) });
  if (funding.checked)
    console.log(
      `Funding sweep at boot: ${funding.checked} checked, ${funding.finalised} finalised, ${funding.reverted} reverted, ${funding.dropped} dropped, ${funding.skipped} skipped (busy), ${funding.unresolved} still unresolved`,
    );

  // AgentBook reconcile at boot (D12), and AFTER the socket is listening for the same reason C4
  // moved the formation reconcile down here: every in-flight row costs a World Chain round trip
  // to a third party, and a slow or unreachable RPC must never be able to keep /healthz from
  // answering. Usually a no-op — with nothing in flight it makes no call at all.
  if (agentBook.registrar) {
    const r = await reconcileAgentBook({
      repo: agentBook.repo,
      registrar: agentBook.registrar,
      store: agentBook.store,
      log: opsLog,
    });
    console.log(`AgentBook reconcile at boot: ${r.checked} checked, ${r.changed} changed`);
  }

  // The API process's FIRST signal handlers (design §7). Until part B every unit of work was a
  // request, so a restart only dropped HTTP a client would retry; now the process also holds
  // acked webhook work and an unattended timer. Guarded so importing this module under a test
  // runner never installs a handler that would exit the runner.
  if (shouldInstallSignalHandlers())
    installShutdownHandlers({
      sweeper: formationSweeper,
      sweepers: [
        ...(legalBodySweeper ? [legalBodySweeper] : []),
        ...(scheduler ? [scheduler] : []),
        // The retries of the pot's check and the guardian accounts', which never hold the process
        // open, stop with them.
        ...(potGate ? [potGate] : []),
        ...(accountGate ? [accountGate] : []),
      ],
      // Both receivers' acked work: doola's and the identity check's, under one bound.
      tasks: settledAll([doolaTasks, identityTasks]),
      server,
      flush: statementReadLines ? [statementReadLines] : [],
    });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
