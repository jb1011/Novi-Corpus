/**
 * A founder's Face ID sign-up: the challenge, the passkey, and what is left when any step of it
 * fails. Turnkey is a fake in memory (`founderFakes.ts`); the database and the doors are real.
 *
 * What must hold: one passkey never makes two accounts, an invitation opens one, nobody is handed
 * a session for an account that this very post did not make, and no failure is a dead end.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FounderClient } from "../../src/adapters/turnkey/founderOrg";
import { finishSignIn } from "../../src/founder/finishSignIn";
import { CREATION_LIMIT_MS, READ_LIMIT_MS } from "../../src/founder/turnkeyLimits";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { withKeyedLock } from "../../src/payments/keyedMutex";
import { openDatabase } from "../../src/persistence/db";
import {
  FOUNDER_ORIGIN,
  type FounderHarness,
  deferred,
  founderHarness,
  newCredentialId,
  newKey,
  passkeyFor,
  turnkeyError,
} from "../helpers/founderFakes";

const MINUTE = 60_000;
/** How long after a creation left another may not follow it. */
const CREATION_WAIT = 2 * MINUTE;

let h: FounderHarness;
beforeEach(() => {
  h = founderHarness();
});
afterEach(() => {
  vi.useRealTimers();
  h.close();
});

/** A refusal's code, with its status and its fixed sentence checked. */
function refusedAs(reply: { status: number; body: { error?: { code: string; message: string } } }) {
  const code = reply.body.error?.code ?? "none";
  expect(reply.body.error?.message, code).toBe(LEGAL_BODY_SENTENCES[code]);
  return [reply.status, code];
}

/** Nothing of a founder was made or changed. */
function nothingOpened() {
  expect(h.count("accounts")).toBe(0);
  expect(h.count("auth_sessions")).toBe(0);
  expect(h.count("reserved_owner_wallets")).toBe(0);
  expect(h.count("access_list")).toBe(0);
}

describe("a whole creation", () => {
  test("a session for key 0, one ready row, four reserved wallets, key 0 alone in the account's list", async () => {
    const code = h.invite("pilot-a");
    const credentialId = newCredentialId();
    const passkey = passkeyFor(await h.challenge(code), { credentialId });
    const reply = await h.register(passkey, code, { keptOn: "this_device" });

    const org = [...h.turnkey.orgs.values()][0]!;
    const accountId = h.stores.accounts.findByCurrentWallet(org.keys[0]!.address)?.accountId;
    expect(reply).toEqual({
      status: 201,
      body: {
        token: expect.any(String),
        address: org.keys[0]!.address,
        expiresAt: Math.floor(h.clock.ms / 1000) + 3600,
        accountId,
        subOrganizationId: org.id,
      },
    });
    expect(h.turnkey.calls("createSubOrganization")).toBe(1);
    expect(org.credentialIds).toEqual([credentialId]);

    expect(h.sign_ins()).toEqual([
      expect.objectContaining({
        credential_id: credentialId,
        state: "ready",
        kept_on: "this_device",
        account_id: accountId,
        sub_organization_id: org.id,
        user_id: org.userId,
        sign_in_wallet: org.keys[0]!.address,
        released_at: null,
        login_checked_at: h.clock.ms,
        login_clean: 1,
      }),
    ]);
    expect(
      h.db
        .prepare(
          "SELECT key_index, wallet, account_id, sub_organization_id FROM reserved_owner_wallets ORDER BY key_index",
        )
        .all(),
    ).toEqual(
      [1, 2, 3, 4].map((i) => ({
        key_index: i,
        wallet: org.keys[i]!.address,
        account_id: accountId,
        sub_organization_id: org.id,
      })),
    );
    expect(h.db.prepare("SELECT account_id, wallet, proven_by FROM account_wallets").all()).toEqual(
      [{ account_id: accountId, wallet: org.keys[0]!.address, proven_by: "sign_in" }],
    );
    // The invitation is used by the account, and key 0 is on the list under its label and operator.
    expect(h.db.prepare("SELECT used_at, account_id FROM access_invites").all()).toEqual([
      { used_at: h.clock.ms, account_id: accountId },
    ]);
    expect(h.accessList.list()).toEqual([
      expect.objectContaining({
        address: org.keys[0]!.address,
        label: "pilot-a",
        addedBy: "op-a",
        addedOsUser: "os-a",
      }),
    ]);
    expect(h.count("founder_challenges")).toBe(0);
  });

  test("where no invitation is asked for, none is needed, one posted is not looked at, and nobody is put on the list", async () => {
    h.close();
    h = founderHarness({ invitationRequired: false });
    const first = await h.register(passkeyFor(await h.challenge()));
    const second = await h.register(passkeyFor(await h.challenge("no-such-code")), "no-such-code");
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(h.count("access_list")).toBe(0);
    expect(h.sign_ins().map((row) => row.invite_hash)).toEqual([null, null]);
  });

  test("Turnkey is given a random label for a name: nothing of the founder, the passkey or the invitation", async () => {
    const labels: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const code = h.invite("pilot-a");
      const credentialId = newCredentialId();
      const passkey = {
        ...passkeyFor(await h.challenge(code), { credentialId }),
        authenticatorName: "Marie Dupont's phone",
      };
      expect((await h.register(passkey, code)).status).toBe(201);
      const label = h.turnkey.names.at(-1)!;
      for (const told of [credentialId, code, "pilot-a", "Marie", String(h.clock.ms)])
        expect(label).not.toContain(told);
      const hash = h.db.prepare("SELECT code_hash FROM access_invites").pluck().get() as string;
      expect(hash).not.toContain(label);
      labels.push(label);
    }
    expect(labels[0]).toMatch(/^[0-9a-f]{16,}$/);
    expect(labels[0]).not.toBe(labels[1]);
  });

  test("no line of it carries an address, a passkey's id, a challenge, or the invitation or its hash", async () => {
    const { invitation, passkey, org } = await h.signUp();
    const hash = h.db.prepare("SELECT code_hash FROM access_invites").pluck().get() as string;
    const text = JSON.stringify(h.lines).toLowerCase();
    for (const told of [
      org.keys[0]!.address,
      org.keys[1]!.address,
      passkey.attestation.credentialId,
      passkey.challenge,
      invitation,
      hash,
    ])
      expect(text).not.toContain(told.toLowerCase());
  });
});

describe("the challenge door", () => {
  test("gives a challenge bound to the invitation, for ten minutes, and never in the passkeys' own table", async () => {
    const code = h.invite();
    const { status, body } = await h.askChallenge(code);
    expect({ status, body }).toEqual({
      status: 200,
      body: { challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), rpId: "app.example.com" },
    });
    const hash = h.db.prepare("SELECT code_hash FROM access_invites").pluck().get();
    expect(h.db.prepare("SELECT * FROM founder_challenges").all()).toEqual([
      {
        challenge: body.challenge,
        bound_to: `invite:${hash}`,
        issued_at: h.clock.ms,
        expires_at: h.clock.ms + 10 * MINUTE,
      },
    ]);
    expect(h.count("webauthn_challenges")).toBe(0);
  });

  test("no invitation, one nobody made, and a used one are refused", async () => {
    expect(refusedAs(await h.askChallenge())).toEqual([403, "invite_required"]);
    expect(refusedAs(await h.askChallenge("no-such-code"))).toEqual([403, "invite_required"]);
    const { invitation } = await h.signUp();
    expect(refusedAs(await h.askChallenge(invitation))).toEqual([403, "invite_used"]);
    expect(h.count("founder_challenges")).toBe(0);
  });

  test("a code pasted with spaces around it is the code", async () => {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(` ${code}\n`));
    expect((await h.register(passkey, `${code} `)).status).toBe(201);
  });

  test("ten a minute from one client address, and another address is not held back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const code = h.invite();
    for (let i = 0; i < 10; i += 1)
      expect((await h.askChallenge(code, "198.51.100.7")).status).toBe(200);
    expect(refusedAs(await h.askChallenge(code, "198.51.100.7"))).toEqual([429, "rate_limited"]);
    expect((await h.askChallenge(code, "198.51.100.8")).status).toBe(200);
    vi.setSystemTime(Date.now() + 6_100);
    expect((await h.askChallenge(code, "198.51.100.7")).status).toBe(200);
  });

  test("where Face ID is not configured both doors say so, and nothing is kept", async () => {
    h.close();
    h = founderHarness({ faceId: false });
    const code = h.invite();
    expect(refusedAs(await h.askChallenge(code))).toEqual([404, "face_id_not_offered"]);
    expect(refusedAs(await h.register(passkeyFor("c"), code))).toEqual([
      404,
      "face_id_not_offered",
    ]);
    expect(h.count("founder_challenges")).toBe(0);
  });
});

describe("a passkey that is not accepted", () => {
  /** Refused, Turnkey not asked, no row, and the invitation still free. */
  async function expectRefused(passkey: unknown, code: string, why = "passkey_not_accepted") {
    const status = why === "passkey_not_accepted" ? 400 : 403;
    expect(refusedAs(await h.register(passkey, code))).toEqual([status, why]);
    expect(h.turnkey.asked).toEqual([]);
    expect(h.sign_ins()).toEqual([]);
    nothingOpened();
  }

  test("a challenge nobody was given, one taken before, one past ten minutes, one of another invitation", async () => {
    const code = h.invite();
    await expectRefused(passkeyFor("made-up"), code);
    const other = h.invite();
    await expectRefused(passkeyFor(await h.challenge(other)), code);
    const late = await h.challenge(code);
    h.clock.ms += 10 * MINUTE;
    await expectRefused(passkeyFor(late), code);
    const { passkey } = await h.signUp();
    const replay = passkeyFor(passkey.challenge);
    expect(refusedAs(await h.register(replay, h.invite()))).toEqual([400, "passkey_not_accepted"]);
    expect(h.turnkey.calls("createSubOrganization")).toBe(1);
  });

  test("client data of another challenge, type or origin, from inside another site's page, or that is no client data", async () => {
    const code = h.invite();
    for (const client of [
      { challenge: "another" },
      { type: "webauthn.get" },
      { origin: "https://evil.example" },
      // The very host, on another port and by another scheme: the older check lets both through.
      { origin: "https://app.example.com:8443" },
      { origin: "http://app.example.com" },
      { crossOrigin: true },
      { crossOrigin: "true" },
    ])
      await expectRefused(passkeyFor(await h.challenge(code), { client }), code);
    for (const text of ["not json", "null", "[]"]) {
      const passkey = passkeyFor(await h.challenge(code));
      passkey.attestation.clientDataJson = Buffer.from(text).toString("base64url");
      await expectRefused(passkey, code);
    }
  });

  test("an id that is not base64, in either alphabet", async () => {
    const code = h.invite();
    for (const credentialId of ["not an id", "####", "=", "a"])
      await expectRefused(passkeyFor(await h.challenge(code), { credentialId }), code);
  });

  test("the invitation is looked at again: none, one nobody made, one used since the challenge", async () => {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    expect(refusedAs(await h.register(passkey))).toEqual([403, "invite_required"]);
    await expectRefused(passkey, "no-such-code", "invite_required");
    const another = passkeyFor(await h.challenge(code));
    expect((await h.register(passkey, code)).status).toBe(201);
    const asked = h.turnkey.asked.length;
    expect(refusedAs(await h.register(another, code))).toEqual([403, "invite_used"]);
    expect(h.turnkey.asked).toHaveLength(asked);
    expect(h.sign_ins()).toHaveLength(1);
  });

  test("another passkey while the first is on its way", async () => {
    const code = h.invite();
    const [first, second] = [
      passkeyFor(await h.challenge(code)),
      passkeyFor(await h.challenge(code)),
    ];
    h.turnkey.down();
    expect(refusedAs(await h.register(first, code))).toEqual([503, "sign_in_check_unavailable"]);
    const asked = h.turnkey.asked.length;
    expect(refusedAs(await h.register(second, code))).toEqual([409, "sign_in_not_finished"]);
    expect(h.turnkey.asked).toHaveLength(asked);
    expect(h.sign_ins()).toHaveLength(1);
  });

  test("a network out of new accounts: before the challenge is taken, and one line that names nobody", async () => {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    h.limiter.take = () => false;
    expect(refusedAs(await h.register(passkey, code))).toEqual([429, "rate_limited"]);
    expect(h.linesOf("new_account_limited")).toEqual([
      { opslog: "new_account_limited", at: expect.any(String) },
    ]);
    expect(h.turnkey.asked).toEqual([]);
    h.limiter.take = () => true;
    expect((await h.register(passkey, code)).status).toBe(201);
  });

  test("refused by Turnkey: the invitation is free at once, and the same founder makes a new one", async () => {
    const code = h.invite();
    h.turnkey.over.createSubOrganization = async () => {
      throw turnkeyError(3, "bad attestation of credential-xyz");
    };
    const reply = await h.register(passkeyFor(await h.challenge(code)), code);
    expect(refusedAs(reply)).toEqual([400, "passkey_not_accepted"]);
    expect(h.sign_ins()).toEqual([]);
    expect(JSON.stringify(h.lines)).not.toContain("credential-xyz");
    h.turnkey.up();
    expect((await h.register(passkeyFor(await h.challenge(code)), code)).status).toBe(201);
  });
});

describe("an account Turnkey makes that something else opens too", () => {
  test("is handed to nobody, and says so in one critical line: the reasons, and the account under a name that shapes no alert", async () => {
    h.turnkey.defaults.features = ["FEATURE_NAME_SMS_AUTH"];
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    expect(refusedAs(await h.register(passkey, code))).toEqual([503, "sign_in_check_unavailable"]);
    nothingOpened();
    expect(h.sign_ins()).toEqual([expect.objectContaining({ state: "noted" })]);
    const [id] = h.turnkey.orgs.keys();
    expect(h.linesOf("founder_account_not_clean")).toEqual([
      {
        opslog: "founder_account_not_clean",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        reasons: ["login_feature_on"],
        madeOrganizationId: id,
      },
    ]);
    expect(h.linesOf("founder_check_unavailable")).toEqual([
      expect.objectContaining({ level: "warn", subOrganizationId: id }),
    ]);
  });
});

describe("one passkey, one account", () => {
  test("two spellings of one id are one row", async () => {
    const bytes = Buffer.from([0xfb, 0xff, 0xfe, 0x01, 0x02, 0x03, 0x04]);
    const spellings = [bytes.toString("base64"), bytes.toString("base64url")];
    expect(spellings[0]).not.toBe(spellings[1]);
    const code = h.invite();
    const first = await h.register(
      passkeyFor(await h.challenge(code), { credentialId: spellings[0]! }),
      code,
    );
    expect(first.status).toBe(201);
    expect(h.sign_ins()[0]?.credential_id).toBe(spellings[1]);
    expect([...h.turnkey.orgs.values()][0]?.credentialIds).toEqual([spellings[1]]);
    const next = h.invite();
    const again = passkeyFor(await h.challenge(next), { credentialId: spellings[1]! });
    expect(refusedAs(await h.register(again, next))).toEqual([409, "sign_in_exists"]);
    expect(h.sign_ins()).toHaveLength(1);
  });

  test("Turnkey may write the id back in another spelling: the sign-up ends, and one whose answer was lost is found and finished", async () => {
    h.turnkey.spelling.of = (id) => Buffer.from(id, "base64url").toString("base64");
    const { passkey } = await h.signUp();
    expect(h.turnkey.spelling.of(passkey.attestation.credentialId)).not.toBe(
      passkey.attestation.credentialId,
    );
    expect(h.sign_ins()[0]).toMatchObject({
      credential_id: passkey.attestation.credentialId,
      state: "ready",
    });

    const code = h.invite();
    const second = passkeyFor(await h.challenge(code));
    h.turnkey.loseAnswer();
    expect((await h.register(second, code)).status).toBe(503);
    h.clock.ms += 3 * MINUTE;
    expect(refusedAs(await h.register(second, code))).toEqual([409, "sign_in_exists"]);
    const org = [...h.turnkey.orgs.values()].at(-1)!;
    const reply = await h.signIn(org.keys[0]!, { subOrganizationId: org.id });
    expect(reply.status).toBe(200);
    expect(h.sign_ins().map((row) => row.state)).toEqual(["ready", "ready"]);
  });

  test("two posts of one passkey at the same time: one creation, one session", async () => {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    const replies = await Promise.all([h.register(passkey, code), h.register(passkey, code)]);
    expect(replies.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(refusedAs(replies.find((r) => r.status === 409)!)).toEqual([409, "sign_in_exists"]);
    expect(h.turnkey.calls("createSubOrganization")).toBe(1);
    expect(h.count("auth_sessions")).toBe(1);
  });

  test("two posts of one passkey in two spellings at the same time: one creation", async () => {
    const bytes = Buffer.from([0xfb, 0xff, 0xfe, 0x01, 0x02, 0x03, 0x04]);
    const code = h.invite();
    const challenge = await h.challenge(code);
    const replies = await Promise.all(
      (["base64", "base64url"] as const).map((form) =>
        h.register(passkeyFor(challenge, { credentialId: bytes.toString(form) }), code),
      ),
    );
    expect(replies.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(h.turnkey.calls("createSubOrganization")).toBe(1);
  });

  test("two passkeys with one invitation at the same time: one account", async () => {
    const code = h.invite();
    const [one, two] = [passkeyFor(await h.challenge(code)), passkeyFor(await h.challenge(code))];
    const replies = await Promise.all([h.register(one, code), h.register(two, code)]);
    expect(replies.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(h.count("accounts")).toBe(1);
    expect(h.turnkey.orgs.size).toBe(1);
  });

  test("an account Turnkey already holds for the passkey hands out nothing, whatever it holds", async () => {
    const accounts: Parameters<typeof h.turnkey.hold>[0][] = [
      {},
      { email: "somebody@example.com" },
    ];
    for (const more of accounts) {
      const org = h.turnkey.hold(more);
      const code = h.invite();
      const passkey = passkeyFor(await h.challenge(code), { credentialId: org.credentialIds[0]! });
      expect(refusedAs(await h.register(passkey, code))).toEqual([409, "sign_in_exists"]);
    }
    expect(h.turnkey.calls("createSubOrganization")).toBe(0);
    nothingOpened();
  });

  test("a filter that names an account without the passkey is no answer: nothing is made or handed out", async () => {
    const org = h.turnkey.hold();
    h.turnkey.over.getSubOrgIds = async () => ({ organizationIds: [org.id] });
    const code = h.invite();
    const reply = await h.register(passkeyFor(await h.challenge(code)), code);
    expect(refusedAs(reply)).toEqual([503, "sign_in_check_unavailable"]);
    expect(h.turnkey.calls("createSubOrganization")).toBe(0);
    expect(h.sign_ins()).toEqual([expect.objectContaining({ state: "noted" })]);
    nothingOpened();
  });
});

describe("the same post again", () => {
  /** A post whose creation left and was not answered: Turnkey may have made the account, or not. */
  async function answerLost() {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    h.turnkey.over.createSubOrganization = async () => {
      throw new TypeError(`fetch failed for ${passkey.attestation.credentialId}`);
    };
    expect(refusedAs(await h.register(passkey, code))).toEqual([503, "sign_in_check_unavailable"]);
    h.turnkey.up();
    return { code, passkey };
  }

  test("Turnkey's answer was lost before it made anything: at one minute nothing is sent, at three the post again makes the account", async () => {
    const { code, passkey } = await answerLost();
    const sentAt = h.clock.ms;
    expect(h.sign_ins()).toEqual([
      expect.objectContaining({ state: "noted", released_at: null, creation_sent_at: sentAt }),
    ]);
    expect(JSON.stringify(h.lines)).not.toContain(passkey.attestation.credentialId);
    for (const wait of [MINUTE, CREATION_WAIT - 1]) {
      h.clock.ms = sentAt + wait;
      expect(refusedAs(await h.register(passkey, code))).toEqual([
        503,
        "sign_in_check_unavailable",
      ]);
    }
    expect(h.turnkey.calls("createSubOrganization")).toBe(1);
    expect(h.sign_ins()[0]?.creation_sent_at).toBe(sentAt);
    h.clock.ms = sentAt + 3 * MINUTE;
    expect((await h.register(passkey, code)).status).toBe(201);
    expect(h.sign_ins()[0]).toMatchObject({ state: "ready", creation_sent_at: h.clock.ms });
  });

  test("the account shows up while the post waits: it is never made twice", async () => {
    const { code, passkey } = await answerLost();
    // Made all the same, and the filter does not show it yet.
    const org = h.turnkey.hold({ credentialIds: [passkey.attestation.credentialId] });
    h.turnkey.blind();
    h.clock.ms += MINUTE;
    expect(refusedAs(await h.register(passkey, code))).toEqual([503, "sign_in_check_unavailable"]);
    h.turnkey.up();
    h.clock.ms += 2 * MINUTE;
    expect(refusedAs(await h.register(passkey, code))).toEqual([409, "sign_in_exists"]);
    expect(h.turnkey.calls("createSubOrganization")).toBe(1);
    expect((await h.signIn(org.keys[0]!, { subOrganizationId: org.id })).status).toBe(200);
  });

  test("an answer the finder began to give before the two minutes were over does not count", async () => {
    const { code, passkey } = await answerLost();
    h.clock.ms += CREATION_WAIT - 1;
    h.turnkey.over.getSubOrgIds = async () => {
      h.clock.ms += 5_000;
      return { organizationIds: [] };
    };
    expect(refusedAs(await h.register(passkey, code))).toEqual([503, "sign_in_check_unavailable"]);
    expect(h.turnkey.calls("createSubOrganization")).toBe(1);
  });

  test("when a creation leaves is written before it leaves, and none leaves without it", async () => {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    const { signIns } = h.founder;
    const seen: unknown[] = [];
    h.turnkey.over.createSubOrganization = async () => {
      seen.push(h.db.prepare("SELECT creation_sent_at FROM founder_sign_ins").pluck().get());
      throw new TypeError("fetch failed");
    };
    h.founder.signIns = Object.assign(Object.create(signIns), { creationSent: () => false });
    expect(refusedAs(await h.register(passkey, code))).toEqual([503, "sign_in_check_unavailable"]);
    expect(seen).toEqual([]);
    h.founder.signIns = signIns;
    await h.register(passkey, code);
    expect(seen).toEqual([h.clock.ms]);
  });

  test("the server stops while the creation is on its way: the one that comes back sends no other", async () => {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    const { credentialId } = passkey.attestation;
    const creation = h.turnkey.holdCreation();
    const cut = h.register(passkey, code);
    await creation.called;
    h.turnkey.up();

    // New modules: no lock, no limiter and no promise of the first one is known to the second.
    vi.resetModules();
    const again = await import("../helpers/founderFakes");
    const next = again.founderHarness({ after: h });
    expect(refusedAs(await next.register(passkey, code))).toEqual([
      503,
      "sign_in_check_unavailable",
    ]);
    expect(h.turnkey.calls("createSubOrganization")).toBe(1);
    // What the first one sent was made, and the filter shows it at last.
    const org = h.turnkey.hold({ credentialIds: [credentialId] });
    h.clock.ms += 3 * MINUTE;
    expect(refusedAs(await next.register(passkey, code))).toEqual([409, "sign_in_exists"]);
    expect((await next.signIn(org.keys[0]!, { subOrganizationId: org.id })).status).toBe(200);
    expect(h.turnkey.calls("createSubOrganization")).toBe(1);
    expect(h.count("accounts")).toBe(1);
    creation.fail(new TypeError("fetch failed"));
    await cut;
  });

  test.each([
    ["nobody posted before", false],
    ["whose last creation was not answered", true],
  ])(
    "two servers on one database, a passkey %s: both are told there is no account, and one creation leaves",
    async (_name, lost) => {
      let code = h.invite();
      let passkey = passkeyFor(await h.challenge(code));
      if (lost) {
        ({ code, passkey } = await answerLost());
        h.clock.ms += 3 * MINUTE;
      }
      const before = h.turnkey.calls("createSubOrganization");
      vi.resetModules();
      const other = (await import("../helpers/founderFakes")).founderHarness({ after: h });
      const told = deferred<{ organizationIds: string[] }>();
      const asking = [deferred<void>(), deferred<void>()];
      let asked = 0;
      h.turnkey.over.getSubOrgIds = () => {
        asking[asked]?.resolve();
        asked += 1;
        return told.promise;
      };
      const first = h.register(passkey, code);
      await asking[0]!.promise;
      const second = other.register(passkey, code);
      await asking[1]!.promise;
      told.resolve({ organizationIds: [] });
      const replies = await Promise.all([first, second]);
      expect(replies.map((r) => r.status).sort()).toEqual([201, 503]);
      expect(refusedAs(replies.find((r) => r.status === 503)!)).toEqual([
        503,
        "sign_in_check_unavailable",
      ]);
      expect(h.turnkey.calls("createSubOrganization")).toBe(before + 1);
      expect(h.turnkey.orgs.size).toBe(1);
      expect(h.sign_ins()).toEqual([expect.objectContaining({ state: "ready" })]);
      expect(h.count("accounts")).toBe(1);
    },
  );

  test("refused by Turnkey after a lost answer: the sign-up is kept, the invitation held, and the first account is still the founder's", async () => {
    const { code, passkey } = await answerLost();
    // Made all the same, and the filter does not show it: Turnkey takes no second one.
    const org = h.turnkey.hold({ credentialIds: [passkey.attestation.credentialId] });
    h.turnkey.blind();
    h.turnkey.over.createSubOrganization = async () => {
      throw turnkeyError(3, `taken: ${passkey.attestation.credentialId}`);
    };
    h.clock.ms += 3 * MINUTE;
    const sentAt = h.clock.ms;
    h.lines.length = 0;
    expect(refusedAs(await h.register(passkey, code))).toEqual([503, "sign_in_check_unavailable"]);
    expect(h.turnkey.calls("createSubOrganization")).toBe(2);
    expect(h.sign_ins()).toEqual([
      expect.objectContaining({ state: "noted", released_at: null, creation_sent_at: sentAt }),
    ]);
    expect(h.linesOf("founder_check_unavailable")).toHaveLength(1);
    expect(h.linesOf("founder_passkey_refused")).toEqual([]);
    expect(JSON.stringify(h.lines)).not.toContain(passkey.attestation.credentialId);
    h.turnkey.up();
    expect(refusedAs(await h.askChallenge(code))).toEqual([409, "sign_in_not_finished"]);
    expect((await h.signIn(org.keys[0]!, { subOrganizationId: org.id })).status).toBe(200);
    expect(h.sign_ins()).toEqual([expect.objectContaining({ state: "ready" })]);
  });

  test("refused by Turnkey after a lost answer that made nothing: ten minutes later the invitation is free", async () => {
    const { code, passkey } = await answerLost();
    h.clock.ms += 3 * MINUTE;
    h.turnkey.over.createSubOrganization = async () => {
      throw turnkeyError(3, "bad attestation");
    };
    await h.register(passkey, code);
    h.turnkey.up();
    h.clock.ms += 10 * MINUTE - 1;
    expect(refusedAs(await h.askChallenge(code))).toEqual([409, "sign_in_not_finished"]);
    h.clock.ms += 1;
    const next = passkeyFor(await h.challenge(code));
    expect((await h.register(next, code)).status).toBe(201);
  });

  test("takes a token of the challenge door's bucket, and with none left nothing changes", async () => {
    const { code, passkey } = await answerLost();
    h.clock.ms += 11 * MINUTE;
    await h.challenge(code);
    const ip = "198.51.100.7";
    for (let i = 0; i < 10; i += 1) await h.askChallenge(code, ip);
    const [before, asked] = [h.sign_ins(), h.turnkey.asked.length];
    expect(before[0]?.released_at).toBe(h.clock.ms);
    expect(refusedAs(await h.register(passkey, code, { ip }))).toEqual([429, "rate_limited"]);
    expect(h.sign_ins()).toEqual(before);
    expect(h.turnkey.asked).toHaveLength(asked);
    // The first post of a passkey takes none: it has the new accounts' limiter.
    const first = passkeyFor(await h.challenge(code));
    expect((await h.register(first, code, { ip })).status).toBe(201);
  });

  test("it carries the row's own challenge, in the post and in the client data", async () => {
    const code = h.invite();
    const challenge = await h.challenge(code);
    const credentialId = newCredentialId();
    h.turnkey.down();
    await h.register(passkeyFor(challenge, { credentialId }), code);
    h.turnkey.up();
    const asked = h.turnkey.asked.length;
    const other = await h.challenge(h.invite());
    for (const passkey of [
      passkeyFor(other, { credentialId }),
      passkeyFor(challenge, { credentialId, client: { challenge: other } }),
      passkeyFor(challenge, { credentialId, client: { origin: "https://evil.example" } }),
      // The client data is the row's own, and the challenge posted beside it is not.
      { ...passkeyFor(challenge, { credentialId }), challenge: other },
    ])
      expect(refusedAs(await h.register(passkey, code))).toEqual([400, "passkey_not_accepted"]);
    expect(h.turnkey.asked).toHaveLength(asked);
    expect((await h.register(passkeyFor(challenge, { credentialId }), code)).status).toBe(201);
  });

  test("our own write fails: the row stays noted, the invitation held and not used, no session; the post again hands out nothing", async () => {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    const add = h.founder.accessList;
    h.founder.accessList = {
      find: () => undefined,
      add: () => {
        throw new Error("disk full");
      },
    };
    expect(refusedAs(await h.register(passkey, code))).toEqual([503, "sign_in_check_unavailable"]);
    nothingOpened();
    expect(h.sign_ins()).toEqual([
      expect.objectContaining({ state: "noted", released_at: null, account_id: null }),
    ]);
    expect(h.db.prepare("SELECT used_at FROM access_invites").pluck().all()).toEqual([null]);
    const org = [...h.turnkey.orgs.values()][0]!;
    expect(h.linesOf("founder_sign_in_unfinished")).toEqual([
      expect.objectContaining({ level: "warn", subOrganizationId: org.id }),
    ]);
    h.founder.accessList = add;
    expect(refusedAs(await h.register(passkey, code))).toEqual([409, "sign_in_exists"]);
    nothingOpened();
    // Their next sign-in finishes it, with the one account Turnkey made.
    const signedIn = await h.signIn(org.keys[0]!, { subOrganizationId: org.id });
    expect(signedIn.status).toBe(200);
    expect(h.sign_ins()).toEqual([expect.objectContaining({ state: "ready" })]);
    expect(h.count("reserved_owner_wallets")).toBe(4);
    expect(h.accessList.isListed(org.keys[0]!.address)).toBe(true);
    expect(h.turnkey.calls("createSubOrganization")).toBe(1);
  });
});

describe("an invitation whose page was closed", () => {
  /** A post that ended before Turnkey made anything. */
  async function closedBeforeTheAccount() {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    h.turnkey.over.createSubOrganization = async () => {
      throw new TypeError("fetch failed");
    };
    await h.register(passkey, code);
    h.turnkey.up();
    return { code, passkey };
  }

  /** What a page that opens the invitation is answered when `meanwhile` happens after it saw who
   *  holds it, while it waits for that passkey's turn; and how often Turnkey was asked since. */
  async function openedMeanwhile(code: string, credentialId: string, meanwhile: () => void) {
    const [held, begun, looked] = [deferred<void>(), deferred<void>(), deferred<void>()];
    const turn = withKeyedLock(`founder-credential:${credentialId}`, () => {
      begun.resolve();
      return held.promise;
    });
    await begun.promise;
    const { signIns } = h.founder;
    const holderOf = signIns.holderOf.bind(signIns);
    vi.spyOn(signIns, "holderOf").mockImplementationOnce((inviteHash) => {
      looked.resolve();
      return holderOf(inviteHash);
    });
    const opened = h.askChallenge(code);
    await looked.promise;
    meanwhile();
    const asked = h.turnkey.asked.length;
    held.resolve();
    await turn;
    const reply = refusedAs(await opened);
    return { reply, asked: h.turnkey.asked.length - asked };
  }

  test("at nine minutes it is held; at eleven a new passkey takes it over", async () => {
    const { code } = await closedBeforeTheAccount();
    h.clock.ms += 10 * MINUTE - 1;
    const asked = h.turnkey.asked.length;
    expect(refusedAs(await h.askChallenge(code))).toEqual([409, "sign_in_not_finished"]);
    expect(h.turnkey.asked).toHaveLength(asked);
    h.clock.ms += 1;
    const passkey = passkeyFor(await h.challenge(code));
    expect(h.linesOf("founder_invite_released")).toHaveLength(1);
    expect(h.sign_ins()[0]).toMatchObject({ state: "noted", released_at: h.clock.ms });
    expect((await h.register(passkey, code)).status).toBe(201);
    expect(h.linesOf("founder_invite_released")).toHaveLength(1);
  });

  test("the ten minutes count from the last creation sent: a second one holds the invitation again", async () => {
    const { code, passkey } = await closedBeforeTheAccount();
    h.clock.ms += 11 * MINUTE;
    await h.challenge(code);
    // The first passkey takes the invitation back, and its second creation is lost too.
    h.turnkey.over.createSubOrganization = async () => {
      throw new TypeError("fetch failed");
    };
    await h.register(passkey, code);
    h.turnkey.up();
    expect(h.turnkey.calls("createSubOrganization")).toBe(2);
    const sentAt = h.clock.ms;
    for (const wait of [1_000, 10 * MINUTE - 1]) {
      h.clock.ms = sentAt + wait;
      const asked = h.turnkey.asked.length;
      expect(refusedAs(await h.askChallenge(code))).toEqual([409, "sign_in_not_finished"]);
      expect(h.sign_ins()[0]?.released_at).toBeNull();
      expect(h.turnkey.asked).toHaveLength(asked);
    }
    h.clock.ms = sentAt + 10 * MINUTE;
    expect((await h.askChallenge(code)).status).toBe(200);
  });

  test("a creation sent while the page waits its turn counts too", async () => {
    const { code, passkey } = await closedBeforeTheAccount();
    h.clock.ms += 11 * MINUTE;
    const { credentialId } = passkey.attestation;
    const { reply, asked } = await openedMeanwhile(code, credentialId, () => {
      const { creationSentAt } = h.founder.signIns.find(credentialId)!;
      expect(h.founder.signIns.creationSent(credentialId, h.clock.ms, creationSentAt)).toBe(true);
    });
    expect(reply).toEqual([409, "sign_in_not_finished"]);
    expect(h.sign_ins()[0]?.released_at).toBeNull();
    expect(asked).toBe(0);
  });

  describe("with two servers, each on its own connection to one database file", () => {
    let dir: string;
    let other: FounderHarness;
    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), "two-servers-"));
      const file = join(dir, "legalbody.db");
      const { clock, turnkey } = h;
      h.close();
      h = founderHarness({ after: { db: openDatabase(file), clock, turnkey } });
      // New modules: neither knows a lock of the other.
      vi.resetModules();
      const again = await import("../helpers/founderFakes");
      other = again.founderHarness({ after: { db: openDatabase(file), clock, turnkey } });
    });
    afterEach(() => {
      other.close();
      rmSync(dir, { recursive: true, force: true });
    });

    /** The next question to Turnkey's filter waits for the test; those after it do not. */
    function holdNextAnswer() {
      const [asked, answer] = [deferred<void>(), deferred<{ organizationIds: string[] }>()];
      h.turnkey.over.getSubOrgIds = () => {
        h.turnkey.over.getSubOrgIds = undefined;
        asked.resolve();
        return answer.promise;
      };
      return { asked: asked.promise, none: () => answer.resolve({ organizationIds: [] }) };
    }

    test("a creation that leaves from one while the other asks Turnkey about the invitation holds it: the first passkey has its account, and no other takes its place", async () => {
      const { code, passkey } = await closedBeforeTheAccount();
      h.clock.ms += 11 * MINUTE;
      const question = holdNextAnswer();
      const opened = other.askChallenge(code);
      await question.asked;
      const creation = h.turnkey.holdCreation();
      const posted = h.register(passkey, code);
      await creation.called;
      question.none();
      expect(refusedAs(await opened)).toEqual([409, "sign_in_not_finished"]);
      expect(h.sign_ins()).toMatchObject([{ state: "noted", released_at: null }]);
      await creation.finish();
      expect((await posted).status).toBe(201);
      expect(h.sign_ins()).toMatchObject([{ state: "ready", released_at: null }]);
      expect([h.turnkey.orgs.size, h.count("accounts")]).toEqual([1, 1]);
    });

    test("an invitation the other releases while this one asks Turnkey about the passkey: no creation leaves for it", async () => {
      const { code, passkey } = await closedBeforeTheAccount();
      h.clock.ms += 11 * MINUTE;
      const question = holdNextAnswer();
      const posted = h.register(passkey, code);
      await question.asked;
      const next = passkeyFor(await other.challenge(code));
      question.none();
      const before = h.turnkey.calls("createSubOrganization");
      expect(refusedAs(await posted)).toEqual([503, "sign_in_check_unavailable"]);
      expect(h.turnkey.calls("createSubOrganization")).toBe(before);
      // The invitation is the next passkey's, and the first one hears so.
      expect((await other.register(next, code)).status).toBe(201);
      expect(refusedAs(await h.register(passkey, code))).toEqual([403, "invite_used"]);
      expect([h.turnkey.orgs.size, h.count("accounts")]).toEqual([1, 1]);
    });
  });

  test("a post for which no creation ever left holds it for ten minutes as well", async () => {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    h.turnkey.down();
    expect((await h.register(passkey, code)).status).toBe(503);
    h.turnkey.up();
    expect(h.sign_ins()[0]).toMatchObject({ state: "noted", creation_sent_at: null });
    h.clock.ms += 10 * MINUTE - 1;
    const asked = h.turnkey.asked.length;
    expect(refusedAs(await h.askChallenge(code))).toEqual([409, "sign_in_not_finished"]);
    expect(h.turnkey.asked).toHaveLength(asked);
    h.clock.ms += 1;
    expect((await h.askChallenge(code)).status).toBe(200);
  });

  test("not when Turnkey holds the first passkey", async () => {
    const { code, passkey } = await closedBeforeTheAccount();
    h.turnkey.hold({ credentialIds: [passkey.attestation.credentialId] });
    h.clock.ms += 11 * MINUTE;
    expect(refusedAs(await h.askChallenge(code))).toEqual([409, "sign_in_exists"]);
    expect(h.sign_ins()[0]?.released_at).toBeNull();
    expect(h.count("founder_challenges")).toBe(0);
    expect(h.linesOf("founder_invite_released")).toEqual([]);
  });

  test("not when Turnkey cannot be asked", async () => {
    const { code } = await closedBeforeTheAccount();
    h.turnkey.down();
    h.clock.ms += 11 * MINUTE;
    expect(refusedAs(await h.askChallenge(code))).toEqual([503, "sign_in_check_unavailable"]);
    expect(h.sign_ins()[0]?.released_at).toBeNull();
    expect(h.count("founder_challenges")).toBe(0);
  });

  test("two pages that open it at once: it is released once, and both may try", async () => {
    const { code } = await closedBeforeTheAccount();
    h.clock.ms += 11 * MINUTE;
    const asked = h.turnkey.asked.length;
    const replies = await Promise.all([h.askChallenge(code), h.askChallenge(code)]);
    expect(replies.map((r) => r.status)).toEqual([200, 200]);
    expect(h.linesOf("founder_invite_released")).toHaveLength(1);
    expect(h.turnkey.asked).toHaveLength(asked + 1);
  });

  test("the first passkey is finished while a page waits its turn: the invitation is used, and Turnkey is not asked", async () => {
    const { code, passkey } = await closedBeforeTheAccount();
    h.clock.ms += 11 * MINUTE;
    const { credentialId } = passkey.attestation;
    const { reply, asked } = await openedMeanwhile(code, credentialId, () => {
      const org = h.turnkey.hold({ credentialIds: [credentialId] });
      finishSignIn(h.founder, { credentialId }, asRead(org));
    });
    expect(reply).toEqual([403, "invite_used"]);
    expect(asked).toBe(0);
  });

  test("a released row whose invitation was used, though no row holds it, cannot have it back", async () => {
    const { code, passkey } = await closedBeforeTheAccount();
    h.clock.ms += 11 * MINUTE;
    await h.challenge(code);
    const opened = h.stores.accounts.openForSignIn(newKey().address, h.clock.ms);
    if ("refused" in opened) throw new Error("refused");
    h.db
      .prepare("UPDATE access_invites SET used_at = ?, account_id = ?")
      .run(h.clock.ms, opened.account.accountId);
    const asked = h.turnkey.asked.length;
    expect(refusedAs(await h.register(passkey, code))).toEqual([403, "invite_used"]);
    expect(h.turnkey.asked).toHaveLength(asked);
  });

  test("the first passkey posted again after the release takes the invitation back, unless another holds or used it", async () => {
    const { code, passkey } = await closedBeforeTheAccount();
    h.clock.ms += 11 * MINUTE;
    const second = passkeyFor(await h.challenge(code));
    const third = passkeyFor(await h.challenge(code));
    // Another passkey holds it, and Turnkey is out for both.
    h.turnkey.down();
    await h.register(second, code);
    const asked = h.turnkey.asked.length;
    expect(refusedAs(await h.register(passkey, code))).toEqual([403, "invite_used"]);
    expect(h.turnkey.asked).toHaveLength(asked);
    h.turnkey.up();
    // The second one used it.
    expect((await h.register(second, code)).status).toBe(201);
    expect(refusedAs(await h.register(passkey, code))).toEqual([403, "invite_used"]);
    expect(refusedAs(await h.register(third, code))).toEqual([403, "invite_used"]);
    expect(h.turnkey.orgs.size).toBe(1);

    const alone = await closedBeforeTheAccount();
    h.clock.ms += 11 * MINUTE;
    await h.challenge(alone.code);
    expect((await h.register(alone.passkey, alone.code)).status).toBe(201);
  });
});

/** An organization of the fake as the reads answer it. */
const asRead = (org: ReturnType<FounderHarness["turnkey"]["hold"]>) => ({
  subOrganizationId: org.id,
  userId: org.userId,
  walletId: `${org.id}-wallet`,
  keys: org.keys.map((key) => key.address),
  credentialIds: org.credentialIds,
  keysKnownOutside: org.exported,
});

describe("the one transaction that finishes a sign-in", () => {
  /** Refused as a failure of ours, with its one line and nothing written. */
  function expectUnfinished(finish: () => unknown, before: Record<string, unknown>[]) {
    h.lines.length = 0;
    expect(finish).toThrow(LEGAL_BODY_SENTENCES.sign_in_check_unavailable);
    expect(h.linesOf("founder_sign_in_unfinished")).toHaveLength(1);
    expect(h.sign_ins()).toEqual(before);
  }
  function noted() {
    const org = h.turnkey.hold();
    const credentialId = org.credentialIds[0]!;
    h.founder.signIns.note({
      credentialId,
      challenge: "c",
      inviteHash: null,
      rpId: "app.example.com",
      keptOn: "this_device",
      at: h.clock.ms,
    });
    return { org, credentialId };
  }

  test("a passkey with no row, and an account with no key", () => {
    const { org, credentialId } = noted();
    const before = h.sign_ins();
    const other = newCredentialId();
    expectUnfinished(() => finishSignIn(h.founder, { credentialId: other }, asRead(org)), before);
    expectUnfinished(
      () => finishSignIn(h.founder, { credentialId }, { ...asRead(org), keys: [] }),
      before,
    );
    nothingOpened();
  });

  test("a row that is ready for another wallet hands out no account", async () => {
    const { org } = await h.signUp();
    const [credentialId, before] = [org.credentialIds[0]!, h.sign_ins()];
    expect(finishSignIn(h.founder, { credentialId }, asRead(org))).toBe(before[0]?.account_id);
    org.keys = org.keys.map(newKey);
    expectUnfinished(() => finishSignIn(h.founder, { credentialId }, asRead(org)), before);
  });

  test("a first wallet that was retired from an account", async () => {
    const { org, credentialId } = noted();
    h.stores.accounts.openForSignIn(org.keys[0]!.address, h.clock.ms);
    h.db
      .prepare("UPDATE account_wallets SET ended_at = ?, end_reason = 'screening'")
      .run(h.clock.ms + 1);
    expectUnfinished(() => finishSignIn(h.founder, { credentialId }, asRead(org)), h.sign_ins());
    expect(h.count("reserved_owner_wallets")).toBe(0);
  });

  test("a row that did not move", () => {
    const { org, credentialId } = noted();
    h.founder.signIns.markReady = () => false;
    // With no other key, nothing but the row's own answer tells.
    const alone = { ...asRead(org), keys: [org.keys[0]!.address] };
    expectUnfinished(() => finishSignIn(h.founder, { credentialId }, alone), h.sign_ins());
    nothingOpened();
  });
});

describe("Turnkey answers late", () => {
  /** Only the timers of the limits: everything else runs on real time. */
  const holdTimers = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

  test("a creation that passes its limit keeps the passkey's lock: one creation in all, and the next sign-in finishes", async () => {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    const creation = h.turnkey.holdCreation();
    holdTimers();
    const first = h.register(passkey, code);
    await creation.called;
    await vi.advanceTimersByTimeAsync(CREATION_LIMIT_MS);
    expect(refusedAs(await first)).toEqual([503, "sign_in_check_unavailable"]);
    expect(h.sign_ins()).toEqual([expect.objectContaining({ state: "noted" })]);

    // The same post again waits for the lock, no longer than its own limit, and asks for nothing.
    const second = h.register(passkey, code);
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(CREATION_LIMIT_MS);
    expect(refusedAs(await second)).toEqual([503, "sign_in_check_unavailable"]);
    expect(h.turnkey.calls("createSubOrganization")).toBe(1);

    // A third is waiting when the account is made at last.
    const third = h.register(passkey, code);
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
    await creation.finish();
    expect(refusedAs(await third)).toEqual([409, "sign_in_exists"]);
    vi.useRealTimers();
    const org = [...h.turnkey.orgs.values()][0]!;
    expect(h.linesOf("founder_sign_in_unfinished")).toEqual([
      expect.objectContaining({ level: "warn", subOrganizationId: org.id }),
    ]);
    nothingOpened();

    expect((await h.signIn(org.keys[0]!, { subOrganizationId: org.id })).status).toBe(200);
    expect(h.sign_ins()).toEqual([expect.objectContaining({ state: "ready" })]);
    expect(h.turnkey.calls("createSubOrganization")).toBe(1);
    expect(h.turnkey.orgs.size).toBe(1);
  });

  test("a passkey refused after the limit frees the invitation all the same", async () => {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    const next = passkeyFor(await h.challenge(code));
    const creation = h.turnkey.holdCreation();
    holdTimers();
    const first = h.register(passkey, code);
    await creation.called;
    await vi.advanceTimersByTimeAsync(CREATION_LIMIT_MS);
    expect(refusedAs(await first)).toEqual([503, "sign_in_check_unavailable"]);
    vi.useRealTimers();
    creation.fail(turnkeyError(3, "bad attestation"));
    await vi.waitFor(() => expect(h.sign_ins()).toEqual([]));
    expect((await h.register(next, code)).status).toBe(201);
  });

  test("a passkey refused after the limit is kept when another creation may have made its account: one sent before, or since by another server", async () => {
    for (const other of ["before", "since"]) {
      const code = h.invite();
      const passkey = passkeyFor(await h.challenge(code));
      const { credentialId } = passkey.attestation;
      if (other === "before") {
        h.turnkey.over.createSubOrganization = async () => {
          throw new TypeError("fetch failed");
        };
        await h.register(passkey, code);
        h.clock.ms += CREATION_WAIT;
      }
      const creation = h.turnkey.holdCreation();
      holdTimers();
      const posted = h.register(passkey, code);
      await creation.called;
      await vi.advanceTimersByTimeAsync(CREATION_LIMIT_MS);
      expect(refusedAs(await posted)).toEqual([503, "sign_in_check_unavailable"]);
      vi.useRealTimers();
      const { signIns } = h.founder;
      if (other === "since") {
        const { creationSentAt } = signIns.find(credentialId)!;
        h.clock.ms += CREATION_WAIT;
        expect(signIns.creationSent(credentialId, h.clock.ms, creationSentAt)).toBe(true);
      }
      creation.fail(turnkeyError(3, "bad attestation"));
      // The passkey's turn is over once the refusal has been dealt with.
      await withKeyedLock(`founder-credential:${credentialId}`, async () => {});
      expect(signIns.find(credentialId)).toMatchObject({ state: "noted", releasedAt: null });
    }
  });

  test("a creation that fails late with no answer leaves the row noted", async () => {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    const creation = h.turnkey.holdCreation();
    holdTimers();
    const first = h.register(passkey, code);
    await creation.called;
    await vi.advanceTimersByTimeAsync(CREATION_LIMIT_MS);
    await first;
    // One that stopped waiting for its turn never has it.
    const second = h.register(passkey, code);
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(CREATION_LIMIT_MS);
    await second;
    vi.useRealTimers();
    creation.fail(new TypeError("fetch failed"));
    // The lock is free again, and once the wait is over the same post makes the account.
    h.clock.ms += CREATION_WAIT;
    expect((await h.register(passkey, code)).status).toBe(201);
    expect(h.turnkey.calls("createSubOrganization")).toBe(2);
    expect(h.linesOf("founder_sign_in_unfinished")).toEqual([]);
  });

  test("an account made whose read back is lost: the line names it, in time or late", async () => {
    for (const late of [false, true]) {
      h.lines.length = 0;
      const code = h.invite();
      const passkey = passkeyFor(await h.challenge(code));
      const [asked, answer] = [deferred<void>(), deferred<never>()];
      h.turnkey.over.getPolicies = () => {
        asked.resolve();
        return answer.promise;
      };
      if (late) holdTimers();
      const posted = h.register(passkey, code);
      await asked.promise;
      if (late) {
        await vi.advanceTimersByTimeAsync(CREATION_LIMIT_MS);
        await posted;
        vi.useRealTimers();
      }
      const lost = late ? h.lines.length : 0;
      answer.reject(new TypeError(`fetch failed for ${passkey.attestation.credentialId}`));
      expect(refusedAs(await posted)).toEqual([503, "sign_in_check_unavailable"]);
      await vi.waitFor(() => expect(h.lines.length).toBeGreaterThan(lost));
      expect(h.lines.slice(lost)).toEqual([
        {
          opslog: late ? "founder_sign_in_unfinished" : "founder_check_unavailable",
          at: expect.any(String),
          level: "warn",
          subOrganizationId: [...h.turnkey.orgs.keys()].at(-1),
          ...(late ? {} : { error: "The new account could not be read back: TypeError" }),
        },
      ]);
      expect(JSON.stringify(h.lines)).not.toContain(passkey.attestation.credentialId);
      h.turnkey.up();
    }
  });

  test("a read that does not come back ends at its own limit, at both doors", async () => {
    const code = h.invite();
    const passkey = passkeyFor(await h.challenge(code));
    const called = deferred<void>();
    const never: FounderClient["getSubOrgIds"] = () => {
      called.resolve();
      return new Promise(() => {});
    };
    h.turnkey.over.getSubOrgIds = never;
    holdTimers();
    const posted = h.register(passkey, code);
    await called.promise;
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    expect(refusedAs(await posted)).toEqual([503, "sign_in_check_unavailable"]);
    expect(h.turnkey.calls("createSubOrganization")).toBe(0);

    h.clock.ms += 11 * MINUTE;
    const asked = h.turnkey.calls("getSubOrgIds");
    const opened = h.askChallenge(code);
    await vi.waitFor(() => expect(h.turnkey.calls("getSubOrgIds")).toBe(asked + 1));
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    expect(refusedAs(await opened)).toEqual([503, "sign_in_check_unavailable"]);
    expect(h.sign_ins()[0]?.released_at).toBeNull();
  });

  test("the limits: ten seconds for the reads of a step, thirty for a creation", () => {
    expect([READ_LIMIT_MS, CREATION_LIMIT_MS]).toEqual([10_000, 30_000]);
  });
});

test("the origin the doors are tested with is the RP id's own host", () => {
  expect(new URL(FOUNDER_ORIGIN).hostname).toBe(h.founder.faceId?.rpId);
});

test("no module of the founders' folder logs an error object, or its cause", () => {
  const folder = join(import.meta.dirname, "..", "..", "src", "founder");
  for (const file of ["faceIdDoors", "signInCheck", "finishSignIn", "turnkeyLimits", "wiring"]) {
    const text = readFileSync(join(folder, `${file}.ts`), "utf8");
    expect(text, file).not.toMatch(/\.cause\b/);
    expect(text, file).not.toMatch(/console\.(log|error|warn)\([^)]*\berr\b/);
  }
});
