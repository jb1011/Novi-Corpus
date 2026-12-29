/**
 * The founder doors as the page calls them: what the configuration says, what a body must be, and
 * where the doors are not there at all. What the doors decide is `faceIdDoors.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import {
  FOUNDER_ORIGIN,
  FOUNDER_PARENT,
  FOUNDER_RP_ID,
  type FounderHarness,
  founderHarness,
  passkeyFor,
} from "../helpers/founderFakes";

let h: FounderHarness;
beforeEach(() => {
  h = founderHarness();
});
afterEach(() => h.close());

describe("GET /founder/config", () => {
  test("says what is offered, and the site and the organization a page needs", async () => {
    expect(await h.get("/founder/config")).toEqual({
      status: 200,
      body: {
        guardianAccounts: { offered: true },
        faceId: {
          offered: true,
          rpId: FOUNDER_RP_ID,
          origins: [FOUNDER_ORIGIN],
          parentOrganizationId: FOUNDER_PARENT,
          keySlots: 5,
          sessionKeySeconds: 120,
        },
        invitationRequired: true,
      },
    });
  });

  test("reads the guardian accounts' check at each call", async () => {
    h.gate.offered = false;
    expect((await h.get("/founder/config")).body.guardianAccounts).toEqual({ offered: false });
    h.gate.offered = true;
    expect((await h.get("/founder/config")).body.guardianAccounts).toEqual({ offered: true });
  });

  test("where Face ID is not configured, or no invitation is asked for", async () => {
    h.close();
    h = founderHarness({ faceId: false, invitationRequired: false });
    expect((await h.get("/founder/config")).body).toEqual({
      guardianAccounts: { offered: true },
      faceId: { offered: false },
      invitationRequired: false,
    });
  });
});

describe("the sign-up through its doors", () => {
  test("201, and the session it answers is one the other doors take", async () => {
    const { reply } = await h.signUp();
    expect(reply.status).toBe(201);
    const signOut = async (token: string) => {
      const headers = { authorization: `Bearer ${token}` };
      return (await h.app.request("/auth/sign-out", { method: "POST", headers })).status;
    };
    expect(await signOut(`${reply.body.token}x`)).toBe(401);
    expect(await signOut(reply.body.token)).toBe(204);
    // That door ended this very session.
    expect(await signOut(reply.body.token)).toBe(401);
  });

  test("is the account's first sign-in, noted as at the sign-in door", async () => {
    const at = h.clock.ms;
    const { reply, org } = await h.signUp();
    const seen = [{ account_id: reply.body.accountId, first_seen_at: at }];
    expect(h.db.prepare("SELECT * FROM tenant_first_seen").all()).toEqual(seen);
    h.clock.ms += 60_000;
    expect((await h.signIn(org.keys[0]!)).status).toBe(200);
    expect(h.db.prepare("SELECT * FROM tenant_first_seen").all()).toEqual(seen);
    expect(h.linesOf("sign_in_not_listed")).toEqual([]);
  });

  test("a first sign-in that cannot be noted never fails the sign-up", async () => {
    h.db.prepare("DROP TABLE tenant_first_seen").run();
    expect((await h.signUp()).reply.status).toBe(201);
    expect(h.linesOf("tenant_first_seen_failed")).toHaveLength(1);
  });

  test("the doors do not depend on the guardian accounts' check", async () => {
    h.gate.offered = false;
    expect((await h.signUp()).reply.status).toBe(201);
  });

  test("a refusal answers its code and its fixed sentence, and nothing else", async () => {
    expect(await h.askChallenge()).toEqual({
      status: 403,
      body: {
        error: { code: "invite_required", message: LEGAL_BODY_SENTENCES.invite_required },
      },
    });
  });

  test("a body of another form is refused before anything is read or asked", async () => {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    const malformed: [string, unknown][] = [
      ["/founder/passkey/challenge", "{"],
      ["/founder/passkey/challenge", { invitation: 7 }],
      ["/founder/passkey/challenge", { invitation: "x".repeat(201) }],
      ["/founder/passkey", "{"],
      ["/founder/passkey", {}],
      ["/founder/passkey", { passkey, invitation: code }],
      ["/founder/passkey", { passkey, keptOn: "somewhere", invitation: code }],
      ["/founder/passkey", { passkey: { ...passkey, attestation: {} }, keptOn: "this_device" }],
    ];
    for (const [path, body] of malformed) {
      const reply = await h.post(path, body);
      expect([reply.status, reply.body.error.code], JSON.stringify(body).slice(0, 60)).toEqual([
        400,
        "validation_error",
      ]);
    }
    expect(h.turnkey.asked).toEqual([]);
    expect(h.count("founder_sign_ins")).toBe(0);
    // The challenge is still the founder's.
    expect((await h.register(passkey, code)).status).toBe(201);
  });

  test("the challenge door takes no body as no invitation", async () => {
    const res = await h.app.request("/founder/passkey/challenge", { method: "POST" });
    expect(res.status).toBe(403);
  });

  test("a body past 32 KiB is refused", async () => {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    passkey.attestation.attestationObject = "A".repeat(33 * 1024);
    const reply = await h.register(passkey, code);
    expect([reply.status, reply.body.error.code]).toEqual([413, "payload_too_large"]);
    expect(h.count("founder_sign_ins")).toBe(0);
  });
});

test("where the doors are not mounted each is a 404, and a sign-in is checked all the same", async () => {
  h.close();
  h = founderHarness({ doors: false });
  for (const reply of [
    await h.get("/founder/config"),
    await h.askChallenge(),
    await h.register(passkeyFor("c")),
  ])
    expect(reply.status).toBe(404);
  const org = h.turnkey.hold();
  const reply = await h.signIn(org.keys[0]!);
  expect(reply.body.error.code).toBe("sign_in_provider_changed");
});
