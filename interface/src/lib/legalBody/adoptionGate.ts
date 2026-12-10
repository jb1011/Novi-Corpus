/**
 * The adoption's typed data, checked before a wallet opens, and the form wagmi signs, in both
 * forms the server serves.
 *
 * The adoption message door serves one of two forms under one domain, told apart by
 * `primaryType`: `OperatingAgreementAdoption`, six fields, for a text adopted by its fields alone;
 * `LegalBodyCharterAdoption`, the words of adoption then the same six, for a text adopted in
 * words. The server chooses the form from the text the order was frozen with. This gate never
 * chooses: it reads which form was served, and refuses it unless it is the form the agreement on
 * screen calls for (words shown, words signed; none shown, none signed). `adoptedInWords` is that
 * one rule, and the screen's labels read it too.
 *
 * Every field is then held to what the person has on screen: the order, the hash it froze, the
 * agreement read, the wallet in session, and, in the form with words, the exact words the
 * agreement's answer served (`adoptionStatement`). A refusal names the first rule broken, and
 * nothing is converted: the wallet opens through `signThroughGate` for an open gate only. The
 * shape checks and their helpers are `typedData.ts`'s, the ones the link and the statement pass.
 *
 * The served value is read as untrusted JSON: a wrong shape is a refusal, never a throw. The form
 * handed to wagmi holds only values the check found equal to the served ones, with `issuedAt` as
 * a bigint and `EIP712Domain` left out (viem derives the same four fields from the domain). A
 * wallet that signs it signs the served form's digest, which a test checks against a whole
 * example of the form with words.
 *
 * `adoptWithWallet` runs one adoption through the gate, from the message asked for to the
 * adoption sent.
 */
import type {
  Address,
  AdoptionResult,
  GuardianNoticeEcho,
  Hex,
  LegalBodyAgreement,
  LegalBodyOrderView,
} from "@/lib/api/types";
import { ADOPTION_FIELDS, CHARTER_ADOPTION_FIELDS } from "@/lib/api/types";
import { guardianNoticeEcho } from "@/lib/legalBody/agreement";
import type { Refusal } from "@/lib/legalBody/chain";
import { sameAddress } from "@/lib/legalBody/flow";
import { signThroughGate, type SignGate } from "@/lib/legalBody/signGate";
import {
  ADOPTION_DOMAIN_NAME,
  BYTES32,
  CANONICAL_DECIMAL,
  DOMAIN_VERSION,
  checkShape,
  hasExactKeys,
  isRecord,
  sameHex,
  type WagmiDomain,
} from "@/lib/legalBody/typedData";

export const PLAIN_ADOPTION_TYPE = "OperatingAgreementAdoption";
export const CHARTER_ADOPTION_TYPE = "LegalBodyCharterAdoption";

type SixFields = {
  orderId: string;
  manifestHash: Hex;
  textId: string;
  textVersion: string;
  guardian: Address;
  issuedAt: bigint;
};

/** The adoption by its six fields alone, as wagmi's `signTypedDataAsync` types it. */
export type WagmiPlainAdoption = {
  domain: WagmiDomain;
  types: { OperatingAgreementAdoption: typeof ADOPTION_FIELDS };
  primaryType: typeof PLAIN_ADOPTION_TYPE;
  message: SixFields;
};
/** The adoption in words, as wagmi's `signTypedDataAsync` types it. */
export type WagmiCharterAdoption = {
  domain: WagmiDomain;
  types: { LegalBodyCharterAdoption: typeof CHARTER_ADOPTION_FIELDS };
  primaryType: typeof CHARTER_ADOPTION_TYPE;
  message: { statement: string } & SixFields;
};
export type WagmiAdoptionTypedData = WagmiPlainAdoption | WagmiCharterAdoption;

/** What the adoption is checked against: the order on screen, the agreement read for it, and the
 *  wallet in session. */
export type AdoptionGateContext = {
  order: Pick<LegalBodyOrderView, "id" | "chainId" | "factory" | "guardian" | "agreement">;
  agreement: Pick<LegalBodyAgreement, "manifestHash" | "textId" | "textVersion" | "adoptionStatement">;
  sessionAddress: Address;
};

const ANSWER_KEYS = ["typedData", "issuedAt"] as const;

const refuse = (problem: string): Refusal => ({ ok: false, problem });

/**
 * Whether the agreement on screen is adopted in words: its answer served the words of adoption as
 * a text. Null, or a backend that does not serve the key, shows none. The gate requires the form
 * with words exactly then, and the screen frames the step by the same answer, so the words on
 * screen and the form signed cannot disagree.
 */
export function adoptedInWords(agreement: Pick<LegalBodyAgreement, "adoptionStatement">): boolean {
  return typeof agreement.adoptionStatement === "string";
}

/**
 * The adoption message door's answer, checked, then converted for wagmi. In this order, the first
 * rule broken is the refusal's `problem`:
 *  - `answer_keys`: the answer is `{ typedData, issuedAt }` and nothing else;
 *  - `primary_type`: one of the two forms;
 *  - `form_mismatch`: the form with words when the agreement on screen shows words of adoption,
 *    the six fields alone when it shows none;
 *  - `typed_data_keys`, `types_keys`, `adoption_fields`, `domain_fields`, `domain_keys`: the shape
 *    of the form served, against its pinned list of fields;
 *  - `domain_name`, `domain_chain`, `domain_factory`: the adoption's own domain, on the order's
 *    chain and factory;
 *  - `message_keys`: exactly the form's fields;
 *  - `order_id`: the order on screen;
 *  - `manifest_hash`: the hash the order froze, which is the hash of the agreement read;
 *  - `text`: the id and version of the agreement read;
 *  - `guardian`: the wallet in session, which is the order's Guardian;
 *  - `issued_at`: a whole number of seconds, the one the answer names beside the typed data;
 *  - `statement`: in the form with words, exactly the words the agreement's answer served.
 */
export function adoptionSignGate(
  served: unknown,
  ctx: AdoptionGateContext,
): SignGate<WagmiAdoptionTypedData> {
  if (!hasExactKeys(served, ANSWER_KEYS)) return refuse("answer_keys");
  const td = served.typedData;
  if (!isRecord(td)) return refuse("primary_type");
  const primaryType = td.primaryType;
  if (primaryType !== PLAIN_ADOPTION_TYPE && primaryType !== CHARTER_ADOPTION_TYPE)
    return refuse("primary_type");

  const inWords = primaryType === CHARTER_ADOPTION_TYPE;
  if (inWords !== adoptedInWords(ctx.agreement)) return refuse("form_mismatch");

  // The shared shape checks, from `typed_data_keys` to `message_keys`. Their own first check, the
  // primary type, has passed above.
  const shape = checkShape(td, {
    primaryType,
    fields: inWords ? CHARTER_ADOPTION_FIELDS : ADOPTION_FIELDS,
    fieldsProblem: "adoption_fields",
    domainName: ADOPTION_DOMAIN_NAME,
    chainId: ctx.order.chainId,
    factory: ctx.order.factory,
  });
  if (!shape.ok) return shape;
  const m = shape.message;
  // The shape passed, so the domain has its four keys and its contract is the order's factory in
  // any letter case. It is handed on as served.
  const factory = (td.domain as WagmiDomain).verifyingContract;

  if (m.orderId !== ctx.order.id) return refuse("order_id");
  const hash = m.manifestHash;
  const frozen = ctx.order.agreement;
  if (
    typeof hash !== "string" ||
    !BYTES32.test(hash) ||
    frozen === null ||
    !sameHex(hash, frozen.hash) ||
    !sameHex(hash, ctx.agreement.manifestHash)
  )
    return refuse("manifest_hash");
  const { textId, textVersion } = m;
  if (
    typeof textId !== "string" ||
    typeof textVersion !== "string" ||
    textId !== ctx.agreement.textId ||
    textVersion !== ctx.agreement.textVersion
  )
    return refuse("text");
  const guardian = m.guardian;
  if (
    typeof guardian !== "string" ||
    !sameAddress(guardian, ctx.sessionAddress) ||
    !sameAddress(guardian, ctx.order.guardian)
  )
    return refuse("guardian");
  const issuedAt = m.issuedAt;
  if (typeof issuedAt !== "string" || !CANONICAL_DECIMAL.test(issuedAt) || issuedAt !== served.issuedAt)
    return refuse("issued_at");

  const domain: WagmiDomain = {
    name: ADOPTION_DOMAIN_NAME,
    version: DOMAIN_VERSION,
    chainId: ctx.order.chainId,
    verifyingContract: factory,
  };
  const six: SixFields = {
    orderId: ctx.order.id,
    manifestHash: hash as Hex,
    textId,
    textVersion,
    guardian: guardian as Address,
    issuedAt: BigInt(issuedAt),
  };
  if (!inWords)
    return {
      ok: true,
      typedData: {
        domain,
        types: { OperatingAgreementAdoption: ADOPTION_FIELDS },
        primaryType: PLAIN_ADOPTION_TYPE,
        message: six,
      },
    };
  // The form with words is served only where the agreement's answer served words (above), so the
  // words compared here are that text.
  const statement = m.statement;
  if (typeof statement !== "string" || statement !== ctx.agreement.adoptionStatement)
    return refuse("statement");
  return {
    ok: true,
    typedData: {
      domain,
      types: { LegalBodyCharterAdoption: CHARTER_ADOPTION_FIELDS },
      primaryType: CHARTER_ADOPTION_TYPE,
      message: { statement, ...six },
    },
  };
}

/* ── One adoption ────────────────────────────────────────────────────────────────────────── */

/**
 * - `adopted`: signed, sent, and taken: the adoption door's answer;
 * - `refused`: the gate was closed, and the wallet was asked nothing;
 * - `declined`: the wallet was asked and did not change network or did not sign; nothing was sent.
 */
export type AdoptOutcome =
  | { kind: "adopted"; result: AdoptionResult }
  | { kind: "refused"; problem: string }
  | { kind: "declined" };

/**
 * One adoption: the message asked for, checked against the order and the agreement on screen,
 * then the wallet on the order's chain, then the adoption sent. The wallet is asked nothing unless
 * the gate opened. A refusal by the server is thrown as it came.
 *
 * Both doors are sent the version of the Guardian's notice the agreement's answer carried, and
 * nothing where it carried none. The change of network and the signature are both asked inside
 * `signThroughGate`, so neither prompt opens for a closed gate, and a wallet that refuses either
 * reads as `declined`. The network is the order's: the gate proved the message's is the same.
 *
 * The time sent with the signature is the signed message's own, as the gate handed it back: the
 * gate proved it a canonical decimal equal to the `issuedAt` served beside the typed data, so it
 * is written out again as the served string.
 */
export async function adoptWithWallet(p: {
  order: AdoptionGateContext["order"];
  agreement: AdoptionGateContext["agreement"] & Pick<LegalBodyAgreement, "guardianNotice">;
  sessionAddress: Address;
  message: (echo: GuardianNoticeEcho | undefined) => Promise<unknown>;
  switchChain: (chainId: number) => Promise<unknown>;
  sign: (typedData: WagmiAdoptionTypedData) => Promise<Hex>;
  adopt: (body: {
    issuedAt: string;
    signature: Hex;
    guardianNoticeVersion?: string;
  }) => Promise<AdoptionResult>;
}): Promise<AdoptOutcome> {
  const echo = guardianNoticeEcho(p.agreement);
  const served = await p.message(echo);
  const gate = adoptionSignGate(served, {
    order: p.order,
    agreement: p.agreement,
    sessionAddress: p.sessionAddress,
  });
  const signed = await signThroughGate(gate, async (typedData) => {
    await p.switchChain(p.order.chainId);
    return p.sign(typedData);
  });
  if (signed.kind !== "signed") return signed;
  const result = await p.adopt({
    issuedAt: signed.typedData.message.issuedAt.toString(),
    signature: signed.signature,
    ...echo,
  });
  return { kind: "adopted", result };
}
