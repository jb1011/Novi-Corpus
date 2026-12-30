/**
 * What the founders' Turnkey organization answers on the live service, for an operator: the facts
 * the installed types do not tell. Run from `back/backend`, with the founders' block in `.env`:
 *
 *   ./node_modules/.bin/tsx scripts/founder-org-check.mts [sub-organization id ...]
 *
 * With no id it reads the first five accounts Turnkey lists. Reads only: nothing is made, signed or
 * changed. It prints ids, feature names, counts and Turnkey's error codes, never a key, an address,
 * an email, a phone number or a name. Of an error it prints a code, a sentence of `founderOrg.ts`,
 * or that there was one: the text of any other error may hold what was sent, or the key. No test
 * runs it.
 */
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { TurnkeyRequestError } from "@turnkey/sdk-server";
import {
  type FounderClient,
  type FounderOrg,
  FounderOrgError,
  buildFounderClient,
  credentialIdInOneForm,
  findFounderOrganizations,
  founderLoginState,
  parentOriginsState,
  readFounderOrganization,
} from "../src/adapters/turnkey/founderOrg";
import { loadConfig } from "../src/config/env";

const say = (line: string) => process.stdout.write(`${line}\n`);

/** One read, or why it failed. Only our own sentences are printed: they name ids and counts. */
async function tell(what: string, read: () => Promise<string>): Promise<void> {
  try {
    say(`${what}: ${await read()}`);
  } catch (err) {
    const why =
      err instanceof TurnkeyRequestError
        ? `Turnkey's error code ${Number.isInteger(err.code) ? err.code : "is not a number"}`
        : err instanceof FounderOrgError
          ? err.message
          : "an error that is neither Turnkey's nor ours (a lost connection, or an answer of another form); its text is not printed";
    say(`${what}: FAILED, ${why}`);
  }
}

/** The names in a features list, or that the list itself is absent: the login check needs one. */
async function featuresOf(c: FounderClient, organizationId: string): Promise<string> {
  const { features } = (await c.getOrganizationConfigs({ organizationId })).configs;
  if (features === undefined)
    return "NO LIST in the answer (the login check reads this as a failure)";
  return `${features.length} [${features.map((feature) => feature.name ?? "no name").join(", ")}]`;
}

async function checkAccount(c: FounderClient, parentId: string, id: string): Promise<void> {
  say(`\naccount ${id}`);
  const at = { organizationId: id };
  await tell("  features", () => featuresOf(c, id));
  await tell("  quorum", async () => {
    const { quorum } = (await c.getOrganizationConfigs(at)).configs;
    return quorum ? `${quorum.threshold} of ${quorum.userIds.length}` : "none in the answer";
  });
  await tell("  policies", async () => String((await c.getPolicies(at)).policies.length));
  await tell("  users", async () => {
    const { users } = await c.getUsers(at);
    const now = Date.now() / 1000;
    const each = users.map((user) => {
      const expired = user.apiKeys.filter(
        (key) =>
          key.expirationSeconds !== undefined &&
          Number(key.createdAt.seconds) + Number(key.expirationSeconds) <= now,
      );
      return [
        `passkeys ${user.authenticators.length}`,
        `API keys ${user.apiKeys.length} (${expired.length} expired and still listed)`,
        `OAuth providers ${user.oauthProviders.length}`,
        `email ${user.userEmail ? "YES" : "no"}`,
        `phone ${user.userPhoneNumber ? "YES" : "no"}`,
      ].join(", ");
    });
    return `${users.length} [${each.join("; ")}]`;
  });

  // The reads bring every id to the form we keep and send, base64url without padding; this says
  // whether Turnkey already writes it so.
  await tell("  passkey ids spelled as we send them", async () => {
    const { users } = await c.getUsers(at);
    const passkeys = users.flatMap((user) => user.authenticators);
    if (passkeys.length === 0) return "no passkey";
    return passkeys.every((p) => credentialIdInOneForm(p.credentialId) === p.credentialId)
      ? "yes"
      : "NO";
  });

  let org: FounderOrg | null = null;
  await tell("  read as a founder's account", async () => {
    org = await readFounderOrganization(c, id);
    return org
      ? `${org.keys.length} keys in path order, marked as known outside Turnkey: ${org.keysKnownOutside ? "YES" : "no"}`
      : "Turnkey has none of this id";
  });
  // Assigned in the callback above, which the compiler does not follow.
  const found = org as FounderOrg | null;
  if (found === null) return;
  await tell("  login state", async () => {
    const state = await founderLoginState(c, found);
    const unknown = `unknown features [${state.unknownFeatures.join(", ")}]`;
    return state.clean
      ? `clean, ${unknown}`
      : `NOT CLEAN (${state.reasons.join(", ")}), ${unknown}`;
  });
  const { credentialIds, keys } = found;
  await tell("  found by its passkey's id", async () =>
    String(
      (await findFounderOrganizations(c, parentId, { credentialId: credentialIds[0]! })).length,
    ),
  );
  await tell("  found by the address that signs in", async () =>
    String((await findFounderOrganizations(c, parentId, { wallet: keys[0]! })).length),
  );
}

const cfg = loadConfig();
const client = buildFounderClient(cfg);
if (!cfg.founderSignIn || !client)
  throw new Error("founder-org-check: the founders' block (TURNKEY_FOUNDER_*) is not set");
const { organizationId: parentId, origins } = cfg.founderSignIn;

say(`parent ${parentId}`);
await tell("  features", () => featuresOf(client, parentId));
await tell("  allowed origins", async () => {
  const { configs } = await client.getOrganizationConfigs({ organizationId: parentId });
  const value = configs.features?.find((f) => f.name === "FEATURE_NAME_WEBAUTHN_ORIGINS")?.value;
  const form = value === undefined ? "no value" : value.trim().startsWith("[") ? "a list" : "text";
  return `${await parentOriginsState(client, parentId, origins)} (${form})`;
});
// The code Turnkey gives for an id our parent does not hold: 5 is what the reads take for it.
await tell("  an id nobody holds", async () =>
  (await readFounderOrganization(client, randomUUID())) === null
    ? "none, as expected"
    : "FOUND, which cannot be",
);

let ids = process.argv.slice(2);
await tell("  accounts listed (a page holds 100)", async () => {
  const { organizationIds } = await client.getSubOrgIds({
    organizationId: parentId,
    paginationOptions: { limit: "100" },
  });
  if (ids.length === 0) ids = organizationIds.slice(0, 5);
  return String(organizationIds.length);
});
for (const id of ids) await checkAccount(client, parentId, id);
