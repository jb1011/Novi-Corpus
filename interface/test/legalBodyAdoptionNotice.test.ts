/**
 * The Guardian's notice before the adoption, as data: which notice the step shows, and the version
 * both adoption doors are sent back.
 *
 * The agreement's answer carries `guardianNotice` where the deployment shows it before the
 * adoption, and null elsewhere. Where it carries one, both doors (the message to sign and the
 * signed adoption) are sent the version that answer carried, and nothing else is added; where it
 * carries none, the message door is sent no body, as before, and the adoption its two fields.
 * The sequence runs against fakes: nothing here asks a wallet or a server.
 */
import { describe, expect, test } from "vitest";
import type {
  AdoptionMessageResult,
  GuardianNotice,
  Hex,
  LegalBodyAgreement,
} from "@/lib/api/types";
import { adoptWithWallet, guardianNoticeEcho, guardianNoticeOf } from "@/lib/legalBody/agreement";

const NOTICE: GuardianNotice = {
  id: "guardian-privacy-notice",
  version: "2026-12-draft-2",
  status: "draft",
  text: "# Before you sign: what we hold about you",
};

const SIGNATURE: Hex = `0x${"11".repeat(65)}`;

const agreement = (guardianNotice?: unknown): LegalBodyAgreement =>
  ({
    termsDoc: "Terms.",
    manifest: "{}\n",
    manifestHash: `0x${"ab".repeat(32)}`,
    textId: "legal-body-charter",
    textVersion: "2026-11-draft-6",
    textStatus: "draft",
    ...(guardianNotice === undefined ? {} : { guardianNotice }),
  }) as LegalBodyAgreement;

const MESSAGE: AdoptionMessageResult = {
  typedData: {
    domain: {
      name: "Novi Corpus",
      version: "1",
      chainId: 5042002,
      verifyingContract: "0x069f4ADEabcBEd3ffFe2cB6Aaf9e7a66E8731456",
    },
    types: {} as AdoptionMessageResult["typedData"]["types"],
    primaryType: "OperatingAgreementAdoption",
    message: {
      orderId: "lbo_1",
      manifestHash: `0x${"ab".repeat(32)}`,
      textId: "legal-body-charter",
      textVersion: "2026-11-draft-6",
      guardian: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      issuedAt: "1796000000",
    },
  },
  issuedAt: "1796000000",
};

/** The sequence against fakes, each recording what it was given, in order. */
async function run(a: LegalBodyAgreement) {
  const seen: { step: string; arg: unknown }[] = [];
  await adoptWithWallet({
    agreement: a,
    message: async (echo) => {
      seen.push({ step: "message", arg: echo });
      return MESSAGE;
    },
    switchChain: async (chainId) => {
      seen.push({ step: "switch", arg: chainId });
    },
    sign: async (typedData) => {
      seen.push({ step: "sign", arg: typedData });
      return SIGNATURE;
    },
    adopt: async (body) => {
      seen.push({ step: "adopt", arg: body });
      return { adoptedAt: 1_796_000_001 };
    },
  });
  return seen;
}

describe("which notice the step shows", () => {
  test("the one the agreement's answer carried", () => {
    expect(guardianNoticeOf(agreement(NOTICE))).toEqual(NOTICE);
  });

  test("none where the answer carries none, or carries something that is not a notice", () => {
    expect(guardianNoticeOf(agreement())).toBeNull();
    expect(guardianNoticeOf(agreement(null))).toBeNull();
    expect(guardianNoticeOf(agreement({ version: 7, text: "x" }))).toBeNull();
    expect(guardianNoticeOf(agreement({ version: "v", text: 7 }))).toBeNull();
  });
});

describe("the version sent back", () => {
  test("the version the answer carried, and only it", () => {
    expect(guardianNoticeEcho(agreement(NOTICE))).toEqual({ guardianNoticeVersion: "2026-12-draft-2" });
  });

  test("nothing where the answer carried no notice", () => {
    expect(guardianNoticeEcho(agreement())).toBeUndefined();
    expect(guardianNoticeEcho(agreement(null))).toBeUndefined();
  });
});

describe("the adoption, in order", () => {
  test("with the notice: both doors are sent the version the answer carried", async () => {
    const seen = await run(agreement(NOTICE));
    expect(seen.map((s) => s.step)).toEqual(["message", "switch", "sign", "adopt"]);
    expect(seen[0]?.arg).toEqual({ guardianNoticeVersion: "2026-12-draft-2" });
    expect(seen[1]?.arg).toBe(5042002);
    expect(seen[2]?.arg).toBe(MESSAGE.typedData);
    expect(seen[3]?.arg).toEqual({
      issuedAt: "1796000000",
      signature: SIGNATURE,
      guardianNoticeVersion: "2026-12-draft-2",
    });
  });

  test("without it: the message door is sent nothing, the adoption its two fields", async () => {
    const seen = await run(agreement(null));
    expect(seen[0]?.arg).toBeUndefined();
    expect(seen[3]?.arg).toEqual({ issuedAt: "1796000000", signature: SIGNATURE });
    expect(Object.keys(seen[3]?.arg as object)).toEqual(["issuedAt", "signature"]);
  });

  test("a door that refuses stops the sequence there: nothing is signed after a refused message", async () => {
    const steps: string[] = [];
    const refusal = new Error("refused");
    await expect(
      adoptWithWallet({
        agreement: agreement(NOTICE),
        message: async () => {
          steps.push("message");
          throw refusal;
        },
        switchChain: async () => {
          steps.push("switch");
        },
        sign: async () => {
          steps.push("sign");
          return SIGNATURE;
        },
        adopt: async () => {
          steps.push("adopt");
          return { adoptedAt: 1 };
        },
      }),
    ).rejects.toBe(refusal);
    expect(steps).toEqual(["message"]);
  });
});
