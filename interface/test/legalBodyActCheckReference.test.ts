/**
 * The backend's reference check of an agent's signed act, as the website runs it: the generated
 * `reference.gen.js` (made by `npm run gen:act-check` in back/backend, held equal to a fresh build
 * by the backend's `agentActWebsiteCopy.test.ts`), imported here as the page imports it and run
 * under the website's own `viem`. No hand-written twin: what passes here is the file the page runs.
 *
 * The worked example is the document printed under "The worked example" on the docs page
 * `identity/agent-act.md`, copied as it stands, with the digest the page prints for it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as reference from "@/lib/legalBody/actCheck/reference.gen.js";
import {
  ACT_CHECK_REASONS,
  ACT_CHECK_REASON_VERDICTS,
  ACT_CHECK_SENTENCES,
  agentActDigest,
  checkAgentActWithReasons,
  readAgentAct,
} from "@/lib/legalBody/actCheck/reference.gen.js";

const WORKED_EXAMPLE = {
  domain: {
    name: "Novi Corpus Agent Act",
    version: "1",
    chainId: 5042002,
    verifyingContract: "0x00000000000000000000000000000000000fAc70",
  },
  types: {
    EIP712Domain: [
      { name: "name", type: "string" },
      { name: "version", type: "string" },
      { name: "chainId", type: "uint256" },
      { name: "verifyingContract", type: "address" },
    ],
    AgentAct: [
      { name: "statement", type: "string" },
      { name: "legalName", type: "string" },
      { name: "filingNumber", type: "string" },
      { name: "agentId", type: "uint256" },
      { name: "legalBody", type: "address" },
      { name: "record", type: "string" },
      { name: "grantDigest", type: "bytes32" },
      { name: "kind", type: "string" },
      { name: "amountUsd", type: "string" },
      { name: "counterpartyLegalBody", type: "address" },
      { name: "contentHash", type: "bytes32" },
      { name: "guardianWallet", type: "address" },
      { name: "issuedAt", type: "uint256" },
      { name: "signBefore", type: "uint256" },
    ],
  },
  primaryType: "AgentAct",
  message: {
    statement:
      "This document is an act made in the name of the Company named here, through the agent named here, under the grant whose digest is recited here, in the form of sections 5.4 and 5.6 of the Legal Body Charter of the Legal Body named here. It is signed with the Agent Key. Where a Guardian Wallet is named here, it is signed with the Guardian Wallet too: each signs this same document before the time stated here, a signature given after that time has no effect, and an act so signed binds the Company where a grant in force calls for that signature. A signature on this document counts for no other document. What the agent may do is read in the record named here.",
    legalName: "Example Holdings DAO LLC",
    filingNumber: "TEST-0001",
    agentId: "42",
    legalBody: "0x00000000000000000000000000000000000B0d1E",
    record: "https://api.example.test/legal-bodies/by-agent/42",
    grantDigest: "0xb88cefedad48bffc885596dc29fb3c8f935774498147ed74e48395e110eb4dc1",
    kind: "buy",
    amountUsd: "150.00",
    counterpartyLegalBody: "0x0000000000000000000000000000000000000000",
    contentHash: "0x4546e7db6864556e5d3a2e46b6fdac369ebba7567908fe56f93e354bf22d8f3d",
    guardianWallet: "0x0000000000000000000000000000000000000000",
    issuedAt: "1791396000",
    signBefore: "1791399600",
  },
};
const WORKED_EXAMPLE_DIGEST = "0x9ba36addb37a2b5213d220f035a96aa530ba00a12d655f96c5fbb898afe7d66a";

/** The worked example as a signed act travels, with no signature yet. */
function unsigned(typedData: unknown) {
  return { typedData, signatures: { agentKey: null, guardianWallet: null } };
}

describe("the website's copy of the reference check", () => {
  it("exports exactly the ten names of the backend's entry", () => {
    expect(Object.keys(reference).sort()).toEqual([
      "ACT_CHECK_REASONS",
      "ACT_CHECK_REASON_VERDICTS",
      "ACT_CHECK_SENTENCES",
      "AGENT_ACT_FIELDS",
      "AGENT_ACT_FORM",
      "agentActDigest",
      "agentActNodeReader",
      "checkAgentActWithReasons",
      "readAgentAct",
      "verifyPublicStatement",
    ]);
  });

  it("reads the docs' worked example back and gives the digest the docs print", () => {
    const wire = readAgentAct(unsigned(WORKED_EXAMPLE));
    expect(wire).not.toBeNull();
    expect(wire?.typedData.message).toEqual(WORKED_EXAMPLE.message);
    expect(agentActDigest(wire!.typedData)).toBe(WORKED_EXAMPLE_DIGEST);
  });

  it('reads the same document with the agent number spelled "042" as nothing', () => {
    const spelledOtherwise = {
      ...WORKED_EXAMPLE,
      message: { ...WORKED_EXAMPLE.message, agentId: "042" },
    };
    expect(readAgentAct(unsigned(spelledOtherwise))).toBeNull();
  });

  it("holds 39 reasons, each with a sentence and a verdict", () => {
    expect(ACT_CHECK_REASONS).toHaveLength(39);
    expect(Object.keys(ACT_CHECK_SENTENCES).sort()).toEqual([...ACT_CHECK_REASONS].sort());
    expect(Object.keys(ACT_CHECK_REASON_VERDICTS).sort()).toEqual([...ACT_CHECK_REASONS].sort());
    for (const reason of ACT_CHECK_REASONS) {
      expect(ACT_CHECK_SENTENCES[reason], reason).toMatch(/\S/);
      expect(["fails", "cannot_tell"], reason).toContain(ACT_CHECK_REASON_VERDICTS[reason]);
    }
  });

  it("answers an empty object as not in the form, and found nothing else", async () => {
    const { result, found } = await checkAgentActWithReasons({
      act: {},
      answer: undefined,
      recordUrl: "",
      nowSeconds: 1,
    });
    expect(result.verdict).toBe("fails");
    expect(result.reason).toBe("act_malformed");
    expect(found).toEqual(["act_malformed"]);
    // The result carries the fields the website's types declare for it, no more and no fewer.
    expect(Object.keys(result).sort()).toEqual(declaredFields("ActCheckResult"));
  });
});

/** The field names `reference.gen.d.ts` declares for the interface `name`, sorted. */
function declaredFields(name: string): string[] {
  const types = readFileSync(
    join(import.meta.dirname, "..", "src", "lib", "legalBody", "actCheck", "reference.gen.d.ts"),
    "utf8",
  );
  const body = new RegExp(`export interface ${name} \\{\\n([\\s\\S]*?)\\n\\}`).exec(types)?.[1];
  if (body === undefined) throw new Error(`reference.gen.d.ts declares no interface ${name}`);
  const fields = [...body.matchAll(/^\s*([A-Za-z]+)\??:/gm)].map((m) => m[1] ?? "");
  expect(fields.length).toBeGreaterThan(0);
  return fields.sort();
}
