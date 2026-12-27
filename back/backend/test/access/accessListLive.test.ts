/**
 * The list is changed while the server runs. On the box the server is one process and
 * `npm run cli -- access:add ...` another, each with its own connection to the same database file.
 * The server reads the list on every request, so a write through the operator's commands counts
 * from the account's next request: no restart, no rebuild of the app.
 *
 * Here the app is built once over connection A, as the composition root builds it (the list
 * required), and the commands' own functions write through connection B, opened as the commands
 * open it (`withDatabase`: `openDatabase(cfg.dbPath)`), on a temporary database file.
 *
 * Every address is an invention, never a real wallet.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { getAddress } from "viem";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { accessDepsOf } from "../../src/access/access";
import { type ApiDeps, buildApiApp } from "../../src/api/app";
import { addAccess, removeAccess } from "../../src/cli/access";
import { LEGAL_BODY_SENTENCES } from "../../src/legalBody/sentences";
import { SqliteAccessListRepository } from "../../src/persistence/accessListRepository";
import { SqliteAccountRepository } from "../../src/persistence/accountRepository";
import { SqliteApiKeyStore } from "../../src/persistence/apiKeyStore";
import { migrate, openDatabase } from "../../src/persistence/db";
import { SqliteEntityRepository } from "../../src/persistence/entityRepository";
import { JWT_SECRET, sessionDepsOf, signInAs } from "../helpers/accounts";

/** As the person sends it to the operator: in lower case. */
const PASTED = "0xacce550000000000000000000000000000a0001a";
/** As the session spells the wallet: checksummed. */
const WALLET = getAddress(PASTED);
const ON = { accessList: { required: true } };

let dir: string;
/** The server's connection. */
let a: Database.Database;
/** The commands' connection. */
let b: Database.Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "access-live-"));
  const path = join(dir, "legalbody.db");
  a = openDatabase(path);
  migrate(a);
  b = openDatabase(path);
  // The commands' ops lines.
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  b.close();
  a.close();
  rmSync(dir, { recursive: true, force: true });
});

test("access:add and access:remove through a second connection count from the account's next request on the running app", async () => {
  const app = buildApiApp({
    webOrigin: "*",
    jwtSecret: JWT_SECRET,
    jwtTtlSec: 3600,
    repo: new SqliteEntityRepository(a),
    apiKeys: new SqliteApiKeyStore(a),
    access: accessDepsOf(true, new SqliteAccessListRepository(a), new SqliteAccountRepository(a)),
    ...sessionDepsOf(a),
  } as Partial<ApiDeps> as ApiDeps);
  const { token, accountId } = await signInAs(sessionDepsOf(a), { address: WALLET });
  const mint = async () => {
    const res = await app.request("/api-keys", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ label: "laptop" }),
    });
    return { status: res.status, body: await res.json() };
  };
  const keys = () =>
    (
      a.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE owner_tenant = ?").get(accountId) as {
        n: number;
      }
    ).n;

  // Not on the list: refused.
  const before = await mint();
  expect(before.status).toBe(403);
  expect(before.body.error).toMatchObject({
    code: "access_by_invitation",
    message: LEGAL_BODY_SENTENCES.access_by_invitation,
  });
  expect(keys()).toBe(0);

  // Added through the commands' connection: the next request passes, on the same app.
  expect(addAccess(b, ON, PASTED, { label: "pilot-a", operator: "op-a", yes: true })).toMatchObject(
    { written: true, address: WALLET },
  );
  const added = await mint();
  expect(added.status).toBe(201);
  expect(keys()).toBe(1);

  // Removed through the commands' connection: the next request is refused.
  expect(
    removeAccess(b, ON, PASTED, { reason: "pilot ended", operator: "op-a", yes: true }),
  ).toMatchObject({ written: true, address: WALLET });
  const removed = await mint();
  expect(removed.status).toBe(403);
  expect(removed.body.error).toMatchObject({ code: "access_by_invitation" });
  expect(keys()).toBe(1);
});
