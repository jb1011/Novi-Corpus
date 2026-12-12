/**
 * The create's options (`createCompanyMutationOptions`), run on a real `QueryClient`: what the
 * tenant's companies list does once a company is created.
 *
 * The legal-body page's formed door reads the list again before the create settles. The page
 * follows a remembered company only once the list names it, so without the read it stayed on the
 * filled form with the button live, and a second press could create a second company (found in a
 * headless browser pass on 11 December). The full-product wizard only marks the list stale: its
 * next screen does not read it, and a read there held its button in its loading state. On both
 * paths a failed read of the list never makes the create look failed: the company exists.
 */
import { MutationObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CompanyIntakeInput } from "@/lib/api/types";

const server = vi.hoisted(() => ({
  creates: 0,
  listReads: 0,
  listFails: false,
  companies: [] as { companyId: string }[],
}));

vi.mock("@/lib/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/client")>()),
  createCompany: async () => {
    server.creates += 1;
    server.companies = [{ companyId: "co_new" }, ...server.companies];
    return { companyId: "co_new" };
  },
}));

import { COMPANY_STALE_MS, createCompanyMutationOptions } from "@/lib/api/hooks";
import { apiKeys } from "@/lib/api/keys";

const TOKEN = "token_test";
const KEY = apiKeys.companies(TOKEN);
const INTAKE: CompanyIntakeInput = {
  partyId: "party_test",
  names: ["Example Test Holdings"],
  businessPurpose: "a test",
  industryLabel: "Other",
  for: "legal_body",
  synthetic: true,
};
const token = async () => TOKEN;

type List = { companies: { companyId: string }[] };

let client: QueryClient;
let stopList: () => void;

/** The page's read of the list: mounted, so active, and read once before the create. */
async function mountList() {
  const observer = new QueryObserver<List>(client, {
    queryKey: KEY,
    queryFn: async () => {
      server.listReads += 1;
      // A round trip takes a tick of its own: a read the create does not wait for is still
      // running when the create settles.
      await new Promise((done) => setTimeout(done, 20));
      if (server.listFails) throw new Error("the list did not answer");
      return { companies: [...server.companies] };
    },
    staleTime: COMPANY_STALE_MS,
    retry: false,
  });
  stopList = observer.subscribe(() => {});
  for (let i = 0; i < 50 && observer.getCurrentResult().data === undefined; i += 1)
    await new Promise((done) => setTimeout(done, 5));
  expect(observer.getCurrentResult().data).toEqual({ companies: [] });
}

const listNow = () => client.getQueryData<List>(KEY)?.companies.map((c) => c.companyId);

beforeEach(async () => {
  server.creates = 0;
  server.listReads = 0;
  server.listFails = false;
  server.companies = [];
  client = new QueryClient();
  await mountList();
});
afterEach(() => {
  stopList();
  client.clear();
});

describe("the formed door: the list is read again before the create settles", () => {
  test("when the create settles, the list already holds the new company", async () => {
    const mutation = new MutationObserver(
      client,
      createCompanyMutationOptions(client, token, { rereadCompanies: true }),
    );
    const done = await mutation.mutate(INTAKE);
    // Read here, at the moment the caller's await returns: the flow re-derives from this list.
    expect(listNow()).toEqual(["co_new"]);
    expect(done).toEqual({ companyId: "co_new" });
    expect(server.listReads).toBe(2);
    expect(server.creates).toBe(1);
    expect(mutation.getCurrentResult().status).toBe("success");
  });

  test("a failed read of the list still settles the create as done, with its company", async () => {
    server.listFails = true;
    const mutation = new MutationObserver(
      client,
      createCompanyMutationOptions(client, token, { rereadCompanies: true }),
    );
    await expect(mutation.mutate(INTAKE)).resolves.toEqual({ companyId: "co_new" });
    // The read was tried, and failed: the list is the one read before.
    expect(server.listReads).toBe(2);
    expect(listNow()).toEqual([]);
    expect(mutation.getCurrentResult().status).toBe("success");
    expect(mutation.getCurrentResult().error).toBeNull();
  });

  test("an invalidation that rejects still settles the create as done", async () => {
    vi.spyOn(client, "invalidateQueries").mockRejectedValueOnce(new Error("the cache refused"));
    const mutation = new MutationObserver(
      client,
      createCompanyMutationOptions(client, token, { rereadCompanies: true }),
    );
    await expect(mutation.mutate(INTAKE)).resolves.toEqual({ companyId: "co_new" });
    expect(mutation.getCurrentResult().status).toBe("success");
  });
});

describe("the full-product wizard: the list is only marked stale", () => {
  test("the create settles without reading the list, which is marked stale for its next mount", async () => {
    const mutation = new MutationObserver(client, createCompanyMutationOptions(client, token));
    await expect(mutation.mutate(INTAKE)).resolves.toEqual({ companyId: "co_new" });
    expect(server.listReads).toBe(1);
    expect(listNow()).toEqual([]);
    expect(client.getQueryState(KEY)?.isInvalidated).toBe(true);
    expect(mutation.getCurrentResult().status).toBe("success");
  });
});

test("on both paths, a token that cannot be read after the create still settles it as done", async () => {
  for (const rereadCompanies of [true, false]) {
    let reads = 0;
    // The create's own request reads the token; the list's key reads it again, and that fails.
    const once = async () => {
      reads += 1;
      if (reads > 1) throw new Error("signed out");
      return TOKEN;
    };
    const mutation = new MutationObserver(
      client,
      createCompanyMutationOptions(client, once, { rereadCompanies }),
    );
    await expect(mutation.mutate(INTAKE)).resolves.toEqual({ companyId: "co_new" });
    expect(mutation.getCurrentResult().status).toBe("success");
  }
});
