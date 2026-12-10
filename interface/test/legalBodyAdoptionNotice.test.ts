/**
 * The Guardian's notice before the adoption, as data: which notice the step shows, and the version
 * both adoption doors are sent back.
 *
 * The agreement's answer carries `guardianNotice` where the deployment shows it before the
 * adoption, and null elsewhere. Where it carries one, both doors (the message to sign and the
 * signed adoption) are sent the version that answer carried, and nothing else is added; where it
 * carries none, the message door is sent no body, as before, and the adoption its two fields.
 * The adoption's sequence, with what each door is sent, runs against stand-ins beside the gate it
 * passes through (`legalBodyAdoptionGate.test.ts`): nothing here asks a wallet or a server.
 */
import { describe, expect, test } from "vitest";
import type { GuardianNotice, LegalBodyAgreement } from "@/lib/api/types";
import { guardianNoticeEcho, guardianNoticeOf } from "@/lib/legalBody/agreement";

const NOTICE: GuardianNotice = {
  id: "guardian-privacy-notice",
  version: "2026-12-draft-2",
  status: "draft",
  text: "# Before you sign: what we hold about you",
};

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
