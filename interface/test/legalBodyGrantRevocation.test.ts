/**
 * A grant's revocation: the message door's answer checked against the legal body and the grant on
 * screen before a wallet opens, and the form wagmi signs; one revocation from the message to the
 * answer, against stand-ins for its four calls; what the page does with a post that failed; and who
 * is offered the button.
 *
 * `served()` is one whole answer of the revocation message door for a made-up order, built as the
 * server builds it: the legal body's contract and the Guardian checksummed, the digest in lower
 * case, the grant's number and version JSON numbers, the time a decimal string, and the grant as it
 * stands beside it. Every value is made up: the chain id and the factory are test values, the
 * Guardian is anvil's published test account #2, and the statement is not the served text.
 */
import { UserRejectedRequestError, getAddress, hashTypedData } from "viem";
import { describe, expect, test } from "vitest";
import type { UseSignTypedDataReturnType } from "wagmi";
import type { Address, Hex, LegalBodyOrderView } from "@/lib/api/types";
import { ApiError, EIP712_DOMAIN_FIELDS, GRANT_REVOCATION_FIELDS } from "@/lib/api/types";
import type { GrantOnRecord } from "@/lib/legalBody/grantForm";
import {
  GRANT_REVOCATION_TYPE,
  grantRevocationSignGate,
  postRevocation,
  revocationPostFailure,
  revokeOffered,
  revokeWithWallet,
  type GrantRevocationGateContext,
  type RevokeOutcome,
  type SignedRevocation,
  type WagmiGrantRevocation,
} from "@/lib/legalBody/grantRevocation";
import { signThroughGate } from "@/lib/legalBody/signGate";
import { GRANT_CHANGE_DOMAIN_NAME } from "@/lib/legalBody/typedData";

/** A made-up statement for this test, on two lines: the served one is the server's to write. */
const STATEMENT = "A made-up statement of revocation, for this test only.\nIt is not the served text.";
const SCHEDULE_A = "Grant 1, version 1.\n\nA made-up Schedule A, for this test only.";

const CHAIN = 31337;
const FACTORY = getAddress("0x00000000000000000000000000000000000fac70");
const BODY = getAddress("0x00000000000000000000000000000000000b0d1e");
const GUARDIAN = getAddress("0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc");
const OTHER = getAddress("0x0000000000000000000000000000000000000bad");
const PUBLIC_ID = "pub_made_up";
const DIGEST = `0x${"5e".repeat(32)}` as Hex;
const ISSUED_AT = "1800000000";

/** A deep copy with no `readonly`, so a test can break one thing in it. */
type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const copy = (v: unknown): Loose => JSON.parse(JSON.stringify(v)) as Loose;

/** The revocation message door's answer, built as the server builds it. */
function served(): Loose {
  return {
    typedData: {
      domain: { name: "Novi Corpus Grant Change", version: "1", chainId: CHAIN, verifyingContract: FACTORY },
      types: {
        EIP712Domain: [
          { name: "name", type: "string" },
          { name: "version", type: "string" },
          { name: "chainId", type: "uint256" },
          { name: "verifyingContract", type: "address" },
        ],
        GrantRevocation: [
          { name: "statement", type: "string" },
          { name: "legalBody", type: "address" },
          { name: "publicId", type: "string" },
          { name: "grantNumber", type: "uint256" },
          { name: "fromVersion", type: "uint256" },
          { name: "fromDigest", type: "bytes32" },
          { name: "guardian", type: "address" },
          { name: "issuedAt", type: "uint256" },
        ],
      },
      primaryType: "GrantRevocation",
      message: {
        statement: STATEMENT,
        legalBody: BODY,
        publicId: PUBLIC_ID,
        grantNumber: 1,
        fromVersion: 1,
        fromDigest: DIGEST,
        guardian: GUARDIAN,
        issuedAt: ISSUED_AT,
      },
    },
    issuedAt: ISSUED_AT,
    from: {
      number: 1,
      version: 1,
      digest: DIGEST,
      wording: "wording-for-tests",
      choices: {
        acts: { buy: { allowed: false }, pay: { allowed: false }, engageContractor: { allowed: false } },
        endsOn: null,
      },
      scheduleA: SCHEDULE_A,
    },
  };
}

const order: GrantRevocationGateContext["order"] = {
  chainId: CHAIN,
  factory: FACTORY,
  guardian: GUARDIAN,
  bodyAddress: BODY,
  publicId: PUBLIC_ID,
} satisfies Pick<LegalBodyOrderView, "chainId" | "factory" | "guardian" | "bodyAddress" | "publicId">;

/** The grant as the card shows it. */
const card: GrantRevocationGateContext["grant"] = {
  number: 1,
  version: 1,
  digest: DIGEST,
  scheduleA: SCHEDULE_A,
};

const ctx: GrantRevocationGateContext = { order, grant: card, sessionAddress: GUARDIAN };

/** The gate's typed data, or a failed test. */
function opened(answer: unknown, c: GrantRevocationGateContext): WagmiGrantRevocation {
  const gate = grantRevocationSignGate(answer, c);
  if (!gate.ok) throw new Error(`the gate refused: ${gate.problem}`);
  return gate.typedData;
}

const problemOf = (answer: unknown, c: GrantRevocationGateContext): string | null => {
  const gate = grantRevocationSignGate(answer, c);
  return gate.ok ? null : gate.problem;
};

/** One character of `s` changed: its last. */
const oneCharacterChanged = (s: string): string => `${s.slice(0, -1)}${s.endsWith("x") ? "y" : "x"}`;

describe("the pinned values", () => {
  test("the primary type, the domain's name and the eight fields, as the server serves them", () => {
    expect(GRANT_REVOCATION_TYPE).toBe("GrantRevocation");
    expect(GRANT_CHANGE_DOMAIN_NAME).toBe("Novi Corpus Grant Change");
    expect(GRANT_REVOCATION_FIELDS).toEqual(served().typedData.types.GrantRevocation);
    expect(served().typedData.types.EIP712Domain).toEqual(EIP712_DOMAIN_FIELDS);
  });
});

describe("the served answer opens the gate", () => {
  test("wagmi's form: no EIP712Domain, the served values, and three bigints", () => {
    const typedData = opened(served(), ctx);
    expect(typedData).toEqual({
      domain: { name: "Novi Corpus Grant Change", version: "1", chainId: CHAIN, verifyingContract: FACTORY },
      types: { GrantRevocation: GRANT_REVOCATION_FIELDS },
      primaryType: "GrantRevocation",
      message: {
        statement: STATEMENT,
        legalBody: BODY,
        publicId: PUBLIC_ID,
        grantNumber: BigInt(1),
        fromVersion: BigInt(1),
        fromDigest: DIGEST,
        guardian: GUARDIAN,
        issuedAt: BigInt(1_800_000_000),
      },
    });
    expect(Object.keys(typedData.types)).toEqual(["GrantRevocation"]);
    const m = typedData.message;
    expect([typeof m.grantNumber, typeof m.fromVersion, typeof m.issuedAt]).toEqual(["bigint", "bigint", "bigint"]);
  });

  test("a wallet that signs wagmi's form signs the digest of the served object", () => {
    // Untyped on purpose: this is the JSON a wallet would receive, with `EIP712Domain` declared,
    // the grant's number and version JSON numbers and the time a decimal string.
    const asServed = served().typedData as Parameters<typeof hashTypedData>[0];
    expect(hashTypedData(opened(served(), ctx))).toBe(hashTypedData(asServed));
  });

  test("with the words read, when they are the served words to the character", () => {
    expect(problemOf(served(), { ...ctx, reviewed: { statement: STATEMENT } })).toBe(null);
  });
});

describe("one change each, and the problem named", () => {
  type Break = (s: Loose) => GrantRevocationGateContext | void;
  const rows: [string, string, Break][] = [
    ["answer_keys", "a fourth answer key", (s) => { s.to = copy(s.from); }],
    [
      "primary_type",
      "a narrowing",
      (s) => {
        const td = s.typedData;
        td.primaryType = "GrantNarrowing";
        td.types.GrantNarrowing = td.types.GrantRevocation;
        delete td.types.GrantRevocation;
      },
    ],
    [
      "revocation_fields",
      "two fields swapped",
      (s) => {
        const f = s.typedData.types.GrantRevocation;
        [f[3], f[4]] = [f[4], f[3]];
      },
    ],
    ["domain_name", "the adoption's domain name", (s) => { s.typedData.domain.name = "Novi Corpus Operating Agreement Adoption"; }],
    ["domain_chain", "chain 1", (s) => { s.typedData.domain.chainId = 1; }],
    ["domain_factory", "another factory", (s) => { s.typedData.domain.verifyingContract = OTHER; }],
    ["message_keys", "a ninth message key", (s) => { s.typedData.message.toVersion = 2; }],
    ["legal_body", "another legal body", (s) => { s.typedData.message.legalBody = OTHER; }],
    ["legal_body", "an order with no legal body", () => ({ ...ctx, order: { ...order, bodyAddress: null } })],
    ["public_id", "another public id", (s) => { s.typedData.message.publicId = "pub_other"; }],
    ["guardian", "a guardian that is not the session's", (s) => { s.typedData.message.guardian = OTHER; }],
    ["guardian", "a session that is not the order's Guardian", () => ({ ...ctx, sessionAddress: OTHER })],
    [
      "guardian",
      "a message for a session that is not the order's Guardian",
      (s) => {
        s.typedData.message.guardian = OTHER;
        return { ...ctx, sessionAddress: OTHER };
      },
    ],
    ["guardian", "an order of another Guardian", () => ({ ...ctx, order: { ...order, guardian: OTHER } })],
    ["grant", "the grant at version 2 while the card shows 1", (s) => { s.from.version = 2; }],
    ["grant", "the card at version 2 while the grant served is at 1", () => ({ ...ctx, grant: { ...card, version: 2 } })],
    ["grant", "the grant numbered 2 while the card shows 1", (s) => { s.from.number = 2; }],
    [
      "grant",
      "the grant and the digest signed both at another digest than the card's",
      (s) => {
        const other = `0x${"7a".repeat(32)}`;
        s.from.digest = other;
        s.typedData.message.fromDigest = other;
      },
    ],
    ["grant", "a message for version 2 while the grant and the card are at 1", (s) => { s.typedData.message.fromVersion = 2; }],
    ["grant", "a message for grant 2 while the grant and the card are grant 1", (s) => { s.typedData.message.grantNumber = 2; }],
    ["grant", "one character of the Schedule A changed", (s) => { s.from.scheduleA = oneCharacterChanged(SCHEDULE_A); }],
    ["grant", "a digest signed other than the grant's", (s) => { s.typedData.message.fromDigest = `0x${"6f".repeat(32)}`; }],
    ["grant", "the grant's number as a string", (s) => { s.typedData.message.grantNumber = "1"; }],
    ["grant", "a grant beside it that does not read as one", (s) => { delete s.from.scheduleA; }],
    [
      "issued_at",
      "a time written with a leading zero",
      (s) => {
        s.typedData.message.issuedAt = "01";
        s.issuedAt = "01";
      },
    ],
    ["issued_at", "a time other than the answer's", (s) => { s.issuedAt = "1800000001"; }],
    ["statement", "an empty statement", (s) => { s.typedData.message.statement = ""; }],
    [
      "statement_changed",
      "words read that differ by one character",
      () => ({ ...ctx, reviewed: { statement: oneCharacterChanged(STATEMENT) } }),
    ],
  ];

  test.each(rows)("%s: %s", (problem, _label, breakIt) => {
    const s = served();
    const c = breakIt(s) ?? ctx;
    expect(problemOf(s, c)).toBe(problem);
  });

  test("several rules broken: the first in the gate's order is named", () => {
    const s = served();
    const m = s.typedData.message;
    m.legalBody = OTHER;
    m.publicId = "pub_other";
    m.guardian = OTHER;
    m.fromDigest = `0x${"6f".repeat(32)}`;
    m.issuedAt = "1800000001";
    m.statement = "";
    const c = { ...ctx, reviewed: { statement: STATEMENT } };
    const steps: [string, () => void][] = [
      ["legal_body", () => { m.legalBody = BODY; }],
      ["public_id", () => { m.publicId = PUBLIC_ID; }],
      ["guardian", () => { m.guardian = GUARDIAN; }],
      ["grant", () => { m.fromDigest = DIGEST; }],
      ["issued_at", () => { m.issuedAt = ISSUED_AT; }],
      ["statement", () => { m.statement = oneCharacterChanged(STATEMENT); }],
      ["statement_changed", () => { m.statement = STATEMENT; }],
    ];
    for (const [problem, repair] of steps) {
      expect(problemOf(s, c)).toBe(problem);
      repair();
    }
    expect(problemOf(s, c)).toBe(null);
  });
});

describe("another letter case is the same value", () => {
  const lower = (a: string) => a.toLowerCase() as Address;
  const upperHex = (h: string) => `0x${h.slice(2).toUpperCase()}` as Hex;
  const rows: [string, (s: Loose) => GrantRevocationGateContext | void][] = [
    ["the contract served", (s) => { s.typedData.message.legalBody = lower(BODY); }],
    ["the order's contract", () => ({ ...ctx, order: { ...order, bodyAddress: lower(BODY) } })],
    ["the factory served", (s) => { s.typedData.domain.verifyingContract = lower(FACTORY); }],
    ["the order's factory", () => ({ ...ctx, order: { ...order, factory: lower(FACTORY) } })],
    ["the Guardian served", (s) => { s.typedData.message.guardian = lower(GUARDIAN); }],
    ["the session's address", () => ({ ...ctx, sessionAddress: lower(GUARDIAN) })],
    ["the order's Guardian", () => ({ ...ctx, order: { ...order, guardian: lower(GUARDIAN) } })],
    ["the digest signed", (s) => { s.typedData.message.fromDigest = upperHex(DIGEST); }],
    ["the card's digest", () => ({ ...ctx, grant: { ...card, digest: upperHex(DIGEST) } })],
  ];

  test.each(rows)("%s", (_label, change) => {
    const s = served();
    const c = change(s) ?? ctx;
    expect(problemOf(s, c)).toBe(null);
  });
});

describe("an answer that is not one never throws", () => {
  test.each([[null], ["text"], [[]], [{}], [undefined], [7]])("%j is a refusal", (answer) => {
    expect(() => grantRevocationSignGate(answer, ctx)).not.toThrow();
    expect(grantRevocationSignGate(answer, ctx).ok).toBe(false);
  });
});

describe("the wallet opens for an open gate only", () => {
  test("a refused revocation never reaches the wallet", async () => {
    const wallet: string[] = [];
    const s = served();
    s.typedData.message.legalBody = OTHER;
    const outcome = await signThroughGate(grantRevocationSignGate(s, ctx), async () => {
      wallet.push("asked");
      return `0x${"ab".repeat(65)}` as Hex;
    });
    expect(outcome).toEqual({ kind: "refused", problem: "legal_body" });
    expect(wallet).toEqual([]);
  });
});

describe("one revocation, from the message to the answer", () => {
  const SIGNATURE = `0x${"ab".repeat(65)}` as Hex;
  const REVOKED_AT = 1_800_000_030;
  const walletSaysNo = () => new UserRejectedRequestError(new Error("User rejected the request."));

  type Step = "message" | "switch" | "sign" | "revoke";
  type Seen = { step: Step; arg: unknown };

  /** The four calls as stand-ins, each recording what it was given, in order. A step named in
   *  `throws` rejects with that error, as a wallet or a server does. */
  function revokeWith(
    answer: unknown,
    opts: {
      throws?: Partial<Record<Step, unknown>>;
      reviewed?: { statement: string };
      revoked?: unknown;
    } = {},
  ): { seen: Seen[]; outcome: Promise<RevokeOutcome> } {
    const seen: Seen[] = [];
    async function call<T>(step: Step, arg: unknown, result: T): Promise<T> {
      seen.push({ step, arg });
      if (opts.throws && step in opts.throws) throw opts.throws[step];
      return result;
    }
    const outcome = revokeWithWallet({
      ...ctx,
      reviewed: opts.reviewed ?? { statement: STATEMENT },
      message: () => call("message", undefined, answer),
      switchChain: (chainId) => call("switch", chainId, undefined),
      sign: (typedData) => call("sign", typedData, SIGNATURE),
      revoke: (body) => call("revoke", body, "revoked" in opts ? opts.revoked : { revokedAt: REVOKED_AT }),
    });
    return { seen, outcome };
  }
  const steps = (seen: Seen[]) => seen.map((s) => s.step);

  test("the message once, the order's network before the signature, the gate's typed data, two keys sent with the served time", async () => {
    const answer = served();
    const { seen, outcome } = revokeWith(answer);
    expect(await outcome).toEqual({ kind: "revoked", revokedAt: REVOKED_AT });
    expect(steps(seen)).toEqual(["message", "switch", "sign", "revoke"]);
    expect(seen[1]?.arg).toBe(CHAIN);
    expect(seen[2]?.arg).toEqual(opened(served(), { ...ctx, reviewed: { statement: STATEMENT } }));
    expect(seen[3]?.arg).toEqual({ issuedAt: answer.issuedAt, signature: SIGNATURE });
    expect(Object.keys(seen[3]?.arg as object)).toEqual(["issuedAt", "signature"]);
  });

  test("a closed gate: refused, and nothing is asked of the wallet or sent", async () => {
    const changed = revokeWith(served(), { reviewed: { statement: oneCharacterChanged(STATEMENT) } });
    expect(await changed.outcome).toEqual({ kind: "refused", problem: "statement_changed" });
    expect(steps(changed.seen)).toEqual(["message"]);

    const other = served();
    other.typedData.message.legalBody = OTHER;
    const elsewhere = revokeWith(other);
    expect(await elsewhere.outcome).toEqual({ kind: "refused", problem: "legal_body" });
    expect(steps(elsewhere.seen)).toEqual(["message"]);
  });

  test("the wallet refuses the change of network: declined, and nothing is signed or sent", async () => {
    const { seen, outcome } = revokeWith(served(), { throws: { switch: walletSaysNo() } });
    expect(await outcome).toEqual({ kind: "declined" });
    expect(steps(seen)).toEqual(["message", "switch"]);
  });

  test("the wallet does not sign: declined, and nothing is sent", async () => {
    const { seen, outcome } = revokeWith(served(), { throws: { sign: walletSaysNo() } });
    expect(await outcome).toEqual({ kind: "declined" });
    expect(steps(seen)).toEqual(["message", "switch", "sign"]);
  });

  test("the message door refuses: its refusal is thrown as it came, and nothing else is called", async () => {
    const refusal = new ApiError(409, { code: "grant_revoked", message: "A made-up refusal for this test." });
    const { seen, outcome } = revokeWith(served(), { throws: { message: refusal } });
    await expect(outcome).rejects.toBe(refusal);
    expect(steps(seen)).toEqual(["message"]);
  });

  test("the post throws: unsent, with the body it was given, which posts again key for key", async () => {
    const lost = new TypeError("Failed to fetch");
    const { seen, outcome } = revokeWith(served(), { throws: { revoke: lost } });
    const unsent = await outcome;
    expect(steps(seen)).toEqual(["message", "switch", "sign", "revoke"]);
    if (unsent.kind !== "unsent") throw new Error(`not unsent: ${unsent.kind}`);
    expect(unsent.body).toBe(seen[3]?.arg);
    expect(unsent.error).toBe(lost);

    const posted: SignedRevocation[] = [];
    const again = await postRevocation(unsent.body, async (body) => {
      posted.push(body);
      return { revokedAt: REVOKED_AT };
    });
    expect(again).toEqual({ kind: "revoked", revokedAt: REVOKED_AT });
    expect(posted).toHaveLength(1);
    expect(posted[0]).toEqual(seen[3]?.arg);
    expect(Object.keys(posted[0] as object)).toEqual(["issuedAt", "signature"]);
  });

  test.each([[{ revokedAt: "1800000030" }], [{}], [null], [undefined]])(
    "an answer whose revokedAt is not a number (%j): revoked, with no time",
    async (revoked) => {
      const { outcome } = revokeWith(served(), { revoked });
      expect(await outcome).toEqual({ kind: "revoked", revokedAt: null });
    },
  );
});

describe("a post that failed: what the page does with the signed revocation", () => {
  const refusal = (status: number, code: string) =>
    new ApiError(status, { code, message: "A made-up refusal for this test." });

  test.each([
    ["a failure that is not the API's", "send_again", new TypeError("Failed to fetch")],
    ["no error at all", "send_again", undefined],
    ["no answer in time (status 0)", "send_again", refusal(0, "timeout")],
    ["too many requests (429)", "send_again", refusal(429, "rate_limited")],
    ["a bad gateway (502)", "send_again", refusal(502, "bad_gateway")],
    ["unavailable (503)", "send_again", refusal(503, "unavailable")],
    ["a gateway timeout (504)", "send_again", refusal(504, "gateway_timeout")],
    ["no session (401)", "sign_in", refusal(401, "unauthorized")],
    ["revoked meanwhile", "read_again", refusal(409, "grant_revoked")],
    ["changed meanwhile", "read_again", refusal(409, "grant_changed_meanwhile")],
    ["expired", "start_again", refusal(400, "grant_change_expired")],
    ["not valid", "start_again", refusal(400, "grant_change_not_valid")],
    ["any other refusal", "stop", refusal(403, "guardian_not_verified")],
    ["not found", "stop", refusal(404, "not_found")],
    ["a server error", "stop", refusal(500, "internal")],
  ] as const)("%s: %s", (_label, answer, error) => {
    expect(revocationPostFailure(error)).toBe(answer);
  });
});

describe("who is offered the button", () => {
  const grant = (state: "in_force" | "revoked" | "ended"): GrantOnRecord => ({
    kind: "grant",
    number: 1,
    version: 1,
    digest: DIGEST,
    scheduleA: SCHEDULE_A,
    state,
    revokedAt: state === "revoked" ? 1_800_000_030 : null,
  });
  const offeredTo = { order: { guardian: GUARDIAN, bodyAddress: BODY }, sessionAddress: GUARDIAN as string };

  test.each([
    ["a grant in force, to the order's Guardian", true, { ...offeredTo, grant: grant("in_force") }],
    ["a grant past its last day", true, { ...offeredTo, grant: grant("ended") }],
    ["a session in lower case", true, { ...offeredTo, grant: grant("in_force"), sessionAddress: GUARDIAN.toLowerCase() }],
    ["a session in upper case", true, { ...offeredTo, grant: grant("in_force"), sessionAddress: `0x${GUARDIAN.slice(2).toUpperCase()}` }],
    ["a revoked grant", false, { ...offeredTo, grant: grant("revoked") }],
    ["no grant", false, { ...offeredTo, grant: { kind: "none" } as GrantOnRecord }],
    ["an order with no legal body", false, { ...offeredTo, grant: grant("in_force"), order: { guardian: GUARDIAN, bodyAddress: null } }],
    ["another session", false, { ...offeredTo, grant: grant("in_force"), sessionAddress: OTHER }],
    ["no session address", false, { ...offeredTo, grant: grant("in_force"), sessionAddress: "" }],
  ] as const)("%s: %s", (_label, answer, p) => {
    expect(revokeOffered(p)).toBe(answer);
  });
});

/**
 * Type level, run by `tsc --noEmit`: wagmi's `signTypedDataAsync` accepts the gate's form, as the
 * panel calls it. Never called.
 */
declare const sign: UseSignTypedDataReturnType["signTypedDataAsync"];
export async function typeLevel(typedData: WagmiGrantRevocation): Promise<Hex> {
  return sign(typedData);
}
