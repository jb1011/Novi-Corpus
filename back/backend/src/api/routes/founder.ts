import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { AuthVars } from "../../auth/middleware";
import { openSession } from "../../auth/session";
import { founderConfig, giveChallenge, registerPasskey } from "../../founder/faceIdDoors";
import type { FounderDeps } from "../../founder/finishSignIn";
import { KEPT_ON } from "../../persistence/founderSignInRepository";
import type { ApiDeps } from "../app";
import { ApiError, readJson, readOptionalJson } from "../errors";
import { noteFirstSignIn } from "../firstSignIn";
import { callerKey } from "./founding";
import { GuardianPasskeySchema } from "./passkey";

/** A passkey with its attestation is a few KiB. */
const MAX_BODY_BYTES = 32 * 1024;

const Invitation = z.string().max(200).optional();
const ChallengeBody = z.object({ invitation: Invitation }).default({});
const PasskeyBody = z.object({
  passkey: GuardianPasskeySchema,
  keptOn: z.enum(KEPT_ON),
  invitation: Invitation,
});

/** What the founder doors take beside the sign-in's own deps. */
export interface FounderDoorDeps {
  /** Whether this process has verified the contracts a guardian account is built from. The page
   *  reads it; none of these doors depends on it. */
  guardianAccountsOffered: () => boolean;
}

/**
 * The doors of a founder's sign-up with Face ID. Open: whoever calls has no session yet. What they
 * decide, and every refusal, is `founder/faceIdDoors.ts`.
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
    return c.json(
      await giveChallenge(founder, {
        invitation,
        callerKey: callerKey(c.req.header("x-forwarded-for")),
      }),
    );
  });

  app.post("/founder/passkey", limited, async (c) => {
    const body = PasskeyBody.parse(await readJson(c));
    const signedUp = await registerPasskey(
      founder,
      { ...body, callerKey: callerKey(c.req.header("x-forwarded-for")) },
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
}
