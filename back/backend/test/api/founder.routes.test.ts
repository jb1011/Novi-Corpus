/**
 * The founder doors as the page calls them: what the configuration says, what a body must be, who
 * may ask, and where the doors are not there at all. What the doors decide is `faceIdDoors.test.ts`,
 * `recoveryKit.test.ts` and `guardianAccounts.test.ts`.
 */
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { alertOf } from "../../src/observability/criticalAlerts";
import {
  FOUNDER_ORIGIN,
  FOUNDER_PARENT,
  FOUNDER_RP_ID,
  type FounderHarness,
  founderHarness,
  passkeyFor,
} from "../helpers/founderFakes";
import { approval, doorFailed, founderKits, kit } from "../helpers/founderKits";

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

describe("the doors of the kit and the accounts", () => {
  const WRITING = [
    ["/founder/kit/message", { addressesHash: `0x${"a".repeat(64)}` }],
    ["/founder/kit", {}],
    ["/founder/guardian-accounts/plan", {}],
  ] as const;
  const READING = ["/founder/kit", "/founder/guardian-accounts"] as const;
  const codeOf = (reply: { status: number; body: { error?: { code: string } } }) => [
    reply.status,
    reply.body.error?.code,
  ];
  /** The harness with no invitation asked for, and the kit's helpers over it. */
  function open(p: Parameters<typeof founderHarness>[0] = {}) {
    h.close();
    h = founderHarness({ invitationRequired: false, ...p });
    return founderKits(h);
  }

  test("ask for a session, and for a place on the access list", async () => {
    const k = founderKits(h);
    // The list is required here, and this wallet is not on it.
    const who = await k.ownWallet();
    for (const [token, answer] of [
      ["none", [401, "unauthorized"]],
      [who.token, [403, "access_by_invitation"]],
    ] as const) {
      for (const [path, body] of WRITING)
        expect(codeOf(await k.post({ token }, path, body)), path).toEqual(answer);
      for (const path of READING) expect(codeOf(await h.get(path, token)), path).toEqual(answer);
    }
  });

  test("the kit: none, then when it was kept, its list's hash, and how many are used", async () => {
    const k = open();
    const who = await k.ownWallet();
    const read = () => h.get("/founder/kit", who.token);
    expect(await read()).toEqual({ status: 200, body: { kept: false } });
    const keptAt = h.clock.ms;
    const { planned } = (await k.keep(who, kit(0))).body;
    const kept = { kept: true, keptAt, addressesHash: kit(0).hash, used: 1, size: 100 };
    expect(await read()).toEqual({ status: 200, body: kept });
    k.bind(planned.id, k.company(who.accountId));
    await k.plan(who);
    expect((await read()).body).toEqual({ ...kept, used: 2 });
    // Another founder has none.
    const other = await k.ownWallet();
    expect((await h.get("/founder/kit", other.token)).body).toEqual({ kept: false });
  });

  test("the message says what will be signed, in a form a wallet takes, and keeps nothing", async () => {
    const k = open();
    const who = await k.ownWallet();
    const issuedAt = k.nowSec();
    const addressesHash = kit(0).hash;
    expect(await k.post(who, "/founder/kit/message", { addressesHash })).toEqual({
      status: 200,
      body: {
        issuedAt,
        typedData: {
          domain: { name: "Novi Corpus", version: "1", chainId: 5042002 },
          types: {
            EIP712Domain: [
              { name: "name", type: "string" },
              { name: "version", type: "string" },
              { name: "chainId", type: "uint256" },
            ],
            RecoveryKit: [
              { name: "statement", type: "string" },
              { name: "account", type: "string" },
              { name: "addresses", type: "bytes32" },
              { name: "issuedAt", type: "uint256" },
            ],
          },
          primaryType: "RecoveryKit",
          message: {
            statement:
              "I keep this recovery kit for my account with Novi Corpus. It can bring my account back if I lose my sign-in.",
            account: who.accountId,
            addresses: addressesHash,
            issuedAt: String(issuedAt),
          },
        },
      },
    });
    expect(h.count("recovery_kits")).toBe(0);
  });

  test.each([
    ["with Face ID", true],
    ["without Face ID", false],
  ])(
    "%s: closed, the three that write or prepare a write say so before anything is read, and the two that read answer",
    async (_, faceId) => {
      const k = open({ faceId });
      const who = await k.ownWallet();
      expect((await k.keep(who, kit(0))).status).toBe(201);
      const plan = await k.plan(who);
      expect(plan.status).toBe(200);
      h.gate.offered = false;
      const closed = {
        status: 503,
        body: {
          error: {
            code: "guardian_accounts_closed",
            message: LEGAL_BODY_SENTENCES.guardian_accounts_closed,
          },
        },
      };
      // Nor is a body of another form looked at.
      for (const [path] of WRITING)
        for (const body of ["{", {}]) expect(await k.post(who, path, body), path).toEqual(closed);
      expect(await k.keep(who, kit(1))).toEqual(closed);
      expect((await h.get("/founder/kit", who.token)).body).toMatchObject({ kept: true });
      expect((await h.get("/founder/guardian-accounts", who.token)).body).toEqual({
        accounts: [plan.body],
      });
      h.gate.offered = true;
      expect((await k.keep(who, kit(1))).status).toBe(201);
    },
  );

  test("a body of another form is refused before a token is taken or anything is kept", async () => {
    const k = open();
    const who = await k.ownWallet();
    const good = await approval(who, kit(0), k.nowSec());
    const malformed: [string, unknown][] = [
      ["/founder/kit/message", {}],
      ["/founder/kit/message", { addressesHash: "0x12" }],
      ["/founder/kit/message", { addressesHash: `0x${"g".repeat(64)}` }],
      ["/founder/kit", "{"],
      ["/founder/kit", {}],
      ["/founder/kit", { ...good, addresses: "all" }],
      ["/founder/kit", { ...good, addresses: [7, ...good.addresses.slice(1)] }],
      ["/founder/kit", { ...good, signatures: undefined }],
      ["/founder/kit", { ...good, signatures: ["signed", ...good.signatures.slice(1)] }],
      ["/founder/kit", { ...good, issuedAt: "now" }],
      ["/founder/kit", { ...good, issuedAt: good.issuedAt + 0.5 }],
      ["/founder/kit", { ...good, signature: undefined }],
    ];
    for (const [path, body] of malformed)
      expect(codeOf(await k.post(who, path, body)), JSON.stringify(body).slice(0, 60)).toEqual([
        400,
        "validation_error",
      ]);
    expect(h.count("recovery_kits")).toBe(0);
    expect(h.linesOf("founder_door_failed")).toEqual([]);
    expect((await k.post(who, "/founder/kit", good)).status).toBe(201);
  });

  test("a failure of ours is one line with the door and what it was, never its words, and the page hears no more", async () => {
    const k = open();
    const who = await k.ownWallet();
    const good = await approval(who, kit(0), k.nowSec());
    const busy = new Database.SqliteError(`held by ${who.key.address}`, "SQLITE_BUSY");
    const fail = () => {
      throw busy;
    };
    const { founder } = h;
    founder.now = fail;
    founder.kits.current = fail;
    founder.kitBucket = fail;
    founder.planBucket = fail;
    founder.guardianAccounts.list = fail;
    const doors = {
      founder_kit_read: () => h.get("/founder/kit", who.token),
      founder_kit_message: () =>
        k.post(who, "/founder/kit/message", { addressesHash: kit(0).hash }),
      founder_kit_keep: () => k.post(who, "/founder/kit", good),
      founder_accounts_plan: () => k.plan(who),
      founder_accounts_read: () => h.get("/founder/guardian-accounts", who.token),
    };
    for (const [door, ask] of Object.entries(doors)) {
      h.lines.length = 0;
      expect(await ask(), door).toEqual({
        status: 500,
        body: { error: { code: "internal_error", message: "internal error" } },
      });
      // Another try may do: it is not critical.
      expect(h.lines, door).toEqual([
        doorFailed(door, { errorName: "SqliteError", code: "SQLITE_BUSY" }),
      ]);
    }
  });

  test("a code that is not the database's own stays out of the line", async () => {
    const k = open();
    const who = await k.ownWallet();
    h.founder.planBucket = () => {
      throw Object.assign(new TypeError("x"), { code: who.key.address, status: 418 });
    };
    expect((await k.plan(who)).status).toBe(500);
    h.founder.planBucket = () => {
      throw undefined;
    };
    expect((await k.plan(who)).status).toBe(500);
    expect(h.linesOf("founder_door_failed")).toEqual([
      doorFailed("founder_accounts_plan", { errorName: "TypeError" }),
      doorFailed("founder_accounts_plan", { errorName: "unknown" }),
    ]);
  });

  test("a rule of the tables that refuses every write is one alert, whoever tries and at whichever door", async () => {
    const k = open();
    const refuse = () =>
      h.db.exec(
        `CREATE TRIGGER stop BEFORE INSERT ON guardian_accounts
         BEGIN SELECT RAISE(ABORT, 'stop'); END`,
      );
    const [one, two] = [await k.ownWallet(), await k.ownWallet()];
    const { planned } = (await k.keep(one, kit(0))).body;
    k.bind(planned.id, k.company(one.accountId));
    refuse();
    for (let i = 0; i < 3; i += 1) expect((await k.plan(one)).status).toBe(500);
    expect((await k.keep(two, kit(1))).status).toBe(500);
    const lines = h.linesOf("founder_door_failed");
    expect(lines).toHaveLength(4);
    const alerts = lines.map(({ opslog, at, ...fields }) => alertOf(opslog as string, fields));
    for (const alert of alerts)
      expect(alert).toEqual({
        rule: "founder_door_failed",
        key: "founder_door_failed|code=SQLITE_CONSTRAINT_TRIGGER",
        detail: { code: "SQLITE_CONSTRAINT_TRIGGER" },
      });
  });

  test("a body past 32 KiB is refused, and a whole kit is well under it", async () => {
    const k = open();
    const who = await k.ownWallet();
    const good = await approval(who, kit(0), k.nowSec());
    expect(JSON.stringify(good).length).toBeLessThan(24 * 1024);
    const large = { ...good, more: "x".repeat(32 * 1024) };
    expect(codeOf(await k.post(who, "/founder/kit", large))).toEqual([413, "payload_too_large"]);
    expect(h.count("recovery_kits")).toBe(0);
  });
});

test("where the doors are not mounted each is a 404, and a sign-in is checked all the same", async () => {
  h.close();
  h = founderHarness({ doors: false, invitationRequired: false });
  const k = founderKits(h);
  const who = await k.ownWallet();
  for (const reply of [
    await h.get("/founder/config"),
    await h.askChallenge(),
    await h.register(passkeyFor("c")),
    await h.get("/founder/kit", who.token),
    await h.get("/founder/guardian-accounts", who.token),
    await k.post(who, "/founder/kit/message"),
    await k.post(who, "/founder/kit"),
    await k.plan(who),
  ])
    expect(reply.status).toBe(404);
  const org = h.turnkey.hold();
  const reply = await h.signIn(org.keys[0]!);
  expect(reply.body.error.code).toBe("sign_in_provider_changed");
});
