/**
 * The words of the notice to the Guardian of a change recorded on a legal body
 * (`src/email/templates/legalBodyChangeNotice.ts`): six kinds, each with its subject and its body,
 * the recovery wallet's four forms and a call that left no recovery wallet as before, then the
 * transaction and why the address receives the email (one sentence for the recorded address, one
 * for the address it replaced), then the postal address. Pinned character for character in text and
 * in HTML, for both copies; the HTML carries the same paragraphs, escaped. Every subject is a
 * constant: no company name, nothing personal.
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

const input = (
  change: LegalBodyChange,
  legalName = "Example Holdings LLC",
  recipient?: "current" | "previous",
) =>
  ({
    change,
    legalName,
    agentId: "7001",
    recordedAt: AT,
    txHash: TX,
    postalAddress: POSTAL,
    ...(recipient === undefined ? {} : { recipient }),
  }) satisfies LegalBodyChangeNoticeInput;

/** The last sentence of every email: what Novi Corpus cannot do without an approval. */
const CANNOT =
  "Novi Corpus cannot amend this legal body or change its Guardian Wallet without the approval of the Guardian Wallet, or of the recovery wallet the Guardian Wallet named.";

/** Every email's ending, by the address it is written for: the transaction, why the address
 *  receives it, and what Novi Corpus cannot do. */
const ENDING = {
  current: `Transaction: ${TX}. You receive this because this address is recorded as the Guardian's contact for this legal body. ${CANNOT}`,
  previous: `Transaction: ${TX}. You receive this because this address was the Guardian's contact for this legal body before it was changed. For seven days after a change of contact, notices also go to an earlier address. ${CANNOT}`,
} as const;

const RECIPIENTS = ["current", "previous"] as const;

/** The middle sentence of every recovery wallet form. */
const RECOVERY_WALLET_CAN =
  "A recovery wallet can do one thing: start a change of Guardian Wallet to itself, which waits 30 days and which the Guardian Wallet can cancel.";
const NOT_YOU = "If you did not do this, the Guardian Wallet's key is in other hands.";
const CANCELLED = "If a recovery was waiting, this cancelled it.";

/** Each kind and form: its change, its subject and its body, as written for it. */
const CASES: { name: string; change: LegalBodyChange; subject: string; body: string }[] = [
  {
    name: "an amendment recorded",
    change: {
      kind: "amendment_scheduled",
      newHash: NEW_HASH,
      recordedBy: RELAYER,
      executableAt: AT + 172_800,
    },
    subject: "Guardian notice: an amendment is waiting on a legal body",
    body: `An amendment to the Charter of the legal body of Example Holdings LLC (agent 7001) was recorded on chain on ${AT_WORDS}. It was recorded by ${RELAYER}. Whoever sends an amendment, the factory records it only with the approval of the Guardian Wallet. The new text's fingerprint is ${NEW_HASH}. It can take effect from December 7, 2026 at 14:03 UTC. Until then the Guardian Wallet can cancel it. If you did not approve this amendment, cancel it now and treat the Guardian Wallet's key as stolen.`,
  },
  {
    name: "a change of Guardian Wallet scheduled",
    change: {
      kind: "guardian_change_scheduled",
      currentGuardian: GUARDIAN,
      newGuardian: NEW_GUARDIAN,
      executableAt: AT + 1_209_600,
    },
    subject: "Guardian notice: a change of Guardian Wallet is waiting on a legal body",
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
    subject: "Guardian notice: a recovery of the Guardian Wallet is waiting on a legal body",
    body: `The recovery wallet ${RECOVERY} started a recovery of the legal body of Example Holdings LLC (agent 7001) on ${AT_WORDS}. From January 4, 2027 at 14:03 UTC it can become the Guardian Wallet in place of ${GUARDIAN}. Until then the Guardian Wallet can cancel the recovery, and can remove the recovery wallet at once. If you did not start this recovery, do both now.`,
  },
  {
    name: "a recovery wallet set where there was none",
    change: { kind: "recovery_wallet_set", previousWallet: ZERO, wallet: RECOVERY },
    subject: "Guardian notice: the recovery wallet of a legal body was set",
    body: `On ${AT_WORDS} the recovery wallet of the legal body of Example Holdings LLC (agent 7001) was set to ${RECOVERY}. ${RECOVERY_WALLET_CAN} ${NOT_YOU}`,
  },
  {
    // The factory takes the wallet it already holds, and the call cancels a pending recovery: told
    // as set again, whatever the letter case of the two addresses.
    name: "the same recovery wallet set again",
    change: {
      kind: "recovery_wallet_set",
      previousWallet: RECOVERY.toLowerCase() as Address,
      wallet: RECOVERY,
    },
    subject: "Guardian notice: the recovery wallet of a legal body was set again",
    body: `On ${AT_WORDS} the recovery wallet of the legal body of Example Holdings LLC (agent 7001) was set again to ${RECOVERY}, the wallet it already was. ${RECOVERY_WALLET_CAN} ${CANCELLED} ${NOT_YOU}`,
  },
  {
    name: "a recovery wallet changed",
    change: { kind: "recovery_wallet_set", previousWallet: RECOVERY, wallet: OTHER },
    subject: "Guardian notice: the recovery wallet of a legal body was changed",
    body: `On ${AT_WORDS} the recovery wallet of the legal body of Example Holdings LLC (agent 7001) was changed from ${RECOVERY} to ${OTHER}. ${RECOVERY_WALLET_CAN} ${CANCELLED} ${NOT_YOU}`,
  },
  {
    name: "a recovery wallet removed",
    change: { kind: "recovery_wallet_set", previousWallet: RECOVERY, wallet: ZERO },
    subject: "Guardian notice: the recovery wallet of a legal body was removed",
    body: `On ${AT_WORDS} the recovery wallet of the legal body of Example Holdings LLC (agent 7001) was removed (it was ${RECOVERY}). ${RECOVERY_WALLET_CAN} ${CANCELLED} ${NOT_YOU}`,
  },
  {
    // The factory takes it, with the Guardian Wallet's approval, and it uses up the guardian's
    // approval number: told in its own words.
    name: "a recovery wallet removed where there was none",
    change: { kind: "recovery_wallet_set", previousWallet: ZERO, wallet: ZERO },
    subject: "Guardian notice: a call left a legal body with no recovery wallet, as before",
    body: `On ${AT_WORDS} the Guardian Wallet approved a call to remove the recovery wallet of the legal body of Example Holdings LLC (agent 7001). The legal body had no recovery wallet before the call and none after it. The call voided the approvals for a change of Guardian Wallet or for a recovery wallet that were signed before it and not yet sent. ${NOT_YOU}`,
  },
  {
    name: "a re-link after the identity changed owner",
    change: { kind: "relinked", previousOwner: OTHER, newOwner: RELAYER },
    subject: "Guardian notice: a re-link of a legal body was recorded",
    body: `On ${AT_WORDS} the factory recorded a re-link of the legal body of Example Holdings LLC (agent 7001): the owner it records for the agent's identity changed from ${OTHER} to ${RELAYER}, after the identity moved to that wallet. The transfer cleared the agent's wallet in the identity registry. A re-link needs the approval of the Guardian Wallet and of the identity's new owner. If you did not approve this, the Guardian Wallet's key is in other hands.`,
  },
  {
    name: "a change of Guardian Wallet completed",
    change: {
      kind: "guardian_changed",
      previousGuardian: GUARDIAN,
      newGuardian: NEW_GUARDIAN,
      byRecovery: false,
    },
    subject: "Guardian notice: the Guardian Wallet of a legal body has changed",
    body: `On ${AT_WORDS} the Guardian Wallet of the legal body of Example Holdings LLC (agent 7001) changed from ${GUARDIAN} to ${NEW_GUARDIAN}. The wallet ${GUARDIAN} no longer controls the legal body. A completed change removes the recovery wallet, if the legal body had one. Novi Corpus's public statement says the guardian is verified only while the Guardian Wallet is the wallet this legal body was created with.`,
  },
  {
    name: "a recovery completed",
    change: {
      kind: "guardian_changed",
      previousGuardian: GUARDIAN,
      newGuardian: RECOVERY,
      byRecovery: true,
    },
    subject: "Guardian notice: the Guardian Wallet of a legal body has changed",
    body: `On ${AT_WORDS} the Guardian Wallet of the legal body of Example Holdings LLC (agent 7001) changed from ${GUARDIAN} to ${RECOVERY}, by recovery. The wallet ${GUARDIAN} no longer controls the legal body. A completed change removes the recovery wallet, if the legal body had one. Novi Corpus's public statement says the guardian is verified only while the Guardian Wallet is the wallet this legal body was created with.`,
  },
];

/** The email's text, as written for `recipient`: the body, the ending, the postal address. */
const textOf = (body: string, recipient: "current" | "previous") =>
  `${body}\n\n${ENDING[recipient]}\n\n${POSTAL}\n`;

/** The five characters the HTML escapes, as it escapes them. */
const escaped = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/** The email's HTML, whole, as written for `recipient`. */
const htmlOf = (subject: string, body: string, recipient: "current" | "previous") =>
  `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>${escaped(subject)}</title></head>
<body style="font-family: Arial, Helvetica, sans-serif; color: #111111; line-height: 1.5;">
<p>${escaped(body)}</p>
<p>${escaped(ENDING[recipient])}</p>
<p style="color: #666666; font-size: 12px;">${escaped(POSTAL)}</p>
</body>
</html>
`;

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

/** Each kind and form, to each of the two addresses. */
const EACH = CASES.flatMap((c) => RECIPIENTS.map((recipient) => ({ ...c, recipient })));

describe("legalBodyChangeNoticeEmail", () => {
  test.each(EACH)(
    "$name, to the $recipient address: its subject, its text and its HTML, word for word",
    ({ change, subject, body, recipient }) => {
      const email = legalBodyChangeNoticeEmail(input(change, undefined, recipient));
      expect(email.subject).toBe(subject);
      expect(email.text).toBe(textOf(body, recipient));
      expect(email.html).toBe(htmlOf(subject, body, recipient));
    },
  );

  test.each(CASES)(
    "$name: with no address named, the words are the recorded address's",
    ({ change }) => {
      expect(legalBodyChangeNoticeEmail(input(change))).toEqual(
        legalBodyChangeNoticeEmail(input(change, undefined, "current")),
      );
    },
  );

  test.each(EACH)(
    "$name, to the $recipient address: the HTML carries the same paragraphs as the text",
    ({ change, recipient }) => {
      const email = legalBodyChangeNoticeEmail(input(change, undefined, recipient));
      const textParagraphs = email.text.trimEnd().split("\n\n");
      expect(htmlParagraphs(email.html)).toEqual(textParagraphs);
      expect(email.html).toContain(`<title>${escaped(email.subject)}</title>`);
    },
  );

  test("the HTML, whole, for an amendment recorded, to the recorded address; and the ending of the copy to the previous one", () => {
    const email = legalBodyChangeNoticeEmail(input(CASES[0]?.change as LegalBodyChange));
    expect(email.html).toBe(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Guardian notice: an amendment is waiting on a legal body</title></head>
<body style="font-family: Arial, Helvetica, sans-serif; color: #111111; line-height: 1.5;">
<p>An amendment to the Charter of the legal body of Example Holdings LLC (agent 7001) was recorded on chain on December 5, 2026 at 14:03 UTC. It was recorded by ${RELAYER}. Whoever sends an amendment, the factory records it only with the approval of the Guardian Wallet. The new text&#39;s fingerprint is ${NEW_HASH}. It can take effect from December 7, 2026 at 14:03 UTC. Until then the Guardian Wallet can cancel it. If you did not approve this amendment, cancel it now and treat the Guardian Wallet&#39;s key as stolen.</p>
<p>Transaction: ${TX}. You receive this because this address is recorded as the Guardian&#39;s contact for this legal body. Novi Corpus cannot amend this legal body or change its Guardian Wallet without the approval of the Guardian Wallet, or of the recovery wallet the Guardian Wallet named.</p>
<p style="color: #666666; font-size: 12px;">${POSTAL}</p>
</body>
</html>
`);
    const previous = legalBodyChangeNoticeEmail(
      input(CASES[0]?.change as LegalBodyChange, undefined, "previous"),
    );
    expect(previous.html).toContain(
      `<p>Transaction: ${TX}. You receive this because this address was the Guardian&#39;s contact for this legal body before it was changed. For seven days after a change of contact, notices also go to an earlier address. Novi Corpus cannot amend this legal body or change its Guardian Wallet without the approval of the Guardian Wallet, or of the recovery wallet the Guardian Wallet named.</p>`,
    );
  });

  test("the two copies differ in the sentences of why the address receives the email, and in nothing else", () => {
    for (const { change } of CASES) {
      const current = legalBodyChangeNoticeEmail(input(change, undefined, "current"));
      const previous = legalBodyChangeNoticeEmail(input(change, undefined, "previous"));
      expect(previous.subject).toBe(current.subject);
      expect(previous.text.replace(ENDING.previous, ENDING.current)).toBe(current.text);
      expect(previous.text).not.toContain("is recorded as the Guardian's contact");
      expect(current.text).not.toContain("before it was changed");
    }
  });

  test('a company name holding <b>&" comes out escaped in the HTML and unchanged in the text, and is never in the subject', () => {
    const name = '<b>&"';
    for (const { change, subject } of CASES) {
      const email = legalBodyChangeNoticeEmail(input(change, name));
      expect(email.subject).toBe(subject);
      expect(email.subject).not.toContain(name);
      expect(email.text).toContain(name);
      expect(email.html).toContain("&lt;b&gt;&amp;&quot;");
      expect(email.html).not.toContain(name);
      expect(email.html).not.toContain("<b>");
    }
  });

  test("every subject is a constant of its kind and form: the same whatever the company, the agent, the time, the transaction and the address written to", () => {
    // Ten subjects for eleven cases: a change of Guardian Wallet completed and a recovery
    // completed share one.
    expect(new Set(CASES.map((c) => c.subject)).size).toBe(10);
    for (const { change, subject } of CASES) {
      const other = legalBodyChangeNoticeEmail({
        ...input(change, "Another Company DAO LLC", "previous"),
        agentId: "1",
        recordedAt: AT + 999_999,
        txHash: NEW_HASH,
      });
      expect(other.subject).toBe(subject);
      expect(subject.startsWith("Guardian notice: ")).toBe(true);
      expect(subject).not.toMatch(/0x|Example|Another|7001/);
    }
  });

  test("addresses are printed in full, checksummed, and hashes in lower case, whatever case they come in", () => {
    const email = legalBodyChangeNoticeEmail({
      ...input({
        kind: "amendment_scheduled",
        newHash: NEW_HASH.toUpperCase().replace("0X", "0x") as Hex,
        recordedBy: RELAYER.toLowerCase() as Address,
        executableAt: AT + 172_800,
      }),
      txHash: TX.toUpperCase().replace("0X", "0x") as Hex,
    });
    expect(email.text).toBe(textOf(CASES[0]?.body as string, "current"));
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
      { ...input(amendment), recipient: "earlier" as "previous" },
      input({ ...amendment, newHash: "0xzz" as Hex } as LegalBodyChange),
      input({ ...amendment, recordedBy: "0x1234" as Address } as LegalBodyChange),
      input({ ...amendment, executableAt: Number.NaN } as LegalBodyChange),
      input({ kind: "recovery_wallet_set", previousWallet: "0x1234" as Address, wallet: ZERO }),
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
