import { getAddress, isAddress, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import type { DoolaEnvironment } from "../adapters/doola/types";
import { arcTestnet } from "../chains";
import { SVIX_MIN_KEY_BYTES, decodeSvixSecret } from "../email/svix";
import { formedDoorEnvironment } from "../formation/formedDoor";
import {
  type PiiKeyring,
  type Secret,
  parseNameHmacKey,
  parsePiiKey,
  toSecret,
} from "../formation/pii";
import { accountAddresses } from "../guardianAccount/safeAccount";
import { usdToUnits } from "../policy/units";
import type { Address, Hex } from "../types";
import { UUID } from "../util/uuid";

const addressSchema = z
  .string()
  .refine((s) => isAddress(s, { strict: false }), { message: "must be a 0x address" })
  .transform((s) => getAddress(s) as Address);

const privKeySchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, { message: "must be 0x + 64 hex chars" })
  .transform((s) => s as Hex);

/** A transaction hash: 0x and 32 bytes, accepted in any case and stored lowercase. */
const txHashSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, { message: "must be a transaction hash (0x + 64 hex chars)" })
  .transform((s) => s.toLowerCase() as Hex);

const etherSchema = z.string().refine(
  (v) => {
    try {
      return parseEther(v) > 0n;
    } catch {
      return false;
    }
  },
  { message: "must be a positive decimal amount (e.g. 0.05)" },
);

const DEV_JWT_SECRET = "dev-insecure-secret-change-me-please";

/** Arc TESTNET's chain id — the schema default, and the value `ARC_NETWORK` is cross-checked
 *  against. Named rather than repeated: `ARC_NETWORK` and `ARC_CHAIN_ID` are two knobs describing
 *  ONE network, and a deployment that names mainnet while still pointing at the testnet chain id
 *  would sign real filings against test state (or the reverse) with nothing to catch it. */
export const ARC_TESTNET_CHAIN_ID = 5042002;

/** How many customer companies one tenant may hold open at once, when BYO_MAX_OPEN_PER_TENANT is
 *  unset. Also the fallback for a config with no formation block. */
export const DEFAULT_BYO_MAX_OPEN_PER_TENANT = 3;

/** How many working days the formed door's waiting screen says a filing usually takes, when
 *  FORMATION_FILING_WORKING_DAYS is unset: five, until doola gives its own figure. Also the
 *  fallback for a deployment with no formation block. */
export const DEFAULT_FORMATION_FILING_WORKING_DAYS = 5;

/** The legal-body flow's settings when unset: the amendment delay of every new legal body (48
 *  hours, in seconds), then the caps on a tenant's open orders, its orders and its creates per 24
 *  hours, the deployment's creates per 24 hours, the greatest age of a signed adoption of an
 *  order's agreement (600 seconds, as the statement of authority's), and the version of the legal
 *  body's code new legal bodies are offered (the factory's first). Also the fallback for a config
 *  with no `legalBodyFlow` block. */
export const LEGAL_BODY_FLOW_DEFAULTS = Object.freeze({
  amendmentDelaySeconds: 172_800,
  maxOpenPerTenant: 3,
  maxOrdersPerTenantPerDay: 10,
  maxCreatesPerTenantPerDay: 5,
  maxCreatesPerDay: 100,
  adoptionMaxAgeSeconds: 600,
  startVersion: 1,
});

/** The longest an adoption message may wait for its signature: a draft is linkable for 24 hours
 *  after it was placed, so an older message could adopt nothing that is still linkable. */
const LEGAL_BODY_ADOPTION_MAX_AGE_LIMIT_SECONDS = 86_400;

/** Milliseconds between two ticks of the legal-body sweeper when LEGAL_BODY_SWEEP_INTERVAL_MS is
 *  unset. Also the fallback for a config with no `legalBodySweepIntervalMs`. */
export const DEFAULT_LEGAL_BODY_SWEEP_INTERVAL_MS = 30_000;

/** The longest delay a Node timer holds, in milliseconds: a longer one fires after 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;

/** The amendment delays the legal-body factory accepts, in seconds: 48 hours to 30 days. */
const LEGAL_BODY_AMENDMENT_DELAY_MIN_SECONDS = 172_800;
const LEGAL_BODY_AMENDMENT_DELAY_MAX_SECONDS = 2_592_000;

/** The largest gas seed a deployment may set, in 6-decimal atomic USDC: 0.05 USDC. */
const LEGAL_BODY_GAS_SEED_MAX_ATOMIC = 50_000n;

/** The one site a founder's passkey belongs to on Arc mainnet, and its one origin: constants, so no
 *  setting can point real founders' passkeys at another site. */
export const FOUNDER_RP_ID_MAINNET = "app.novicorpus.com";
const FOUNDER_ORIGIN_MAINNET = `https://${FOUNDER_RP_ID_MAINNET}`;

/** A gas seed as LEGAL_BODY_GAS_SEED_USDC takes it: a plain decimal with at most 6 decimals, from 0
 *  to 0.05. */
function isGasSeedAmount(value: string): boolean {
  try {
    return usdToUnits(value) <= LEGAL_BODY_GAS_SEED_MAX_ATOMIC;
  } catch {
    return false;
  }
}

/** A setting written with no value (`NAME=`, or only spaces) reads as unset, for the settings that
 *  opt in: a line uncommented without a value must not be read as zero and refuse boot. */
const blankAsUnset = (v: unknown): unknown =>
  typeof v === "string" && v.trim() === "" ? undefined : v;

/** A uint256 agent id in canonical decimal: no sign, no leading zero, at most 78 digits. */
const AGENT_ID_DECIMAL = /^(?:0|[1-9][0-9]{0,77})$/;
const UINT256_MAX = (1n << 256n) - 1n;
/** An optional agent id: canonical decimal, at most 2^256 - 1. */
const agentIdSchema = z.preprocess(
  blankAsUnset,
  z
    .string()
    .regex(AGENT_ID_DECIMAL, "must be an agent id in decimal")
    // Zod runs a refinement even after the regex fails, so BigInt sees only a decimal here.
    .refine((v) => !AGENT_ID_DECIMAL.test(v) || BigInt(v) <= UINT256_MAX, "must fit in a uint256")
    .optional(),
);

/** A URL with its trailing slashes removed, so a caller can append "/path" without doubling it. */
const withoutTrailingSlash = (url: string): string => url.replace(/\/+$/, "");

/** An https URL. False (never a throw) for anything `URL` cannot parse: zod 3 runs a refine even
 *  after `.url()` failed, and a throw here would crash boot without naming the variable. */
function isHttpsUrl(raw: string): boolean {
  try {
    return new URL(raw).protocol === "https:";
  } catch {
    return false;
  }
}

/** An https origin and nothing else: no path, query, fragment, port or userinfo. */
function isHttpsOrigin(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  return (
    u.protocol === "https:" &&
    u.port === "" &&
    u.username === "" &&
    u.password === "" &&
    u.pathname === "/" &&
    u.search === "" &&
    u.hash === ""
  );
}

/** An email address as the email settings accept it: something, one `@`, a dotted domain. */
const ADDRESS_FORM = "[^\\s@<>]+@[^\\s@<>]+\\.[^\\s@<>]+";
/** One plain address: EMAIL_REPLY_TO, and the address an operator's email command takes. */
export const PLAIN_ADDRESS = new RegExp(`^${ADDRESS_FORM}$`);
/** `Name <address>` or a plain address. */
const EMAIL_FROM_FORM = new RegExp(`^(?:[^<>\\r\\n]*[^<>\\s] <${ADDRESS_FORM}>|${ADDRESS_FORM})$`);

/** An http or https URL a path can be appended to: no query, fragment or userinfo. False (never a
 *  throw) for anything `URL` cannot parse, for the reason `isHttpsUrl` gives. */
function isLinkBase(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  return (
    (u.protocol === "https:" || u.protocol === "http:") &&
    u.username === "" &&
    u.password === "" &&
    u.search === "" &&
    u.hash === ""
  );
}

/** The default of KLEROS_EXPECTED_OPTIONS: the ruling options the settlement asserts. */
export const DEFAULT_KLEROS_EXPECTED_OPTIONS = "1=Pay the provider;2=Refund the client";

/**
 * "1=Pay the provider;2=Refund the client" to { "1": "Pay the provider", "2": "Refund the client" }.
 * Each key is a non-negative number, decimal or 0x (or 0X) hex, stored as the decimal string of its value,
 * so "0x01" and "1" are the same option. THROWS on a malformed pair rather than skipping it: this
 * map is the settlement's assertion, and a dropped option would make it assert less than it says.
 */
export function parseExpectedOptions(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of raw.split(";")) {
    const eq = pair.indexOf("=");
    if (!pair.trim()) throw new Error('an empty pair (a trailing ";"?)');
    if (eq < 0) throw new Error(`"${pair.trim()}" is not value=label`);
    const value = pair.slice(0, eq).trim();
    const label = pair.slice(eq + 1).trim();
    if (!/^(0[xX][0-9a-fA-F]+|[0-9]+)$/.test(value))
      throw new Error(`"${value}" is not a non-negative number (decimal or 0x hex)`);
    if (!label) throw new Error(`option ${value} has an empty label`);
    const key = BigInt(value).toString();
    if (key in out) throw new Error(`option ${key} is listed twice`);
    out[key] = label;
  }
  return out;
}

/** Fallbacks for `Config.worldChain` (optional in the type for test fixtures). */
export const WORLD_CHAIN_DEFAULTS = {
  rpcUrl: "https://worldchain-mainnet.g.alchemy.com/public",
  agentBook: "0xA23aB2712eA7BBa896930544C7d6636a96b944dA" as Address,
  allowancePerHuman: 3,
} as const;

const EnvSchema = z.object({
  ARC_TESTNET_RPC_URL: z.string().url(),
  ARC_CHAIN_ID: z.coerce.number().int().positive().default(ARC_TESTNET_CHAIN_ID),
  PLATFORM_PRIVATE_KEY: privKeySchema,
  IDENTITY_REGISTRY: addressSchema.default("0x8004A818BFB912233c491871b3d84c89A494BD9e"),
  USDC_ADDRESS: addressSchema.default("0x3600000000000000000000000000000000000000"),
  FACTORY_ADDRESS: addressSchema.optional(),
  /** The legal-body factory: creates legal bodies for identities their customers own and manages
   *  them with no power beyond guardian-signed amendments. Set = the legal-body feature is on (its
   *  wiring is verified on chain at boot). Requires controller mode: the factory's owner is the
   *  controller, and the executor relays through it. */
  LEGAL_BODY_FACTORY_ADDRESS: addressSchema.optional(),
  /** NoviController (docs/design/2026-08-13-novi-controller-design.md). When set, the platform
   *  manager IDENTITY is this contract — it is the immutable `manager` of every new agent's vaults,
   *  the factory/beacon owner and the holder of each agent's identity NFT — and PLATFORM_PRIVATE_KEY
   *  becomes the EXECUTOR (tx sender) only. Every role-gated manager call is then relayed through it.
   *  Unset = legacy: the signing key IS the manager and calls targets directly. */
  CONTROLLER_ADDRESS: addressSchema.optional(),
  /** The transaction that created CONTROLLER_ADDRESS. Required whenever CONTROLLER_ADDRESS is set:
   *  boot checks that its receipt created exactly that contract, and replays the controller's
   *  WILDCARD_ROLE grants and revokes from its block to prove nobody holds the role. */
  CONTROLLER_DEPLOY_TX: txHashSchema.optional(),
  /** The block that holds CONTROLLER_DEPLOY_TX. Required whenever CONTROLLER_ADDRESS is set: boot
   *  verifies the deploy transaction through this block and its receipts rather than by the
   *  transaction's hash, because public Arc nodes stop serving receipt-by-hash for old transactions
   *  while still serving blocks. */
  CONTROLLER_DEPLOY_BLOCK: z.coerce.number().int().positive().optional(),
  /** Address the ENS apex (`ENS_PARENT_NAME`) resolves to. Explicit BY DESIGN: in controller mode
   *  the platform manager address becomes a contract that can neither hold nor be paid, so the apex
   *  must never inherit it by accident. Unset = today's behavior (the platform signing key). */
  ENS_APEX_RESOLVES_TO: addressSchema.optional(),
  GUARDIAN_ADDRESS: addressSchema.optional(),
  OPERATOR_PRIVATE_KEY: privKeySchema.optional(),
  POCKET_MASTER_SEED: privKeySchema.optional(),
  DATA_DIR: z.string().default("./data"),
  TURNKEY_API_PUBLIC_KEY: z.string().optional(),
  TURNKEY_API_PRIVATE_KEY: z.string().optional(),
  TURNKEY_ORGANIZATION_ID: z.string().optional(),
  TURNKEY_SIGN_WITH: z.string().optional(), // operator key id or address to sign with
  TURNKEY_BASE_URL: z.string().url().default("https://api.turnkey.com"),
  TURNKEY_DELEGATED_API_PUBLIC_KEY: z.string().optional(),
  TURNKEY_DELEGATED_API_PRIVATE_KEY: z.string().optional(),
  FUNDING_FLOAT_USDC: z.string().default("0.50"),
  MAX_POCKET_FLOAT_USDC: z.string().default("1.00"),
  SPEND_ALLOWLIST_THRESHOLD_USDC: z.string().default("1"),
  MAX_JOB_BUDGET_USDC: z.string().default("5"),
  MAX_INFLIGHT_JOBS_PER_TENANT: z.coerce.number().int().positive().default(3),
  MAX_TREASURY_FUND_USDC: z.string().default("25"),
  MAX_TREASURY_FUNDED_PER_TENANT_USDC: z.string().default("100"),
  /** S5: aggregate platform-wallet outflow ceiling per rolling window, ALL paths (fund_treasury,
   *  gas seeds, job funding, operator CLI). Reject-don't-clamp. docs/design/2026-08-01-s5-*.md */
  PLATFORM_OUTFLOW_CEILING_USDC: z.string().default("200"),
  PLATFORM_OUTFLOW_WINDOW_HOURS: z.coerce.number().int().positive().default(24),
  CUSTOMER_PRIVATE_KEY: privKeySchema.optional(),
  CIRCLE_API_KEY: z.string().optional(),
  /** Circle DevC entity secret (Tier-0). UNRECOVERABLE-BY-DESIGN without the recovery file —
   *  offline custody, >=2 locations, never on the VPS or in the repo. All-or-nothing with
   *  CIRCLE_API_KEY. docs/design/2026-08-03-tier0-circle-wallet-migration.md (Secrets & recovery). */
  CIRCLE_ENTITY_SECRET: z.string().optional(),
  /** The platform wallet set ("novi-tier0"). Required only when provisioning circle-path agents. */
  CIRCLE_WALLET_SET_ID: z.string().optional(),
  /** Tier-0: platform default custody for NEW agents when the caller doesn't choose. Per-call
   *  override: `custody` on /onboard + onboard_agent.
   *
   *  P4 (2026-08-07) flipped PROD to `circle` after P2+P3 proved the path live — but the SCHEMA
   *  default stays `turnkey` on purpose: a `circle` schema default would make the boot invariant
   *  below refuse to start every credential-less deployment (local dev, CI, contributors,
   *  self-hosts). The platform default is therefore an explicit prod .env setting, and any
   *  deployment without Circle credentials keeps working exactly as before.
   *  docs/design/2026-08-03-tier0-circle-wallet-migration.md. */
  WALLET_PROVIDER_DEFAULT: z.enum(["turnkey", "circle"]).default("turnkey"),
  ANTHROPIC_API_KEY: z.string().optional(),
  AGENT_MODEL: z.string().default("claude-sonnet-4-6"),
  GATEWAY_FACILITATOR_URL: z.string().url().default("https://gateway-api-testnet.circle.com"),
  AUTH_JWT_SECRET: z.string().min(16).default(DEV_JWT_SECRET),
  AUTH_JWT_TTL_SEC: z.coerce.number().int().positive().default(3600),
  WEB_ORIGIN: z.string().default("*"),
  SIWE_DOMAIN: z.string().default("localhost"),
  PASSKEY_RP_ID: z.string().default("localhost"),
  JOB_CONTRACT_ADDRESS: addressSchema.default("0x0747EEf0706327138c69792bF28Cd525089e4583"),
  REPUTATION_REGISTRY_ADDRESS: addressSchema.default("0x8004B663056A597Dffe9eCcC1965A193B7388713"),
  JOB_CLIENT_PRIVATE_KEY: privKeySchema.optional(),
  JOB_EVALUATOR_PRIVATE_KEY: privKeySchema.optional(),
  JOB_SWEEP_TO_TREASURY: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  MCP_PUBLIC_URL: z.string().default("http://localhost:8789/mcp"),
  METADATA_BASE_URL: z.string().url().default("http://localhost:8789"),
  /** This API's OWN public origin (e.g. https://api.novicorpus.com), when it differs from the
   *  base the metadata urls are built on. Public links this deployment hands to STRANGERS — the
   *  legal-body lookup in an x402 refusal, the demo wall a buyer pays — are composed from it,
   *  because METADATA_BASE_URL points at the www proxy in production and that proxy drops the
   *  CORS header, Cache-Control and X-NOVI-LEGAL-BODY. Unset -> METADATA_BASE_URL, as before. */
  PUBLIC_API_URL: z.string().url().optional(),
  GAS_SEED_FLOOR_USDC: etherSchema.default("0.05"),
  GAS_SEED_TARGET_USDC: etherSchema.default("0.2"),
  ENABLE_X402_DEMO: z
    .string()
    .optional()
    .transform((v) => v === "true" || v === "1"),
  X402_DEMO_PAYTO: addressSchema.optional(),
  // --- Hedera rail (design 2026-09-10). Flag-gated, all-or-nothing, testnet only. -------------
  HEDERA_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true" || v === "1"),
  HEDERA_NETWORK: z.string().optional(),
  HEDERA_FACILITATOR_URL: z.string().url().optional(),
  HEDERA_MIRROR_URL: z.string().url().optional(),
  HEDERA_USDC_TOKEN_ID: z
    .string()
    .regex(/^0\.0\.\d+$/)
    .optional(),
  HEDERA_PAYTO_ACCOUNT_ID: z
    .string()
    .regex(/^0\.0\.\d+$/)
    .optional(),
  HEDERA_VERIFY_PRICE_USDC: z.string().default("0.001"),
  /** The attestation key: it signs the public legal-body statements and the Hedera rail's /verify
   *  statements, on any network, and holds no other role. Absent = no legal-body statement is
   *  signed, /verify serves its unsigned body, and a mainnet deployment with the legal-body factory
   *  refuses to boot. Never equal to the platform key or any other signing key on this box
   *  (invariant below, design 2026-09-10 D6). */
  NOVI_ATTESTATION_KEY: privKeySchema.optional(),
  /** Seller trust policy. "open" = today's behavior (AgentKit authorizes within the allowance,
   *  everyone else pays). "accountable-only" = agents no verified human answers for are refused
   *  outright (403); human-backed agents still pay. "legal-bodies-only" = accountable-only PLUS a
   *  registered Novi legal body behind the payer address, one whose standing Novi states as active;
   *  it needs a legal-body resolver wired, and refuses 503 rather than serving without one. */
  X402_TRUST_POLICY: z.enum(["open", "accountable-only", "legal-bodies-only"]).default("open"),
  /** Buyer-side trust dial: "verified-sellers-only" refuses to pay any address AgentBook does not
   *  vouch a human for. Default "open" = today's behavior. docs/design/2026-07-30-trust-policy-dials.md */
  X402_BUYER_TRUST_POLICY: z.enum(["open", "verified-sellers-only"]).default("open"),
  /** AgentBook-registered key for the /proof-run demo (signs AgentKit messages, holds no funds). */
  X402_PROOF_AGENT_KEY: privKeySchema.optional(),
  /** Window for the per-human rate cap. The raw counter is lifetime, which is not a rate. */
  WORLD_RATE_WINDOW_HOURS: z.coerce.number().int().positive().default(24),
  X402_DEMO_PRICE_USDC: z
    .string()
    .default("0.01")
    .refine(
      (v) => {
        try {
          const n = usdToUnits(v);
          return n > 0n && n <= 1_000_000n;
        } catch {
          return false;
        }
      },
      { message: "must be > 0 and <= 1.0 USDC (max 6 decimals)" },
    ),
  // ENS CCIP-Read gateway (optional; absent -> route not mounted). Signs record responses.
  ENS_GATEWAY_SIGNER_KEY: privKeySchema.optional(),
  ENS_PARENT_NAME: z.string().default("novicorpus.eth"),
  ENS_RESOLVER_ADDRESS: addressSchema.optional(),
  /** Vanity subnames, `label=publicId` comma-separated (e.g. "demo=b46fd15c-…"). Lets a memorable
   *  name point at an existing agent without rewriting a publicId that is already on-chain. */
  ENS_LABEL_ALIASES: z.string().optional(),
  // World ID / AgentKit (optional; absent -> routes not mounted, seller check skipped).
  WORLD_APP_ID: z.string().optional(),
  WORLD_RP_ID: z.string().optional(),
  WORLD_RP_SIGNING_KEY: z.string().optional(),
  WORLD_ACTION: z.string().default("guardian-verification"),
  /** Optional anti-sybil ceiling on legal entities per verified human. No legal basis — Wyoming
   *  does not cap how many LLCs a person may control — so it is UNSET (unlimited) by default and
   *  exists only for deployments that want one. */
  WORLD_MAX_ENTITIES_PER_HUMAN: z.coerce.number().int().positive().optional(),
  /**
   * Anti-sybil ceiling on COMPANIES (filings) per verified human (2026-08-26 §6.7).
   *
   * A different bound from the entity ceiling above and for a different reason: a company is a
   * real Wyoming record with a real fee behind it, where an agent is software. Optional here —
   * but production formation BOOT-FAILS without it, because an anonymous wallet must not be able
   * to buy real LLCs.
   */
  WORLD_MAX_COMPANIES_PER_HUMAN: z.coerce.number().int().positive().optional(),
  WORLD_REQUIRE_GUARDIAN: z
    .string()
    .optional()
    .transform((v) => v === "true" || v === "1"),
  WORLD_CHAIN_RPC: z.string().url().default("https://worldchain-mainnet.g.alchemy.com/public"),
  WORLD_AGENTBOOK_ADDRESS: addressSchema.default("0xA23aB2712eA7BBa896930544C7d6636a96b944dA"),
  WORLD_ALLOWANCE_PER_HUMAN: z.coerce.number().int().nonnegative().default(3),
  WORLD_ENVIRONMENT: z.enum(["production", "staging", "sandbox"]).default("production"),
  /** AgentBook registration (design 2026-08-25 v3 §4.2). The submitter holds World Chain ETH only.
   *  No fallback to any other key: the equality invariant below refuses boot. */
  WORLDCHAIN_SUBMITTER_PRIVATE_KEY: privKeySchema.optional(),
  /** Write endpoint for registrations; defaults to WORLD_CHAIN_RPC. Lets ops pin a paid key for
   *  writes without exposing it to the read path. */
  WORLDCHAIN_SUBMITTER_RPC: z.string().url().optional(),
  /** Identity-Check step-up. Absent -> the whole attestation surface stays unmounted, so merging
   *  the feature is a no-op until this is deliberately set. */
  WORLD_ATTEST_ACTION: z.string().optional(),
  WORLD_ATTEST_MIN_AGE: z.coerce.number().int().positive().default(18),

  // --- NoviController monitoring (design §8; src/monitor). Every var below is OPTIONAL and read
  // only by the `monitor` process: adding them changes nothing for an existing API/MCP boot. ---
  /** Ops webhook for WARN/CRITICAL monitor alerts (Discord/Slack incoming-webhook compatible).
   *  TREAT AS A SECRET — a Discord/Slack webhook URL is a bearer credential (redacted below). */
  ALERT_WEBHOOK_URL: z.string().url().optional(),
  /** "false" stops the API posting its CRITICAL lines to ALERT_WEBHOOK_URL; the monitor's own
   *  alerts are unchanged. Default "true": wherever the URL is set, the API posts too. */
  ALERT_API_CRITICAL: z.preprocess(blankAsUnset, z.enum(["true", "false"]).default("true")),
  MONITOR_POLL_SEC: z.coerce.number().int().positive().default(30),
  /** How long a break-glass grant may stand before the monitor pages. The ceremony is one tx. */
  MONITOR_GRANT_TTL_MIN: z.coerce.number().int().positive().default(15),
  /** First-run cold start: scan back this many blocks. NEVER genesis (Arc has sub-second blocks). */
  MONITOR_LOOKBACK_BLOCKS: z.coerce.number().int().positive().default(5000),
  /** Extra beacons/factories to watch, comma-separated. The configured FACTORY_ADDRESS and the
   *  beacon it reports are watched anyway; these are for the LEGACY pair, which still owns the
   *  logic of every pre-cutover agent and is therefore just as fleet-critical. */
  MONITOR_WATCH_BEACONS: z.string().optional(),
  MONITOR_WATCH_FACTORIES: z.string().optional(),
  /** Extra LegalBodyFactory addresses to watch, comma-separated. LEGAL_BODY_FACTORY_ADDRESS is
   *  watched anyway; after a redeploy of the same contract the old one goes here, so the bodies
   *  it created stay watched. A factory from before this contract must not stay here: the monitor
   *  reads every factory listed, and each body it created, with this build's ABIs only, so it
   *  would not see that factory's creations and would misread its bodies. Only the bodies of the
   *  factories watched are watched. */
  MONITOR_WATCH_LEGAL_BODY_FACTORIES: z.string().optional(),

  // --- doola formation provider (docs/design/2026-08-19-doola-formation-provider-design.md §2).
  // The API key and the webhook secret are ALL-OR-NOTHING (`cfg.doola`, mirroring the Circle
  // block): a half-configured provider would fail at the first filing instead of at boot. ---
  /** dk_test_… | dk_live_…  Sent RAW in `Authorization` (no Bearer prefix — doola's contract). */
  DOOLA_API_KEY: z.string().optional(),
  /** HMAC-SHA256 key for inbound webhooks. Issued/rotated BY DOOLA over email, not self-served. */
  DOOLA_WEBHOOK_SECRET: z.string().optional(),
  /** Optional second secret verified alongside the current one -> zero-downtime rotation. */
  DOOLA_WEBHOOK_SECRET_PREVIOUS: z.string().optional(),
  DOOLA_ENVIRONMENT: z.enum(["sandbox", "production"]).default("sandbox"),
  /** Optional override; default derives from DOOLA_ENVIRONMENT (see DOOLA_BASE_URLS). */
  DOOLA_BASE_URL: z.string().url().optional(),
  /** Arc network identity. Added NOW (default testnet) so the mainnet⇒doola-production invariant
   *  is ENFORCED rather than deferred. Deliberately NOT derived from NODE_ENV: the testnet box
   *  runs NODE_ENV=production against doola sandbox by design. */
  ARC_NETWORK: z.enum(["testnet", "mainnet"]).default("testnet"),
  /** Tri-state on purpose: unset = TRUE when doola is configured, FALSE otherwise, so enabling
   *  the provider makes formation mandatory without a second switch. "true"/"1" forces it on. */
  FORMATION_REQUIRED: z.string().optional(),
  FORMATION_SWEEP_MS: z.coerce.number().int().positive().default(60_000),
  /** Lifetime formation quota per tenant (formation is real money in production). */
  FORMATION_MAX_PER_TENANT: z.coerce.number().int().positive().default(3),
  /** Rolling-24h formation count across the whole deployment (platform_outflows twin). */
  FORMATION_DAILY_CEILING: z.coerce.number().int().positive().default(10),
  /**
   * How many agents may attach to ONE company (2026-08-26 §3).
   *
   * Every attached agent is its own anchor sequence per late fact — sponsored on-chain writes
   * through its own timelock, plus a guardian notification each — so the fan-out of a single EIN
   * arriving is `agents × facts × 2` transactions. Ten is the stated bound behind that arithmetic.
   */
  FORMATION_MAX_AGENTS_PER_COMPANY: z.coerce.number().int().positive().default(10),
  /**
   * How many working days the formed door's waiting screen says a filing usually takes, served on
   * `/config.legalBodies.filingWorkingDays`. A whole number from 1 to 30. The screen never promises
   * a date: it says "usually", and this figure is replaced by doola's own once they give it.
   */
  FORMATION_FILING_WORKING_DAYS: z.coerce
    .number()
    .int()
    .min(1)
    .max(30)
    .default(DEFAULT_FORMATION_FILING_WORKING_DAYS),
  /**
   * How many formed legal-body companies the formed door takes in all: the early-access beta's
   * lifetime cap, counted by `countChargeableFormedLegalBodies` (`ready`, or a draft with a live
   * quote, over every tenant). A whole number from 1. Read on production only (`formedCapReached`):
   * a sandbox forms demo companies without number. Companies for agents are never counted.
   */
  FORMATION_MAX_TOTAL: z.coerce.number().int().min(1).default(10),
  /** Tri-state: the access list is required (`src/access/access.ts`). Unset: on for
   *  ARC_NETWORK=mainnet, off elsewhere. */
  ACCESS_LIST_REQUIRED: z.string().optional(),
  /**
   * How many days after a paid company is abandoned its refund may wait before the sweeper writes
   * a CRITICAL `formation_refund_overdue` line, once a day until `formation:refund` records it:
   * the delay the terms promise. A whole number of days from 1 to 60.
   */
  FORMATION_REFUND_DAYS: z.coerce.number().int().min(1).max(60).default(14),
  /** Tri-state, same shape as FORMATION_REQUIRED: unset = TRUE in sandbox. Real names/addresses
   *  are then neither collected nor sent to doola's development environment (§3 PII). */
  FORMATION_SANDBOX_SYNTHETIC_PII: z.string().optional(),
  /**
   * AES-256 key for the responsible party's SSN (2026-08-26 §4.2). 32 bytes, base64 or hex.
   *
   * REQUIRED when `DOOLA_ENVIRONMENT=production` — that is the only deployment that collects one.
   * Generate with `openssl rand -base64 32`. See `docs/runbooks/doola-deploy.md` for rotation and
   * for what is lost if the key is lost.
   *
   * On a sandbox doola box it is refused, unless the Stripe Identity block is set: the identity
   * check then seals names under it, and formation is handed no keyring there (`cfg.formation.pii`
   * stays absent), since a sandbox never collects an SSN.
   */
  FORMATION_PII_KEY: z.string().optional(),
  /** The PREVIOUS key, during a rotation window only. Rows name the key they were written with,
   *  so this one is SELECTED for the rows that need it, never trial-decrypted. */
  FORMATION_PII_KEY_PREVIOUS: z.string().optional(),

  // --- THE GUARDIAN IDENTITY RECORD (trust-and-access T-A, PR 1). ---------------------------
  /**
   * The name fingerprint's own secret: 32 bytes written as 64 hex characters (`openssl rand -hex
   * 32`). The duplicate check compares a keyed digest of each name under it. REQUIRED whenever
   * `FORMATION_PII_KEY` is set, and never rotated: a name keeps one digest for the life of the
   * record, so a rotation of the PII key hides no duplicate. A secret: masked by redact().
   */
  IDENTITY_NAME_HMAC_KEY: z.string().optional(),
  /** Years a passed identity check stays valid before the guardian verifies again. */
  IDENTITY_REVERIFY_YEARS: z.coerce.number().int().min(1).max(10).default(3),
  /** Days a passed check's names are kept when its tenant never forms or declares a company. */
  IDENTITY_UNUSED_RETENTION_DAYS: z.coerce.number().int().min(30).default(365),
  /** Days the names of a superseded or abandoned check are kept before they are erased. */
  IDENTITY_FAILED_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
  /** Document countries a check is never verified for without review: comma-separated ISO
   *  3166-1 alpha-3 codes, upper case. Parsed by `parseCountryList`. An empty value
   *  (`SCREENING_BLOCKED_COUNTRIES=` with nothing after it) is refused on purpose, so the list
   *  cannot be cleared by accident. On a production deployment the same countries are refused
   *  for a formation party's address (403 `country_not_served`, the party doors). */
  SCREENING_BLOCKED_COUNTRIES: z.string().default("CUB,IRN,PRK"),

  // --- THE EMAIL SYSTEM (trust-and-access T-A, PR 2a). ---------------------------------------
  // Wired only where PUBLIC_APP_URL is set (`buildEmail` below): a box that sets none of these,
  // the testnet box, has no email system and sends nothing.
  /** Which sender delivers: the provider, or the console sender (one ops line per email, nothing
   *  sent). */
  EMAIL_PROVIDER: z.preprocess(blankAsUnset, z.enum(["resend", "console"]).default("console")),
  /** The provider's API key. A secret: masked by redact(). Required with EMAIL_PROVIDER=resend.
   *  One token of visible ASCII: it goes into a header, and a space, a control character or a
   *  non-ASCII character there would fail every send instead of the boot. */
  RESEND_API_KEY: z.preprocess(
    blankAsUnset,
    z
      .string()
      .trim()
      .regex(
        /^[\x21-\x7E]+$/,
        "must be one token, with no space, control or non-ASCII character (it goes into a header)",
      )
      .optional(),
  ),
  /** The signing secret of the provider's delivery webhook, `whsec_` and the base64 secret, whose
   *  key decodes to at least 16 bytes (`decodeSvixSecret`, the route's own reading). A secret:
   *  masked by redact(), and never echoed by a refusal. Required with EMAIL_PROVIDER=resend. */
  RESEND_WEBHOOK_SECRET: z.preprocess(
    blankAsUnset,
    z
      .string()
      .trim()
      .regex(
        /^whsec_[A-Za-z0-9+/]+={0,2}$/,
        "must be the webhook signing secret: the whsec prefix, an underscore, then base64",
      )
      .refine(
        (v) => decodeSvixSecret(v) !== undefined,
        `must be the webhook signing secret: its base64 key must decode to at least ${SVIX_MIN_KEY_BYTES} bytes`,
      )
      .optional(),
  ),
  /** The sender every email names: `Name <address>` or an address. */
  EMAIL_FROM: z.preprocess(
    blankAsUnset,
    z
      .string()
      .trim()
      .regex(EMAIL_FROM_FORM, "must be an address, or a name and an address in angle brackets")
      .optional(),
  ),
  /** Where replies go, when not to EMAIL_FROM: a plain address. */
  EMAIL_REPLY_TO: z.preprocess(
    blankAsUnset,
    z.string().trim().regex(PLAIN_ADDRESS, "must be a plain address").optional(),
  ),
  /** The company's postal address, one line, printed at the foot of every email. */
  EMAIL_POSTAL_ADDRESS: z.preprocess(
    blankAsUnset,
    z
      .string()
      .trim()
      .max(300)
      .refine((v) => !/[\r\n]/.test(v), "must be one line")
      .optional(),
  ),
  /** The app's public URL (e.g. https://www.novicorpus.com): every link in an email is built on
   *  it, and setting it is what turns the email system on. */
  PUBLIC_APP_URL: z.preprocess(
    blankAsUnset,
    z
      .string()
      .trim()
      .url()
      .refine(isLinkBase, "must be an http or https URL with no query, fragment or credentials")
      .optional(),
  ),
  /** The marketing segment a consenting address is added to. Optional: without it, contact
   *  writes are skipped (`contact_upsert_skipped`). */
  RESEND_MARKETING_SEGMENT_ID: z.preprocess(blankAsUnset, z.string().trim().max(128).optional()),
  /** true|false, default false. With the console sender, each email's ops line also carries its
   *  text body (never the address), so a staging tester can follow the link it holds. Refused with
   *  EMAIL_PROVIDER=resend. */
  EMAIL_CONSOLE_SHOW_BODY: z.preprocess(blankAsUnset, z.string().trim().optional()),

  // --- THE AUTOMATIC IDENTITY CHECK (the Stripe Identity adapter). The key and the webhook secret
  // are ALL-OR-NOTHING (`cfg.stripeIdentity`, the doola twin), and the block needs
  // FORMATION_PII_KEY: the names of record are sealed under it. A blank value is unset. The
  // sessions' document settings are in code (`DOCUMENT_CHECK`), not in a dashboard flow:
  // STRIPE_IDENTITY_FLOW_ID is refused by name (`loadConfig`). ----------------------------------
  /** A secret or restricted key: sk_test_ or rk_test_ (test mode, a sandbox deployment only),
   *  sk_live_ or rk_live_ (live mode, a production deployment only). The prefix decides the mode.
   *  A secret: masked by redact(). */
  STRIPE_IDENTITY_KEY: z.preprocess(
    blankAsUnset,
    z
      .string()
      .regex(/^(?:sk|rk)_(?:test|live)_[A-Za-z0-9]+$/, {
        message:
          "must be a Stripe secret or restricted key (sk_test_, rk_test_, sk_live_ or rk_live_)",
      })
      .optional(),
  ),
  /** The webhook endpoint's signing secret. A secret: masked by redact(). */
  STRIPE_IDENTITY_WEBHOOK_SECRET: z.preprocess(
    blankAsUnset,
    z
      .string()
      .regex(/^whsec_\S+$/, {
        message: "must be a Stripe webhook signing secret (whsec_ and the secret)",
      })
      .optional(),
  ),
  /** The secret being retired, during a rotation window only; verified beside the current one. */
  STRIPE_IDENTITY_WEBHOOK_SECRET_PREVIOUS: z.preprocess(
    blankAsUnset,
    z
      .string()
      .regex(/^whsec_\S+$/, {
        message: "must be a Stripe webhook signing secret (whsec_ and the secret)",
      })
      .optional(),
  ),
  /** The sanctions and PEP search's key. Required on a production deployment with the Stripe
   *  block; a sandbox without it screens nothing. A secret: masked by redact(). */
  OPENSANCTIONS_API_KEY: z.preprocess(blankAsUnset, z.string().optional()),
  /** The collection searched. It is a path segment of the request, so letters, digits, `_`, `-`. */
  OPENSANCTIONS_DATASET: z.preprocess(
    blankAsUnset,
    z
      .string()
      .regex(/^[a-z0-9_-]+$/, {
        message: "must be a dataset name (lower-case letters, digits, '_' or '-')",
      })
      .default("default"),
  ),
  /** The score from which a result is a match, from 0.5 to 1. */
  OPENSANCTIONS_THRESHOLD: z.preprocess(
    blankAsUnset,
    z.coerce.number().min(0.5).max(1).default(0.8),
  ),
  /** The door checks (`assertScreeningConfig`, `src/screening/wiring.ts`). The wallet screener:
   *  required on a production deployment. The names always go to OPENSANCTIONS_API_KEY above. */
  SCREENING_WALLET_PROVIDER: z.preprocess(
    blankAsUnset,
    z.enum(["trm", "opensanctions"]).optional(),
  ),
  /** The `trm` wallet screener's key: required with that provider. A secret: masked by redact(). */
  TRM_API_KEY: z.preprocess(blankAsUnset, z.string().optional()),
  /** Days between two checks of a company's name. The Guardian's name is checked at the identity
   *  check and its renewals, not by the re-check. */
  SCREENING_NAME_RECHECK_DAYS: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().min(1).max(90).default(30),
  ),
  /** Days between two checks of a wallet. Unset: 1 with `trm` or no provider, the names' period
   *  with `opensanctions` (`cfg.doorScreening.walletRecheckDays` holds the value in force). */
  SCREENING_WALLET_RECHECK_DAYS: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().min(1).max(90).optional(),
  ),
  /** The test screeners on a sandbox, which call nobody. Refused on production. */
  SCREENING_ON_SANDBOX: z.preprocess(blankAsUnset, z.enum(["true", "false"]).default("false")),
  /** Days a check session stays open without a result before it is closed as failed. */
  IDENTITY_SESSION_DAYS: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().min(1).max(60).default(14),
  ),
  /** Check sessions one tenant may start in 24 hours. */
  IDENTITY_SESSION_MAX_PER_DAY: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().min(1).max(10).default(3),
  ),
  /** Document or selfie attempts one session takes before it is closed as failed. */
  IDENTITY_ATTEMPTS_PER_SESSION: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().min(1).max(5).default(3),
  ),
  /** Days after a session's result (or the operator's decision on a review) it is redacted at
   *  Stripe. */
  IDENTITY_REDACT_AFTER_DAYS: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().min(1).max(30).default(7),
  ),
  /** Milliseconds between two passes of the job that reads open sessions back from Stripe: at
   *  least one minute, and no more than a timer can hold. */
  IDENTITY_SYNC_EVERY_MS: z.preprocess(
    blankAsUnset,
    z.coerce
      .number()
      .int()
      .min(60_000)
      .max(MAX_TIMER_MS, { message: `must be at most ${MAX_TIMER_MS} milliseconds` })
      .default(600_000),
  ),

  // --- FORMATION PAYMENTS (2026-08-26 §6; B1). Built now, shipped OFF. -----------------------
  /**
   * Whether a company must be PAID FOR before it can be filed.
   *
   * Tri-state like its siblings, but the derived default is a flat FALSE rather than "on when the
   * provider is configured": formation is free during the beta by decision (§6, decision 3), and
   * turning on a real charge is never something another variable gets to do implicitly.
   */
  FORMATION_PAYMENT_REQUIRED: z.string().optional(),
  /**
   * The all-in formation fee in WHOLE USDC (provisional 399, §6.8).
   *
   * An integer, deliberately. It is public pricing rendered verbatim on `/config` and in copy,
   * and the Wyoming state fee ($100, OUTSIDE doola's pack) is shown as a BREAKDOWN LINE rather
   * than added at checkout — so nothing here ever needs a cent. It is converted to 6-decimal
   * atomic USDC once, when a quote row is written, and the ROW is what verification compares
   * against for the rest of that payment's life.
   */
  FORMATION_FEE_USDC: z.coerce.number().int().positive().default(399),
  /**
   * Where the fee is paid — a LEDGER hardware-wallet account, receive-only, no key on the box
   * (§6.6). Required when payment is required, and refused when it equals any key this
   * deployment signs with (the invariants below).
   */
  FORMATION_REVENUE_ADDRESS: addressSchema.optional(),
  /**
   * THE DEDICATED SETTLE SUBMITTER (B1 gate A2) — the EOA that puts guardians' authorizations
   * on-chain, and does nothing else.
   *
   * Its own key rather than `PLATFORM_PRIVATE_KEY` for three separable reasons, each of which
   * would justify it alone:
   *
   *  1. NONCE SPACE. The platform key signs registry writes, sweeps and job transactions. Two
   *     producers on one nonce means a settle can be starved (or replaced) by unrelated traffic
   *     at exactly the moment a guardian is watching a spinner;
   *  2. GAS BALANCE. On Arc the gas token IS USDC, so the submitter's balance is a visible,
   *     top-uppable, single-purpose float — not a number that moves whenever anything else runs;
   *  3. AUTHORITY. This key needs none. It is not the factory owner, not the controller, not a
   *     treasury signer; a compromise of it can waste gas and nothing more.
   *
   * Required when payment is required, and refused when it collides with the executor, the
   * revenue address or any other key this box signs with (the invariants below).
   */
  FORMATION_SETTLE_SUBMITTER_KEY: privKeySchema.optional(),
  /**
   * THE SETTLEMENT GRACE (B1 gate A4) — how much longer than the QUOTE the AUTHORIZATION stays
   * valid for.
   *
   * They are two different deadlines and conflating them cost us both ends. The quote's TTL is a
   * promise to a human: "this price stands for 30 minutes". `validBefore` is a promise to the
   * TOKEN, and it has to survive the whole settlement — the signature arriving, the transaction
   * being composed, broadcast, mined and (if the box crashes) re-composed by the sweeper. With
   * one deadline for both, an authorization signed at minute 29 expires while its own transfer
   * is in the mempool, and the guardian is told to pay again for a payment that may still land.
   *
   * So `validBefore = quote TTL + this`, the countdown a guardian sees is the TTL, and a settle
   * request past the TTL is refused with a re-quote even though the token would still accept it.
   */
  FORMATION_SETTLE_GRACE_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(15 * 60 * 1000),
  /** How long a quote stands before the sweeper expires it. 30 minutes: long enough to read the
   *  page and open a wallet, short enough that a forgotten tab is not a live authorization. */
  FORMATION_QUOTE_TTL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(30 * 60 * 1000),

  // --- CUSTOMER COMPANIES: an existing Wyoming LLC a customer declares as the company behind a
  // legal body. Used only when LEGAL_BODY_FACTORY_ADDRESS is set, but checked at every boot: a
  // blank value is unset, and any other value that is not a positive whole number refuses boot,
  // the feature on or off. ---
  /**
   * What a customer's own company costs, in WHOLE USDC: a positive integer, like
   * FORMATION_FEE_USDC. Blank is unset.
   *
   * NO DEFAULT, on purpose: a price is set in as many words. A deployment that charges, with the
   * legal-body feature on, refuses to boot without it (the invariant below), blank included.
   */
  BYO_ATTESTATION_FEE_USDC: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().positive().optional(),
  ),
  /** How many customer companies one tenant may hold open (not abandoned) at once: a positive
   *  whole number. Unset or blank, DEFAULT_BYO_MAX_OPEN_PER_TENANT (3). A sandbox company declared
   *  under another version of the declaration than the one served takes no place. */
  BYO_MAX_OPEN_PER_TENANT: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().positive().default(DEFAULT_BYO_MAX_OPEN_PER_TENANT),
  ),

  // --- THE LEGAL-BODY FLOW: ordering a legal body and creating it on chain. Used only when
  // LEGAL_BODY_FACTORY_ADDRESS is set, but checked at every boot: a blank value is unset, and any
  // other value outside its range refuses boot, the feature on or off. Defaults:
  // LEGAL_BODY_FLOW_DEFAULTS. ---
  /** The amendment delay every new legal body is created with, in whole seconds, within the
   *  factory's own bounds. */
  LEGAL_BODY_AMENDMENT_DELAY_SECONDS: z.preprocess(
    blankAsUnset,
    z.coerce
      .number()
      .int()
      .min(LEGAL_BODY_AMENDMENT_DELAY_MIN_SECONDS, {
        message: "must be at least 172800 seconds (48 hours)",
      })
      .max(LEGAL_BODY_AMENDMENT_DELAY_MAX_SECONDS, {
        message: "must be at most 2592000 seconds (30 days)",
      })
      .default(LEGAL_BODY_FLOW_DEFAULTS.amendmentDelaySeconds),
  ),
  /** How many open orders one tenant may hold at once: a draft for 24 hours after its creation,
   *  an order waiting for its create, and a body created in the last 7 days and not yet linked. */
  LEGAL_BODY_MAX_OPEN_PER_TENANT: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().positive().default(LEGAL_BODY_FLOW_DEFAULTS.maxOpenPerTenant),
  ),
  /** How many orders one tenant may place in 24 hours, abandoned ones included. */
  LEGAL_BODY_MAX_ORDERS_PER_TENANT_PER_DAY: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().positive().default(LEGAL_BODY_FLOW_DEFAULTS.maxOrdersPerTenantPerDay),
  ),
  /** How many create transactions may be sent for one tenant's orders in 24 hours, reverted and
   *  re-sent ones included. */
  LEGAL_BODY_MAX_CREATES_PER_TENANT_PER_DAY: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().positive().default(LEGAL_BODY_FLOW_DEFAULTS.maxCreatesPerTenantPerDay),
  ),
  /** How many create transactions the whole deployment may send in 24 hours. */
  LEGAL_BODY_MAX_CREATES_PER_DAY: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().positive().default(LEGAL_BODY_FLOW_DEFAULTS.maxCreatesPerDay),
  ),
  /** How long after it was issued, in seconds, a signed adoption of an order's agreement is still
   *  accepted: a positive whole number, at most 86400 (24 hours). */
  LEGAL_BODY_ADOPTION_MAX_AGE_SECONDS: z.preprocess(
    blankAsUnset,
    z.coerce
      .number()
      .int()
      .positive()
      .max(LEGAL_BODY_ADOPTION_MAX_AGE_LIMIT_SECONDS, {
        message: `must be at most ${LEGAL_BODY_ADOPTION_MAX_AGE_LIMIT_SECONDS} seconds (24 hours)`,
      })
      .default(LEGAL_BODY_FLOW_DEFAULTS.adoptionMaxAgeSeconds),
  ),
  /** The version of the legal body's code new legal bodies are offered, by its number on the
   *  factory's list: a whole number from 1 to 4294967295 (the factory numbers its versions in 32
   *  bits). Set here, never read as the latest version the factory lists; checked at start against
   *  the factory (`assertStartVersionOffered`). */
  LEGAL_BODY_START_VERSION: z.preprocess(
    blankAsUnset,
    z.coerce
      .number()
      .int()
      .min(1)
      .max(4_294_967_295)
      .default(LEGAL_BODY_FLOW_DEFAULTS.startVersion),
  ),
  /** The pair of legal texts this deployment serves, named by its agreement's version. Unset or
   *  blank, the October pair. Read here as given; resolved at start, where any other name refuses
   *  boot. */
  LEGAL_BODY_AGREEMENT_VERSION: z.preprocess(blankAsUnset, z.string().trim().optional()),
  /** Milliseconds between two ticks of the legal-body sweeper, which settles reserved orders and
   *  checks bindings: a positive whole number a timer can hold. */
  LEGAL_BODY_SWEEP_INTERVAL_MS: z.preprocess(
    blankAsUnset,
    z.coerce
      .number()
      .int()
      .positive()
      .max(MAX_TIMER_MS, { message: `must be at most ${MAX_TIMER_MS} milliseconds` })
      .default(DEFAULT_LEGAL_BODY_SWEEP_INTERVAL_MS),
  ),
  /** The gas seed: a native amount the platform sends once per tenant, ever, to an identity's
   *  owner, so that the owner can pay for its pointer transaction. In USDC, Arc's native unit: a
   *  plain decimal from 0 to 0.05 with at most 6 decimals. 0 is off. */
  LEGAL_BODY_GAS_SEED_USDC: z.preprocess(
    blankAsUnset,
    z.string().trim().default("0").refine(isGasSeedAmount, {
      message: "must be a decimal from 0 to 0.05 (USDC) with at most 6 decimals",
    }),
  ),
  /** The company's pot's switch (`potOffer.ts`). "on" (also unset or blank): the pot is offered once
   *  this process has verified the code of its seven contracts. "off": the pot is kept off and no
   *  check is run. Any other value refuses boot. */
  LEGAL_BODY_POT: z.preprocess(blankAsUnset, z.enum(["on", "off"]).default("on")),
  /** The two steps a production deployment takes before it serves a grant for the Guardian Wallet's
   *  signature, turned on for a test deployment (`legalBody/grantSafety.ts`). true|false; unset or
   *  blank, off. Refused on a production deployment, where the steps always apply. Read as a
   *  boolean in loadConfig. */
  LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX: z.preprocess(blankAsUnset, z.string().trim().optional()),
  /** The Guardian's notice shown and the declaration of where the Guardian lives, the two steps a
   *  production deployment takes where its pair of texts names them, turned on for a test
   *  deployment (`legalBody/guardianScope.ts`). true|false; unset or blank, off. Refused on a
   *  production deployment, where the steps always apply. Read as a boolean in loadConfig. */
  LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX: z.preprocess(blankAsUnset, z.string().trim().optional()),
  /** The guardian accounts: "on" gives each new company its own guardian account. "off" (also unset
   *  or blank) on every network. "on" is refused where no account could be created: without the
   *  legal-body feature, on a chain with no table of the account's pieces (`accountAddresses`), or
   *  on mainnet without the founders' Turnkey block below. Any other value refuses boot. */
  LEGAL_BODY_GUARDIAN_ACCOUNTS: z.preprocess(blankAsUnset, z.enum(["on", "off"]).default("off")),
  /** How many creations of guardian accounts the whole deployment may sign in 24 hours. */
  GUARDIAN_ACCOUNT_MAX_CREATES_PER_DAY: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().positive().default(20),
  ),

  // --- FACE ID SIGN-IN: the Turnkey organization that holds the founders' accounts and nothing
  // else, and the site their passkeys belong to. The three TURNKEY_FOUNDER_* are all set or all
  // unset, and the site is required with them; unset, Face ID is not offered. Grouped as
  // cfg.founderSignIn. ---
  TURNKEY_FOUNDER_ORGANIZATION_ID: z.preprocess(blankAsUnset, z.string().trim().optional()),
  TURNKEY_FOUNDER_API_PUBLIC_KEY: z.preprocess(blankAsUnset, z.string().trim().optional()),
  /** A secret: masked by redact(). */
  TURNKEY_FOUNDER_API_PRIVATE_KEY: z.preprocess(blankAsUnset, z.string().trim().optional()),
  /** How many keys a new founder's wallet is made with: the first signs in, each other one is the
   *  owner wallet of one company. */
  FOUNDER_KEY_SLOTS: z.preprocess(blankAsUnset, z.coerce.number().int().min(2).max(10).default(5)),
  /** The host the passkeys belong to. Not PASSKEY_RP_ID, which is the full product's. */
  FOUNDER_PASSKEY_RP_ID: z.preprocess(blankAsUnset, z.string().trim().optional()),
  /** The exact origins a passkey may be made and used from, comma-separated. */
  FOUNDER_PASSKEY_ORIGINS: z.preprocess(blankAsUnset, z.string().trim().optional()),

  // --- THE FUNNEL (funnel:export, design 6.14). Both optional; parsed in loadConfig, whose
  // refusals never repeat a value. ---
  /** The accounts the funnel never counts (the founders): wallet addresses, comma-separated. */
  FUNNEL_EXCLUDE_TENANTS: z.string().optional(),
  /** The salt of a statement read's caller hash: 32 bytes as 64 hex characters (`openssl rand
   *  -hex 32`). Unset, no statement read is recorded. REQUIRED on a production deployment. A
   *  secret: masked by redact(). */
  FUNNEL_SALT: z.string().optional(),

  // --- THE WEBSITE'S CALLER. Both optional; parsed in loadConfig, whose refusals never repeat a
  // value. ---
  /** The secret the website's server and this API share, with which the website says which
   *  visitor is calling: 32 bytes as 64 hex characters (`openssl rand -hex 32`). REQUIRED on a
   *  production deployment. A secret: masked by redact(). */
  WEBSITE_CALLER_SECRET: z.preprocess(blankAsUnset, z.string().optional()),
  /** The secret being retired, during a change of secret only; checked beside the current one. */
  WEBSITE_CALLER_SECRET_PREVIOUS: z.preprocess(blankAsUnset, z.string().optional()),

  // --- THE KLEROS PILOT (design 2026-10-22, section 5.9). All optional. The three pilot keys are
  // all set or all unset; each Kleros key belongs to one deployment, and the mode picks the key and
  // the chain together, so there is no chain variable. Grouped as cfg.pilot and cfg.kleros. ---
  PILOT_BUYER_PRIVATE_KEY: z.preprocess(blankAsUnset, privKeySchema.optional()),
  PILOT_SELLER_PRIVATE_KEY: z.preprocess(blankAsUnset, privKeySchema.optional()),
  PILOT_REFEREE_PRIVATE_KEY: z.preprocess(blankAsUnset, privKeySchema.optional()),
  PILOT_KLEROS_MODE: z.preprocess(
    blankAsUnset,
    z.enum(["rehearsal", "testnet", "live"]).default("rehearsal"),
  ),
  /** The testnet stage's soft cap: raised here, in the env. */
  PILOT_TESTNET_CASES_CAP: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().positive().default(10),
  ),
  /** The live stage's hard cap: no command-line flag overrides it. */
  PILOT_LIVE_CASES_CAP: z.preprocess(blankAsUnset, z.coerce.number().int().positive().default(5)),
  /** Where the two lookups are read. Unset: PUBLIC_API_URL, else METADATA_BASE_URL. */
  PILOT_LOOKUP_BASE: z.preprocess(blankAsUnset, z.string().url().optional()),
  /** The pilot job's two test agents, as ERC-8004 agent ids in decimal. A command's
   *  --buyer-agent and --seller-agent take precedence. */
  PILOT_BUYER_AGENT_ID: agentIdSchema,
  PILOT_SELLER_AGENT_ID: agentIdSchema,
  /** The Testnet key (arbitrum-sepolia-testnet). A secret: masked by redact(). Both keys are
   *  trimmed here, before any check, so "k" and "k " are refused as equal. */
  KLEROS_API_KEY_TESTNET: z.preprocess(blankAsUnset, z.string().trim().optional()),
  /** The Beta key (arbitrum-one): it creates real, permanent cases. A secret: masked by redact(). */
  KLEROS_API_KEY_LIVE: z.preprocess(blankAsUnset, z.string().trim().optional()),
  KLEROS_API_URL: z.preprocess(
    blankAsUnset,
    z.string().url().default("https://kleros-dispute-service.fly.dev/mcp"),
  ),
  KLEROS_COURT_ID_TESTNET: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().positive().default(8),
  ),
  KLEROS_COURT_ID_LIVE: z.preprocess(blankAsUnset, z.coerce.number().int().positive().default(34)),
  /** The alias slot KEYS (Kleros shows the labels, for example "Client agent"). */
  KLEROS_ALIAS_CLIENT: z.preprocess(blankAsUnset, z.string().trim().min(1).default("client")),
  KLEROS_ALIAS_PROVIDER: z.preprocess(blankAsUnset, z.string().trim().min(1).default("provider")),
  KLEROS_EXPECTED_OPTIONS: z.preprocess(
    blankAsUnset,
    z
      .string()
      .default(DEFAULT_KLEROS_EXPECTED_OPTIONS)
      .transform((raw, ctx) => {
        try {
          return parseExpectedOptions(raw);
        } catch (err) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `must be value=label pairs separated by ";" (${(err as Error).message})`,
          });
          return z.NEVER;
        }
      }),
  ),
  /** Reference only: printed and written on the case row, never sent (the preset carries it). */
  KLEROS_POLICY_URI: z.preprocess(
    blankAsUnset,
    z.string().trim().min(1).default("/ipfs/QmPbiXTAacEcw2BrWxqGERJ24BcAxGvGa3M75sqRruSfVW"),
  ),
  /** The explorer base for links in the evidence and the case view. */
  ARC_EXPLORER_URL: z.preprocess(blankAsUnset, z.string().url().optional()),

  // --- AN EXTERNAL TRACK RECORD on the guardian's settings screen (design 2026-10-23). All
  // optional; the first six come as a set, and the block is refused on mainnet. The code is
  // generic, the provider is configured here. Grouped as cfg.externalRecord. ---
  /** The only address whose posts on the Reputation registry count. */
  EXTERNAL_RECORD_POSTER: z.preprocess(blankAsUnset, addressSchema.optional()),
  EXTERNAL_RECORD_TAG1: z.preprocess(blankAsUnset, z.string().trim().min(1).max(64).optional()),
  EXTERNAL_RECORD_TAG2: z.preprocess(blankAsUnset, z.string().trim().min(1).max(64).optional()),
  /** The provider's https origin: its record API, and the only host a record link may point at. */
  EXTERNAL_RECORD_API_BASE: z.preprocess(
    blankAsUnset,
    z
      .string()
      .url()
      .refine(isHttpsOrigin, { message: "must be an https origin with no path" })
      .optional(),
  ),
  /** The identity metadata key that names the provider-side wallet as `eip155:1:<address>`. */
  EXTERNAL_RECORD_METADATA_KEY: z.preprocess(
    blankAsUnset,
    z.string().trim().min(1).max(64).optional(),
  ),
  /** The word the card shows for the provider. */
  EXTERNAL_RECORD_PROVIDER_NAME: z.preprocess(
    blankAsUnset,
    z.string().trim().min(1).max(40).optional(),
  ),
  /** The explorer's etherscan-style API, read for the date of the last post. */
  EXTERNAL_RECORD_EXPLORER_API: z.preprocess(
    blankAsUnset,
    z
      .string()
      .url()
      .refine(isHttpsUrl, { message: "must be an https URL" })
      .default("https://explorer.testnet.arc.io/api"),
  ),
  /** The first block the explorer is asked about: any block before the provider's first post. */
  EXTERNAL_RECORD_FROM_BLOCK: z.preprocess(
    blankAsUnset,
    z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
  ),
});

/** The parsed-and-transformed shape `EnvSchema.safeParse` produces. */
type Env = z.infer<typeof EnvSchema>;

/** doola API hosts per environment. `DOOLA_BASE_URL` overrides both (staging/mock/replay). */
export const DOOLA_BASE_URLS = {
  sandbox: "https://api.test.doola.com",
  production: "https://api.doola.com",
} as const;

/**
 * Tri-state boolean env var: absent/blank -> `whenUnset`, otherwise an EXPLICIT true or false.
 *
 * Case-insensitive `true|1|yes` / `false|0|no`, and ANYTHING else THROWS. The old "anything that
 * is not true is false" rule silently turned `FORMATION_REQUIRED=True`, `=yes` and `=ture` into
 * `false` — i.e. an operator deliberately enabling mandatory formation could get a deployment
 * that quietly forms nothing, which is exactly the failure the boot invariants exist to prevent.
 * A typo in a boolean is a config error and reads as one.
 */
function boolWithDerivedDefault(
  raw: string | undefined,
  whenUnset: boolean,
  varName: string,
): boolean {
  if (raw === undefined || raw.trim() === "") return whenUnset;
  const v = raw.trim().toLowerCase();
  if (v === "true" || v === "1" || v === "yes") return true;
  if (v === "false" || v === "0" || v === "no") return false;
  throw new Error(`Invalid config: ${varName} must be true|false (got "${raw}")`);
}

/** Which Kleros deployment the pilot files with: none (`rehearsal`), the Testnet, or the live court. */
export type PilotKlerosMode = "rehearsal" | "testnet" | "live";

/** The Kleros pilot's own keys and limits. Present only when all three keys are set. */
export interface PilotConfig {
  buyerPrivateKey: Hex;
  sellerPrivateKey: Hex;
  refereePrivateKey: Hex;
  /** PILOT_KLEROS_MODE, default "rehearsal". */
  mode: PilotKlerosMode;
  /** PILOT_TESTNET_CASES_CAP, default 10: soft, raised in the env. */
  testnetCasesCap: number;
  /** PILOT_LIVE_CASES_CAP, default 5: hard, no flag overrides it. */
  liveCasesCap: number;
  /** PILOT_LOOKUP_BASE, default publicApiUrl, else metadataBaseUrl; no trailing slash. */
  lookupBase: string;
  /** PILOT_BUYER_AGENT_ID: the buyer test agent's id, in decimal; unset when not given. */
  buyerAgentId?: string;
  /** PILOT_SELLER_AGENT_ID: the seller test agent's id, in decimal; unset when not given. */
  sellerAgentId?: string;
}

/**
 * The configured external track record (design 2026-10-23, section 4.4). Present only when the
 * six settings are all set, and never on mainnet.
 */
export interface ExternalRecordConfig {
  /** EXTERNAL_RECORD_POSTER, checksummed. */
  poster: Address;
  tag1: string;
  tag2: string;
  /** EXTERNAL_RECORD_API_BASE: an https origin, no trailing slash. */
  apiBase: string;
  metadataKey: string;
  providerName: string;
  /** EXTERNAL_RECORD_EXPLORER_API, default the Arc testnet explorer's API. */
  explorerApi: string;
  /** EXTERNAL_RECORD_FROM_BLOCK, default 0. A number, so the config stays printable. */
  fromBlock: number;
}

/** The Kleros service settings. Present when at least one of the two keys is set. */
export interface KlerosConfig {
  /** KLEROS_API_KEY_TESTNET: the Testnet key (arbitrum-sepolia-testnet). */
  apiKeyTestnet?: string;
  /** KLEROS_API_KEY_LIVE: the Beta key (arbitrum-one). */
  apiKeyLive?: string;
  apiUrl: string;
  courtIdTestnet: number;
  courtIdLive: number;
  /** The slot KEY; Kleros shows "Client agent". */
  aliasClient: string;
  aliasProvider: string;
  /** Keys are decimal strings of the normalised value. */
  expectedOptions: Record<string, string>;
  /** Reference only, never sent. */
  policyUri: string;
}

export interface Config {
  rpcUrl: string;
  chainId: number;
  platformPrivateKey: Hex;
  identityRegistry: Address;
  usdc: Address;
  /** The full-product LegalManagerFactory; undefined = the full product is off (a Minimal-only
   *  deployment, which runs the legal-body factory alone and never creates an entity). */
  factoryAddress?: Address;
  /** NoviController address; present => controller mode (see CONTROLLER_ADDRESS). The platform
   *  manager identity is this contract and every role-gated manager call is relayed through it.
   *  Requires at least one of `factoryAddress` and `legalBodyFactory`. */
  controllerAddress?: Address;
  /** The hash of the transaction that created the controller; set whenever `controllerAddress` is.
   *  Boot verifies, through `controllerDeployBlock`, that it created exactly the controller. */
  controllerDeployTx?: Hex;
  /** The block that holds `controllerDeployTx`; set whenever `controllerAddress` is. Boot finds the
   *  transaction in this block, checks its receipt there, and starts the WILDCARD_ROLE ledger at it. */
  controllerDeployBlock?: number;
  /** LegalBodyFactory address; undefined = the legal-body feature is off. */
  legalBodyFactory?: Address;
  /** The legal-body flow's settings (see LEGAL_BODY_FLOW_DEFAULTS). Optional in the TYPE only, for
   *  the same reason as `monitor`: test fixtures build Config literals. loadConfig always sets it,
   *  and a reader falls back to LEGAL_BODY_FLOW_DEFAULTS. */
  legalBodyFlow?: {
    /** Seconds. */
    amendmentDelaySeconds: number;
    maxOpenPerTenant: number;
    maxOrdersPerTenantPerDay: number;
    maxCreatesPerTenantPerDay: number;
    maxCreatesPerDay: number;
    /** Seconds: how long after it was issued a signed adoption is still accepted. */
    adoptionMaxAgeSeconds: number;
    /** The version of the legal body's code new legal bodies are offered, by its number on the
     *  factory's list (LEGAL_BODY_START_VERSION). */
    startVersion: number;
  };
  /** Milliseconds between two ticks of the legal-body sweeper. Optional in the TYPE only, like
   *  `legalBodyFlow`: loadConfig always sets it, and a reader falls back to
   *  DEFAULT_LEGAL_BODY_SWEEP_INTERVAL_MS. */
  legalBodySweepIntervalMs?: number;
  /** The gas seed in USDC, Arc's native unit: a plain decimal from 0 to 0.05 with at most 6
   *  decimals, checked at load; "0" is off. A string like the agent pockets' gas-seed amounts, made
   *  wei where it is used. Optional in the TYPE only, like `legalBodyFlow`: loadConfig always sets
   *  it, and a reader falls back to "0". */
  legalBodyGasSeedUsdc?: string;
  /** LEGAL_BODY_AGREEMENT_VERSION, trimmed; absent when unset or blank. */
  legalBodyAgreementVersion?: string;
  /** LEGAL_BODY_POT: "off" keeps the company's pot off with no check of its contracts (`potGateOff`);
   *  "on" offers it once they verify. Optional in the TYPE only, like `legalBodyFlow`: loadConfig
   *  always sets it, and absent reads as "on". */
  legalBodyPot?: "on" | "off";
  /** LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX: on a test deployment, the two steps before a grant is
   *  served for signature are required (`grantSafetyMode`). Never true on a production deployment,
   *  which refuses the setting. Optional in the TYPE only, like `legalBodyFlow`: loadConfig always
   *  sets it, and absent reads as false. */
  legalBodyGrantSafetyOnSandbox?: boolean;
  /** LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX: on a test deployment, the Guardian's notice and the
   *  declaration of where the Guardian lives are asked where the pair names them
   *  (`guardianScopeMode`). Never true on a production deployment, which refuses the setting.
   *  Optional in the TYPE only, like `legalBodyFlow`: loadConfig always sets it, and absent reads as
   *  false. */
  legalBodyGuardianScopeOnSandbox?: boolean;
  /** The guardian accounts: `on` (LEGAL_BODY_GUARDIAN_ACCOUNTS) and how many creations the whole
   *  deployment may sign in 24 hours. Optional in the TYPE only, like `legalBodyFlow`: loadConfig
   *  always sets it, and absent reads as off. */
  guardianAccounts?: { on: boolean; maxCreatesPerDay: number };
  /** Face ID sign-in: the founders' own Turnkey organization, its API key, and the site their
   *  passkeys belong to. Absent = Face ID is not offered. */
  founderSignIn?: {
    organizationId: string;
    apiPublicKey: string;
    /** SECRET: wrapped, and read by the Turnkey client only. */
    apiPrivateKey: Secret;
    /** TURNKEY_BASE_URL, shared with `turnkey`. */
    baseUrl: string;
    keySlots: number;
    rpId: string;
    origins: string[];
  };
  /**
   * The funnel (`funnel:export`, design 6.14). `excludeTenants`: the accounts it never counts,
   * checksummed (FUNNEL_EXCLUDE_TENANTS). `salt`: the salt of a statement read's caller hash, 64
   * lower-case hex characters (FUNNEL_SALT); absent, no statement read is recorded, and a
   * production deployment refuses to boot (`assertFunnelConfig`). Optional in the TYPE only, like
   * `legalBodyFlow`: loadConfig always sets it, and a reader falls back to no exclusion and no
   * salt.
   */
  funnel?: { excludeTenants: Address[]; salt: string | undefined };
  /**
   * The secrets with which the website's server says which visitor is calling:
   * WEBSITE_CALLER_SECRET first, then WEBSITE_CALLER_SECRET_PREVIOUS while the secret is being
   * changed, each 64 lower-case hex characters. Absent when neither is set, and a production
   * deployment then refuses to boot (`assertWebsiteCallerConfig`).
   */
  websiteCaller?: { secrets: readonly Secret[] };
  /** Explicit ENS apex target; absent => the platform signing key (today's behavior). */
  ensApexResolvesTo?: Address;
  guardianAddress?: Address;
  operatorPrivateKey?: Hex;
  pocketMasterSeed?: Hex;
  dataDir: string;
  dbPath: string;
  docStoreDir: string;
  turnkey?: {
    apiPublicKey: string;
    apiPrivateKey: string;
    organizationId: string;
    baseUrl: string;
    signWith: string;
    delegatedApiPublicKey?: string;
    delegatedApiPrivateKey?: string;
  };
  circleApiKey?: string;
  /** Tier-0 Circle DevC credentials; present only when BOTH env vars are set (all-or-nothing). */
  circle?: { apiKey: string; entitySecret: string; walletSetId?: string };
  /** Tier-0: default custody for NEW agents (`turnkey` until P4 flips it). */
  walletProviderDefault: "turnkey" | "circle";
  anthropicApiKey?: string;
  agentModel: string;
  gatewayFacilitatorUrl: string;
  fundingFloatUsdc: string;
  maxPocketFloatUsdc: string;
  spendAllowlistThreshold: bigint;
  maxJobBudget: bigint;
  maxInflightJobsPerTenant: number;
  maxTreasuryFund: bigint;
  maxTreasuryFundedPerTenant: bigint;
  platformOutflowCeiling: bigint;
  platformOutflowWindowMs: number;
  /** The live runner's simulated customer signer. Absent = the runner refuses; it must never
   *  fall back to the platform governance key, which would sign customer payments as the platform. */
  customerPrivateKey: Hex | undefined;
  authJwtSecret: string;
  authJwtTtlSec: number;
  webOrigin: string;
  siweDomain: string;
  passkeyRpId: string;
  jobContract: Address;
  reputationRegistry: Address;
  /** The ERC-8183 job client: it creates the job and FUNDS THE ESCROW, so it is a spending
   *  identity with its own funded address. Absent = jobs are unavailable and every path that
   *  would start one refuses; it must never fall back to the platform governance key, which would
   *  make every job budget an outflow signed by the most powerful key on the box. */
  jobClientPrivateKey: Hex | undefined;
  jobEvaluatorPrivateKey?: Hex;
  jobSweepToTreasury: boolean;
  mcpPublicUrl: string;
  metadataBaseUrl: string;
  /** The API's own public origin; undefined = use `metadataBaseUrl`. */
  publicApiUrl?: string;
  /** The Kleros pilot's keys, mode, caps and lookup base; undefined = no pilot keys on this box. */
  pilot?: PilotConfig;
  /** The Kleros service settings; undefined = neither Kleros key is set. */
  kleros?: KlerosConfig;
  /** The external track record shown to the guardian; undefined = not configured. */
  externalRecord?: ExternalRecordConfig;
  /** ARC_EXPLORER_URL, no trailing slash. Optional in the type, always set by loadConfig(): the plan
   *  declares it required, but that breaks existing test fixtures that build Config literals, which
   *  this change may not edit. loadConfig() always sets it; a reader of a fixture-built Config falls
   *  back to `arcTestnet.blockExplorers?.default.url` when it is undefined. Boot refuses when the
   *  chain names no explorer. */
  arcExplorerUrl?: string;
  gasSeedFloorUsdc: string;
  gasSeedTargetUsdc: string;
  enableX402Demo: boolean;
  /** Where a stranger's USDC LANDS when the demo seller settles. Absent = the demo seller is not
   *  mounted; it must never fall back to the platform account's address, which would make the
   *  governance key the payout target of a public wall by omission. A receive-only address. */
  x402DemoPayTo: Address | undefined;
  x402DemoPriceUsdc: string;
  /** Optional in the type (test fixtures build Config literals); loadConfig always sets them. */
  x402TrustPolicy?: "open" | "accountable-only" | "legal-bodies-only";
  x402BuyerTrustPolicy: "open" | "verified-sellers-only";
  worldRateWindowHours?: number;
  x402ProofAgentKey?: Hex;
  ens?: {
    signerKey: Hex;
    parentName: string;
    resolverAddress?: Address;
    /** Vanity subname label -> publicId. */
    labelAliases?: Record<string, string>;
  };
  /** World ID + AgentKit. Present only when the portal credentials are configured. */
  world?: {
    appId: string;
    rpId: string;
    rpSigningKey: string;
    action: string;
    /** Absent = no ceiling. */
    maxEntitiesPerHuman?: number;
    /** Absent = no ceiling on FILINGS per human. Required for production formation (§6.7). */
    maxCompaniesPerHuman?: number;
    requireGuardian: boolean;
    environment: "production" | "staging" | "sandbox";
    /** Identity-Check step-up action. Absent = attestation surface not mounted. */
    attestAction?: string;
    /** Age threshold proven by the attestation (never a birthdate). */
    attestMinAge: number;
  };
  /** The attestation key (NOVI_ATTESTATION_KEY) and its EIP-55 address. Present whenever the key is
   *  set, on any network and whatever HEDERA_ENABLED says. It signs the public legal-body
   *  statements and the Hedera rail's statements, and holds no other role on this box. The
   *  address is public: it is what a reader checks a statement's signature against. */
  attestation?: { key: Hex; address: Address };
  /** Hedera rail (design 2026-09-10). Present only when HEDERA_ENABLED and the block is whole. */
  hedera?: {
    network: "testnet";
    facilitatorUrl: string;
    mirrorUrl: string;
    usdcTokenId: string;
    payToAccountId: string;
    verifyPriceUsdc: string;
    verifyPriceAtomic: bigint;
    /** The same key as `attestation.key`, for the rail: it signs /verify. Absent = the route
     *  serves the unsigned body. */
    attestationKey?: Hex;
  };
  /** AgentBook read config — independent of `world` so the seller check can run standalone.
   *  Optional in the type (test fixtures build Config literals); loadConfig always populates it,
   *  and consumers should fall back to WORLD_CHAIN_DEFAULTS when absent. */
  worldChain?: {
    rpcUrl: string;
    agentBook: Address;
    allowancePerHuman: number;
  };
  /** Present iff WORLDCHAIN_SUBMITTER_PRIVATE_KEY is set. Registration also needs `world`. */
  agentBook?: { submitterPrivateKey: Hex; rpcUrl: string };
  /** Ops webhook for monitor alerts. SECRET (bearer credential in the URL) — see redact(). */
  alertWebhookUrl?: string;
  /** ALERT_API_CRITICAL: whether the API posts its CRITICAL lines to the alert channel; absent
   *  reads as true (`loadConfig` always sets it). */
  alertApiCritical?: boolean;
  /** Controller monitoring (design §8). Optional in the TYPE only, for the same reason as
   *  `worldChain`: test fixtures build Config literals and must not have to know about a process
   *  they never start. loadConfig always populates it. */
  monitor?: {
    pollSec: number;
    grantTtlMin: number;
    lookbackBlocks: number;
    /** The monitor's OWN database. Deliberately not legalbody.db: the monitor must never hold a
     *  write handle on the money-path DB, and its schema must never enter those migrations. */
    dbPath: string;
    watchBeacons: Address[];
    watchFactories: Address[];
    watchLegalBodyFactories: Address[];
  };
  /** doola formation provider credentials; present only when the API key AND the webhook secret
   *  are both set (all-or-nothing). Absent = this deployment forms nothing and every entity keeps
   *  the stub (`formation_provider = null`) — the credential-less shape stays fully supported. */
  doola?: {
    apiKey: string;
    webhookSecret: string;
    webhookSecretPrevious?: string;
    environment: DoolaEnvironment;
    /** Resolved host: DOOLA_BASE_URL when set, else DOOLA_BASE_URLS[environment]. */
    baseUrl: string;
  };
  /** Arc network identity ("testnet" | "mainnet"). Optional in the TYPE only — same reason as
   *  `monitor`/`worldChain`: test fixtures build Config literals. loadConfig always sets it. */
  arcNetwork?: "testnet" | "mainnet";
  /** Formation policy knobs (§2). Optional in the TYPE only; loadConfig always populates it. */
  formation?: {
    /** Mandatory formation: a deployment with doola configured defaults to TRUE. */
    required: boolean;
    sweepMs: number;
    maxPerTenant: number;
    dailyCeiling: number;
    /** How many agents may share ONE company's filing (§3). */
    maxAgentsPerCompany: number;
    /** How many customer companies one tenant may hold open (not abandoned) at once. Optional in
     *  the TYPE only (loadConfig always sets it); a reader falls back to
     *  DEFAULT_BYO_MAX_OPEN_PER_TENANT. */
    byoMaxOpenPerTenant?: number;
    /** FORMATION_FILING_WORKING_DAYS: what the formed door's waiting screen says a filing usually
     *  takes. Optional in the TYPE only (loadConfig always sets it); a reader falls back to
     *  DEFAULT_FORMATION_FILING_WORKING_DAYS. */
    filingWorkingDays?: number;
    /** FORMATION_MAX_TOTAL: how many formed legal-body companies the formed door takes in all, on
     *  production only (`formedCapReached`). */
    maxTotal: number;
    /** FORMATION_REFUND_DAYS: how many days a refund owed on an abandoned company may wait before
     *  the sweeper's CRITICAL `formation_refund_overdue` line. */
    refundDays: number;
    /** Sandbox files with a labeled synthetic identity instead of a real natural person. */
    sandboxSyntheticPii: boolean;
    /**
     * The SSN encryption keyring (§4.2), absent when no key is configured, and on a sandbox doola
     * box, which holds the key for the identity check's names only and never collects an SSN.
     *
     * It lives here, beside the policy knobs, because the design says so in as many words: "keys
     * land in `config/env.ts` (so does `FORMATION_PII_KEY`)". It is the PARSED keyring rather
     * than the raw strings, so a malformed key is a boot failure with the variable named instead
     * of a throw at the first filing — and so nothing downstream ever holds the env string.
     */
    pii?: import("../formation/pii").PiiKeyring;
    /**
     * PAYMENTS (§6). One object, present on every deployment (the knobs always have values), with
     * `required` the only switch that changes behaviour.
     *
     * `revenueAddress` is OPTIONAL in the type and REQUIRED by a boot invariant whenever
     * `required` is true, so a deployment that charges can never be one that has nowhere to be
     * paid. It is deliberately kept OFF `/config`: the quote carries `payTo` on an authenticated
     * route instead (§6.8).
     */
    payment: {
      required: boolean;
      /** Whole USDC. The atomic conversion happens once, at quote time. */
      feeUsdc: number;
      /** 6-decimal atomic USDC — the same number, in the unit the token speaks. */
      feeAtomic: bigint;
      /** What a customer's own company costs, in 6-decimal atomic USDC. It has no default:
       *  undefined unless BYO_ATTESTATION_FEE_USDC is set. */
      byoFeeAtomic?: bigint;
      revenueAddress?: Address;
      /** The dedicated settle submitter's key. Optional in the TYPE and required by a boot
       *  invariant whenever `required` is true, so a deployment that charges always has a
       *  single-purpose EOA to submit through. */
      submitterKey?: Hex;
      quoteTtlMs: number;
      /** How much longer than the quote the AUTHORIZATION stays valid (§6.4, gate A4). */
      settleGraceMs: number;
    };
  };
  /**
   * The PII keyring, parsed ONCE from FORMATION_PII_KEY and FORMATION_PII_KEY_PREVIOUS; absent
   * when no key is configured. `formation.pii` is this same object, except on a sandbox doola box
   * (allowed the key only with the Stripe Identity block), where formation holds none. The
   * guardian identity record encrypts names under it, so it is not formation's alone.
   */
  pii?: PiiKeyring;
  /** The guardian identity record's settings. */
  identity: {
    reverifyYears: number;
    unusedRetentionDays: number;
    failedRetentionDays: number;
    /** ISO 3166-1 alpha-3, upper case. */
    blockedCountries: Set<string>;
    /** The name fingerprint's secret, parsed ONCE from IDENTITY_NAME_HMAC_KEY (32 bytes); absent
     *  when it is not set, which the boot refuses whenever the PII key is set. */
    nameHmacKey?: Buffer;
    /** IDENTITY_SESSION_DAYS: days a check session stays open without a result. */
    sessionDays: number;
    /** IDENTITY_SESSION_MAX_PER_DAY: check sessions one tenant may start in 24 hours. */
    sessionMaxPerDay: number;
    /** IDENTITY_ATTEMPTS_PER_SESSION: document or selfie attempts one session takes. */
    attemptsPerSession: number;
    /** IDENTITY_REDACT_AFTER_DAYS: days after a session's result it is redacted at Stripe. */
    redactAfterDays: number;
    /** IDENTITY_SYNC_EVERY_MS: milliseconds between two read-backs of the open sessions. */
    syncEveryMs: number;
  };
  /**
   * The email system (trust-and-access PR 2a). Present only where PUBLIC_APP_URL is set; absent,
   * nothing builds a sender and the box sends nothing (the testnet box). `buildEmail` holds the
   * rules.
   */
  email?: EmailConfig;
  /**
   * The automatic identity check (the Stripe Identity adapter): all-or-nothing over the key and
   * the webhook secret; absent when neither is set. `mode` is read from the key's prefix
   * and agrees with the deployment (a boot rule): `test` on a sandbox, `live` on production.
   */
  stripeIdentity?: {
    key: Secret;
    mode: "test" | "live";
    webhookSecret: Secret;
    /** During a webhook secret rotation only. */
    webhookSecretPrevious?: Secret;
  };
  /** The person screen's provider: the OpenSanctions match API. Absent, `openSanctions` and all,
   *  without OPENSANCTIONS_API_KEY. */
  screening?: { openSanctions?: { apiKey: Secret; dataset: string; threshold: number } };
  /**
   * The door checks of company names and wallets (`src/screening/wiring.ts`). `walletProvider`
   * and `trm` as set (the key wrapped, masked by redact()). `nameRecheckDays` and
   * `walletRecheckDays`: the periods in force, the wallets' resolved when unset (1 with `trm` or
   * no provider, the names' period with `opensanctions`). `onSandbox`: the test screeners on a
   * sandbox. Optional in the TYPE only, like `funnel`: loadConfig always sets it, and a reader
   * takes an absent block as the switch off and no provider.
   */
  doorScreening?: {
    walletProvider?: "trm" | "opensanctions";
    trm?: { apiKey: Secret };
    nameRecheckDays: number;
    walletRecheckDays: number;
    onSandbox: boolean;
  };
  /** ACCESS_LIST_REQUIRED: only the accounts on the access list start anything
   *  (`src/access/access.ts`). Unset: on for mainnet, off elsewhere. */
  accessList: { required: boolean };
}

/**
 * The email settings: what every email needs, whichever sender delivers it, and the provider's
 * key and webhook secret only where the provider is the sender (both are secrets, masked by
 * redact()).
 */
export type EmailConfig = {
  /** No trailing slash: a path is appended to it. */
  publicAppUrl: string;
  from: string;
  replyTo?: string;
  /** One line. */
  postalAddress: string;
  marketingSegmentId?: string;
  /** EMAIL_CONSOLE_SHOW_BODY: the console sender prints each text body. Refused with the provider
   *  sender; read by the console sender only. */
  consoleShowBody: boolean;
} & (
  | { provider: "console" }
  /** The provider's key and webhook secret are bearer credentials, wrapped: a print shows
   *  "[redacted]", and `reveal()` is read at the header and the signature check only. */
  | { provider: "resend"; apiKey: Secret; webhookSecret: Secret }
);

/** Hedera rail (design 2026-09-10), narrowed to present-and-whole. */
export type HederaConfig = NonNullable<Config["hedera"]>;

/** Validate + shape env into Config. Throws a readable error on the first invalid field. */
/** "demo=abc,staging=def" -> { demo: "abc", staging: "def" }. Malformed pairs are ignored. */
function parseLabelAliases(raw: string | undefined): Record<string, string> | undefined {
  if (!raw?.trim()) return undefined;
  const out: Record<string, string> = {};
  for (const pair of raw.split(",")) {
    const [label, publicId] = pair.split("=").map((s) => s.trim());
    if (label && publicId) out[label.toLowerCase()] = publicId;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * "0xaaa…,0xbbb…" -> checksummed addresses. THROWS on a malformed entry rather than skipping it:
 * these lists are a security WATCH set, and a typo that silently drops the legacy beacon would
 * leave a fleet-upgrade blind spot that looks exactly like "no alerts".
 */
function parseAddressList(raw: string | undefined, varName: string): Address[] {
  if (!raw?.trim()) return [];
  return raw.split(",").map((entry) => {
    const s = entry.trim();
    if (!isAddress(s, { strict: false }))
      throw new Error(`Invalid config: ${varName} contains "${s}" — must be a 0x address`);
    return getAddress(s) as Address;
  });
}

/**
 * FUNNEL_EXCLUDE_TENANTS -> the accounts the funnel never counts. Blank is none. Every entry must be
 * an address in its EIP-55 checksummed spelling (`getAddress(entry) === entry`), so a typo in a
 * founder's address refuses boot rather than silently counting the founder. The refusal names the
 * entry by its place, never its value: a near-miss of an address is still an address, and boot
 * errors reach the journal.
 */
function parseFunnelTenants(raw: string | undefined): Address[] {
  if (!raw?.trim()) return [];
  return raw.split(",").map((entry, i) => {
    const s = entry.trim();
    if (!isAddress(s, { strict: false }) || getAddress(s) !== s)
      throw new Error(
        `Invalid config: FUNNEL_EXCLUDE_TENANTS must be EIP-55 checksummed wallet addresses, comma-separated (entry ${i + 1} is not one)`,
      );
    return s as Address;
  });
}

/** FUNNEL_SALT -> 64 lower-case hex characters, or undefined when blank. Never repeated. */
function parseFunnelSalt(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (!/^[0-9a-fA-F]{64}$/.test(trimmed))
    throw new Error(
      "Invalid config: FUNNEL_SALT must be 32 bytes written as 64 hex characters (generate one with: openssl rand -hex 32)",
    );
  return trimmed.toLowerCase();
}

/**
 * A production deployment must hold FUNNEL_SALT: without it no statement read is recorded (an
 * unsalted hash of a client's address would be the address to anyone who can enumerate them), and
 * the funnel's last stage would read `not_available` on the one deployment it is for. A sandbox
 * deployment boots without it.
 */
export function assertFunnelConfig(cfg: Pick<Config, "arcNetwork" | "funnel">): void {
  if (legalBodyEnvironment(cfg) === "production" && cfg.funnel?.salt === undefined)
    throw new Error(
      "Invalid config: FUNNEL_SALT is required on a production deployment (ARC_NETWORK=mainnet): without it no statement read is recorded",
    );
}

/** One of the website's secrets -> 64 lower-case hex characters, or undefined when blank. Never
 *  repeated. */
function parseWebsiteCallerSecret(raw: string | undefined, name: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (!/^[0-9a-fA-F]{64}$/.test(trimmed))
    throw new Error(
      `Invalid config: ${name} must be 32 bytes written as 64 hex characters (generate one with: openssl rand -hex 32)`,
    );
  return trimmed.toLowerCase();
}

/**
 * WEBSITE_CALLER_SECRET and WEBSITE_CALLER_SECRET_PREVIOUS -> the secrets, the current one first,
 * or undefined when neither is set. The previous one alone is refused: it exists only beside the
 * secret it is being changed to.
 */
function parseWebsiteCaller(
  current: string | undefined,
  previous: string | undefined,
): Config["websiteCaller"] {
  const now = parseWebsiteCallerSecret(current, "WEBSITE_CALLER_SECRET");
  const before = parseWebsiteCallerSecret(previous, "WEBSITE_CALLER_SECRET_PREVIOUS");
  if (now === undefined && before !== undefined)
    throw new Error(
      "Invalid config: WEBSITE_CALLER_SECRET_PREVIOUS is set but WEBSITE_CALLER_SECRET is missing",
    );
  if (now === undefined) return undefined;
  return { secrets: before === undefined ? [toSecret(now)] : [toSecret(now), toSecret(before)] };
}

/**
 * A production deployment must hold WEBSITE_CALLER_SECRET: without it the API cannot tell one
 * visitor who comes through the website from another, and a limit kept per caller counts them all
 * as one. A sandbox deployment boots without it.
 */
export function assertWebsiteCallerConfig(cfg: Pick<Config, "arcNetwork" | "websiteCaller">): void {
  if (legalBodyEnvironment(cfg) === "production" && cfg.websiteCaller === undefined)
    throw new Error(
      "Invalid config: WEBSITE_CALLER_SECRET is required on a production deployment (ARC_NETWORK=mainnet): without it every website visitor is one caller",
    );
}

/**
 * The door checks' environment: the formed door's (`formedDoorEnvironment`), production when the
 * network OR doola's pin is production. One environment for the start rule, the wiring and its
 * boot line, so a testnet box that files real companies checks as production does.
 */
export function screeningEnvironmentOf(
  cfg: Pick<Config, "arcNetwork" | "doola">,
): "sandbox" | "production" {
  return formedDoorEnvironment(cfg.doola?.environment ?? "sandbox", legalBodyEnvironment(cfg));
}

/**
 * The door checks' start rule. A production deployment (`screeningEnvironmentOf`) holds the names'
 * key and a wallet provider, and never the sandbox switch; `trm` is refused on every deployment,
 * with or without its key, while this build has no adapter for it, so every sentence here leads
 * to `opensanctions`. A sandbox needs nothing: without the switch it checks nobody.
 */
export function assertScreeningConfig(
  cfg: Pick<Config, "arcNetwork" | "doola" | "screening" | "doorScreening">,
): void {
  const production = screeningEnvironmentOf(cfg) === "production";
  const door = cfg.doorScreening;
  if (production && !cfg.screening?.openSanctions)
    throw new Error(
      "Invalid config: OPENSANCTIONS_API_KEY is required on a production deployment (ARC_NETWORK=mainnet or DOOLA_ENVIRONMENT=production): company names are checked at the doors",
    );
  if (production && door?.walletProvider === undefined)
    throw new Error(
      "Invalid config: SCREENING_WALLET_PROVIDER=opensanctions is required on a production deployment (ARC_NETWORK=mainnet or DOOLA_ENVIRONMENT=production): wallets are checked at the doors",
    );
  // No trm adapter is built yet: refused here, before its key is asked for, rather than at the
  // wiring, where the box would restart in a loop. The change that adds the adapter replaces this
  // refusal with the rule that trm comes with TRM_API_KEY.
  if (door?.walletProvider === "trm")
    throw new Error(
      "Invalid config: the trm wallet provider is not available in this build: set SCREENING_WALLET_PROVIDER=opensanctions",
    );
  if (production && door?.onSandbox === true)
    throw new Error(
      "Invalid config: SCREENING_ON_SANDBOX=true is refused on a production deployment (ARC_NETWORK=mainnet or DOOLA_ENVIRONMENT=production): its test screeners check nobody",
    );
}

/**
 * "CUB,IRN,PRK" -> a set of ISO 3166-1 alpha-3 codes. THROWS on an entry that is not three
 * upper-case letters rather than skipping it or upper-casing it: this is a screening list, and a
 * typo that silently drops a country would let a check through that should have gone to review.
 */
function parseCountryList(raw: string, varName: string): Set<string> {
  return new Set(
    raw.split(",").map((entry) => {
      const s = entry.trim();
      if (!/^[A-Z]{3}$/.test(s))
        throw new Error(
          `Invalid config: ${varName} contains "${s}" — each entry must be an ISO 3166-1 alpha-3 code in upper case, comma-separated`,
        );
      return s;
    }),
  );
}

/** Whether `value` is exactly an http or https origin: a scheme and a host, a port when it has
 *  one, and nothing after it (no path, no query, no trailing slash). */
function isExplicitOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.origin === value;
  } catch {
    return false;
  }
}

/** The one definition of "this deployment can provision Turnkey vaults": core turnkey config plus
 *  the delegated keypair (buildTurnkeyProvisionDeps throws without it). Used by the prod boot
 *  invariant below and by api/main.ts to derive `turnkeyCustodyAvailable` — one predicate, so the
 *  boot gate and the advertised availability can never drift apart. Note core-without-delegated is
 *  a legitimate shape (legacy shared-operator signing works; per-agent vault provisioning doesn't). */
export function canProvisionTurnkey(cfg: Pick<Config, "turnkey">): boolean {
  return Boolean(cfg.turnkey?.delegatedApiPublicKey && cfg.turnkey?.delegatedApiPrivateKey);
}

/** The one definition of "this deployment can file real legal entities": the all-or-nothing doola
 *  block is present. Twin of `canProvisionTurnkey` — used by the prod boot invariants below, by the
 *  public `GET /config` (`formationAvailable`) and by every formation door, so the boot gate and the
 *  advertised availability can never drift apart. Credential-less deployments keep the stub. */
export function canFormEntities(cfg: Pick<Config, "doola">): boolean {
  return Boolean(cfg.doola);
}

/** The one definition of "this deployment can write AgentBook registrations": a submitter key AND
 *  the World portal block (the Orb gate reads `WorldStore`). Twin of `canFormEntities`: main.ts
 *  builds the AgentBook deps iff this is true, and `GET /config` and the route mount reflect
 *  whether those deps exist — so the boot gate and the advertised availability cannot drift. */
export function canRegisterAgentBook(cfg: Pick<Config, "agentBook" | "world">): boolean {
  return Boolean(cfg.agentBook && cfg.world);
}

/**
 * The legal-body feature's environment: "production" exactly when the deployment is on Arc
 * mainnet, "sandbox" otherwise (testnet, or a network left unset, which the config reads as
 * testnet). The config has no other production flag; this is the one definition.
 */
export function legalBodyEnvironment(cfg: Pick<Config, "arcNetwork">): "sandbox" | "production" {
  return cfg.arcNetwork === "mainnet" ? "production" : "sandbox";
}

/**
 * Whether the customer doors are mounted.
 *
 * They need the legal-body feature (the factory set). On a sandbox deployment that is enough. A
 * production deployment must also charge: on one that does not, a body would read `active` for
 * free. A config with no formation block charges nothing, so a production deployment without one
 * keeps the doors shut.
 */
export function customerDoorsEnabled(
  cfg: Pick<Config, "arcNetwork" | "legalBodyFactory" | "formation">,
): boolean {
  if (!cfg.legalBodyFactory) return false;
  return legalBodyEnvironment(cfg) === "sandbox" || cfg.formation?.payment.required === true;
}

/**
 * A mainnet deployment with the legal-body feature on (the factory set) must hold the attestation
 * key: on mainnet a legal body is stated only by a signed statement, so a deployment that could
 * sign none refuses to boot. On testnet, or a network left unset, it never throws: the deployment
 * boots with the statements off, and says so at boot.
 */
export function assertLegalBodyAttestationConfig(
  cfg: Pick<Config, "arcNetwork" | "legalBodyFactory" | "attestation">,
): void {
  if (cfg.arcNetwork === "mainnet" && cfg.legalBodyFactory && !cfg.attestation)
    throw new Error(
      "Invalid config: LEGAL_BODY_FACTORY_ADDRESS on mainnet needs NOVI_ATTESTATION_KEY: a legal body is stated only by a signed statement",
    );
}

/** Hedera rail (design 2026-09-10). All-or-nothing over the five required vars, testnet only. */
function buildHedera(e: Env): Config["hedera"] {
  if (!e.HEDERA_ENABLED) return undefined;
  const required = {
    HEDERA_NETWORK: e.HEDERA_NETWORK,
    HEDERA_FACILITATOR_URL: e.HEDERA_FACILITATOR_URL,
    HEDERA_MIRROR_URL: e.HEDERA_MIRROR_URL,
    HEDERA_USDC_TOKEN_ID: e.HEDERA_USDC_TOKEN_ID,
    HEDERA_PAYTO_ACCOUNT_ID: e.HEDERA_PAYTO_ACCOUNT_ID,
  };
  for (const [name, value] of Object.entries(required))
    if (!value)
      throw new Error(
        `Invalid config: HEDERA_ENABLED is on but ${name} is missing — the Hedera block is all-or-nothing (design 2026-09-10 D5)`,
      );
  if (e.HEDERA_NETWORK !== "testnet")
    throw new Error(
      `Invalid config: HEDERA_NETWORK=${e.HEDERA_NETWORK} — this build is testnet only (design 2026-09-10 Global Constraints)`,
    );
  return {
    network: "testnet",
    facilitatorUrl: e.HEDERA_FACILITATOR_URL as string,
    mirrorUrl: (e.HEDERA_MIRROR_URL as string).replace(/\/+$/, ""),
    usdcTokenId: e.HEDERA_USDC_TOKEN_ID as string,
    payToAccountId: e.HEDERA_PAYTO_ACCOUNT_ID as string,
    verifyPriceUsdc: e.HEDERA_VERIFY_PRICE_USDC,
    verifyPriceAtomic: usdToUnits(e.HEDERA_VERIFY_PRICE_USDC),
    attestationKey: e.NOVI_ATTESTATION_KEY,
  };
}

/** The email settings, in the order `buildEmail` reports them missing. */
const EMAIL_SETTINGS = [
  "EMAIL_PROVIDER",
  "RESEND_API_KEY",
  "RESEND_WEBHOOK_SECRET",
  "EMAIL_FROM",
  "EMAIL_REPLY_TO",
  "EMAIL_POSTAL_ADDRESS",
  "RESEND_MARKETING_SEGMENT_ID",
  "EMAIL_CONSOLE_SHOW_BODY",
] as const;

/**
 * The email system (trust-and-access PR 2a), wired only when configured.
 *
 * PUBLIC_APP_URL is the switch: every link an email carries is built on it, so without it there is
 * nothing to send and `cfg.email` is absent. With it, every email names its sender and carries the
 * postal address, whichever provider delivers it. The provider sender also needs its API key and
 * its webhook secret. Each half-configured shape refuses to boot rather than send nothing quietly:
 * an email setting with no PUBLIC_APP_URL would wire nothing, and the provider's key on a console
 * box would send nothing. Values are never echoed: two of them are secrets.
 */
function buildEmail(e: Env, env: Record<string, string | undefined>): Config["email"] {
  if (e.EMAIL_PROVIDER === "resend") {
    const missing = (
      [
        ["RESEND_API_KEY", e.RESEND_API_KEY],
        ["RESEND_WEBHOOK_SECRET", e.RESEND_WEBHOOK_SECRET],
        ["EMAIL_FROM", e.EMAIL_FROM],
        ["EMAIL_POSTAL_ADDRESS", e.EMAIL_POSTAL_ADDRESS],
        ["PUBLIC_APP_URL", e.PUBLIC_APP_URL],
      ] as const
    )
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missing.length > 0)
      throw new Error(`Invalid config: EMAIL_PROVIDER=resend requires ${missing.join(" and ")}`);
  } else {
    const keyed = (
      [
        ["RESEND_API_KEY", e.RESEND_API_KEY],
        ["RESEND_WEBHOOK_SECRET", e.RESEND_WEBHOOK_SECRET],
      ] as const
    )
      .filter(([, value]) => value)
      .map(([name]) => name);
    if (keyed.length > 0)
      throw new Error(
        `Invalid config: ${keyed.join(" and ")} ${keyed.length === 1 ? "is" : "are"} set with EMAIL_PROVIDER=console: the console sender sends nothing and verifies no webhook (set EMAIL_PROVIDER=resend, or unset ${keyed.length === 1 ? "it" : "them"})`,
      );
  }

  if (!e.PUBLIC_APP_URL) {
    // EMAIL_PROVIDER always has a value once parsed (its default), so whether it was SET is read
    // off the raw environment; the others are unset exactly when they parsed as undefined.
    const stray = EMAIL_SETTINGS.filter((name) =>
      name === "EMAIL_PROVIDER" ? blankAsUnset(env[name]) !== undefined : e[name] !== undefined,
    );
    if (stray.length > 0)
      throw new Error(
        `Invalid config: ${stray.join(" and ")} ${stray.length === 1 ? "is" : "are"} set but PUBLIC_APP_URL is missing: the email system is wired only with PUBLIC_APP_URL, which every link in an email is built on`,
      );
    return undefined;
  }

  // On mainnet the sender is written out. The console sender there is the staging proof, a
  // deliberate act; left to the default, a forgotten EMAIL_PROVIDER would mark every email sent,
  // clear its address and body, and send nothing. Read off the raw environment, as above.
  if (e.ARC_NETWORK === "mainnet" && blankAsUnset(env.EMAIL_PROVIDER) === undefined)
    throw new Error(
      "Invalid config: on a production deployment (ARC_NETWORK=mainnet) the email system needs EMAIL_PROVIDER written out: resend to send, or console for a staging proof that sends nothing",
    );

  const needed = (
    [
      ["EMAIL_FROM", e.EMAIL_FROM],
      ["EMAIL_POSTAL_ADDRESS", e.EMAIL_POSTAL_ADDRESS],
    ] as const
  )
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (needed.length > 0)
    throw new Error(
      `Invalid config: PUBLIC_APP_URL turns the email system on, and every email needs EMAIL_FROM and EMAIL_POSTAL_ADDRESS (for either provider): missing ${needed.join(" and ")}`,
    );

  const common = {
    publicAppUrl: withoutTrailingSlash(e.PUBLIC_APP_URL),
    from: e.EMAIL_FROM as string,
    replyTo: e.EMAIL_REPLY_TO,
    postalAddress: e.EMAIL_POSTAL_ADDRESS as string,
    marketingSegmentId: e.RESEND_MARKETING_SEGMENT_ID,
    // The provider sender refuses it, below.
    consoleShowBody: boolWithDerivedDefault(
      e.EMAIL_CONSOLE_SHOW_BODY,
      false,
      "EMAIL_CONSOLE_SHOW_BODY",
    ),
  };

  // The provider sender sends real email: its box prints no body into its log and builds its
  // links on https only, on any deployment. Refused by the sender, not by ARC_NETWORK: a console
  // sender in production mode is the staging proof, which shows the bodies to follow their links
  // and may run on http://localhost; a real mainnet box runs the provider.
  if (e.EMAIL_PROVIDER === "resend") {
    if (common.consoleShowBody)
      throw new Error(
        "Invalid config: EMAIL_CONSOLE_SHOW_BODY is refused with EMAIL_PROVIDER=resend: it is the console sender's staging setting, and a box that sends real email prints no body into its log",
      );
    if (new URL(common.publicAppUrl).protocol !== "https:")
      throw new Error(
        "Invalid config: PUBLIC_APP_URL must be https with EMAIL_PROVIDER=resend: every link in a real email is built on it",
      );
  }
  return e.EMAIL_PROVIDER === "resend"
    ? {
        ...common,
        provider: "resend",
        apiKey: toSecret(e.RESEND_API_KEY as string),
        webhookSecret: toSecret(e.RESEND_WEBHOOK_SECRET as string),
      }
    : { ...common, provider: "console" };
}

/**
 * Face ID sign-in, wired only when the founders' Turnkey organization is configured.
 *
 * Its organization and key are never the older product's, whose two keys act on the agents' vaults:
 * this organization must hold founders only. Compared with those settings as written, not with
 * `cfg.turnkey`, which is absent when its own block is not complete. The keys' form is checked here
 * because the Turnkey SDK writes a private key it cannot read, whole, in the error of the first
 * call. Each origin's host is exactly the RP id, as the check of a passkey's client data requires.
 * Values are never echoed.
 */
function buildFounderSignIn(e: Env): Config["founderSignIn"] {
  const organizationId = e.TURNKEY_FOUNDER_ORGANIZATION_ID;
  const apiPublicKey = e.TURNKEY_FOUNDER_API_PUBLIC_KEY;
  const apiPrivateKey = e.TURNKEY_FOUNDER_API_PRIVATE_KEY;
  if (!organizationId && !apiPublicKey && !apiPrivateKey) return undefined;
  const rpId = e.FOUNDER_PASSKEY_RP_ID;
  const originList = e.FOUNDER_PASSKEY_ORIGINS;
  if (!organizationId || !apiPublicKey || !apiPrivateKey) {
    const missing = [
      organizationId ? undefined : "TURNKEY_FOUNDER_ORGANIZATION_ID",
      apiPublicKey ? undefined : "TURNKEY_FOUNDER_API_PUBLIC_KEY",
      apiPrivateKey ? undefined : "TURNKEY_FOUNDER_API_PRIVATE_KEY",
    ].filter((name) => name !== undefined);
    throw new Error(
      `Invalid config: the founders' Turnkey organization is set in part: missing ${missing.join(" and ")} (set all three TURNKEY_FOUNDER_* or none)`,
    );
  }
  // Answered on an open door (`GET /founder/config`): a key pasted in its place must not start.
  if (!UUID.test(organizationId))
    throw new Error(
      "Invalid config: TURNKEY_FOUNDER_ORGANIZATION_ID must be a UUID, as Turnkey writes an organization's id",
    );
  if (!/^[0-9a-f]{64}$/i.test(apiPrivateKey))
    throw new Error(
      "Invalid config: TURNKEY_FOUNDER_API_PRIVATE_KEY must be exactly 64 hex characters, with no 0x in front",
    );
  if (!/^0[23][0-9a-f]{64}$/i.test(apiPublicKey))
    throw new Error(
      "Invalid config: TURNKEY_FOUNDER_API_PUBLIC_KEY must be exactly 66 hex characters that start with 02 or 03, with no 0x in front",
    );
  const shared = [
    ["TURNKEY_FOUNDER_ORGANIZATION_ID", organizationId, "TURNKEY_ORGANIZATION_ID"],
    ["TURNKEY_FOUNDER_API_PUBLIC_KEY", apiPublicKey, "TURNKEY_API_PUBLIC_KEY"],
    ["TURNKEY_FOUNDER_API_PRIVATE_KEY", apiPrivateKey, "TURNKEY_API_PRIVATE_KEY"],
    ["TURNKEY_FOUNDER_API_PUBLIC_KEY", apiPublicKey, "TURNKEY_DELEGATED_API_PUBLIC_KEY"],
    ["TURNKEY_FOUNDER_API_PRIVATE_KEY", apiPrivateKey, "TURNKEY_DELEGATED_API_PRIVATE_KEY"],
  ] as const;
  for (const [name, value, older] of shared)
    if (value.toLowerCase() === e[older]?.trim().toLowerCase())
      throw new Error(
        `Invalid config: ${name} must not equal ${older}: the founders' accounts live in a Turnkey organization of their own, with its own key`,
      );
  if (!rpId || !originList) {
    const missing = [
      rpId ? undefined : "FOUNDER_PASSKEY_RP_ID",
      originList ? undefined : "FOUNDER_PASSKEY_ORIGINS",
    ].filter((name) => name !== undefined);
    throw new Error(
      `Invalid config: the founders' Turnkey organization is set, so Face ID sign-in needs the site its passkeys belong to: missing ${missing.join(" and ")}`,
    );
  }
  const origins = originList.split(",").map((entry) => entry.trim());
  for (const [i, origin] of origins.entries())
    if (!isExplicitOrigin(origin) || new URL(origin).hostname !== rpId)
      throw new Error(
        `Invalid config: FOUNDER_PASSKEY_ORIGINS must be exact origins (a scheme, a host, a port if any), comma-separated, each on the very host FOUNDER_PASSKEY_RP_ID names and not one under it (entry ${i + 1} is not one)`,
      );
  if (e.ARC_NETWORK === "mainnet") {
    if (rpId !== FOUNDER_RP_ID_MAINNET)
      throw new Error(
        `Invalid config: on a production deployment (ARC_NETWORK=mainnet) FOUNDER_PASSKEY_RP_ID must be ${FOUNDER_RP_ID_MAINNET}`,
      );
    if (origins.length !== 1 || origins[0] !== FOUNDER_ORIGIN_MAINNET)
      throw new Error(
        `Invalid config: on a production deployment (ARC_NETWORK=mainnet) FOUNDER_PASSKEY_ORIGINS must be ${FOUNDER_ORIGIN_MAINNET} and nothing else`,
      );
  }
  return {
    organizationId,
    apiPublicKey,
    apiPrivateKey: toSecret(apiPrivateKey),
    baseUrl: e.TURNKEY_BASE_URL,
    keySlots: e.FOUNDER_KEY_SLOTS,
    rpId,
    origins,
  };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const path = first?.path.join(".") ?? "unknown";
    const msg = first?.message ?? "validation failed";
    throw new Error(`Invalid config: ${path} — ${msg}`);
  }
  const e = parsed.data;

  // v1 of the pilot design used one Kleros key, a chain variable and one court id. An env file
  // still carrying them would silently mean "no key" or "the wrong court", so they are refused by
  // name. The value is never echoed: one of them is a key.
  const staleKleros: Array<[string, string]> = [
    [
      "KLEROS_API_KEY",
      "KLEROS_API_KEY_TESTNET (the Testnet key) and KLEROS_API_KEY_LIVE (the Beta key)",
    ],
    [
      "KLEROS_CHAIN",
      "nothing: the chain follows PILOT_KLEROS_MODE, beside KLEROS_API_KEY_TESTNET and KLEROS_API_KEY_LIVE",
    ],
    [
      "KLEROS_COURT_ID",
      "KLEROS_COURT_ID_TESTNET and KLEROS_COURT_ID_LIVE, with KLEROS_API_KEY_TESTNET and KLEROS_API_KEY_LIVE",
    ],
  ];
  for (const [name, replacement] of staleKleros) {
    if (env[name] !== undefined)
      throw new Error(
        `Invalid config: ${name} is no longer read. Remove it; it is replaced by ${replacement}`,
      );
  }
  // The identity check's sessions once named a dashboard verification flow. A session made from
  // one goes back to the flow's own Return URL, never to the page the person started from, so the
  // settings are now sent with each session (`DOCUMENT_CHECK`). An env file still naming a flow
  // would read as if one were used: refused by name (a blank line is unset, as the other Stripe
  // settings). The value is never echoed.
  if (blankAsUnset(env.STRIPE_IDENTITY_FLOW_ID) !== undefined)
    throw new Error(
      "Invalid config: STRIPE_IDENTITY_FLOW_ID is no longer read. Remove it; it is replaced by the document settings the backend sends with each session (a dashboard flow's own Return URL would replace the site's return address)",
    );

  // The explorer default is chains.ts's, so the chain facts stay in one place. viem types the
  // explorer as optional; a chain definition without one is refused rather than guessed.
  const arcExplorerUrl = e.ARC_EXPLORER_URL ?? arcTestnet.blockExplorers?.default.url;
  if (!arcExplorerUrl)
    throw new Error(
      "Invalid config: ARC_EXPLORER_URL is unset and the Arc testnet chain definition names no explorer",
    );

  const turnkey =
    e.TURNKEY_API_PUBLIC_KEY &&
    e.TURNKEY_API_PRIVATE_KEY &&
    e.TURNKEY_ORGANIZATION_ID &&
    e.TURNKEY_SIGN_WITH
      ? {
          apiPublicKey: e.TURNKEY_API_PUBLIC_KEY,
          apiPrivateKey: e.TURNKEY_API_PRIVATE_KEY,
          organizationId: e.TURNKEY_ORGANIZATION_ID,
          baseUrl: e.TURNKEY_BASE_URL,
          signWith: e.TURNKEY_SIGN_WITH,
          delegatedApiPublicKey: e.TURNKEY_DELEGATED_API_PUBLIC_KEY,
          delegatedApiPrivateKey: e.TURNKEY_DELEGATED_API_PRIVATE_KEY,
        }
      : undefined;

  // doola formation provider (design §2). All-or-nothing over the API key + webhook secret; the
  // PREVIOUS secret is optional by construction (it only exists during a rotation window).
  const doola =
    e.DOOLA_API_KEY && e.DOOLA_WEBHOOK_SECRET
      ? {
          apiKey: e.DOOLA_API_KEY,
          webhookSecret: e.DOOLA_WEBHOOK_SECRET,
          webhookSecretPrevious: e.DOOLA_WEBHOOK_SECRET_PREVIOUS,
          environment: e.DOOLA_ENVIRONMENT,
          baseUrl: e.DOOLA_BASE_URL ?? DOOLA_BASE_URLS[e.DOOLA_ENVIRONMENT],
        }
      : undefined;

  // The PII keyring (§4.2), PARSED once here, so a malformed key names its variable at boot
  // rather than throwing at the first filing. `cfg.pii` and `cfg.formation.pii` are this one
  // object, except on a sandbox doola box (`formationPii` below). `_PREVIOUS` alone is refused
  // below: it would be a rotation with nothing to rotate to.
  const pii = e.FORMATION_PII_KEY
    ? {
        current: parsePiiKey(e.FORMATION_PII_KEY, "FORMATION_PII_KEY"),
        previous: e.FORMATION_PII_KEY_PREVIOUS
          ? parsePiiKey(e.FORMATION_PII_KEY_PREVIOUS, "FORMATION_PII_KEY_PREVIOUS")
          : undefined,
      }
    : undefined;
  // Formation's copy of it, which seals and opens the SSN. A sandbox doola box never collects an
  // SSN, and it holds the key only for the identity check's names (allowed with the Stripe block,
  // below), so formation is handed none there: every SSN path on that box then refuses at its
  // last line exactly as it does on a box with no key, and never seals or sends one.
  const formationPii = doola && doola.environment !== "production" ? undefined : pii;

  // The automatic identity check (Stripe Identity). All-or-nothing over the key and the webhook
  // secret, refused below when half set; the PREVIOUS secret only exists during a
  // rotation. The schema has already refused a key of any other shape, so the prefix is a mode.
  const stripeIdentity =
    e.STRIPE_IDENTITY_KEY && e.STRIPE_IDENTITY_WEBHOOK_SECRET
      ? {
          key: toSecret(e.STRIPE_IDENTITY_KEY),
          mode: /^(?:sk|rk)_live_/.test(e.STRIPE_IDENTITY_KEY)
            ? ("live" as const)
            : ("test" as const),
          webhookSecret: toSecret(e.STRIPE_IDENTITY_WEBHOOK_SECRET),
          webhookSecretPrevious: e.STRIPE_IDENTITY_WEBHOOK_SECRET_PREVIOUS
            ? toSecret(e.STRIPE_IDENTITY_WEBHOOK_SECRET_PREVIOUS)
            : undefined,
        }
      : undefined;

  // The email system (PR 2a): absent unless PUBLIC_APP_URL is set. Its own rules, in its builder.
  const email = buildEmail(e, env);

  const cfg = {
    rpcUrl: e.ARC_TESTNET_RPC_URL,
    chainId: e.ARC_CHAIN_ID,
    platformPrivateKey: e.PLATFORM_PRIVATE_KEY,
    identityRegistry: e.IDENTITY_REGISTRY,
    usdc: e.USDC_ADDRESS,
    factoryAddress: e.FACTORY_ADDRESS,
    controllerAddress: e.CONTROLLER_ADDRESS,
    controllerDeployTx: e.CONTROLLER_DEPLOY_TX,
    controllerDeployBlock: e.CONTROLLER_DEPLOY_BLOCK,
    legalBodyFactory: e.LEGAL_BODY_FACTORY_ADDRESS,
    legalBodyFlow: {
      amendmentDelaySeconds: e.LEGAL_BODY_AMENDMENT_DELAY_SECONDS,
      maxOpenPerTenant: e.LEGAL_BODY_MAX_OPEN_PER_TENANT,
      maxOrdersPerTenantPerDay: e.LEGAL_BODY_MAX_ORDERS_PER_TENANT_PER_DAY,
      maxCreatesPerTenantPerDay: e.LEGAL_BODY_MAX_CREATES_PER_TENANT_PER_DAY,
      maxCreatesPerDay: e.LEGAL_BODY_MAX_CREATES_PER_DAY,
      adoptionMaxAgeSeconds: e.LEGAL_BODY_ADOPTION_MAX_AGE_SECONDS,
      startVersion: e.LEGAL_BODY_START_VERSION,
    },
    legalBodySweepIntervalMs: e.LEGAL_BODY_SWEEP_INTERVAL_MS,
    legalBodyGasSeedUsdc: e.LEGAL_BODY_GAS_SEED_USDC,
    legalBodyAgreementVersion: e.LEGAL_BODY_AGREEMENT_VERSION,
    legalBodyPot: e.LEGAL_BODY_POT,
    legalBodyGrantSafetyOnSandbox: boolWithDerivedDefault(
      e.LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX,
      false,
      "LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX",
    ),
    legalBodyGuardianScopeOnSandbox: boolWithDerivedDefault(
      e.LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX,
      false,
      "LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX",
    ),
    guardianAccounts: {
      on: e.LEGAL_BODY_GUARDIAN_ACCOUNTS === "on",
      maxCreatesPerDay: e.GUARDIAN_ACCOUNT_MAX_CREATES_PER_DAY,
    },
    founderSignIn: buildFounderSignIn(e),
    funnel: {
      excludeTenants: parseFunnelTenants(e.FUNNEL_EXCLUDE_TENANTS),
      salt: parseFunnelSalt(e.FUNNEL_SALT),
    },
    websiteCaller: parseWebsiteCaller(e.WEBSITE_CALLER_SECRET, e.WEBSITE_CALLER_SECRET_PREVIOUS),
    ensApexResolvesTo: e.ENS_APEX_RESOLVES_TO,
    guardianAddress: e.GUARDIAN_ADDRESS,
    operatorPrivateKey: e.OPERATOR_PRIVATE_KEY,
    pocketMasterSeed: e.POCKET_MASTER_SEED,
    dataDir: e.DATA_DIR,
    dbPath: `${e.DATA_DIR}/legalbody.db`,
    docStoreDir: `${e.DATA_DIR}/documents`,
    turnkey,
    circleApiKey: e.CIRCLE_API_KEY,
    circle:
      e.CIRCLE_API_KEY && e.CIRCLE_ENTITY_SECRET
        ? {
            apiKey: e.CIRCLE_API_KEY,
            entitySecret: e.CIRCLE_ENTITY_SECRET,
            walletSetId: e.CIRCLE_WALLET_SET_ID,
          }
        : undefined,
    walletProviderDefault: e.WALLET_PROVIDER_DEFAULT,
    anthropicApiKey: e.ANTHROPIC_API_KEY,
    agentModel: e.AGENT_MODEL,
    gatewayFacilitatorUrl: e.GATEWAY_FACILITATOR_URL,
    fundingFloatUsdc: e.FUNDING_FLOAT_USDC,
    maxPocketFloatUsdc: e.MAX_POCKET_FLOAT_USDC,
    spendAllowlistThreshold: usdToUnits(e.SPEND_ALLOWLIST_THRESHOLD_USDC),
    maxJobBudget: usdToUnits(e.MAX_JOB_BUDGET_USDC),
    maxInflightJobsPerTenant: e.MAX_INFLIGHT_JOBS_PER_TENANT,
    maxTreasuryFund: usdToUnits(e.MAX_TREASURY_FUND_USDC),
    maxTreasuryFundedPerTenant: usdToUnits(e.MAX_TREASURY_FUNDED_PER_TENANT_USDC),
    platformOutflowCeiling: usdToUnits(e.PLATFORM_OUTFLOW_CEILING_USDC),
    platformOutflowWindowMs: e.PLATFORM_OUTFLOW_WINDOW_HOURS * 3_600_000,
    customerPrivateKey: e.CUSTOMER_PRIVATE_KEY,
    authJwtSecret: e.AUTH_JWT_SECRET,
    authJwtTtlSec: e.AUTH_JWT_TTL_SEC,
    webOrigin: e.WEB_ORIGIN,
    siweDomain: e.SIWE_DOMAIN,
    passkeyRpId: e.PASSKEY_RP_ID,
    jobContract: e.JOB_CONTRACT_ADDRESS,
    reputationRegistry: e.REPUTATION_REGISTRY_ADDRESS,
    jobClientPrivateKey: e.JOB_CLIENT_PRIVATE_KEY,
    jobEvaluatorPrivateKey: e.JOB_EVALUATOR_PRIVATE_KEY,
    jobSweepToTreasury: e.JOB_SWEEP_TO_TREASURY,
    mcpPublicUrl: e.MCP_PUBLIC_URL,
    metadataBaseUrl: e.METADATA_BASE_URL,
    publicApiUrl: e.PUBLIC_API_URL,
    pilot:
      e.PILOT_BUYER_PRIVATE_KEY && e.PILOT_SELLER_PRIVATE_KEY && e.PILOT_REFEREE_PRIVATE_KEY
        ? {
            buyerPrivateKey: e.PILOT_BUYER_PRIVATE_KEY,
            sellerPrivateKey: e.PILOT_SELLER_PRIVATE_KEY,
            refereePrivateKey: e.PILOT_REFEREE_PRIVATE_KEY,
            mode: e.PILOT_KLEROS_MODE,
            testnetCasesCap: e.PILOT_TESTNET_CASES_CAP,
            liveCasesCap: e.PILOT_LIVE_CASES_CAP,
            lookupBase: withoutTrailingSlash(
              e.PILOT_LOOKUP_BASE ?? e.PUBLIC_API_URL ?? e.METADATA_BASE_URL,
            ),
            buyerAgentId: e.PILOT_BUYER_AGENT_ID,
            sellerAgentId: e.PILOT_SELLER_AGENT_ID,
          }
        : undefined,
    kleros:
      e.KLEROS_API_KEY_TESTNET || e.KLEROS_API_KEY_LIVE
        ? {
            apiKeyTestnet: e.KLEROS_API_KEY_TESTNET,
            apiKeyLive: e.KLEROS_API_KEY_LIVE,
            apiUrl: e.KLEROS_API_URL,
            courtIdTestnet: e.KLEROS_COURT_ID_TESTNET,
            courtIdLive: e.KLEROS_COURT_ID_LIVE,
            aliasClient: e.KLEROS_ALIAS_CLIENT,
            aliasProvider: e.KLEROS_ALIAS_PROVIDER,
            expectedOptions: e.KLEROS_EXPECTED_OPTIONS,
            policyUri: e.KLEROS_POLICY_URI,
          }
        : undefined,
    arcExplorerUrl: withoutTrailingSlash(arcExplorerUrl),
    externalRecord:
      e.EXTERNAL_RECORD_POSTER &&
      e.EXTERNAL_RECORD_TAG1 &&
      e.EXTERNAL_RECORD_TAG2 &&
      e.EXTERNAL_RECORD_API_BASE &&
      e.EXTERNAL_RECORD_METADATA_KEY &&
      e.EXTERNAL_RECORD_PROVIDER_NAME
        ? {
            poster: e.EXTERNAL_RECORD_POSTER,
            tag1: e.EXTERNAL_RECORD_TAG1,
            tag2: e.EXTERNAL_RECORD_TAG2,
            apiBase: withoutTrailingSlash(e.EXTERNAL_RECORD_API_BASE),
            metadataKey: e.EXTERNAL_RECORD_METADATA_KEY,
            providerName: e.EXTERNAL_RECORD_PROVIDER_NAME,
            explorerApi: e.EXTERNAL_RECORD_EXPLORER_API,
            fromBlock: e.EXTERNAL_RECORD_FROM_BLOCK,
          }
        : undefined,
    gasSeedFloorUsdc: e.GAS_SEED_FLOOR_USDC,
    gasSeedTargetUsdc: e.GAS_SEED_TARGET_USDC,
    enableX402Demo: e.ENABLE_X402_DEMO,
    x402TrustPolicy: e.X402_TRUST_POLICY,
    x402BuyerTrustPolicy: e.X402_BUYER_TRUST_POLICY,
    worldRateWindowHours: e.WORLD_RATE_WINDOW_HOURS,
    x402ProofAgentKey: e.X402_PROOF_AGENT_KEY,
    x402DemoPayTo: e.X402_DEMO_PAYTO,
    x402DemoPriceUsdc: e.X402_DEMO_PRICE_USDC,
    ens: e.ENS_GATEWAY_SIGNER_KEY
      ? {
          signerKey: e.ENS_GATEWAY_SIGNER_KEY,
          parentName: e.ENS_PARENT_NAME,
          resolverAddress: e.ENS_RESOLVER_ADDRESS,
          labelAliases: parseLabelAliases(e.ENS_LABEL_ALIASES),
        }
      : undefined,
    // All three portal credentials are required together — a partial config would fail at
    // request-signing time with a confusing runtime error instead of a clear boot warning.
    world:
      e.WORLD_APP_ID && e.WORLD_RP_ID && e.WORLD_RP_SIGNING_KEY
        ? {
            appId: e.WORLD_APP_ID,
            rpId: e.WORLD_RP_ID,
            rpSigningKey: e.WORLD_RP_SIGNING_KEY,
            action: e.WORLD_ACTION,
            maxEntitiesPerHuman: e.WORLD_MAX_ENTITIES_PER_HUMAN,
            maxCompaniesPerHuman: e.WORLD_MAX_COMPANIES_PER_HUMAN,
            requireGuardian: e.WORLD_REQUIRE_GUARDIAN,
            environment: e.WORLD_ENVIRONMENT,
            attestAction: e.WORLD_ATTEST_ACTION,
            attestMinAge: e.WORLD_ATTEST_MIN_AGE,
          }
        : undefined,
    // Built whenever the key is set, whatever HEDERA_ENABLED says. `buildHedera` copies the same
    // key into the rail's own block: one variable, one key.
    attestation: e.NOVI_ATTESTATION_KEY
      ? {
          key: e.NOVI_ATTESTATION_KEY,
          address: privateKeyToAccount(e.NOVI_ATTESTATION_KEY).address,
        }
      : undefined,
    hedera: buildHedera(e),
    worldChain: {
      rpcUrl: e.WORLD_CHAIN_RPC,
      agentBook: e.WORLD_AGENTBOOK_ADDRESS,
      allowancePerHuman: e.WORLD_ALLOWANCE_PER_HUMAN,
    },
    agentBook: e.WORLDCHAIN_SUBMITTER_PRIVATE_KEY
      ? {
          submitterPrivateKey: e.WORLDCHAIN_SUBMITTER_PRIVATE_KEY,
          rpcUrl: e.WORLDCHAIN_SUBMITTER_RPC ?? e.WORLD_CHAIN_RPC,
        }
      : undefined,
    alertWebhookUrl: e.ALERT_WEBHOOK_URL,
    alertApiCritical: e.ALERT_API_CRITICAL === "true",
    monitor: {
      pollSec: e.MONITOR_POLL_SEC,
      grantTtlMin: e.MONITOR_GRANT_TTL_MIN,
      lookbackBlocks: e.MONITOR_LOOKBACK_BLOCKS,
      dbPath: `${e.DATA_DIR}/monitor.db`,
      watchBeacons: parseAddressList(e.MONITOR_WATCH_BEACONS, "MONITOR_WATCH_BEACONS"),
      watchFactories: parseAddressList(e.MONITOR_WATCH_FACTORIES, "MONITOR_WATCH_FACTORIES"),
      watchLegalBodyFactories: parseAddressList(
        e.MONITOR_WATCH_LEGAL_BODY_FACTORIES,
        "MONITOR_WATCH_LEGAL_BODY_FACTORIES",
      ),
    },
    doola,
    arcNetwork: e.ARC_NETWORK,
    formation: {
      // Turning the provider on makes formation mandatory unless the operator says otherwise.
      required: boolWithDerivedDefault(e.FORMATION_REQUIRED, Boolean(doola), "FORMATION_REQUIRED"),
      sweepMs: e.FORMATION_SWEEP_MS,
      maxPerTenant: e.FORMATION_MAX_PER_TENANT,
      dailyCeiling: e.FORMATION_DAILY_CEILING,
      maxAgentsPerCompany: e.FORMATION_MAX_AGENTS_PER_COMPANY,
      byoMaxOpenPerTenant: e.BYO_MAX_OPEN_PER_TENANT,
      filingWorkingDays: e.FORMATION_FILING_WORKING_DAYS,
      maxTotal: e.FORMATION_MAX_TOTAL,
      refundDays: e.FORMATION_REFUND_DAYS,
      sandboxSyntheticPii: boolWithDerivedDefault(
        e.FORMATION_SANDBOX_SYNTHETIC_PII,
        e.DOOLA_ENVIRONMENT === "sandbox",
        "FORMATION_SANDBOX_SYNTHETIC_PII",
      ),
      // The keyring parsed above: the same object as `cfg.pii`, or none on a sandbox doola box.
      pii: formationPii,
      payment: {
        // FALSE unless explicitly set — unlike `required`/`sandboxSyntheticPii`, nothing derives
        // it. Charging for something is a decision an operator makes in as many words.
        required: boolWithDerivedDefault(
          e.FORMATION_PAYMENT_REQUIRED,
          false,
          "FORMATION_PAYMENT_REQUIRED",
        ),
        feeUsdc: e.FORMATION_FEE_USDC,
        // ONE conversion, here, so no caller multiplies by 1e6 for itself. Exact: the fee is an
        // integer number of dollars, so this is integer arithmetic all the way down.
        feeAtomic: BigInt(e.FORMATION_FEE_USDC) * 1_000_000n,
        // The same one conversion. No default: undefined unless the operator set a price.
        byoFeeAtomic:
          e.BYO_ATTESTATION_FEE_USDC === undefined
            ? undefined
            : BigInt(e.BYO_ATTESTATION_FEE_USDC) * 1_000_000n,
        revenueAddress: e.FORMATION_REVENUE_ADDRESS,
        submitterKey: e.FORMATION_SETTLE_SUBMITTER_KEY,
        quoteTtlMs: e.FORMATION_QUOTE_TTL_MS,
        settleGraceMs: e.FORMATION_SETTLE_GRACE_MS,
      },
    },
    pii,
    identity: {
      reverifyYears: e.IDENTITY_REVERIFY_YEARS,
      unusedRetentionDays: e.IDENTITY_UNUSED_RETENTION_DAYS,
      failedRetentionDays: e.IDENTITY_FAILED_RETENTION_DAYS,
      blockedCountries: parseCountryList(
        e.SCREENING_BLOCKED_COUNTRIES,
        "SCREENING_BLOCKED_COUNTRIES",
      ),
      // Parsed here, once, so a malformed secret names its variable at boot.
      nameHmacKey: e.IDENTITY_NAME_HMAC_KEY
        ? parseNameHmacKey(e.IDENTITY_NAME_HMAC_KEY, "IDENTITY_NAME_HMAC_KEY")
        : undefined,
      sessionDays: e.IDENTITY_SESSION_DAYS,
      sessionMaxPerDay: e.IDENTITY_SESSION_MAX_PER_DAY,
      attemptsPerSession: e.IDENTITY_ATTEMPTS_PER_SESSION,
      redactAfterDays: e.IDENTITY_REDACT_AFTER_DAYS,
      syncEveryMs: e.IDENTITY_SYNC_EVERY_MS,
    },
    email,
    stripeIdentity,
    screening: e.OPENSANCTIONS_API_KEY
      ? {
          openSanctions: {
            apiKey: toSecret(e.OPENSANCTIONS_API_KEY),
            dataset: e.OPENSANCTIONS_DATASET,
            threshold: e.OPENSANCTIONS_THRESHOLD,
          },
        }
      : undefined,
    doorScreening: {
      walletProvider: e.SCREENING_WALLET_PROVIDER,
      trm: e.TRM_API_KEY ? { apiKey: toSecret(e.TRM_API_KEY) } : undefined,
      nameRecheckDays: e.SCREENING_NAME_RECHECK_DAYS,
      walletRecheckDays:
        e.SCREENING_WALLET_RECHECK_DAYS ??
        (e.SCREENING_WALLET_PROVIDER === "opensanctions" ? e.SCREENING_NAME_RECHECK_DAYS : 1),
      onSandbox: e.SCREENING_ON_SANDBOX === "true",
    },
    accessList: {
      required: boolWithDerivedDefault(
        e.ACCESS_LIST_REQUIRED,
        e.ARC_NETWORK === "mainnet",
        "ACCESS_LIST_REQUIRED",
      ),
    },
  };

  // Formation (design §2), Circle twin: a half-configured doola block must fail at boot, not at
  // the first filing — a real Wyoming LLC and a real fee are on the other side of that call.
  //
  // FIRST, deliberately: every invariant below reads `canFormEntities(cfg)`, which is false for a
  // HALF-configured block just as it is for an absent one. Checking them first would answer
  // "DOOLA_API_KEY is missing" to an operator who set DOOLA_API_KEY and forgot the webhook secret.
  // The all-or-nothing message is the one that names the missing half.
  if (Boolean(e.DOOLA_API_KEY) !== Boolean(e.DOOLA_WEBHOOK_SECRET)) {
    throw new Error(
      e.DOOLA_API_KEY
        ? "Invalid config: DOOLA_API_KEY is set but DOOLA_WEBHOOK_SECRET is missing (all-or-nothing)"
        : "Invalid config: DOOLA_WEBHOOK_SECRET is set but DOOLA_API_KEY is missing (all-or-nothing)",
    );
  }

  // The Kleros pilot (design 2026-10-22, section 5.9). The three keys come as a set: a box with
  // a buyer and no referee can fund a job nobody can rule on.
  const pilotKeyVars: Array<[string, Hex | undefined]> = [
    ["PILOT_BUYER_PRIVATE_KEY", e.PILOT_BUYER_PRIVATE_KEY],
    ["PILOT_SELLER_PRIVATE_KEY", e.PILOT_SELLER_PRIVATE_KEY],
    ["PILOT_REFEREE_PRIVATE_KEY", e.PILOT_REFEREE_PRIVATE_KEY],
  ];
  const pilotSet = pilotKeyVars.filter(([, key]) => key).map(([name]) => name);
  const pilotMissing = pilotKeyVars.filter(([, key]) => !key).map(([name]) => name);
  if (pilotSet.length > 0 && pilotMissing.length > 0)
    throw new Error(
      `Invalid config: ${pilotSet.join(" and ")} ${pilotSet.length === 1 ? "is" : "are"} set but ${pilotMissing.join(" and ")} ${pilotMissing.length === 1 ? "is" : "are"} missing (all-or-nothing)`,
    );
  // Three roles, three addresses: a buyer that is also the referee rules on its own job.
  for (let i = 0; i < pilotKeyVars.length; i++)
    for (let j = 0; j < i; j++) {
      const [name, key] = pilotKeyVars[i] as [string, Hex | undefined];
      const [otherName, other] = pilotKeyVars[j] as [string, Hex | undefined];
      if (key && other && key.toLowerCase() === other.toLowerCase())
        throw new Error(
          `Invalid config: ${name} must differ from ${otherName}: the buyer, the seller and the referee are three separate addresses`,
        );
    }
  // One key per Kleros deployment. The same value in both slots would let a testnet run hold the
  // key that files in the live court.
  if (
    e.KLEROS_API_KEY_TESTNET &&
    e.KLEROS_API_KEY_LIVE &&
    e.KLEROS_API_KEY_TESTNET === e.KLEROS_API_KEY_LIVE
  )
    throw new Error(
      "Invalid config: KLEROS_API_KEY_TESTNET and KLEROS_API_KEY_LIVE must differ: each key belongs to one Kleros deployment",
    );
  if (e.PILOT_KLEROS_MODE === "testnet" && !e.KLEROS_API_KEY_TESTNET)
    throw new Error(
      "Invalid config: PILOT_KLEROS_MODE=testnet requires KLEROS_API_KEY_TESTNET (the Testnet key)",
    );
  if (e.PILOT_KLEROS_MODE === "live" && !e.KLEROS_API_KEY_LIVE)
    throw new Error(
      "Invalid config: PILOT_KLEROS_MODE=live requires KLEROS_API_KEY_LIVE (the Beta key, which creates real, permanent cases in Kleros's live court)",
    );

  // The external track record (design 2026-10-23, section 4.4). The six settings come as a set:
  // a card with a poster and no provider name, or a key and no record API, would show figures
  // without their source. Testnet only: the card says "Arc testnet", and a mainnet box must not
  // grow a third-party panel by accident.
  const recordVars: Array<[string, unknown]> = [
    ["EXTERNAL_RECORD_POSTER", e.EXTERNAL_RECORD_POSTER],
    ["EXTERNAL_RECORD_TAG1", e.EXTERNAL_RECORD_TAG1],
    ["EXTERNAL_RECORD_TAG2", e.EXTERNAL_RECORD_TAG2],
    ["EXTERNAL_RECORD_API_BASE", e.EXTERNAL_RECORD_API_BASE],
    ["EXTERNAL_RECORD_METADATA_KEY", e.EXTERNAL_RECORD_METADATA_KEY],
    ["EXTERNAL_RECORD_PROVIDER_NAME", e.EXTERNAL_RECORD_PROVIDER_NAME],
  ];
  const recordSet = recordVars.filter(([, v]) => v !== undefined).map(([name]) => name);
  const recordMissing = recordVars.filter(([, v]) => v === undefined).map(([name]) => name);
  if (recordSet.length > 0 && recordMissing.length > 0)
    throw new Error(
      `Invalid config: ${recordSet.join(" and ")} ${recordSet.length === 1 ? "is" : "are"} set but ${recordMissing.join(" and ")} ${recordMissing.length === 1 ? "is" : "are"} missing (all-or-nothing)`,
    );
  if (cfg.externalRecord && cfg.arcNetwork === "mainnet")
    throw new Error(
      "Invalid config: the EXTERNAL_RECORD_* block is testnet only (ARC_NETWORK=mainnet): the track-record card is labelled Arc testnet",
    );

  const isProd = (env.NODE_ENV ?? process.env.NODE_ENV) === "production";

  // AgentBook (design 2026-08-25 v3 §4.2). The submitter is a SINGLE-PURPOSE key holding World
  // Chain gas: sharing it with ANY other configured SIGNING key would put a key that signs
  // elsewhere — USDC on Arc, resolver answers, every derived pocket — into a hot path on another
  // chain. Checked in EVERY environment: the reuse is exactly as wrong on a dev box.
  if (cfg.agentBook) {
    const others: Array<[string, string | undefined]> = [
      ["PLATFORM_PRIVATE_KEY", cfg.platformPrivateKey],
      ["CUSTOMER_PRIVATE_KEY", cfg.customerPrivateKey],
      ["OPERATOR_PRIVATE_KEY", cfg.operatorPrivateKey],
      ["JOB_CLIENT_PRIVATE_KEY", cfg.jobClientPrivateKey],
      ["JOB_EVALUATOR_PRIVATE_KEY", cfg.jobEvaluatorPrivateKey],
      ["X402_PROOF_AGENT_KEY", cfg.x402ProofAgentKey],
      // Not signers on the money path, but key material all the same: the ENS gateway signer
      // authors resolver answers, and the pocket seed derives every legacy pocket.
      ["ENS_GATEWAY_SIGNER_KEY", cfg.ens?.signerKey],
      ["POCKET_MASTER_SEED", cfg.pocketMasterSeed],
      ["PILOT_BUYER_PRIVATE_KEY", cfg.pilot?.buyerPrivateKey],
      ["PILOT_SELLER_PRIVATE_KEY", cfg.pilot?.sellerPrivateKey],
      ["PILOT_REFEREE_PRIVATE_KEY", cfg.pilot?.refereePrivateKey],
    ];
    const sub = cfg.agentBook.submitterPrivateKey.toLowerCase();
    for (const [name, value] of others) {
      if (value && value.toLowerCase() === sub)
        throw new Error(
          `Invalid config: WORLDCHAIN_SUBMITTER_PRIVATE_KEY must not equal ${name} — the submitter holds World Chain gas only`,
        );
    }
    // A half-configured feature is worse than an absent one: the key would sit funded and unused
    // while the surface it pays for stays unmounted.
    if (isProd && !cfg.world)
      throw new Error(
        "Invalid config: WORLDCHAIN_SUBMITTER_PRIVATE_KEY is set but the WORLD_* portal block is absent — a half-configured AgentBook feature is refused in production",
      );
  }

  // Fail-closed: never let production boot with the insecure dev defaults.
  if (isProd) {
    if (cfg.authJwtSecret === DEV_JWT_SECRET)
      throw new Error("Invalid config: AUTH_JWT_SECRET must be set to a real secret in production");
    if (cfg.webOrigin === "*")
      throw new Error(
        "Invalid config: WEB_ORIGIN must be an explicit origin (not '*') in production",
      );
    const mbu = new URL(cfg.metadataBaseUrl);
    const loopback =
      mbu.hostname === "localhost" ||
      mbu.hostname.endsWith(".localhost") ||
      mbu.hostname === "0.0.0.0" ||
      mbu.hostname === "[::1]" ||
      mbu.hostname.startsWith("127.");
    if (mbu.protocol !== "https:" || loopback)
      throw new Error(
        "Invalid config: METADATA_BASE_URL must be an https, non-loopback URL in production (it is baked permanently on-chain)",
      );

    // Formation (design §2). Mandatory formation with no provider configured would refuse every
    // onboard at the door — a deployment-wide outage that must surface at boot, not per request.
    if (cfg.formation.required && !canFormEntities(cfg))
      throw new Error(
        "Invalid config: FORMATION_REQUIRED is set but the doola block is missing — mandatory formation needs DOOLA_API_KEY + DOOLA_WEBHOOK_SECRET (unset FORMATION_REQUIRED for a stub-only deployment)",
      );
  }

  // ── THE IDENTITY FLOOR (2026-08-26 §6.7) ───────────────────────────────────────────────────
  //
  // Production formation without proof-of-personhood is anonymous USDC buying real Wyoming LLCs.
  // The invariant asserts the WIRED DEPENDENCY, never env strings, because that is exactly where
  // the hole is: `assertGuardianAllowed` SILENTLY RETURNS when `cfg.world` is undefined — any one
  // of WORLD_APP_ID / WORLD_RP_ID / WORLD_RP_SIGNING_KEY missing — so a box could have
  // WORLD_REQUIRE_GUARDIAN=true set, pass every string check, and gate nothing at all.
  //
  // Not gated on NODE_ENV: the testnet box runs NODE_ENV=production against doola SANDBOX by
  // design, and a production doola environment is always a deliberate act.
  //
  // TWO deployments are "production formation" for this purpose (§6.7): a box pointed at doola
  // production, and a box that CHARGES. The second is not a subset of the first — a deployment
  // could in principle take money with no provider credentials at all — and an anonymous wallet
  // buying a legal body is the same harm either way, so the floor is asserted for both. The
  // clause names whichever one applies, because an operator reading a refusal needs to know
  // which switch it came from.
  const paymentRequired = cfg.formation.payment.required;
  if (cfg.doola?.environment === "production" || paymentRequired) {
    const because = paymentRequired
      ? "FORMATION_PAYMENT_REQUIRED is on"
      : "DOOLA_ENVIRONMENT=production";
    if (!cfg.world)
      throw new Error(
        `Invalid config: ${because} requires the World ID block (WORLD_APP_ID + WORLD_RP_ID + WORLD_RP_SIGNING_KEY) — production formation files real Wyoming LLCs, and without all three the guardian gate silently passes everyone`,
      );
    if (!cfg.world.requireGuardian)
      throw new Error(
        `Invalid config: ${because} with WORLD_REQUIRE_GUARDIAN off — production formation spends real money on a real legal record and the guardian must be a verified unique human`,
      );
    if (cfg.world.maxCompaniesPerHuman == null)
      throw new Error(
        `Invalid config: ${because} requires WORLD_MAX_COMPANIES_PER_HUMAN — an unbounded per-human filing count is how one verified human buys a hundred LLCs`,
      );
  }
  // The guardian identity record encrypts the guardian's names under the PII keyring, and on
  // mainnet the identity gate is on whenever the legal-body feature is. BEFORE the doola check
  // below, deliberately: a mainnet box always has doola in production, so that check would
  // otherwise always answer first and name only the SSN.
  if (legalBodyEnvironment(cfg) === "production" && cfg.legalBodyFactory && !cfg.pii)
    throw new Error(
      "Invalid config: a mainnet deployment with LEGAL_BODY_FACTORY_ADDRESS requires FORMATION_PII_KEY: the guardian identity record encrypts names under it",
    );
  if (cfg.doola?.environment === "production") {
    // ── THE PII KEY (2026-08-26 §4.2) ────────────────────────────────────────────────────────
    //
    // Production formation is the ONLY deployment that collects an SSN, and it collects one on
    // the same request that mints the company. Without a key there are exactly two things the
    // door could do — refuse every create-company that carries an SSN, or store one in
    // plaintext — and both are worse than refusing to boot.
    if (!cfg.formation.pii)
      throw new Error(
        "Invalid config: DOOLA_ENVIRONMENT=production requires FORMATION_PII_KEY — production formation collects the responsible party's SSN and it is stored encrypted (generate one with: openssl rand -base64 32)",
      );
  }

  // ONE list of every OTHER signing key this box may hold, used by the revenue/submitter
  // separation checks below AND by the attestation-key invariant after them. Hoisted here
  // (rather than declared inside `if (paymentRequired)`) so it exists once regardless of which
  // blocks run, and a key added to Config without being added here is a single visible omission.
  const signingKeys: Array<[string, Hex | undefined]> = [
    ["CUSTOMER_PRIVATE_KEY", cfg.customerPrivateKey],
    ["OPERATOR_PRIVATE_KEY", cfg.operatorPrivateKey],
    ["JOB_CLIENT_PRIVATE_KEY", cfg.jobClientPrivateKey],
    ["JOB_EVALUATOR_PRIVATE_KEY", cfg.jobEvaluatorPrivateKey],
    ["X402_PROOF_AGENT_KEY", cfg.x402ProofAgentKey],
    ["ENS_GATEWAY_SIGNER_KEY", cfg.ens?.signerKey],
    ["WORLDCHAIN_SUBMITTER_PRIVATE_KEY", cfg.agentBook?.submitterPrivateKey],
    ["PILOT_BUYER_PRIVATE_KEY", cfg.pilot?.buyerPrivateKey],
    ["PILOT_SELLER_PRIVATE_KEY", cfg.pilot?.sellerPrivateKey],
    ["PILOT_REFEREE_PRIVATE_KEY", cfg.pilot?.refereePrivateKey],
  ];

  // ── FORMATION PAYMENTS (2026-08-26 §6.6/§6.7) ──────────────────────────────────────────────
  //
  // Everything here refuses at BOOT rather than at the first quote, for the reason every other
  // money invariant in this file does: the other side of that request is a guardian's wallet and
  // a real 399 USDC transfer, and the failure modes are silent ones — a fee paid to an address
  // nobody holds a key for, or a fee paid to OUR OWN hot wallet, which would look exactly like a
  // successful payment while moving the money nowhere.
  if (paymentRequired) {
    if (!cfg.formation.payment.revenueAddress)
      throw new Error(
        "Invalid config: FORMATION_PAYMENT_REQUIRED is on but FORMATION_REVENUE_ADDRESS is missing — a deployment that charges for formation must say where the money goes (a Ledger account; see docs/runbooks/doola-deploy.md)",
      );

    // ⚠ SANDBOX MUST NEVER CHARGE. A sandbox filing is a DEMO-watermarked record that is not a
    // legal body at all, and taking 399 USDC for one is not a misconfiguration, it is a
    // deception. Keyed on the RAW env value rather than on `cfg.doola`, deliberately: a box with
    // no doola credentials at all still reads `DOOLA_ENVIRONMENT=sandbox`, and a deployment that
    // forms nothing is exactly the one that must not charge for a formation.
    if (e.DOOLA_ENVIRONMENT === "sandbox")
      throw new Error(
        "Invalid config: FORMATION_PAYMENT_REQUIRED is on with DOOLA_ENVIRONMENT=sandbox — a sandbox filing is a DEMO record, not a legal body, and charging for one would take real USDC for nothing (set DOOLA_ENVIRONMENT=production, or unset FORMATION_PAYMENT_REQUIRED)",
      );

    // ⚠ AND A BOX THAT CANNOT FILE MUST NOT CHARGE FOR A FILING (finding B9).
    //
    // The sandbox refusal above catches the ordinary shape of this — a deployment with no doola
    // block reads `DOOLA_ENVIRONMENT=sandbox` by default. It does NOT catch the deliberate one:
    // `DOOLA_ENVIRONMENT=production` with no credentials, which boots, prints "FORMATION PAYMENTS
    // ENABLED", quotes the fee, takes the money and can never open a filing, because every
    // formation door is behind `canFormEntities`. The fee would be the only thing on the box that
    // worked.
    if (!canFormEntities(cfg))
      throw new Error(
        "Invalid config: FORMATION_PAYMENT_REQUIRED is on but this deployment cannot file anything — DOOLA_API_KEY and DOOLA_WEBHOOK_SECRET are not both set, so canFormEntities is false and every formation door is closed. It would quote and take a formation fee for a filing it could never open",
      );

    // The revenue address must not be a key this box signs with (§6.6). Two different harms sit
    // behind the two arms: the EXECUTOR is the wallet that SUBMITS the transfer, so paying it
    // would make every settlement a no-op that still looks settled; any OTHER platform key is a
    // hot wallet on the box, which is the opposite of the receive-only Ledger the revenue
    // address is supposed to be.
    //
    // The fixed set is enumerated rather than derived, so a key added to Config without being
    // added here is a compile-time-visible omission in ONE place. Operator addresses of the
    // FLEET are checked separately, against the database, at API boot — see
    // `assertRevenueAddressSeparation`: they are rows, not env, and env parsing has no DB.
    const revenue = cfg.formation.payment.revenueAddress.toLowerCase();
    const platform = privateKeyToAccount(cfg.platformPrivateKey).address.toLowerCase();
    if (revenue === platform)
      throw new Error(
        "Invalid config: FORMATION_REVENUE_ADDRESS equals the PLATFORM_PRIVATE_KEY address — that is a hot key on this box, and formation revenue lands on a receive-only Ledger account with no key here",
      );
    for (const [name, key] of signingKeys) {
      if (key && privateKeyToAccount(key).address.toLowerCase() === revenue)
        throw new Error(
          `Invalid config: FORMATION_REVENUE_ADDRESS equals the ${name} address — formation revenue lands on a receive-only Ledger account, never on a key this box holds`,
        );
    }

    // ── THE SETTLE SUBMITTER (B1 gate A2) ─────────────────────────────────────────────────
    //
    // A dedicated EOA: its own nonce space, its own USDC gas float, no authority anywhere. The
    // invariants say what it must NOT be, and each collision is a distinct harm — sharing the
    // platform key's nonce space starves settles behind unrelated traffic; being the revenue
    // address means the fee is paid to the wallet that just paid the gas to move it; being any
    // other platform key gives a gas-only role authority it must never have.
    const submitterKey = cfg.formation.payment.submitterKey;
    if (!submitterKey)
      throw new Error(
        "Invalid config: FORMATION_PAYMENT_REQUIRED is on but FORMATION_SETTLE_SUBMITTER_KEY is missing — settlements go out through a DEDICATED EOA (its own nonce space, its own USDC gas balance, no governance authority); see docs/runbooks/doola-deploy.md",
      );
    const submitter = privateKeyToAccount(submitterKey).address.toLowerCase();
    if (submitter === platform)
      throw new Error(
        "Invalid config: FORMATION_SETTLE_SUBMITTER_KEY is the PLATFORM_PRIVATE_KEY — the submitter exists precisely to have its own nonce space and no authority, and sharing the platform key gives it both problems back",
      );
    if (submitter === revenue)
      throw new Error(
        "Invalid config: FORMATION_SETTLE_SUBMITTER_KEY is the FORMATION_REVENUE_ADDRESS — every settlement would pay the fee to the same wallet that just paid the gas to move it, which looks exactly like a successful payment while moving the money nowhere",
      );
    for (const [name, key] of signingKeys) {
      if (key && privateKeyToAccount(key).address.toLowerCase() === submitter)
        throw new Error(
          `Invalid config: FORMATION_SETTLE_SUBMITTER_KEY is the ${name} — the settle submitter is a gas-only identity and must hold no other role on this box`,
        );
    }
  }

  // ── THE ATTESTATION KEY (design 2026-09-10 D6) ───────────────────────────────────────────────
  //
  // NOVI_ATTESTATION_KEY signs the public legal-body statements and the Hedera rail's /verify
  // statements, and holds no other role on this box. Reusing the platform key, any other signing
  // key, or the formation settle submitter would let a compromise of the attestation surface reach
  // money or governance — so every collision refuses at boot, the same way the revenue/submitter
  // separation above does. Keyed on `cfg.attestation`, which exists whenever the key is set, so
  // the rule holds with the Hedera rail off too.
  if (cfg.attestation) {
    const attester = cfg.attestation.address.toLowerCase();
    const platform = privateKeyToAccount(cfg.platformPrivateKey).address.toLowerCase();
    if (attester === platform)
      throw new Error(
        "Invalid config: NOVI_ATTESTATION_KEY is the PLATFORM_PRIVATE_KEY — the attestation key signs statements and holds no other role on this box (design 2026-09-10 D6)",
      );
    for (const [name, key] of signingKeys) {
      if (key && privateKeyToAccount(key).address.toLowerCase() === attester)
        throw new Error(
          `Invalid config: NOVI_ATTESTATION_KEY is the ${name} — the attestation key signs statements and holds no other role on this box (design 2026-09-10 D6)`,
        );
    }
    if (
      cfg.formation?.payment.submitterKey &&
      privateKeyToAccount(cfg.formation.payment.submitterKey).address.toLowerCase() === attester
    )
      throw new Error(
        "Invalid config: NOVI_ATTESTATION_KEY is the FORMATION_SETTLE_SUBMITTER_KEY — the attestation key signs statements and holds no other role on this box (design 2026-09-10 D6)",
      );
  }

  // A rotation with nothing to rotate FROM is a typo, and the shape it produces is silent: every
  // row keyed to the missing current key would fail to decrypt at send time.
  if (e.FORMATION_PII_KEY_PREVIOUS && !e.FORMATION_PII_KEY)
    throw new Error(
      "Invalid config: FORMATION_PII_KEY_PREVIOUS is set but FORMATION_PII_KEY is missing — the previous key exists only to READ rows written before a rotation, and there is nothing to rotate to",
    );
  // The same key in both slots is not a rotation; it is a rotation somebody believes they have
  // done. Refused, because the belief is the dangerous part. Read on `cfg.pii`, the keyring every
  // deployment with the key holds (formation's copy is withheld on a sandbox doola box).
  if (cfg.pii?.previous && cfg.pii.previous.id === cfg.pii.current.id)
    throw new Error(
      "Invalid config: FORMATION_PII_KEY and FORMATION_PII_KEY_PREVIOUS are the SAME key — that is not a rotation. Set _PREVIOUS to the key being retired, or unset it",
    );
  // Sandbox synthetic identities must never reach a production filing: the shortcut exists to
  // avoid sending real personal data to a playground, and using it the other way round would file
  // a real Wyoming LLC naming a person who does not exist (§7).
  if (cfg.formation.sandboxSyntheticPii && cfg.doola?.environment === "production")
    throw new Error(
      "Invalid config: FORMATION_SANDBOX_SYNTHETIC_PII is on with DOOLA_ENVIRONMENT=production — a synthetic identity would file a REAL Wyoming LLC for a person who does not exist",
    );

  // Mainnet invariants (design §2). Keyed on ARC_NETWORK and NOT on NODE_ENV, deliberately: the
  // testnet box runs NODE_ENV=production against doola SANDBOX by design, so NODE_ENV cannot be
  // the signal. ARC_NETWORK=mainnet is always a deliberate act, so these refuse everywhere.
  if (cfg.arcNetwork === "mainnet") {
    if (!canFormEntities(cfg))
      throw new Error(
        "Invalid config: ARC_NETWORK=mainnet requires the doola block (DOOLA_API_KEY + DOOLA_WEBHOOK_SECRET) — formation is mandatory on mainnet",
      );
    // Having the credentials is not the same as USING them: FORMATION_REQUIRED=false with the
    // block present would mint mainnet entities whose legal body is a stub, which is precisely
    // the shape "formation is mandatory on mainnet" forbids. It defaults to true, so this only
    // ever fires on a deliberate opt-out — and that opt-out has to be refused, not honored.
    if (!cfg.formation.required)
      throw new Error(
        "Invalid config: ARC_NETWORK=mainnet with FORMATION_REQUIRED=false — formation is mandatory on mainnet, so mainnet entities can never be stub-only (unset FORMATION_REQUIRED or set it to true)",
      );
    if (cfg.doola?.environment === "sandbox")
      throw new Error(
        "Invalid config: ARC_NETWORK=mainnet with DOOLA_ENVIRONMENT=sandbox — a mainnet deployment must not file DEMO-watermarked sandbox entities (set DOOLA_ENVIRONMENT=production)",
      );
  }

  // ── THE AUTOMATIC IDENTITY CHECK (the Stripe Identity adapter) ──────────────────────────────
  //
  // Six rules, in this order, all AFTER the mainnet block so a mainnet box missing its provider
  // hears about that first. 1: the two Stripe settings come as a set (the doola twin): a half
  // block would fail at the first session instead of at boot.
  const stripeVars: Array<[string, string | undefined]> = [
    ["STRIPE_IDENTITY_KEY", e.STRIPE_IDENTITY_KEY],
    ["STRIPE_IDENTITY_WEBHOOK_SECRET", e.STRIPE_IDENTITY_WEBHOOK_SECRET],
  ];
  const stripeSet = stripeVars.filter(([, value]) => value).map(([name]) => name);
  const stripeMissing = stripeVars.filter(([, value]) => !value).map(([name]) => name);
  if (stripeSet.length > 0 && stripeMissing.length > 0)
    throw new Error(
      `Invalid config: ${stripeSet.join(" and ")} ${stripeSet.length === 1 ? "is" : "are"} set but ${stripeMissing.join(" and ")} ${stripeMissing.length === 1 ? "is" : "are"} missing (all-or-nothing)`,
    );
  // 2: the key's mode agrees with the deployment. A live check on a sandbox would verify real
  // people on a box held to nothing; a test check on production would pass anyone.
  if (cfg.stripeIdentity?.mode === "live" && legalBodyEnvironment(cfg) === "sandbox")
    throw new Error(
      "Invalid config: STRIPE_IDENTITY_KEY is a live key on a sandbox deployment: a sandbox runs the identity check in Stripe's test mode only (use an sk_test_ or rk_test_ key)",
    );
  if (cfg.stripeIdentity?.mode === "test" && legalBodyEnvironment(cfg) === "production")
    throw new Error(
      "Invalid config: STRIPE_IDENTITY_KEY is a test key on a production deployment (ARC_NETWORK=mainnet): a test-mode check says nothing about a real person (use an sk_live_ or rk_live_ key)",
    );
  // 3: the names of record are sealed under the PII keyring, so the check needs one.
  if (cfg.stripeIdentity && !cfg.pii)
    throw new Error(
      "Invalid config: the Stripe Identity block requires FORMATION_PII_KEY: the identity check seals the names of record under it",
    );
  // 4: a sandbox deployment never sees a real SSN (§4.1, the door refuses the field outright), so
  // a key here is at best dead weight and at worst a production key pasted into a sandbox box's
  // `.env`. Refused with the reason, not warned about, UNLESS the Stripe block is set: the
  // identity check then has names to seal. Formation is handed no keyring on that box
  // (`formationPii` above), so the SSN stays refused there either way.
  //
  // AFTER the mainnet block, deliberately: a mainnet box pointed at doola sandbox is a much more
  // fundamental misconfiguration than a stray key, and an operator must hear about THAT first:
  // the same ordering rule the chain-id checks below follow.
  if (cfg.pii && cfg.doola && cfg.doola.environment !== "production" && !cfg.stripeIdentity)
    throw new Error(
      "Invalid config: FORMATION_PII_KEY is set with DOOLA_ENVIRONMENT=sandbox: a sandbox deployment refuses the SSN field outright and has nothing to encrypt (unset it, or set DOOLA_ENVIRONMENT=production if this box really files for real people) (or configure the identity check, which seals names under it)",
    );
  // A box with the PII key can hold identity records, and their duplicate check compares the
  // name's fingerprint under its own secret. AFTER the sandbox check above, deliberately: a PII
  // key on a sandbox box is the more fundamental mistake, and the operator hears it first.
  if (cfg.pii && cfg.identity.nameHmacKey === undefined)
    throw new Error(
      "Invalid config: IDENTITY_NAME_HMAC_KEY is required with FORMATION_PII_KEY: the identity record's duplicate check uses it",
    );
  // 5: a production pass needs the sanctions and PEP search; without it no check could complete.
  if (
    cfg.stripeIdentity &&
    legalBodyEnvironment(cfg) === "production" &&
    !cfg.screening?.openSanctions
  )
    throw new Error(
      "Invalid config: the Stripe Identity block on a production deployment (ARC_NETWORK=mainnet) requires OPENSANCTIONS_API_KEY: a production pass needs the sanctions search",
    );
  // 6: the check's return URL is `${WEB_ORIGIN}${path}`, so WEB_ORIGIN must be exactly a scheme
  // and a host (a port when it has one), on any environment: '*', a path or a trailing slash
  // would build a URL that leads nowhere, at the first session instead of at boot.
  if (cfg.stripeIdentity && !isExplicitOrigin(cfg.webOrigin))
    throw new Error(
      "Invalid config: WEB_ORIGIN must be an explicit origin (scheme and host, not '*') when the Stripe Identity block is set: the identity check's return URL is built on it",
    );

  // ARC_NETWORK vs ARC_CHAIN_ID (design §2). Two knobs describe ONE network, and nothing else
  // reconciles them: a box that says "mainnet" while still pointing at the testnet chain id would
  // file REAL Wyoming LLCs and anchor them against test state — and the reverse ("testnet" on a
  // foreign chain id) silently domain-separates every manifest away from the chain we verify on
  // (manifest §4 binds chainId). Both directions refuse, and the checks sit AFTER the mainnet
  // invariants above so a mainnet box with no provider still hears about the provider first.
  if (cfg.arcNetwork === "testnet" && cfg.chainId !== ARC_TESTNET_CHAIN_ID)
    throw new Error(
      `Invalid config: ARC_NETWORK=testnet with ARC_CHAIN_ID=${cfg.chainId} — Arc testnet is chain ${ARC_TESTNET_CHAIN_ID} (name the network the chain id actually belongs to)`,
    );
  if (cfg.arcNetwork === "mainnet" && cfg.chainId === ARC_TESTNET_CHAIN_ID)
    throw new Error(
      `Invalid config: ARC_NETWORK=mainnet with ARC_CHAIN_ID=${ARC_TESTNET_CHAIN_ID} — that is the Arc TESTNET chain id (set ARC_CHAIN_ID to the mainnet chain)`,
    );

  if (parseEther(cfg.gasSeedFloorUsdc) >= parseEther(cfg.gasSeedTargetUsdc)) {
    throw new Error("Invalid config: GAS_SEED_FLOOR_USDC must be less than GAS_SEED_TARGET_USDC");
  }

  // Tier-0: a half-configured Circle block must fail at boot, not at first sign (audit item 1).
  if (Boolean(e.CIRCLE_API_KEY) !== Boolean(e.CIRCLE_ENTITY_SECRET)) {
    throw new Error(
      e.CIRCLE_API_KEY
        ? "Invalid config: CIRCLE_API_KEY is set but CIRCLE_ENTITY_SECRET is missing (all-or-nothing)"
        : "Invalid config: CIRCLE_ENTITY_SECRET is set but CIRCLE_API_KEY is missing (all-or-nothing)",
    );
  }

  // Tier-0 (review L2): a circle DEFAULT without circle provisioning would 400 every default
  // onboard at runtime — refuse at boot instead, like every other config mismatch.
  if (cfg.walletProviderDefault === "circle" && !cfg.circle?.walletSetId) {
    throw new Error(
      "Invalid config: WALLET_PROVIDER_DEFAULT=circle requires CIRCLE_API_KEY + CIRCLE_ENTITY_SECRET + CIRCLE_WALLET_SET_ID",
    );
  }

  // Symmetric turnkey-side check, production-only: `turnkey` is the SCHEMA default so bare
  // dev/CI deployments must keep booting credential-less — but a production deployment whose
  // default custody it cannot provision (vault provisioning needs the delegated keypair too)
  // would fail every default onboard in front of a user instead of at boot.
  if (isProd && cfg.walletProviderDefault === "turnkey" && !canProvisionTurnkey(cfg)) {
    throw new Error(
      "Invalid config: WALLET_PROVIDER_DEFAULT=turnkey in production requires TURNKEY_API_* + TURNKEY_ORGANIZATION_ID + TURNKEY_SIGN_WITH + TURNKEY_DELEGATED_API_* (set WALLET_PROVIDER_DEFAULT=circle for a circle-only deployment)",
    );
  }

  // NoviController. A controller is only useful through a factory it OWNS: the
  // full-product factory (FACTORY_ADDRESS) or the legal-body factory (LEGAL_BODY_FACTORY_ADDRESS).
  // The old full-product factory is owned by the platform EOA, so relayed createEntity calls would
  // revert OwnableUnauthorizedAccount at the first onboarding. We cannot verify ownership here (no
  // chain I/O in loadConfig; boot does it), so the enforceable form is: naming a controller obliges
  // you to name at least one of its factories EXPLICITLY. Neither variable has a schema default, so
  // "explicitly set" is simply "present". A controller with the legal-body factory and no
  // FACTORY_ADDRESS is the Minimal-only deployment: the full product is off, and boot checks the
  // controller carries none of its grants.
  if (cfg.controllerAddress && !cfg.factoryAddress && !cfg.legalBodyFactory) {
    throw new Error(
      "Invalid config: CONTROLLER_ADDRESS is set but neither FACTORY_ADDRESS nor LEGAL_BODY_FACTORY_ADDRESS is — controller mode requires a factory whose owner is the controller to be named explicitly",
    );
  }
  // The deploy transaction and its block anchor the boot's WILDCARD_ROLE check: together they prove
  // which contract the controller is and where its role history starts. Without them there is no
  // first block to replay from, and a holder granted before any block we picked would go unseen.
  if (cfg.controllerAddress) {
    const missing = [
      cfg.controllerDeployTx ? undefined : "CONTROLLER_DEPLOY_TX",
      cfg.controllerDeployBlock ? undefined : "CONTROLLER_DEPLOY_BLOCK",
    ].filter((name) => name !== undefined);
    if (missing.length > 0)
      throw new Error(
        `Invalid config: CONTROLLER_ADDRESS is set but ${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} missing — boot proves nobody holds the controller's WILDCARD_ROLE by replaying its role history from the transaction that created it, found in its block`,
      );
  }
  if (cfg.legalBodyFactory && !cfg.controllerAddress) {
    throw new Error(
      "Invalid config: LEGAL_BODY_FACTORY_ADDRESS is set but CONTROLLER_ADDRESS is missing — the legal-body factory is owned by the controller and every call to it is relayed through the controller",
    );
  }
  if (
    cfg.legalBodyFactory &&
    cfg.factoryAddress &&
    cfg.legalBodyFactory.toLowerCase() === cfg.factoryAddress.toLowerCase()
  ) {
    throw new Error(
      "Invalid config: LEGAL_BODY_FACTORY_ADDRESS equals FACTORY_ADDRESS — the legal-body factory and the full-product factory are different contracts",
    );
  }
  // A deployment that charges quotes every company it sells, and with the legal-body feature on
  // that includes a customer's own company. That price has no default, so a box that would have to
  // quote one without it refuses here rather than at the first such quote.
  if (
    cfg.legalBodyFactory &&
    cfg.formation.payment.required &&
    cfg.formation.payment.byoFeeAtomic === undefined
  ) {
    throw new Error(
      "Invalid config: FORMATION_PAYMENT_REQUIRED is on and LEGAL_BODY_FACTORY_ADDRESS is set, but BYO_ATTESTATION_FEE_USDC is missing — a deployment that charges must also price a customer's own company, and that price has no default",
    );
  }
  // And on mainnet, the feature needs the key that signs its statements.
  assertLegalBodyAttestationConfig(cfg);
  // The formed door's filing email (PR N-A). A deployment that charges with the legal-body
  // feature on may sell a formed company, and its guardian hears that the State filed it only by
  // email: a box that would take the money must be able to send it, with the provider's sender.
  // The console sender sends nothing, and no email system queues nothing.
  if (cfg.legalBodyFactory && cfg.formation.payment.required && cfg.email?.provider !== "resend") {
    throw new Error(
      "Invalid config: FORMATION_PAYMENT_REQUIRED is on with LEGAL_BODY_FACTORY_ADDRESS, so the formed door may sell a company, and its guardian is sent the filing email when the State files it: set the email system with the provider's sender (PUBLIC_APP_URL, EMAIL_FROM, EMAIL_POSTAL_ADDRESS, EMAIL_PROVIDER=resend, RESEND_API_KEY, RESEND_WEBHOOK_SECRET)",
    );
  }
  // The two steps before a grant is served for the Guardian Wallet's signature
  // (`legalBody/grantSafety.ts`). A production deployment always takes them, so the setting that
  // turns them on for a test deployment is a stray there, written on or off. A test deployment
  // with it on requires both, so both must be able to run: the wired World ID block, and an email
  // system (the console sender is enough there). What a production deployment needs for them
  // follows its pair of texts, which is chosen at start (`assertGrantSafetyWiring`).
  if (
    legalBodyEnvironment(cfg) === "production" &&
    e.LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX !== undefined
  )
    throw new Error(
      "Invalid config: LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX is set on a production deployment (ARC_NETWORK=mainnet): there the steps before a grant is served for signature always apply (unset it)",
    );
  if (cfg.legalBodyGrantSafetyOnSandbox) {
    if (!cfg.world)
      throw new Error(
        "Invalid config: LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX is on, so this deployment needs World ID (WORLD_APP_ID, WORLD_RP_ID, WORLD_RP_SIGNING_KEY): the presence check before a grant rests on it",
      );
    if (!cfg.email)
      throw new Error(
        "Invalid config: LEGAL_BODY_GRANT_SAFETY_ON_SANDBOX is on, so this deployment needs an email system (PUBLIC_APP_URL, EMAIL_FROM, EMAIL_POSTAL_ADDRESS): a notice is sent before a grant is served",
      );
  }
  // The Guardian's notice and the declaration of where the Guardian lives
  // (`legalBody/guardianScope.ts`). A production deployment always takes them where its pair names
  // them, so the setting that turns them on for a test deployment is a stray there, written on or
  // off. With it on, a test deployment needs nothing more: the notice is a text the server holds.
  if (
    legalBodyEnvironment(cfg) === "production" &&
    e.LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX !== undefined
  )
    throw new Error(
      "Invalid config: LEGAL_BODY_GUARDIAN_SCOPE_ON_SANDBOX is set on a production deployment (ARC_NETWORK=mainnet): there the Guardian's notice and the check of where the Guardian lives always apply (unset it)",
    );
  // The guardian accounts. The platform creates them for the companies of legal bodies, from pieces
  // pinned for each chain, so the setting is refused where a creation could never succeed. On
  // mainnet a founder must also be offered Face ID: a wallet of their own is the other choice
  // there, never the only one. The chain is checked last: no setting mends it.
  if (cfg.guardianAccounts.on) {
    if (!cfg.legalBodyFactory)
      throw new Error(
        "Invalid config: LEGAL_BODY_GUARDIAN_ACCOUNTS is on, so this deployment needs the legal-body feature (LEGAL_BODY_FACTORY_ADDRESS, CONTROLLER_ADDRESS): a guardian account is created for a company's legal bodies",
      );
    if (legalBodyEnvironment(cfg) === "production" && !cfg.founderSignIn)
      throw new Error(
        "Invalid config: LEGAL_BODY_GUARDIAN_ACCOUNTS is on for a production deployment (ARC_NETWORK=mainnet), so it needs Face ID sign-in (TURNKEY_FOUNDER_ORGANIZATION_ID, TURNKEY_FOUNDER_API_PUBLIC_KEY, TURNKEY_FOUNDER_API_PRIVATE_KEY, FOUNDER_PASSKEY_RP_ID, FOUNDER_PASSKEY_ORIGINS)",
      );
    if (accountAddresses(cfg.chainId) === null)
      throw new Error(
        `Invalid config: LEGAL_BODY_GUARDIAN_ACCOUNTS is on with ARC_CHAIN_ID=${cfg.chainId}, a chain this build has no table of the account's pieces for`,
      );
  }

  // NoviController (design §5), the ENS half. With no explicit apex the gateway resolves the apex
  // to the platform SIGNING KEY — which, in controller mode, is exactly the address the design
  // makes rotatable: the key stops being the manager identity and becomes a replaceable executor.
  // Leaving the apex to follow it means rotating the executor silently repoints
  // `novicorpus.eth` at whatever key was rotated in. So once a controller AND an ENS gateway are
  // both configured, the apex must be a deliberate, named address.
  if (cfg.controllerAddress && cfg.ens && !cfg.ensApexResolvesTo) {
    throw new Error(
      "Invalid config: CONTROLLER_ADDRESS + ENS_GATEWAY_SIGNER_KEY are set but ENS_APEX_RESOLVES_TO is missing — in controller mode the platform signing key is a ROTATABLE executor, and the apex must not follow it silently; name the apex address explicitly (a treasury/receiving address, NOT the controller, which can neither hold nor be paid)",
    );
  }

  // ── A PUBLISHED PAYWALL MUST NAME ITS OWN PAYOUT ADDRESS ───────────────────────────────────
  //
  // The demo seller takes USDC from strangers. Until this config stopped deriving it, a missing
  // X402_DEMO_PAYTO resolved to the platform account's own address, so forgetting one var pointed
  // a public wall's revenue at the governance key's wallet. The derivation is gone, and
  // `buildX402DemoDeps` now declines to mount an unaddressed seller — but a production deployment
  // that asked for the demo and would silently not get it is itself the misconfiguration, so it
  // refuses here. Non-production boots: the seller is not mounted and main.ts says why.
  if (isProd && cfg.enableX402Demo && !cfg.x402DemoPayTo) {
    throw new Error(
      "Invalid config: ENABLE_X402_DEMO is on but X402_DEMO_PAYTO is missing — the demo seller settles a stranger's USDC and must name a receive-only payout address (it no longer defaults to the PLATFORM_PRIVATE_KEY address; unset ENABLE_X402_DEMO for a deployment that publishes no wall)",
    );
  }

  // ── AND NO OPTIONAL SIGNER MAY *BE* THE PLATFORM KEY ──────────────────────────────────────
  //
  // `customerPrivateKey` and `jobClientPrivateKey` used to DEFAULT to the platform governance key
  // when their var was unset. Dropping the defaults closes the silent path into that arrangement;
  // this closes the deliberate one, where an operator reading "there is no fallback any more"
  // pastes the platform key into the var and reproduces it on purpose. Both keys SPEND — one
  // funds job escrow, one signs a customer's side of a live run — and the harm is the same either
  // way: the most powerful key in the system doing routine work, with its outflows indistinguish-
  // able from governance.
  //
  // Read off `signingKeys` (the list the revenue/submitter/attestation separation checks already
  // use) rather than a third list, and NARROWED to those two names on purpose: they are the vars
  // that had a fallback, so they are the ones with a bypass to close. The other entries are
  // checked against each other elsewhere; widening this to all of them is a separate decision
  // about existing deployments, not a consequence of removing a default.
  //
  // Outside production a dev box may deliberately run one key — it just may never do so quietly.
  const platformKeyLower = cfg.platformPrivateKey.toLowerCase();
  for (const [name, key] of signingKeys) {
    if (name !== "CUSTOMER_PRIVATE_KEY" && name !== "JOB_CLIENT_PRIVATE_KEY") continue;
    if (!key || key.toLowerCase() !== platformKeyLower) continue;
    if (isProd)
      throw new Error(
        `Invalid config: ${name} must not equal PLATFORM_PRIVATE_KEY — it is a spending identity and needs its own funded address, or every payment it makes goes out as the platform governance key`,
      );
    console.warn(
      `⚠ ${name} equals PLATFORM_PRIVATE_KEY: this identity is spending as the platform governance key. Refused in production — give it its own funded address`,
    );
  }

  // The pilot keys, by the same rule and with the same split: a pilot key is a test identity that
  // signs jobs on Arc testnet, and it must not be the platform key or any other signing key on this
  // box, or a test job would go out as a role it was never meant to hold. Refused in production,
  // warned elsewhere, like JOB_CLIENT_PRIVATE_KEY above. The pilot keys among themselves are
  // refused everywhere, earlier.
  const pilotNames = new Set(pilotKeyVars.map(([name]) => name));
  for (const [name, key] of signingKeys) {
    if (!key || !pilotNames.has(name)) continue;
    const others: Array<[string, Hex | undefined]> = [
      ["PLATFORM_PRIVATE_KEY", cfg.platformPrivateKey],
      ...signingKeys.filter(([other]) => !pilotNames.has(other)),
    ];
    for (const [otherName, other] of others) {
      if (!other || other.toLowerCase() !== key.toLowerCase()) continue;
      if (isProd)
        throw new Error(
          `Invalid config: ${name} must not equal ${otherName}: a pilot key is a test identity with its own address and holds no other role on this box`,
        );
      console.warn(
        `⚠ ${name} equals ${otherName}: a pilot key is signing as another role. Refused in production: give it its own address`,
      );
    }
  }

  if (cfg.platformOutflowCeiling < cfg.maxTreasuryFund) {
    throw new Error(
      "Invalid config: PLATFORM_OUTFLOW_CEILING_USDC must be >= MAX_TREASURY_FUND_USDC (a single legal fund call must never be auto-blocked)",
    );
  }

  if (cfg.maxTreasuryFund > cfg.maxTreasuryFundedPerTenant) {
    throw new Error(
      "Invalid config: MAX_TREASURY_FUND_USDC must be <= MAX_TREASURY_FUNDED_PER_TENANT_USDC",
    );
  }

  const ceilingAtomic = usdToUnits(cfg.maxPocketFloatUsdc);
  const floatAtomic = usdToUnits(cfg.fundingFloatUsdc);
  // usdToUnits treats the native 18-dec seed string as its 6-dec-USDC decimal equivalent — the same
  // interpretation the existing skip-guard uses (funding robustness doc; liveRunner.ts:213). On Arc,
  // native gas IS USDC, so the numeric value is the correct 6-dec equivalent.
  const seedTargetAtomic = usdToUnits(cfg.gasSeedTargetUsdc);
  if (ceilingAtomic < floatAtomic + 2n * seedTargetAtomic) {
    throw new Error(
      "Invalid config: MAX_POCKET_FLOAT_USDC must be >= FUNDING_FLOAT_USDC + 2×GAS_SEED_TARGET_USDC " +
        "(both EOAs are gas-seeded to the target and are counted in standing exposure, so the first " +
        "legitimate float top-up would otherwise be rejected).",
    );
  }

  // LAST, deliberately: a production deployment missing something more fundamental hears about
  // that first.
  assertFunnelConfig(cfg);
  assertWebsiteCallerConfig(cfg);
  assertScreeningConfig(cfg);

  return cfg;
}

/** A URL's `scheme://host`, or "REDACTED" if it does not parse. Credentials in an RPC endpoint
 *  live in the PATH (Alchemy/Infura) or in userinfo, and `URL.origin` carries neither. */
function rpcOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "REDACTED";
  }
}

/** A keyring as the boot log may print it: the key ids, never the key material. */
function redactKeyring(ring: PiiKeyring | undefined) {
  return ring
    ? {
        current: { id: ring.current.id, key: "REDACTED" },
        previous: ring.previous ? { id: ring.previous.id, key: "REDACTED" } : undefined,
      }
    : undefined;
}

/**
 * Safe-to-log view: secrets replaced with "REDACTED".
 * WARNING: this spreads all Config fields. If you add a NEW secret field to Config,
 * you MUST explicitly redact it here or it will appear in logs.
 */
export function redact(cfg: Config): Record<string, unknown> {
  return {
    ...cfg,
    spendAllowlistThreshold: cfg.spendAllowlistThreshold.toString(),
    maxJobBudget: cfg.maxJobBudget.toString(),
    maxTreasuryFund: cfg.maxTreasuryFund.toString(),
    maxTreasuryFundedPerTenant: cfg.maxTreasuryFundedPerTenant.toString(),
    platformOutflowCeiling: cfg.platformOutflowCeiling.toString(),
    platformPrivateKey: "REDACTED",
    customerPrivateKey: cfg.customerPrivateKey ? "REDACTED" : undefined,
    authJwtSecret: "REDACTED",
    operatorPrivateKey: cfg.operatorPrivateKey ? "REDACTED" : undefined,
    pocketMasterSeed: cfg.pocketMasterSeed ? "REDACTED" : undefined,
    circleApiKey: cfg.circleApiKey ? "REDACTED" : undefined,
    circle: cfg.circle
      ? { apiKey: "REDACTED", entitySecret: "REDACTED", walletSetId: cfg.circle.walletSetId }
      : undefined,
    anthropicApiKey: cfg.anthropicApiKey ? "REDACTED" : undefined,
    // A Discord/Slack webhook URL embeds its own token — posting to it needs no other credential.
    alertWebhookUrl: cfg.alertWebhookUrl ? "REDACTED" : undefined,
    jobClientPrivateKey: cfg.jobClientPrivateKey ? "REDACTED" : undefined,
    jobEvaluatorPrivateKey: cfg.jobEvaluatorPrivateKey ? "REDACTED" : undefined,
    // The three pilot keys and the two Kleros keys are key material, never a log line. The mode,
    // the caps, the endpoint, the court ids and the policy URI are printed: they are what an
    // operator checks in the boot line.
    pilot: cfg.pilot
      ? {
          ...cfg.pilot,
          buyerPrivateKey: "REDACTED",
          sellerPrivateKey: "REDACTED",
          refereePrivateKey: "REDACTED",
        }
      : undefined,
    kleros: cfg.kleros
      ? {
          ...cfg.kleros,
          apiKeyTestnet: cfg.kleros.apiKeyTestnet ? "REDACTED" : undefined,
          apiKeyLive: cfg.kleros.apiKeyLive ? "REDACTED" : undefined,
        }
      : undefined,
    x402ProofAgentKey: cfg.x402ProofAgentKey ? "REDACTED" : undefined,
    // The World Chain submitter key: gas-only, but still key material and never a log line. The
    // write RPC goes with it for the same reason as `alertWebhookUrl` above — a dedicated endpoint
    // is normally an Alchemy/Infura URL with the API key in the path, i.e. a bearer credential.
    agentBook: cfg.agentBook ? { submitterPrivateKey: "REDACTED", rpcUrl: "REDACTED" } : undefined,
    // The API key files real companies and the webhook secret authenticates inbound state changes:
    // both are bearer credentials, and neither may ever reach a log line.
    doola: cfg.doola
      ? {
          ...cfg.doola,
          apiKey: "REDACTED",
          webhookSecret: "REDACTED",
          webhookSecretPrevious: cfg.doola.webhookSecretPrevious ? "REDACTED" : undefined,
        }
      : undefined,
    // The SSN key. The boot log prints the config, and a `Buffer` stringifies to its BYTES —
    // `{"type":"Buffer","data":[...]}` — so an un-redacted keyring would put the key material in
    // journald verbatim. The key IDS survive, and are the point: two ids is how an operator sees
    // a rotation actually in progress.
    formation: {
      ...cfg.formation,
      // The fee, as a STRING — the `maxJobBudget` rule, for the same reason: `redact` exists to be
      // JSON.stringify'd into the boot log, and a bigint anywhere in the object throws
      // "Do not know how to serialize a BigInt", which would take the whole boot line with it.
      //
      // The revenue ADDRESS is NOT redacted, deliberately. It is not a secret (it is on-chain the
      // moment anyone pays), and it is exactly what an operator checking a box against the Ledger
      // needs to read in the boot line. It stays off `/config` for a different reason: that is a
      // PUBLIC capability document, and pricing belongs there while a payee does not (§6.8).
      payment: cfg.formation
        ? {
            ...cfg.formation.payment,
            feeAtomic: cfg.formation.payment.feeAtomic.toString(),
            byoFeeAtomic: cfg.formation.payment.byoFeeAtomic?.toString(),
            // …but the SUBMITTER KEY is key material, and the boot log is journald.
            submitterKey: cfg.formation.payment.submitterKey ? "REDACTED" : undefined,
          }
        : undefined,
      pii: redactKeyring(cfg.formation?.pii),
    },
    // The same keyring at the top level (`cfg.pii` is the object `formation.pii` points at, where
    // formation holds one), so the same rule: the ids survive, the key material never does.
    pii: redactKeyring(cfg.pii),
    // A `Set` serializes to `{}`: printed as a sorted array, so the boot log shows the list.
    // Guarded because test fixtures cast partial Config literals.
    // The fingerprint secret is key material, never a log line.
    identity: cfg.identity
      ? {
          ...cfg.identity,
          blockedCountries: [...cfg.identity.blockedCountries].sort(),
          nameHmacKey: cfg.identity.nameHmacKey ? "REDACTED" : undefined,
        }
      : undefined,
    // The provider's API key sends mail as the company and the webhook secret authenticates the
    // delivery events: both are bearer credentials. The sender, the postal address and the link
    // base are what an operator checks in the boot line.
    email:
      cfg.email?.provider === "resend"
        ? { ...cfg.email, apiKey: "REDACTED", webhookSecret: "REDACTED" }
        : cfg.email,
    // The Stripe key and the webhook secrets are bearer credentials (a `Secret` already prints as
    // "[redacted]"; masked here by name all the same). The mode is what an operator checks, and
    // stays.
    stripeIdentity: cfg.stripeIdentity
      ? {
          ...cfg.stripeIdentity,
          key: "REDACTED",
          webhookSecret: "REDACTED",
          webhookSecretPrevious: cfg.stripeIdentity.webhookSecretPrevious ? "REDACTED" : undefined,
        }
      : undefined,
    screening: cfg.screening
      ? {
          openSanctions: cfg.screening.openSanctions
            ? { ...cfg.screening.openSanctions, apiKey: "REDACTED" }
            : undefined,
        }
      : undefined,
    // The wallet provider's key is a bearer credential; the provider and the periods stay.
    // Guarded because test fixtures cast partial Config literals.
    doorScreening: cfg.doorScreening
      ? {
          ...cfg.doorScreening,
          trm: cfg.doorScreening.trm ? { apiKey: "REDACTED" } : undefined,
        }
      : undefined,
    // The salt is key material; the excluded accounts are the founders' wallets, which no log line
    // names: how many there are is what an operator checks.
    funnel: cfg.funnel
      ? {
          excludeTenants: cfg.funnel.excludeTenants.length,
          salt: cfg.funnel.salt ? "REDACTED" : undefined,
        }
      : undefined,
    // The website's secrets are key material (a `Secret` already prints as "[redacted]"; masked
    // here by name all the same). How many there are stays: two is a change of secret under way.
    websiteCaller: cfg.websiteCaller
      ? { secrets: cfg.websiteCaller.secrets.map(() => "REDACTED") }
      : undefined,
    ens: cfg.ens ? { ...cfg.ens, signerKey: "REDACTED" } : undefined,
    world: cfg.world ? { ...cfg.world, rpSigningKey: "REDACTED" } : undefined,
    // The attestation key is key material, never a log line. Its address is public and stays.
    attestation: cfg.attestation
      ? { key: "REDACTED", address: cfg.attestation.address }
      : undefined,
    // The verify price as a STRING (the `maxJobBudget` rule) and the attestation key, if any —
    // it signs statements and is key material, never a log line.
    hedera: cfg.hedera
      ? {
          ...cfg.hedera,
          verifyPriceAtomic: cfg.hedera.verifyPriceAtomic.toString(),
          attestationKey: cfg.hedera.attestationKey ? "REDACTED" : undefined,
        }
      : undefined,
    // The READ endpoint: ORIGIN only. .env.example tells operators to replace the shared public
    // default with their own, and "their own" is an Alchemy/Infura URL with the API key in the
    // PATH — which is what this drops. The host survives because the boot log is where an operator
    // diagnosing "the chip says could not check" confirms which endpoint the box resolved to, and
    // nothing else names it. The WRITE endpoint stays fully redacted: it travels with the
    // submitter key, and `agentBook.rpcUrl` is this same URL whenever WORLDCHAIN_SUBMITTER_RPC is
    // unset. A URL we cannot parse is redacted whole rather than printed on a guess.
    worldChain: cfg.worldChain
      ? { ...cfg.worldChain, rpcUrl: rpcOrigin(cfg.worldChain.rpcUrl) }
      : undefined,
    turnkey: cfg.turnkey
      ? {
          ...cfg.turnkey,
          apiPrivateKey: "REDACTED",
          apiPublicKey: "REDACTED",
          delegatedApiPrivateKey: cfg.turnkey.delegatedApiPrivateKey ? "REDACTED" : undefined,
        }
      : undefined,
    // Its own key, masked as the older block's. The organization's id, the RP id and the origins
    // stay: the page is told them too.
    founderSignIn: cfg.founderSignIn
      ? { ...cfg.founderSignIn, apiPrivateKey: "REDACTED", apiPublicKey: "REDACTED" }
      : undefined,
  };
}
