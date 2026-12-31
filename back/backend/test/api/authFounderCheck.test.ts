/**
 * What the sign-in door asks before it opens a session, about a founder's Face ID: whether the
 * wallet may sign in at all, whether it is the first wallet of an account nobody finished, and
 * whether the founder's passkey is still the only way in. Every "no" and every "we could not
 * tell" must end without a session and without an account.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { newAccountLimiter } from "../../src/auth/accountLimiter";
import { verifySession } from "../../src/auth/session";
import { READ_LIMIT_MS } from "../../src/founder/turnkeyLimits";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { type CriticalAlerts, buildCriticalAlerts } from "../../src/observability/criticalAlerts";
import { opsLog, setOpsLineTap } from "../../src/observability/opsLog";
import { withKeyedLock } from "../../src/payments/keyedMutex";
import { JWT_SECRET } from "../helpers/accounts";
import {
  type FounderHarness,
  deferred,
  founderHarness,
  newCredentialId,
  newKey,
  passkeyFor,
  turnkeyError,
} from "../helpers/founderFakes";

const MINUTE = 60_000;

let h: FounderHarness;
beforeEach(() => {
  h = founderHarness();
});
afterEach(() => {
  setOpsLineTap(undefined);
  vi.useRealTimers();
  h.close();
});

function refusedAs(reply: { status: number; body: { error?: { code: string; message: string } } }) {
  const code = reply.body.error?.code ?? "none";
  expect(reply.body.error?.message, code).toBe(LEGAL_BODY_SENTENCES[code]);
  return [reply.status, code];
}
const PROVIDER_CHANGED = [403, "sign_in_provider_changed"];
const UNAVAILABLE = [503, "sign_in_check_unavailable"];

/** The critical lines of a refused sign-in: one, with these reasons and this organization, and no
 *  address anywhere in the lines. An organization that only the caller names is said to be so. */
function expectCritical(reasons: string[], id: string, ...addresses: string[]) {
  const claimed = reasons.includes("not_ours");
  expect(h.linesOf("founder_sign_in_provider_changed")).toEqual([
    {
      opslog: "founder_sign_in_provider_changed",
      at: expect.any(String),
      level: "error",
      severity: "CRITICAL",
      reasons,
      ...(claimed ? { claimedOrganizationId: id } : { subOrganizationId: id }),
    },
  ]);
  const text = JSON.stringify(h.lines).toLowerCase();
  for (const address of addresses) expect(text).not.toContain(address.toLowerCase());
}

/** A sign-up whose last step failed: Turnkey holds the account, our row is still noted. */
async function unfinished() {
  const code = h.invite();
  const passkey = passkeyFor(await h.challenge(code));
  const { accessList } = h.founder;
  h.founder.accessList = {
    find: () => undefined,
    add: () => {
      throw new Error("disk full");
    },
  };
  expect((await h.register(passkey, code)).status).toBe(503);
  h.founder.accessList = accessList;
  const org = [...h.turnkey.orgs.values()].at(-1)!;
  h.lines.length = 0;
  h.turnkey.asked.length = 0;
  return { code, passkey, org };
}

function nothingOpened() {
  expect(h.count("accounts")).toBe(0);
  expect(h.count("auth_sessions")).toBe(0);
}

describe("a founder whose sign-in is ready", () => {
  test("clean: a session, the time kept, and no line", async () => {
    const { org, reply } = await h.signUp();
    h.clock.ms += MINUTE;
    h.lines.length = 0;
    const signedIn = await h.signIn(org.keys[0]!, { subOrganizationId: org.id });
    expect(signedIn).toEqual({
      status: 200,
      body: {
        token: expect.any(String),
        address: org.keys[0]!.address,
        expiresAt: Math.floor(h.clock.ms / 1000) + 3600,
        accountId: reply.body.accountId,
      },
    });
    await expect(
      verifySession(h.stores, signedIn.body.token, JWT_SECRET, Math.floor(h.clock.ms / 1000)),
    ).resolves.toMatchObject({ tenantId: reply.body.accountId, wallet: org.keys[0]!.address });
    expect(h.sign_ins()[0]).toMatchObject({ login_checked_at: h.clock.ms, login_clean: 1 });
    expect(h.lines).toEqual([]);
  });

  test("the check is made with or without the page's id, and whatever the page says of it", async () => {
    const { org } = await h.signUp();
    org.features = ["FEATURE_NAME_EMAIL_AUTH"];
    for (const more of [{}, { subOrganizationId: org.id }, { subOrganizationId: randomUUID() }]) {
      h.lines.length = 0;
      expect(refusedAs(await h.signIn(org.keys[0]!, more))).toEqual(PROVIDER_CHANGED);
    }
  });

  test("another way in was found: 403, a critical line with the reasons and no address, no session", async () => {
    const { org } = await h.signUp();
    const sessions = h.count("auth_sessions");
    org.features = ["FEATURE_NAME_EMAIL_AUTH"];
    org.email = "somebody@example.com";
    h.clock.ms += MINUTE;
    h.lines.length = 0;
    expect(refusedAs(await h.signIn(org.keys[0]!))).toEqual(PROVIDER_CHANGED);
    expectCritical(["login_feature_on", "user_has_email"], org.id, org.keys[0]!.address);
    expect(JSON.stringify(h.lines)).not.toContain("somebody");
    expect(h.count("auth_sessions")).toBe(sessions);
    expect(h.sign_ins()[0]).toMatchObject({ login_checked_at: h.clock.ms, login_clean: 0 });
    // Put right again, the founder is let in again.
    org.features = [];
    org.email = undefined;
    expect((await h.signIn(org.keys[0]!)).status).toBe(200);
  });

  test("a feature nobody listed closes nothing: one warning line that names it", async () => {
    const { org } = await h.signUp();
    org.features = ["FEATURE_NAME_SOMETHING_NEW"];
    h.lines.length = 0;
    expect((await h.signIn(org.keys[0]!)).status).toBe(200);
    expect(h.lines).toEqual([
      {
        opslog: "founder_login_unknown_features",
        at: expect.any(String),
        level: "warn",
        features: ["FEATURE_NAME_SOMETHING_NEW"],
        subOrganizationId: org.id,
      },
    ]);
  });

  test("Turnkey cannot be read: 503, no session, nothing kept", async () => {
    const { org } = await h.signUp();
    const [before, sessions] = [h.sign_ins(), h.count("auth_sessions")];
    h.clock.ms += MINUTE;
    h.turnkey.down();
    expect(refusedAs(await h.signIn(org.keys[0]!))).toEqual(UNAVAILABLE);
    h.turnkey.up();
    h.turnkey.over.getUsers = async () => {
      throw turnkeyError(5, "no organization");
    };
    expect(refusedAs(await h.signIn(org.keys[0]!))).toEqual(UNAVAILABLE);
    expect([h.sign_ins(), h.count("auth_sessions")]).toEqual([before, sessions]);
    expect(h.linesOf("founder_sign_in_provider_changed")).toEqual([]);
  });

  test("Turnkey does not come back: 503 at the limit", async () => {
    const { org } = await h.signUp();
    h.turnkey.over.getPolicies = () => new Promise(() => {});
    h.turnkey.asked.length = 0;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const signedIn = h.signIn(org.keys[0]!);
    await vi.waitFor(() => expect(h.turnkey.calls("getPolicies")).toBe(1));
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    expect(refusedAs(await signedIn)).toEqual(UNAVAILABLE);
  });

  test("Face ID is no longer configured: the check cannot be made, so nobody is let in", async () => {
    const { org } = await h.signUp();
    h.founder.faceId = undefined;
    expect(refusedAs(await h.signIn(org.keys[0]!))).toEqual(UNAVAILABLE);
    // A wallet of somebody else's own signs in as on any deployment…
    expect((await h.signIn(newKey())).status).toBe(200);
    // …but not one whose page says it signed in with Face ID.
    const accounts = h.count("accounts");
    const told = await h.signIn(newKey(), { subOrganizationId: org.id });
    expect(refusedAs(told)).toEqual(UNAVAILABLE);
    expect(h.count("accounts")).toBe(accounts);
  });

  test("the wallet was exported by its founder: they still sign in", async () => {
    const { org } = await h.signUp();
    org.exported = true;
    expect((await h.signIn(org.keys[0]!)).status).toBe(200);
  });
});

describe("a founder whose account was closed", () => {
  const close = (accountId: string) => {
    h.clock.ms += 1;
    h.db
      .prepare("UPDATE accounts SET closed_at = ? WHERE account_id = ?")
      .run(h.clock.ms, accountId);
  };
  const join = (accountId: string, wallet: string) =>
    h.db
      .prepare(
        `INSERT INTO account_wallets (account_id, wallet, proven_by, started_at)
         VALUES (?, ?, 'statement', ?)`,
      )
      .run(accountId, wallet, h.clock.ms);

  test("their first wallet is refused, with or without the id, before a token or Turnkey, and opens no second account", async () => {
    const { org, reply } = await h.signUp();
    close(reply.body.accountId);
    const sessions = h.count("auth_sessions");
    h.turnkey.asked.length = 0;
    const taken = vi.fn(() => true);
    h.limiter.take = taken;
    for (const more of [{}, { subOrganizationId: org.id }]) {
      h.lines.length = 0;
      expect(refusedAs(await h.signIn(org.keys[0]!, more))).toEqual(PROVIDER_CHANGED);
      expectCritical(["account_closed"], org.id, org.keys[0]!.address);
    }
    expect([h.count("accounts"), h.count("auth_sessions")]).toEqual([1, sessions]);
    expect(h.turnkey.asked).toEqual([]);
    expect(taken).not.toHaveBeenCalled();
  });

  test("closed while Turnkey was asked: no account is opened either", async () => {
    const { org, reply } = await h.signUp();
    h.turnkey.over.getPolicies = async () => {
      close(reply.body.accountId);
      return { policies: [] };
    };
    expect(refusedAs(await h.signIn(org.keys[0]!))).toEqual(PROVIDER_CHANGED);
    expect(h.count("accounts")).toBe(1);
  });

  test("an open account that holds the wallet now lets it in, and the login is still checked", async () => {
    const { org, reply } = await h.signUp();
    const other = await h.signIn(newKey());
    close(reply.body.accountId);
    join(other.body.accountId, org.keys[0]!.address);
    const signedIn = await h.signIn(org.keys[0]!);
    expect([signedIn.status, signedIn.body.accountId]).toEqual([200, other.body.accountId]);
    org.features = ["FEATURE_NAME_SMS_AUTH"];
    expect(refusedAs(await h.signIn(org.keys[0]!))).toEqual(PROVIDER_CHANGED);
  });

  test("a wallet retired from its account is told so, as any other", async () => {
    const { org } = await h.signUp();
    h.db
      .prepare("UPDATE account_wallets SET ended_at = ?, end_reason = 'screening'")
      .run(h.clock.ms + 1);
    const reply = await h.signIn(org.keys[0]!);
    expect([reply.status, reply.body.error.message]).toEqual([
      401,
      expect.stringMatching(/retired/),
    ]);
    expect(h.linesOf("founder_sign_in_provider_changed")).toEqual([]);
  });

  test("finished meanwhile on an account other than the one this session would open: refused", async () => {
    for (const held of [false, true]) {
      const { org } = await unfinished();
      const more = { subOrganizationId: org.id };
      let once = true;
      h.turnkey.over.getPolicies = async () => {
        if (once) {
          once = false;
          // Another sign-in finishes it, and its account is closed. Then the wallet joins one more.
          const first = await h.signIn(org.keys[0]!, more);
          close(first.body.accountId);
          if (held) join((await h.signIn(newKey())).body.accountId, org.keys[0]!.address);
          h.lines.length = 0;
        }
        return { policies: [] };
      };
      const accounts = h.count("accounts") + (held ? 2 : 1);
      expect(refusedAs(await h.signIn(org.keys[0]!, more)), String(held)).toEqual(PROVIDER_CHANGED);
      expectCritical(["account_closed"], org.id, org.keys[0]!.address);
      expect(h.count("accounts")).toBe(accounts);
      h.turnkey.over.getPolicies = undefined;
    }
  });
});

describe("a wallet kept for one of the founder's companies", () => {
  test("is refused before Turnkey is asked or a token is taken, and opens no account", async () => {
    const { org } = await h.signUp();
    h.turnkey.asked.length = 0;
    const taken = vi.fn(() => true);
    h.limiter.take = taken;
    for (const more of [{}, { subOrganizationId: org.id }])
      for (const key of org.keys.slice(1))
        expect(refusedAs(await h.signIn(key, more))).toEqual([
          403,
          "owner_wallet_does_not_sign_in",
        ]);
    expect(h.turnkey.asked).toEqual([]);
    expect(taken).not.toHaveBeenCalled();
    expect([h.count("accounts"), h.count("account_wallets")]).toEqual([1, 1]);
  });

  test("is found in the table it is kept in: a sign-in asks for no other role of an address, which would read tables that have no index for it", async () => {
    const { org } = await h.signUp();
    const asked = () => {
      throw new Error("a sign-in asks for no role");
    };
    h.founder.roles = { roleOf: asked, countTaken: asked };
    expect(refusedAs(await h.signIn(org.keys[1]!))).toEqual([403, "owner_wallet_does_not_sign_in"]);
    expect((await h.signIn(newKey())).status).toBe(200);
  });

  test("signs in once it joined its account's list, and the login is checked for it too", async () => {
    const { org, reply } = await h.signUp();
    const join = h.db.prepare(
      `INSERT INTO account_wallets (account_id, wallet, proven_by, started_at)
       VALUES (?, ?, 'statement', ?)`,
    );
    join.run(reply.body.accountId, org.keys[1]!.address, h.clock.ms);
    const signedIn = await h.signIn(org.keys[1]!);
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.accountId).toBe(reply.body.accountId);
    org.features = ["FEATURE_NAME_SMS_AUTH"];
    expect(refusedAs(await h.signIn(org.keys[1]!))).toEqual(PROVIDER_CHANGED);
  });

  test("opens no account of its own when the account it joined is closed", async () => {
    const { org, reply } = await h.signUp();
    h.db
      .prepare(
        `INSERT INTO account_wallets (account_id, wallet, proven_by, started_at)
         VALUES (?, ?, 'statement', ?)`,
      )
      .run(reply.body.accountId, org.keys[1]!.address, h.clock.ms);
    h.db.prepare("UPDATE accounts SET closed_at = ?").run(h.clock.ms + 1);
    h.turnkey.blind();
    expect(refusedAs(await h.signIn(org.keys[1]!))).toEqual([403, "owner_wallet_does_not_sign_in"]);
    expect(h.count("accounts")).toBe(1);
  });

  test("a role taken while Turnkey was asked counts: the wallet is looked at again before the account is opened", async () => {
    const { org } = await h.signUp();
    const stranger = newKey();
    // While the wallet's sign-in waits for Turnkey, the address is reserved.
    h.turnkey.over.getSubOrgIds = async () => {
      h.db
        .prepare(
          `INSERT INTO reserved_owner_wallets
             (sub_organization_id, key_index, account_id, wallet, reserved_at)
           SELECT sub_organization_id, 9, account_id, ?, ? FROM founder_sign_ins WHERE state = 'ready'`,
        )
        .run(stranger.address, h.clock.ms);
      return { organizationIds: [] };
    };
    expect(refusedAs(await h.signIn(stranger))).toEqual([403, "owner_wallet_does_not_sign_in"]);
    expect(h.count("accounts")).toBe(1);
    expect(org.keys).toHaveLength(5);
  });
});

describe("a founder whose sign-in was not finished", () => {
  /** Finished: one ready row, four reserved wallets, the invitation used, on the list. */
  function expectFinished(org: { id: string; keys: { address: string }[] }) {
    expect(h.sign_ins().filter((row) => row.state === "ready")).toEqual([
      expect.objectContaining({
        sub_organization_id: org.id,
        sign_in_wallet: org.keys[0]!.address,
      }),
    ]);
    expect(h.count("reserved_owner_wallets")).toBe(4);
    expect(h.count("accounts")).toBe(1);
    expect(h.accessList.isListed(org.keys[0]!.address)).toBe(true);
    expect(h.db.prepare("SELECT count(used_at) FROM access_invites").pluck().get()).toBe(1);
  }

  test("signs in with the page's id: finished, one line of nothing, and the login read once", async () => {
    const { org } = await unfinished();
    const signedIn = await h.signIn(org.keys[0]!, { subOrganizationId: org.id });
    expect(signedIn.status).toBe(200);
    expectFinished(org);
    expect(h.turnkey.calls("getPolicies")).toBe(1);
    expect(h.turnkey.calls("getSubOrgIds")).toBe(0);
    expect(h.sign_ins()[0]).toMatchObject({ login_checked_at: h.clock.ms, login_clean: 1 });
    expect(h.lines).toEqual([]);
  });

  test("with a feature nobody listed: finished, and one warning line that names it", async () => {
    const { org } = await unfinished();
    org.features = ["FEATURE_NAME_SOMETHING_NEW"];
    expect((await h.signIn(org.keys[0]!, { subOrganizationId: org.id })).status).toBe(200);
    expectFinished(org);
    expect(h.lines).toEqual([
      expect.objectContaining({
        opslog: "founder_login_unknown_features",
        level: "warn",
        features: ["FEATURE_NAME_SOMETHING_NEW"],
        subOrganizationId: org.id,
      }),
    ]);
  });

  test("waits for whatever still works on the passkey, no longer than a read", async () => {
    const { org } = await unfinished();
    const [held, begun] = [deferred<void>(), deferred<void>()];
    const turn = withKeyedLock(`founder-credential:${org.credentialIds[0]}`, () => {
      begun.resolve();
      return held.promise;
    });
    await begun.promise;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const signedIn = h.signIn(org.keys[0]!, { subOrganizationId: org.id });
    // Turnkey was read, and the one timer left is the wait for the turn.
    await vi.waitFor(() => {
      expect(h.turnkey.calls("getPolicies")).toBe(1);
      expect(vi.getTimerCount()).toBe(1);
    });
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    expect(refusedAs(await signedIn)).toEqual(UNAVAILABLE);
    vi.useRealTimers();
    held.resolve();
    await turn;
    nothingOpened();
    expect((await h.signIn(org.keys[0]!, { subOrganizationId: org.id })).status).toBe(200);
    expectFinished(org);
  });

  test("without the id, the filter finds it", async () => {
    const { org } = await unfinished();
    expect((await h.signIn(org.keys[0]!)).status).toBe(200);
    expectFinished(org);
  });

  test("with the id and a filter that finds nothing: finished, never a plain account", async () => {
    const { org } = await unfinished();
    h.turnkey.blind();
    const id = org.id.toUpperCase();
    expect((await h.signIn(org.keys[0]!, { subOrganizationId: id })).status).toBe(200);
    expectFinished(org);
  });

  test("an invitation of a row that is not finished goes on the list under its own label and operator", async () => {
    const { org } = await unfinished();
    await h.signIn(org.keys[0]!, { subOrganizationId: org.id });
    expect(h.accessList.list()).toEqual([
      expect.objectContaining({ label: "pilot-a", addedBy: "op-a", addedOsUser: "os-a" }),
    ]);
  });

  test("two sign-ins at once: both succeed, and one row is changed once", async () => {
    const { org } = await unfinished();
    const more = { subOrganizationId: org.id };
    const replies = await Promise.all([h.signIn(org.keys[0]!, more), h.signIn(org.keys[0]!, more)]);
    expect(replies.map((r) => r.status)).toEqual([200, 200]);
    expect(replies[0]!.body.accountId).toBe(replies[1]!.body.accountId);
    expectFinished(org);
    expect(h.linesOf("founder_sign_in_unfinished")).toEqual([]);
  });

  test("a released row takes its invitation back", async () => {
    // The challenge door asks a filter that finds nothing, so it lets another page in.
    const { code, org } = await unfinished();
    h.turnkey.blind();
    h.clock.ms += 11 * MINUTE;
    await h.challenge(code);
    expect(h.sign_ins()[0]).toMatchObject({ state: "noted", released_at: h.clock.ms });
    expect((await h.signIn(org.keys[0]!, { subOrganizationId: org.id })).status).toBe(200);
    expectFinished(org);
    expect(h.sign_ins()[0]?.released_at).toBeNull();
    expect(refusedAs(await h.askChallenge(code))).toEqual([403, "invite_used"]);
  });

  test("a released row whose invitation another passkey used, or holds, is refused and opens nothing", async () => {
    const { code, org } = await unfinished();
    h.turnkey.blind();
    h.clock.ms += 11 * MINUTE;
    const second = passkeyFor(await h.challenge(code));
    h.turnkey.down();
    await h.register(second, code);
    h.turnkey.up();
    const more = { subOrganizationId: org.id };
    expect(refusedAs(await h.signIn(org.keys[0]!, more))).toEqual([403, "invite_used"]);
    expect(h.count("accounts")).toBe(0);
    expect((await h.register(second, code)).status).toBe(201);
    expect(refusedAs(await h.signIn(org.keys[0]!, more))).toEqual([403, "invite_used"]);
    expect(h.count("accounts")).toBe(1);
    expect(h.sign_ins().map((row) => row.state)).toEqual(["noted", "ready"]);
  });

  test("our write fails again: 503, one warning line, no session, and the next one finishes", async () => {
    const { org } = await unfinished();
    const { accessList } = h.founder;
    h.founder.accessList = {
      find: () => undefined,
      add: () => {
        throw new Error("disk full");
      },
    };
    const more = { subOrganizationId: org.id };
    expect(refusedAs(await h.signIn(org.keys[0]!, more))).toEqual(UNAVAILABLE);
    nothingOpened();
    expect(h.linesOf("founder_sign_in_unfinished")).toEqual([
      expect.objectContaining({ level: "warn", subOrganizationId: org.id }),
    ]);
    // A fault that passes is no alert.
    expect(h.linesOf("founder_sign_in_blocked")).toEqual([]);
    h.founder.accessList = accessList;
    expect((await h.signIn(org.keys[0]!, more)).status).toBe(200);
    expectFinished(org);
  });

  test("key 1 finishes nothing, with the id or without it", async () => {
    const { org } = await unfinished();
    for (const more of [{}, { subOrganizationId: org.id }]) {
      h.lines.length = 0;
      expect(refusedAs(await h.signIn(org.keys[1]!, more))).toEqual(PROVIDER_CHANGED);
      expectCritical(["another_wallet"], org.id, org.keys[1]!.address, org.keys[0]!.address);
    }
    nothingOpened();
    expect(h.sign_ins()).toEqual([expect.objectContaining({ state: "noted" })]);
  });

  test("another way in was added meanwhile: refused, and nothing is finished", async () => {
    const { org } = await unfinished();
    org.features = ["FEATURE_NAME_EMAIL_AUTH"];
    expect(refusedAs(await h.signIn(org.keys[0]!, { subOrganizationId: org.id }))).toEqual(
      PROVIDER_CHANGED,
    );
    expectCritical(["login_feature_on"], org.id, org.keys[0]!.address);
    nothingOpened();
    expect(h.sign_ins()).toEqual([expect.objectContaining({ state: "noted" })]);
  });

  test("a wallet whose keys may be known outside is never linked", async () => {
    const { org } = await unfinished();
    org.exported = true;
    for (const more of [{}, { subOrganizationId: org.id }]) {
      h.lines.length = 0;
      expect(refusedAs(await h.signIn(org.keys[0]!, more))).toEqual(PROVIDER_CHANGED);
      expectCritical(["wallet_known_outside"], org.id, org.keys[0]!.address);
    }
    nothingOpened();
    expect(h.sign_ins()).toEqual([expect.objectContaining({ state: "noted" })]);
  });

  test("Turnkey cannot be read: 503, and nothing is opened or changed", async () => {
    const { org } = await unfinished();
    h.turnkey.down();
    for (const more of [{}, { subOrganizationId: org.id }])
      expect(refusedAs(await h.signIn(org.keys[0]!, more))).toEqual(UNAVAILABLE);
    h.turnkey.up();
    h.turnkey.over.getOrganizationConfigs = async () => {
      throw new TypeError("fetch failed");
    };
    expect(refusedAs(await h.signIn(org.keys[0]!))).toEqual(UNAVAILABLE);
    nothingOpened();
    expect(h.sign_ins()).toEqual([expect.objectContaining({ state: "noted" })]);
  });
});

describe("a founder whose first wallet already has a plain account", () => {
  /** The filter missed the wallet and the page sent no id, so it was opened as anybody's own. */
  async function takenForAPlainWallet() {
    const { code, org } = await unfinished();
    h.turnkey.blind();
    const plain = await h.signIn(org.keys[0]!);
    expect(plain.status).toBe(200);
    expect(h.sign_ins()[0]?.state).toBe("noted");
    h.turnkey.asked.length = 0;
    return { code, org, accountId: plain.body.accountId as string };
  }

  test("with the page's id the sign-up is finished on that account, and its login read and kept", async () => {
    const { org, accountId } = await takenForAPlainWallet();
    const more = { subOrganizationId: org.id };
    const signedIn = await h.signIn(org.keys[0]!, more);
    expect([signedIn.status, signedIn.body.accountId]).toEqual([200, accountId]);
    expect(h.turnkey.calls("getPolicies")).toBe(1);
    expect(h.sign_ins()).toEqual([
      expect.objectContaining({ state: "ready", account_id: accountId, login_clean: 1 }),
    ]);
    expect([h.count("accounts"), h.count("reserved_owner_wallets")]).toEqual([1, 4]);
    expect(h.db.prepare("SELECT account_id FROM access_invites").pluck().get()).toBe(accountId);
    expect(h.accessList.isListed(org.keys[0]!.address)).toBe(true);
    org.features = ["FEATURE_NAME_SMS_AUTH"];
    expect(refusedAs(await h.signIn(org.keys[0]!))).toEqual(PROVIDER_CHANGED);
  });

  test("another way in: refused, nothing finished, no session", async () => {
    const { org } = await takenForAPlainWallet();
    const sessions = h.count("auth_sessions");
    org.features = ["FEATURE_NAME_SMS_AUTH"];
    const reply = await h.signIn(org.keys[0]!, { subOrganizationId: org.id });
    expect(refusedAs(reply)).toEqual(PROVIDER_CHANGED);
    expect(h.sign_ins()[0]?.state).toBe("noted");
    expect(h.count("auth_sessions")).toBe(sessions);
  });

  test("a wallet an operator took off the list stays off it: the sign-up is finished, and the founder meets the list's own refusal", async () => {
    const { org, accountId } = await takenForAPlainWallet();
    const address = org.keys[0]!.address;
    const by = { address, operator: "op-b", osUser: "os-b", at: h.clock.ms };
    h.accessList.add({ ...by, label: "pilot-z" });
    h.accessList.remove({ ...by, reason: "left the pilot" });
    const before = h.accessList.find(address);
    h.lines.length = 0;
    const signedIn = await h.signIn(org.keys[0]!, { subOrganizationId: org.id });
    expect([signedIn.status, signedIn.body.accountId]).toEqual([200, accountId]);
    expect(h.sign_ins()[0]?.state).toBe("ready");
    expect(h.db.prepare("SELECT account_id FROM access_invites").pluck().get()).toBe(accountId);
    expect(h.accessList.find(address)).toEqual(before);
    expect(before?.removed).not.toBeNull();
    expect(h.linesOf("sign_in_not_listed")).toHaveLength(1);
    const headers = { authorization: `Bearer ${signedIn.body.token}` };
    const door = await h.app.request("/api-keys", { method: "POST", headers });
    expect([door.status, (await door.json()).error.code]).toEqual([403, "access_by_invitation"]);
  });

  describe("an operator took a wallet of that account off the list", () => {
    /** The account of a sign-up that broke off, with a second wallet of its own. */
    async function withAnotherWallet() {
      const { org, accountId } = await takenForAPlainWallet();
      return { org, accountId, wallet: joined(accountId), signInWallet: org.keys[0]!.address };
    }
    /** A wallet that joined the account's list. */
    function joined(accountId: string) {
      const { address } = newKey();
      h.db
        .prepare(
          `INSERT INTO account_wallets (account_id, wallet, proven_by, started_at)
           VALUES (?, ?, 'statement', ?)`,
        )
        .run(accountId, address, h.clock.ms);
      return address;
    }
    const by = () => ({ operator: "op-b", osUser: "os-b", at: h.clock.ms });
    const add = (address: string) => h.accessList.add({ address, label: "pilot-z", ...by() });
    function takeOff(address: string) {
      add(address);
      h.accessList.remove({ address, reason: "left the pilot", ...by() });
    }
    const wholeList = () => h.accessList.list({ includeRemoved: true });
    /** Finishes the sign-up: the session, and whether the account is on the list. */
    async function finished(org: Awaited<ReturnType<typeof withAnotherWallet>>["org"]) {
      h.lines.length = 0;
      const signedIn = await h.signIn(org.keys[0]!, { subOrganizationId: org.id });
      expect(signedIn.status).toBe(200);
      expect(h.sign_ins()[0]?.state).toBe("ready");
      const listed = h.linesOf("sign_in_not_listed").length === 0;
      return { token: signedIn.body.token as string, listed };
    }

    test.each(["held now", "ended"])(
      "another wallet of it, %s: the sign-up is finished, and nothing is listed",
      async (state) => {
        const { org, accountId, wallet } = await withAnotherWallet();
        takeOff(wallet);
        if (state === "ended") {
          const account = h.stores.accounts.find(accountId)!;
          h.stores.accounts.endWallet(account.accountId, wallet, "retired", h.clock.ms);
          expect(h.stores.accounts.holdsCurrent(accountId, wallet)).toBe(false);
        }
        const before = wholeList();
        const { token, listed } = await finished(org);
        expect(listed).toBe(false);
        expect(wholeList()).toEqual(before);
        expect(h.db.prepare("SELECT account_id FROM access_invites").pluck().get()).toBe(accountId);
        const headers = { authorization: `Bearer ${token}` };
        const door = await h.app.request("/api-keys", { method: "POST", headers });
        expect([door.status, (await door.json()).error.code]).toEqual([
          403,
          "access_by_invitation",
        ]);
      },
    );

    test("and another one is on it: the first wallet is listed", async () => {
      const { org, accountId, wallet, signInWallet } = await withAnotherWallet();
      takeOff(wallet);
      add(joined(accountId));
      expect((await finished(org)).listed).toBe(true);
      expect(h.accessList.isListed(signInWallet)).toBe(true);
      expect(h.accessList.isListed(wallet)).toBe(false);
    });

    test("the first one, while another is on it: it stays off", async () => {
      const { org, wallet, signInWallet } = await withAnotherWallet();
      add(wallet);
      takeOff(signInWallet);
      const before = wholeList();
      expect((await finished(org)).listed).toBe(true);
      expect(wholeList()).toEqual(before);
    });

    test("not one of its own: the first wallet is listed", async () => {
      const { org, signInWallet } = await withAnotherWallet();
      takeOff(newKey().address);
      expect((await finished(org)).listed).toBe(true);
      expect(h.accessList.isListed(signInWallet)).toBe(true);
    });
  });

  test("an account's wallet and an id that is not ours: refused, no session, and nothing of the account changes", async () => {
    const key = newKey();
    expect((await h.signIn(key)).status).toBe(200);
    const id = randomUUID();
    expect(refusedAs(await h.signIn(key, { subOrganizationId: id }))).toEqual(PROVIDER_CHANGED);
    expectCritical(["not_ours"], id, key.address);
    expect([h.count("auth_sessions"), h.count("accounts")]).toEqual([1, 1]);
    // Without an id it signs in as before.
    expect((await h.signIn(key)).status).toBe(200);
  });

  test("somebody signed in who sends ids: ten a minute from one address reach Turnkey, and no more", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const key = newKey();
    const ip = "198.51.100.9";
    await h.signIn(key, { ip });
    h.turnkey.asked.length = 0;
    const statuses: number[] = [];
    for (let i = 0; i < 15; i += 1)
      statuses.push((await h.signIn(key, { ip, subOrganizationId: randomUUID() })).status);
    expect(statuses).toEqual([...Array(10).fill(403), ...Array(5).fill(429)]);
    expect(h.turnkey.asked).toHaveLength(10);
    const last = await h.signIn(key, { ip, subOrganizationId: randomUUID() });
    expect(refusedAs(last)).toEqual([429, "rate_limited"]);
    expect((await h.signIn(key, { ip })).status).toBe(200);
    // A bucket of its own: the sign-up of whoever shares the address is not held up.
    expect((await h.askChallenge(h.invite(), ip)).status).toBe(200);
    const elsewhere = { ip: "198.51.100.10", subOrganizationId: randomUUID() };
    expect((await h.signIn(key, elsewhere)).status).toBe(403);
    vi.setSystemTime(Date.now() + 6_100);
    expect((await h.signIn(key, { ip, subOrganizationId: randomUUID() })).status).toBe(403);
  });

  test("a founder whose sign-in is ready takes none of those tokens, nor does an unknown wallet", async () => {
    const { org } = await h.signUp();
    h.founder.signInBucket = () => ({ take: () => false });
    const more = { subOrganizationId: org.id };
    expect((await h.signIn(org.keys[0]!, more)).status).toBe(200);
    h.db
      .prepare(
        `INSERT INTO account_wallets (account_id, wallet, proven_by, started_at)
         SELECT account_id, ?, 'statement', ? FROM accounts`,
      )
      .run(org.keys[1]!.address, h.clock.ms);
    expect((await h.signIn(org.keys[1]!, more)).status).toBe(200);
    expect(refusedAs(await h.signIn(newKey(), more))).toEqual(PROVIDER_CHANGED);
  });
});

describe("a sign-up a rule of our tables does not let finish", () => {
  test("is refused as before, and an operator hears of it in one critical line that names the account only", async () => {
    const { org } = await unfinished();
    // Its second wallet was opened as somebody's own, so it cannot be kept for a company.
    h.turnkey.blind();
    expect((await h.signIn(org.keys[1]!)).status).toBe(200);
    h.lines.length = 0;
    const reply = await h.signIn(org.keys[0]!, { subOrganizationId: org.id });
    expect(refusedAs(reply)).toEqual(UNAVAILABLE);
    expect(h.linesOf("founder_sign_in_blocked")).toEqual([
      {
        opslog: "founder_sign_in_blocked",
        at: expect.any(String),
        level: "error",
        severity: "CRITICAL",
        subOrganizationId: org.id,
      },
    ]);
    expect(h.linesOf("founder_sign_in_unfinished")).toHaveLength(1);
    expect(h.sign_ins()[0]?.state).toBe("noted");
    expect(h.count("accounts")).toBe(1);
  });
});

describe("the alerts an operator gets", () => {
  test("fifty ids a stranger makes up are one post, and a founder's alert and an unrelated one still go out", async () => {
    const { org } = await h.signUp();
    const posts: { rule: string; detail: Record<string, unknown> }[] = [];
    const first = deferred<void>();
    // Nothing leaves after the first post until every line is written, as when many come at once.
    const alerts: CriticalAlerts = buildCriticalAlerts({
      webhookUrl: "https://alerts.example",
      source: "api testnet",
      fetchImpl: async (_url, init) => {
        posts.push(JSON.parse(init.body));
        await first.promise;
        return { ok: true, status: 204 };
      },
      sleep: async () => {},
      deadline: () => new Promise(() => {}),
    });
    setOpsLineTap(alerts.tap);
    for (let i = 0; i < 50; i += 1)
      expect(refusedAs(await h.signIn(newKey(), { subOrganizationId: randomUUID() }))).toEqual(
        PROVIDER_CHANGED,
      );
    org.features = ["FEATURE_NAME_SMS_AUTH"];
    expect(refusedAs(await h.signIn(org.keys[0]!))).toEqual(PROVIDER_CHANGED);
    opsLog("unrelated", { severity: "CRITICAL" });
    first.resolve();
    await alerts.idle();
    const rule = "founder_sign_in_provider_changed";
    expect(posts.map((post) => post.rule)).toEqual([rule, rule, "unrelated"]);
  });
});

describe("an account under our organization that this sign-in does not match", () => {
  test("a stranger who sends a founder's organization, finished or not", async () => {
    const { org } = await unfinished();
    const finished = await h.signUp();
    const stranger = newKey();
    const accounts = h.count("accounts");
    for (const id of [org.id, finished.org.id]) {
      h.lines.length = 0;
      expect(refusedAs(await h.signIn(stranger, { subOrganizationId: id }))).toEqual(
        PROVIDER_CHANGED,
      );
      expectCritical(["another_wallet"], id, stranger.address);
    }
    expect(h.count("accounts")).toBe(accounts);
  });

  test("an id our organization does not hold", async () => {
    const id = randomUUID();
    const stranger = newKey();
    expect(refusedAs(await h.signIn(stranger, { subOrganizationId: id }))).toEqual(
      PROVIDER_CHANGED,
    );
    expectCritical(["not_ours"], id, stranger.address);
    nothingOpened();
  });

  test("an account Turnkey holds that no sign-up of ours noted", async () => {
    const org = h.turnkey.hold();
    for (const more of [{}, { subOrganizationId: org.id }]) {
      h.lines.length = 0;
      expect(refusedAs(await h.signIn(org.keys[0]!, more))).toEqual(PROVIDER_CHANGED);
      expectCritical(["no_sign_up"], org.id, org.keys[0]!.address);
    }
    nothingOpened();
  });

  test("one whose passkey another account of ours already signs in with", async () => {
    const { org } = await h.signUp();
    const twin = h.turnkey.hold({ credentialIds: [...org.credentialIds] });
    expect(refusedAs(await h.signIn(twin.keys[0]!, { subOrganizationId: twin.id }))).toEqual(
      PROVIDER_CHANGED,
    );
    expect(h.count("accounts")).toBe(1);
  });

  test("one with two passkeys, both noted by us", async () => {
    const { org } = await unfinished();
    const other = newCredentialId();
    h.founder.signIns.note({
      credentialId: other,
      challenge: "c",
      inviteHash: null,
      rpId: "app.example.com",
      keptOn: "this_device",
      at: h.clock.ms,
    });
    org.credentialIds.push(other);
    expect(refusedAs(await h.signIn(org.keys[0]!, { subOrganizationId: org.id }))).toEqual(
      PROVIDER_CHANGED,
    );
    nothingOpened();
  });
});

describe("a wallet of somebody's own", () => {
  test("opens an account as before; Turnkey is asked once, before there is one, and never again", async () => {
    const key = newKey();
    const first = await h.signIn(key);
    expect(first.status).toBe(200);
    expect(h.turnkey.asked).toEqual(["getSubOrgIds"]);
    // A wallet its account holds takes no token of the new accounts' limiter.
    h.limiter.take = () => false;
    const second = await h.signIn(key);
    expect(second.body.accountId).toBe(first.body.accountId);
    expect(h.turnkey.asked).toHaveLength(1);
    expect(h.count("founder_sign_ins")).toBe(0);
  });

  test("on an account that also has a Face ID sign-in, makes no call", async () => {
    const { reply } = await h.signUp();
    const key = newKey();
    h.db
      .prepare(
        `INSERT INTO account_wallets (account_id, wallet, proven_by, started_at)
         VALUES (?, ?, 'statement', ?)`,
      )
      .run(reply.body.accountId, key.address, h.clock.ms);
    h.turnkey.asked.length = 0;
    h.turnkey.down();
    expect((await h.signIn(key)).body.accountId).toBe(reply.body.accountId);
    expect(h.turnkey.asked).toEqual([]);
  });

  test("a stranger's fiftieth unknown wallet from one network makes no Turnkey call", async () => {
    const limiter = newAccountLimiter();
    h.limiter.take = (key) => limiter(key);
    const statuses: number[] = [];
    // Turnkey is out, so no account is opened and each one is as unknown as the first.
    h.turnkey.down();
    for (let i = 0; i < 50; i += 1)
      statuses.push((await h.signIn(newKey(), { ip: "198.51.100.9" })).status);
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(503));
    expect(statuses.slice(10)).toEqual(Array(40).fill(429));
    expect(h.turnkey.asked).toHaveLength(10);
    nothingOpened();
  });

  test("one retired from its account is refused as before, and Turnkey is not asked", async () => {
    const key = newKey();
    await h.signIn(key);
    h.db
      .prepare("UPDATE account_wallets SET ended_at = ?, end_reason = 'screening'")
      .run(h.clock.ms + 1);
    h.turnkey.asked.length = 0;
    const reply = await h.signIn(key, { subOrganizationId: randomUUID() });
    expect(reply.status).toBe(401);
    expect(reply.body.error.message).toMatch(/retired/);
    expect(h.turnkey.asked).toEqual([]);
  });

  test("Turnkey cannot be asked about an unknown wallet: 503, and no plain account is opened", async () => {
    h.turnkey.down();
    expect(refusedAs(await h.signIn(newKey()))).toEqual(UNAVAILABLE);
    nothingOpened();
  });

  test("where Face ID is not configured, a sign-in is as it was", async () => {
    h.close();
    h = founderHarness({ faceId: false });
    expect((await h.signIn(newKey())).status).toBe(200);
  });
});

describe("the organization id a page sends", () => {
  test("is a UUID or the body is malformed: nothing is asked, and the message's nonce is not taken", async () => {
    for (const bad of ["", "org", 7, null, {}, `${randomUUID()}x`, `${randomUUID()}\n`]) {
      const reply = await h.signIn(newKey(), { subOrganizationId: bad });
      expect(reply.status, String(bad)).toBe(400);
      expect(reply.body.error.code).toBe("validation_error");
      expect(JSON.stringify(reply.body)).not.toContain("orgx");
    }
    expect(h.turnkey.asked).toEqual([]);
    expect(h.count("auth_nonces")).toBe(7);
    nothingOpened();
  });
});
