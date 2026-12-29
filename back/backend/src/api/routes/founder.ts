import type { Hono, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Hex } from "viem";
import { z } from "zod";
import { callerOf } from "../../accounts/caller";
import type { GuardianAccountChainPort } from "../../adapters/arc/guardianAccountChain";
import { type AuthVars, requireAuth, sessionAuthOf } from "../../auth/middleware";
import { openSession } from "../../auth/session";
import { founderConfig, giveChallenge, registerPasskey } from "../../founder/faceIdDoors";
import { type FounderDeps, isRuleOfTables, sqliteCodeOf } from "../../founder/finishSignIn";
import {
  assertAccountsOpen,
  guardianAccountsOf,
  planForCaller,
  readingForCaller,
} from "../../founder/guardianAccounts";
import { currentKit, keepKit, kitMessage } from "../../founder/recoveryKit";
import { nameOf } from "../../founder/turnkeyLimits";
import { opsLog } from "../../observability/opsLog";
import { KEPT_ON } from "../../persistence/founderSignInRepository";
import type { ApiDeps } from "../app";
import { ApiError, readJson, readOptionalJson } from "../errors";
import { noteFirstSignIn } from "../firstSignIn";
import { requireListed } from "../requireListed";
import { door } from "./legalBodyOrders";
import { GuardianPasskeySchema } from "./passkey";

/** A passkey with its attestation is a few KiB; a recovery kit, a hundred addresses with a signature
 *  each, is about 20. */
const MAX_BODY_BYTES = 32 * 1024;

const Invitation = z.string().max(200).optional();
const ChallengeBody = z.object({ invitation: Invitation }).default({});
const PasskeyBody = z.object({
  passkey: GuardianPasskeySchema,
  keptOn: z.enum(KEPT_ON),
  invitation: Invitation,
});

const HexText = z.custom<Hex>((v) => typeof v === "string" && /^0x[0-9a-fA-F]*$/.test(v));
const KitMessageBody = z.object({
  addressesHash: z.custom<Hex>((v) => typeof v === "string" && /^0x[0-9a-f]{64}$/.test(v)),
});
const KitBody = z.object({
  addresses: z.array(z.string()),
  signatures: z.array(HexText),
  issuedAt: z.number().int(),
  signature: HexText,
});

/** What the founder doors take beside the sign-in's own deps. */
export interface FounderDoorDeps {
  /** Whether this process has verified the contracts a guardian account is built from. The page
   *  reads it. While it is false no kit is kept, no account is planned and none is read on chain;
   *  the sign-up and the two doors that read our own rows do not depend on it. */
  guardianAccountsOffered: () => boolean;
  /** The chain the reading door reads an account from. */
  accountChain: GuardianAccountChainPort;
}

/**
 * The one line of a door of the kit or of the accounts that failed for a reason it did not choose:
 * the door, and the error's name with the database's code. Never its words, which may hold a
 * column's value. A rule of the tables that refuses a write is critical: our code is wrong, and the
 * founder is refused at each try. The line carries nobody's id, so the channel has one alert an hour
 * for each of the database's codes, however many founders try.
 */
function founderDoorFailed(name: string, err: unknown): ApiError {
  const code = sqliteCodeOf(err);
  opsLog("founder_door_failed", {
    level: "error",
    door: name,
    errorName: nameOf(err),
    ...(code === undefined ? {} : { code }),
    ...(isRuleOfTables(err) ? { severity: "CRITICAL" } : {}),
  });
  return new ApiError("internal_error", 500, "internal error");
}
/** A door of the founders. `POST /companies` is one where it gives the company an account. */
export const founderDoor = <T>(name: string, run: () => T | Promise<T>): Promise<T> =>
  door(name, run, founderDoorFailed);

/**
 * The founder doors. Those of the sign-up with Face ID are open: whoever calls has no session yet
 * (`founder/faceIdDoors.ts`). Those of the recovery kit and the guardian accounts are behind the
 * session and the access list (`founder/recoveryKit.ts`, `founder/guardianAccounts.ts`), whether or
 * not Face ID is configured: a founder with a wallet of their own keeps a kit too. What each
 * decides, and every refusal, is in those files.
 */
export function mountFounderRoutes(
  app: Hono<{ Variables: AuthVars }>,
  deps: ApiDeps,
  founder: FounderDeps,
  doors: FounderDoorDeps,
) {
  const limited = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: () => {
      throw new ApiError("payload_too_large", 413, "the request body is too large");
    },
  });

  app.get("/founder/config", (c) =>
    c.json(founderConfig(founder, doors.guardianAccountsOffered())),
  );

  app.post("/founder/passkey/challenge", limited, async (c) => {
    const { invitation } = ChallengeBody.parse(await readOptionalJson(c));
    return c.json(await giveChallenge(founder, { invitation, caller: deps.callerAddress(c) }));
  });

  app.post("/founder/passkey", limited, async (c) => {
    const body = PasskeyBody.parse(await readJson(c));
    const signedUp = await registerPasskey(
      founder,
      { ...body, caller: deps.callerAddress(c) },
      async ({ accountId, wallet, subOrganizationId }) => {
        const at = founder.now();
        noteFirstSignIn(deps, accountId, at);
        const { token, expiresAt } = await openSession(
          deps,
          { accountId, wallet },
          deps.jwtSecret,
          deps.jwtTtlSec,
          Math.floor(at / 1000),
        );
        return { token, address: wallet, expiresAt, accountId, subOrganizationId };
      },
    );
    return c.json(signedUp, 201);
  });

  const session = [requireAuth(sessionAuthOf(deps)), requireListed(deps.access)] as const;
  /** Before the body is read, and before any row of the kit or of an account is. */
  const open: MiddlewareHandler = async (_c, next) => {
    assertAccountsOpen(doors.guardianAccountsOffered());
    await next();
  };

  app.get("/founder/kit", ...session, (c) =>
    founderDoor("founder_kit_read", () => c.json(currentKit(founder, callerOf(c).accountId))),
  );

  app.post("/founder/kit/message", ...session, open, limited, (c) =>
    founderDoor("founder_kit_message", async () => {
      const { addressesHash } = KitMessageBody.parse(await readJson(c));
      return c.json(kitMessage(founder, callerOf(c), addressesHash));
    }),
  );

  app.post("/founder/kit", ...session, open, limited, (c) =>
    founderDoor("founder_kit_keep", async () => {
      const body = KitBody.parse(await readJson(c));
      const { again, ...kept } = await keepKit(founder, callerOf(c), body);
      return c.json(kept, again ? 200 : 201);
    }),
  );

  app.post("/founder/guardian-accounts/plan", ...session, open, (c) =>
    founderDoor("founder_accounts_plan", async () =>
      c.json(await planForCaller(founder, callerOf(c))),
    ),
  );

  app.get("/founder/guardian-accounts", ...session, (c) =>
    founderDoor("founder_accounts_read", () =>
      c.json({ accounts: guardianAccountsOf(founder, callerOf(c).accountId) }),
    ),
  );

  app.get("/founder/guardian-accounts/:id/reading", ...session, open, (c) =>
    founderDoor("founder_account_reading", async () =>
      c.json(await readingForCaller(founder, doors.accountChain, callerOf(c), c.req.param("id"))),
    ),
  );
}
