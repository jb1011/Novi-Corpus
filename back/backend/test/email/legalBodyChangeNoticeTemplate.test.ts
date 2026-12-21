/**
 * The words of the notice to the Guardian of a change recorded on a legal body
 * (`src/email/templates/legalBodyChangeNotice.ts`): six kinds, each with its subject and its body,
 * the recovery wallet's three forms, then the transaction and why the email is sent, then the postal
 * address. Pinned character for character in text; the HTML carries the same paragraphs, escaped.
 *
 * Every address is one of anvil's published test accounts; the hashes and names are inventions.
 */
import type { Address, Hex } from "viem";
import { describe, expect, test } from "vitest";
import {
  type LegalBodyChange,
  type LegalBodyChangeNoticeInput,
  legalBodyChangeNoticeEmail,
  legalBodyChangeNoticeIdempotencyKey,
} from "../../src/email/templates/legalBodyChangeNotice";

const GUARDIAN: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const NEW_GUARDIAN: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const RECOVERY: Address = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const OTHER: Address = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const RELAYER: Address = "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc";
const ZERO: Address = "0x0000000000000000000000000000000000000000";

const TX: Hex = "0x5c504ed432cb51138bcf09aa5e8a410dd4a1e204ef84bfed1be16dfba1b22060";
const NEW_HASH: Hex = "0x8f2a559490c8b4f6f2c5d2a1e7b3f4e5d6c7b8a9f0e1d2c3b4a5968778695a4b";
const POSTAL = "1 Example Street, Suite 100, Dover, DE 19901, USA";

/** 2026-12-05T14:03:27Z: the block's time. */
const AT = Date.UTC(2026, 11, 5, 14, 3, 27) / 1000;
const AT_WORDS = "December 5, 2026 at 14:03 UTC";

const input = (change: LegalBodyChange, legalName = "Example Holdings LLC") =>
  ({
    change,
    legalName,
    agentId: "7001",
    recordedAt: AT,
    txHash: TX,
    postalAddress: POSTAL,
  }) satisfies LegalBodyChangeNoticeInput;

/** Every email's end: the transaction, why it is sent, and the postal address. */
const END = `Transaction: ${TX}. You receive this because this address is recorded as the Guardian's contact for this legal body. Novi Corpus sends no transaction for a legal body without a signature of its Guardian Wallet.

${POSTAL}
`;

const RECOVERY_WALLET_END =
  "A recovery wallet can do one thing: start a change of Guardian Wallet to itself, which waits 30 days and which the Guardian Wallet can cancel. If you did not do this, the Guardian Wallet's key is in other hands.";

/** Each kind and form: its change, its subject and its body, as written for it. */
const CASES: { name: string; change: LegalBodyChange; subject: string; body: string }[] = [
  {
    name: "an amendment recorded by the relayer",
    change: {
      kind: "amendment_scheduled",
      newHash: NEW_HASH,
      recordedBy: RELAYER,
      byPlatform: true,
      executableAt: AT + 172_800,
    },
    subject: "An amendment is waiting on the legal body of Example Holdings LLC",
    body: `An amendment to the Charter of the legal body of Example Holdings LLC (agent 7001) was recorded on chain on ${AT_WORDS}. It was recorded by ${RELAYER}, the Novi Corpus relayer. The new text's fingerprint is ${NEW_HASH}. It can take effect from December 7, 2026 at 14:03 UTC. Until then the Guardian Wallet can cancel it. If you did not approve this amendment, cancel it now and treat the Guardian Wallet's key as stolen.`,
  },
  {
    name: "an amendment recorded by another address",
    change: {
      kind: "amendment_scheduled",
      newHash: NEW_HASH,
      recordedBy: OTHER,
      byPlatform: false,
      executableAt: AT + 172_800,
    },
    subject: "An amendment is waiting on the legal body of Example Holdings LLC",
    body: `An amendment to the Charter of the legal body of Example Holdings LLC (agent 7001) was recorded on chain on ${AT_WORDS}. It was recorded by ${OTHER}, an address that is not Novi Corpus's. The new text's fingerprint is ${NEW_HASH}. It can take effect from December 7, 2026 at 14:03 UTC. Until then the Guardian Wallet can cancel it. If you did not approve this amendment, cancel it now and treat the Guardian Wallet's key as stolen.`,
  },
  {
    name: "a change of Guardian Wallet scheduled",
    change: {
      kind: "guardian_change_scheduled",
      currentGuardian: GUARDIAN,
      newGuardian: NEW_GUARDIAN,
      executableAt: AT + 1_209_600,
    },
    subject: "A change of Guardian Wallet is waiting on the legal body of Example Holdings LLC",
    body: `A change of the Guardian Wallet of the legal body of Example Holdings LLC (agent 7001) was recorded on chain on ${AT_WORDS}: from ${GUARDIAN} to ${NEW_GUARDIAN}. It can be completed from December 19, 2026 at 14:03 UTC. Until then the current Guardian Wallet can cancel it. After it is completed, the new wallet controls the legal body and the current one no longer does. If you did not ask for this change, cancel it now.`,
  },
  {
    name: "a recovery scheduled",
    change: {
      kind: "guardian_recovery_scheduled",
      currentGuardian: GUARDIAN,
      recoveryWallet: RECOVERY,
      executableAt: AT + 2_592_000,
    },
    subject:
      "A recovery of the Guardian Wallet is waiting on the legal body of Example Holdings LLC",
    body: `The recovery wallet ${RECOVERY} started a recovery of the legal body of Example Holdings LLC (agent 7001) on ${AT_WORDS}. From January 4, 2027 at 14:03 UTC it can become the Guardian Wallet in place of ${GUARDIAN}. Until then the Guardian Wallet can cancel the recovery, and can remove the recovery wallet at once. If you did not start this recovery, do both now.`,
  },
  {
    name: "a recovery wallet set where there was none",
    change: { kind: "recovery_wallet_set", previousWallet: ZERO, wallet: RECOVERY },
    subject: "The recovery wallet of the legal body of Example Holdings LLC changed",
    body: `On ${AT_WORDS} the recovery wallet of the legal body of Example Holdings LLC (agent 7001) was set to ${RECOVERY}. ${RECOVERY_WALLET_END}`,
  },
  {
    name: "a recovery wallet changed",
    change: { kind: "recovery_wallet_set", previousWallet: RECOVERY, wallet: OTHER },
    subject: "The recovery wallet of the legal body of Example Holdings LLC changed",
    body: `On ${AT_WORDS} the recovery wallet of the legal body of Example Holdings LLC (agent 7001) was changed from ${RECOVERY} to ${OTHER}. ${RECOVERY_WALLET_END}`,
  },
  {
    // The factory takes the wallet it already holds: the call cancels a pending recovery. Nothing
    // changed, so it is told as set, whatever the letter case of the two addresses.
    name: "the same recovery wallet set again",
    change: {
      kind: "recovery_wallet_set",
      previousWallet: RECOVERY.toLowerCase() as Address,
      wallet: RECOVERY,
    },
    subject: "The recovery wallet of the legal body of Example Holdings LLC changed",
    body: `On ${AT_WORDS} the recovery wallet of the legal body of Example Holdings LLC (agent 7001) was set to ${RECOVERY}. ${RECOVERY_WALLET_END}`,
  },
  {
    name: "a recovery wallet removed",
    change: { kind: "recovery_wallet_set", previousWallet: RECOVERY, wallet: ZERO },
    subject: "The recovery wallet of the legal body of Example Holdings LLC changed",
    body: `On ${AT_WORDS} the recovery wallet of the legal body of Example Holdings LLC (agent 7001) was removed (it was ${RECOVERY}). ${RECOVERY_WALLET_END}`,
  },
  {
    name: "a re-link after the identity changed owner",
    change: { kind: "relinked", previousOwner: OTHER, newOwner: RELAYER },
    subject: "The legal body of Example Holdings LLC was linked again to its agent",
    body: `On ${AT_WORDS} the legal body of Example Holdings LLC was linked again to agent 7001 after the agent's identity changed owner, from ${OTHER} to ${RELAYER}. The transfer cleared the agent's wallet in the identity registry: the agent has no key there until its owner sets one again.`,
  },
  {
    name: "a change of Guardian Wallet completed",
    change: {
      kind: "guardian_changed",
      previousGuardian: GUARDIAN,
      newGuardian: NEW_GUARDIAN,
      byRecovery: false,
    },
    subject: "The Guardian Wallet of the legal body of Example Holdings LLC has changed",
    body: `On ${AT_WORDS} the Guardian Wallet of the legal body of Example Holdings LLC (agent 7001) changed from ${GUARDIAN} to ${NEW_GUARDIAN}. The wallet ${GUARDIAN} no longer controls the legal body. Novi Corpus's public statement no longer says the guardian is verified until the new wallet's holder is checked.`,
  },
  {
    name: "a recovery completed",
    change: {
      kind: "guardian_changed",
      previousGuardian: GUARDIAN,
      newGuardian: RECOVERY,
      byRecovery: true,
    },
    subject: "The Guardian Wallet of the legal body of Example Holdings LLC has changed",
    body: `On ${AT_WORDS} the Guardian Wallet of the legal body of Example Holdings LLC (agent 7001) changed from ${GUARDIAN} to ${RECOVERY}, by recovery. The wallet ${GUARDIAN} no longer controls the legal body. Novi Corpus's public statement no longer says the guardian is verified until the new wallet's holder is checked.`,
  },
];

/** The paragraphs of an HTML body, their tags taken off and their characters unescaped. */
function htmlParagraphs(html: string): string[] {
  return [...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((m) =>
    String(m[1])
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replaceAll("&#39;", "'")
      .replaceAll("&amp;", "&"),
  );
}

describe("legalBodyChangeNoticeEmail", () => {
  test.each(CASES)(
    "$name: its subject and its body, word for word",
    ({ change, subject, body }) => {
      const email = legalBodyChangeNoticeEmail(input(change));
      expect(email.subject).toBe(subject);
      expect(email.text).toBe(`${body}\n\n${END}`);
    },
  );

  test.each(CASES)("$name: the HTML carries the same paragraphs as the text", ({ change }) => {
    const email = legalBodyChangeNoticeEmail(input(change));
    const textParagraphs = email.text.trimEnd().split("\n\n");
    expect(htmlParagraphs(email.html)).toEqual(textParagraphs);
    expect(email.html).toContain(`<title>${email.subject}</title>`);
  });

  test("the HTML, whole, for an amendment recorded by the relayer", () => {
    const email = legalBodyChangeNoticeEmail(input(CASES[0]?.change as LegalBodyChange));
    expect(email.html).toBe(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>An amendment is waiting on the legal body of Example Holdings LLC</title></head>
<body style="font-family: Arial, Helvetica, sans-serif; color: #111111; line-height: 1.5;">
<p>An amendment to the Charter of the legal body of Example Holdings LLC (agent 7001) was recorded on chain on December 5, 2026 at 14:03 UTC. It was recorded by ${RELAYER}, the Novi Corpus relayer. The new text&#39;s fingerprint is ${NEW_HASH}. It can take effect from December 7, 2026 at 14:03 UTC. Until then the Guardian Wallet can cancel it. If you did not approve this amendment, cancel it now and treat the Guardian Wallet&#39;s key as stolen.</p>
<p>Transaction: ${TX}. You receive this because this address is recorded as the Guardian&#39;s contact for this legal body. Novi Corpus sends no transaction for a legal body without a signature of its Guardian Wallet.</p>
<p style="color: #666666; font-size: 12px;">${POSTAL}</p>
</body>
</html>
`);
  });

  test('a company name holding <b>&" comes out escaped in the HTML and unchanged in the text', () => {
    const name = '<b>&"';
    for (const { change } of CASES) {
      const email = legalBodyChangeNoticeEmail(input(change, name));
      expect(email.subject).toContain(name);
      expect(email.text).toContain(name);
      expect(email.html).toContain("&lt;b&gt;&amp;&quot;");
      expect(email.html).not.toContain(name);
      expect(email.html).not.toContain("<b>");
    }
  });

  test("addresses are printed in full, checksummed, and hashes in lower case, whatever case they come in", () => {
    const email = legalBodyChangeNoticeEmail({
      ...input({
        kind: "amendment_scheduled",
        newHash: NEW_HASH.toUpperCase().replace("0X", "0x") as Hex,
        recordedBy: RELAYER.toLowerCase() as Address,
        byPlatform: true,
        executableAt: AT + 172_800,
      }),
      txHash: TX.toUpperCase().replace("0X", "0x") as Hex,
    });
    expect(email.text).toBe(`${CASES[0]?.body}\n\n${END}`);
  });

  test("a recovery wallet set from none to none has no true form: it throws, and no email is written", () => {
    expect(() =>
      legalBodyChangeNoticeEmail(
        input({ kind: "recovery_wallet_set", previousWallet: ZERO, wallet: ZERO }),
      ),
    ).toThrow(/recovery wallet/);
  });

  test("an input it cannot print truthfully throws", () => {
    const amendment = CASES[0]?.change as LegalBodyChange;
    for (const bad of [
      { ...input(amendment), legalName: "" },
      { ...input(amendment), agentId: "" },
      { ...input(amendment), agentId: "07001" },
      { ...input(amendment), agentId: "7001.5" },
      { ...input(amendment), recordedAt: 1.5 },
      { ...input(amendment), recordedAt: -1 },
      { ...input(amendment), txHash: "0x1234" as Hex },
      input({ ...amendment, newHash: "0xzz" as Hex } as LegalBodyChange),
      input({ ...amendment, recordedBy: "0x1234" as Address } as LegalBodyChange),
      input({ ...amendment, executableAt: Number.NaN } as LegalBodyChange),
      input({ kind: "unknown" } as unknown as LegalBodyChange),
    ])
      expect(() => legalBodyChangeNoticeEmail(bad)).toThrow();
  });
});

describe("legalBodyChangeNoticeIdempotencyKey", () => {
  test("the legal body's public id, the transaction's hash and the log's index; the previous address's copy adds :previous", () => {
    expect(legalBodyChangeNoticeIdempotencyKey("lb_pub_1", TX, 3)).toBe(
      `legal-body-change:lb_pub_1:${TX}:3`,
    );
    expect(legalBodyChangeNoticeIdempotencyKey("lb_pub_1", TX, 0, "previous")).toBe(
      `legal-body-change:lb_pub_1:${TX}:0:previous`,
    );
    // A hash's letter case is not information: the same change has the same key.
    expect(
      legalBodyChangeNoticeIdempotencyKey(
        "lb_pub_1",
        TX.toUpperCase().replace("0X", "0x") as Hex,
        3,
      ),
    ).toBe(`legal-body-change:lb_pub_1:${TX}:3`);
  });

  test("refuses what cannot name one change", () => {
    expect(() => legalBodyChangeNoticeIdempotencyKey("", TX, 0)).toThrow();
    expect(() => legalBodyChangeNoticeIdempotencyKey("lb_pub_1", "0x12" as Hex, 0)).toThrow();
    expect(() => legalBodyChangeNoticeIdempotencyKey("lb_pub_1", TX, -1)).toThrow();
    expect(() => legalBodyChangeNoticeIdempotencyKey("lb_pub_1", TX, 1.5)).toThrow();
  });
});
