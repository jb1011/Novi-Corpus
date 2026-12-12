import {
  type Address,
  type Hex,
  isAddress,
  isAddressEqual,
  isErc6492Signature,
  keccak256,
  recoverAddress,
  stringToBytes,
  zeroAddress,
} from "viem";
import {
  AGENT_ACT_DOMAIN_NAME,
  AGENT_ACT_DOMAIN_VERSION,
  AGENT_ACT_FORM,
  AGENT_ACT_KINDS,
  AGENT_ACT_MAX_AHEAD_SECONDS,
  AGENT_ACT_MAX_WINDOW_SECONDS,
  AGENT_ACT_PRIMARY_TYPE,
  type AgentActKind,
  agentActDigest,
  isAgentActAmount,
  readAgentAct,
} from "./agentAct";
import { type GrantAllows, actUnderGrant } from "./agentActGrant";
import { type GrantChoices, grantFromCanonical } from "./grant";
import { AGENT_ACT_STATEMENTS_ACCEPTED } from "./texts/agentActStatement";

/**
 * THE CHECK A COUNTERPARTY RUNS ON AN AGENT'S SIGNED ACT (sections 5.4 and 5.6 of the Charter), in
 * the form `novi.agent-act/1` (`agentAct.ts`): one pure function that answers whether an act
 * passes, fails with a reason, or cannot be told, and what no check can tell.
 *
 * IT READS NO NETWORK. The caller gives it what it read: the act as received; the answer of the
 * lookup by agent, read at an address the caller built from a base it pins (never from the act's
 * own `record`, which anyone can write), whose signed statement the caller verified; and, when it
 * read them, the manifest the Charter's text door serves, the lookup by address of the legal body
 * the act names for the counterparty, the bytes of what the act is about, and a reader of the chain
 * for an Agent Key that is an account holding code. The check verifies no statement: that is the
 * caller's (`verifyPublicStatement`).
 *
 * THE ORDER. Checks 1 to 7 are about the document alone and stop at the first refusal: nothing
 * can be read from a document that is not in the form, and its digest is taken only once its
 * domain, its type and its words are the form's (after check 3). From check 8 on, every check runs,
 * but one that has nothing left to read because an earlier one refused: no statement, no published
 * Charter block, no Agent Key the record shows, a grant that cannot be read, or a document that
 * does not recite the grant as it stands. A refusal wins over a "cannot tell": the reason is the
 * first refusal in the order, or, with none, the first "cannot tell". `found`, which
 * `checkAgentActWithReasons` answers beside the result, is every reason the check found, in the
 * order of `ACT_CHECK_REASONS`: the one refusal for checks 1 to 7, every reason found from check 8
 * on. A caller reads it to tell "only the Guardian Wallet's signature is missing" from "that, and
 * more".
 *
 * Once the time the document states has passed, its signatures are not read at all: a signature
 * shown then cannot be told from one given after that time, so the document is answered as not
 * signed (`time_passed`), and the result names no signer.
 *
 * WHOSE SIGNATURE COUNTS. The Agent Key is the statement's `agentWallet`, and the block's
 * `agentKey` must read `separate` with that address. Its signature, over the document's EIP-712
 * digest: one that ends with the ERC-6492 marker is refused; 65 bytes that recover, by plain ECDSA,
 * to the key are accepted (a key that delegated its account under EIP-7702 still signs so), and the
 * reader is never called for them, whatever the statement flags; any other is taken to the reader,
 * which answers at one block whether the address holds code and accepts it under ERC-1271; only
 * `true` for both accepts. With no reader the check cannot tell. The Guardian Wallet signs with a
 * plain signature of its key only, 65 bytes that recover to the wallet the document names, and is
 * never taken to the reader. A 65-byte signature is read as the grant change reads one: no rule on
 * the low half of `s`. The Guardian Wallet a document names is held to the block's
 * `guardianWallet` and, when the manifest is given, to the manifest's `guardian`, the manifest
 * hashing to the statement's `oaManifestHash`; a document that names none reads neither.
 *
 * WHAT THE GRANT SAYS is read from the grant's canonical text, the text its digest is taken over,
 * never from the block's `choices`, and asked of `actUnderGrant`. A kind or an amount the grant does
 * not allow is refused also when the Guardian Wallet signed (section 5.1 of the Charter); a
 * document that names the Guardian Wallet needs both signatures also where the agent could act
 * alone. `passes` means only that, at the checker's clock, before the document's time, the
 * document is in the form, names this legal body and its record, carries the signature of the key
 * the record shows as the Agent Key (and the Guardian Wallet's where it names it), the standing
 * reads active, the grant it recites is the grant as it stands and reads in force, and what the
 * document states of itself is within that grant's declared limits per act. Every limit is
 * declared: the check never says the agent was stopped, and `notTold` says what it cannot tell.
 * A grant whose state reads `standing_not_active` is refused as the standing is, whatever the
 * statement says.
 *
 * THE COUNTERPARTY, under a grant that covers only a party whose own legal body reads active: the
 * document names that legal body by its address, and the caller gives the lookup by address for it.
 * Its statement must be for the same chain as the agent's. A document that names none, or names
 * the agent's own legal body, names no legal body of the counterparty. The check tells whether the
 * legal body named reads active in the record, never whether it is the legal body of the party in
 * front of the agent: `notTold` says so.
 *
 * It throws only for a clock that is not a finite number, the caller's mistake, and passes on what
 * the reader throws: a node that could not be read is not an answer about the act.
 */

export type ActCheckVerdict = "passes" | "fails" | "cannot_tell";

/** The 39 reasons, in the order the check reads them. */
export const ACT_CHECK_REASONS = Object.freeze([
  "act_malformed",
  "form_unknown",
  "words_unknown",
  "kind_unknown",
  "amount_malformed",
  "content_missing",
  "time_not_in_form",
  "issued_ahead",
  "time_passed",
  "content_mismatch",
  "no_legal_body",
  "other_deployment",
  "other_legal_body",
  "charter_not_published",
  "form_not_in_record",
  "record_mismatch",
  "company_mismatch",
  "no_agent_key",
  "agent_signature_missing",
  "agent_signature_wrapped",
  "agent_signature_not_valid",
  "node_needed",
  "node_other_chain",
  "guardian_wallet_mismatch",
  "guardian_signature_missing",
  "guardian_signature_not_valid",
  "standing_not_active",
  "grant_unreadable",
  "grant_version_replaced",
  "grant_unknown",
  "issued_before_grant",
  "grant_revoked",
  "grant_ended",
  "kind_not_allowed",
  "amount_above_limit",
  "guardian_signature_required",
  "counterparty_not_named",
  "counterparty_not_active",
  "counterparty_not_read",
] as const);
export type ActCheckReason = (typeof ACT_CHECK_REASONS)[number];

/** What each reason answers: three cannot tell, every other one fails. */
export const ACT_CHECK_REASON_VERDICTS: Readonly<
  Record<ActCheckReason, Exclude<ActCheckVerdict, "passes">>
> = Object.freeze(
  Object.fromEntries(
    ACT_CHECK_REASONS.map((reason) => [
      reason,
      reason === "node_needed" ||
      reason === "node_other_chain" ||
      reason === "counterparty_not_read"
        ? "cannot_tell"
        : "fails",
    ]),
  ) as Record<ActCheckReason, Exclude<ActCheckVerdict, "passes">>,
);

/** The sentence of each reason: what the script prints and the docs page shows. */
export const ACT_CHECK_SENTENCES: Readonly<Record<ActCheckReason, string>> = Object.freeze({
  act_malformed:
    "This is not a signed act in the form: a key, a value or a spelling is not the form's.",
  form_unknown: "The domain or the types are not those of the form novi.agent-act/1.",
  words_unknown: "The words in the document are not the words of the form.",
  kind_unknown: "The kind of act is not one of the eleven kinds a grant names.",
  amount_malformed: "The amount is neither US dollars with two decimals nor the words: not stated.",
  content_missing: "The document names no content: its content hash is zero.",
  time_not_in_form:
    "The time the document states is not after its issue, or is more than 72 hours after it.",
  issued_ahead: "The document states an issue time that has not come yet.",
  time_passed:
    "The time the document states has passed. A signature shown now cannot be told from one given after that time, so the document is answered as not signed.",
  content_mismatch: "The content given does not hash to the content hash the document states.",
  no_legal_body: "The record states no legal body for this agent.",
  other_deployment:
    "The document is made for another chain or another factory than the legal body's.",
  other_legal_body: "The document names another agent or another legal body than the record's.",
  charter_not_published:
    "The record does not show a Charter for this legal body now, so it shows no grant an act could be made under.",
  form_not_in_record: "The record does not publish this form for this legal body.",
  record_mismatch: "The document does not name the place where this record is read.",
  company_mismatch:
    "The document does not state the Company's legal name and filing number as the record states them.",
  no_agent_key:
    "The record shows no Agent Key apart from the Guardian Wallet: the agent can make no act under the Charter (section 4).",
  agent_signature_missing: "The document carries no signature of the Agent Key.",
  agent_signature_wrapped:
    "The Agent Key's signature is wrapped for an account that is not deployed (ERC-6492). The form takes none.",
  agent_signature_not_valid:
    "The signature is not the Agent Key's: it is not the key's own, and the account does not accept it.",
  node_needed:
    "The signature is not a plain signature of the Agent Key. Whether an account that holds code accepts it can be read only from a node of the chain: give one.",
  node_other_chain: "The node given is on another chain than the legal body's.",
  guardian_wallet_mismatch:
    "The document names a Guardian Wallet that is not the one the record shows.",
  guardian_signature_missing:
    "The document names the Guardian Wallet and carries no signature of it.",
  guardian_signature_not_valid:
    "The second signature is not a plain signature of the Guardian Wallet's key.",
  standing_not_active: "The standing of the legal body does not read active.",
  grant_unreadable: "The grant in the record does not hash to its digest.",
  grant_version_replaced:
    "The document recites a version of the grant that the Guardian has since narrowed. Ask for a document that recites the grant as it stands.",
  grant_unknown: "The document recites a digest that is no version of the grant in the record.",
  issued_before_grant:
    "The document states an issue time before the record first showed this version of the grant.",
  grant_revoked: "The Guardian revoked the grant.",
  grant_ended:
    "The last day of the grant has passed, or the record gives the grant a state this check does not know.",
  kind_not_allowed: "The grant does not allow this kind of act.",
  amount_above_limit:
    "The amount is above the amount the grant names for this kind of act, and the grant does not allow the act above it.",
  guardian_signature_required:
    "The grant allows this act only with the Guardian Wallet's signature beside the agent's, and the document names no Guardian Wallet.",
  counterparty_not_named:
    "The grant covers only a party whose own legal body reads active in the record, and the document names no legal body of the counterparty: it names none, or it names the agent's own.",
  counterparty_not_active:
    "The legal body the document names for the counterparty does not read active in the record.",
  counterparty_not_read:
    "The grant covers only a party whose own legal body reads active in the record. Give the record's answer for the legal body the document names.",
});

/** What a check cannot tell: the sentences `notTold` holds. "Within the
 *  grant" is always "within what the document states of itself". */
export const ACT_CHECK_NOT_TOLD = Object.freeze({
  /** Always. */
  limitsDeclared:
    "Every limit of the grant is declared: nothing of Novi Corpus's stops the agent from exceeding it.",
  /** Always. */
  amountAsStated:
    "The amount is the one the document states. Compare it with what the document is about.",
  /** Always. */
  kindAsStated:
    "The kind of act is the one the document states. What the content amounts to is not read.",
  /** Always. */
  whenSigned:
    "When each signature was given: only that it is shown before the time the document states.",
  /** Always. */
  blockNotSigned:
    "The grant, the Agent Key's state and the Guardian Wallet are read from the record's Charter block, which Novi Corpus does not sign.",
  /** When the content was not given to a check that came to compare it. */
  contentNotGiven: "The content was not given, so its hash was not compared.",
  /** When the kind is buying, paying or engaging a contractor and the grant lets the agent act
   *  alone. */
  thirtyDays:
    "The amount per thirty days: this record keeps no list of an agent's acts, so the acts of the last thirty days cannot be added up.",
  /** When the Agent Key's signature was accepted under ERC-1271. */
  accountAccepted:
    "An account that holds code accepted the signature at the block read. Who controls such an account can change.",
  /** When the document names a Guardian Wallet, the check read the block's, and the manifest was
   *  not given. */
  manifestNotGiven:
    "The Guardian Wallet was read from the record's Charter block and was not held to the manifest the legal body commits to.",
  /** When the grant the document recites covers only a party whose own legal body reads active,
   *  and the document names a legal body that is neither the zero address nor the agent's own,
   *  whatever the verdict. */
  counterpartyAsStated:
    "The counterparty's legal body is the one the document states. The check tells whether it reads active in the record, not whether it is the legal body of the party the agent deals with: compare the two.",
});

/** The five sentences every result holds, in their order. */
export const ACT_CHECK_NOT_TOLD_ALWAYS: readonly string[] = Object.freeze([
  ACT_CHECK_NOT_TOLD.limitsDeclared,
  ACT_CHECK_NOT_TOLD.amountAsStated,
  ACT_CHECK_NOT_TOLD.kindAsStated,
  ACT_CHECK_NOT_TOLD.whenSigned,
  ACT_CHECK_NOT_TOLD.blockNotSigned,
]);

export interface ActChainReader {
  /** At one block: the chain's id, the block's number, whether `address` holds code there, and
   *  whether its isValidSignature(digest, signature) answered 0x1626ba7e (a revert is false). */
  erc1271(
    address: Address,
    digest: Hex,
    signature: Hex,
  ): Promise<{ chainId: number; block: bigint; hasCode: boolean; accepted: boolean }>;
}

export interface ActCheckInput {
  /** The signed act as received: any JSON value. */
  act: unknown;
  /** The answer of the lookup by agent, read at `recordUrl`. THE CALLER VERIFIED ITS STATEMENT. */
  answer: unknown;
  /** The address the caller read `answer` at, built from the base it pins. */
  recordUrl: string;
  /** The checker's clock, unix seconds; a fraction is rounded down. */
  nowSeconds: number;
  /** The `manifest` of the Charter text door's answer, when the caller read it. */
  manifest?: string;
  /** The answer of the lookup by address of the legal body the act names for the counterparty,
   *  its statement verified by the caller. */
  counterparty?: unknown;
  chain?: ActChainReader;
  /** The bytes of what the act is about. */
  content?: Uint8Array;
}

export interface ActCheckResult {
  verdict: ActCheckVerdict;
  /** The first check, in the order of `ACT_CHECK_REASONS`, that refused; else the first that could
   *  not tell; null when the act passes. */
  reason: ActCheckReason | null;
  /** The EIP-712 digest of the document, once its domain, type and words are the form's. */
  digest: Hex | null;
  /** Whose signatures count: the Agent Key's, and the Guardian Wallet's beside it where the
   *  document names the wallet the record shows. */
  signedBy: "agent_key" | "agent_key_and_guardian_wallet" | null;
  /** How the Agent Key's signature was accepted. */
  agentSignature: "key" | "erc1271" | null;
  /** The block an ERC-1271 answer was read at. */
  readAtBlock: string | null;
  /** What the grant says of this kind and amount, when it allows the act. */
  grantSays: GrantAllows | null;
  /** The sentences of `ACT_CHECK_NOT_TOLD` that apply, in their order. */
  notTold: string[];
}

/** The kinds a grant names an amount per thirty days for. */
const PER_THIRTY_DAYS_KINDS: readonly AgentActKind[] = ["buy", "pay", "engageContractor"];
/** The states the record gives a grant (`PublishedGrantState`). */
const KNOWN_GRANT_STATES: readonly string[] = [
  "in_force",
  "standing_not_active",
  "ended",
  "revoked",
];
/** The length of 65 bytes of hex, `0x` included. */
const SIGNATURE_65_HEX_LENGTH = 2 + 130;
const CANONICAL_DECIMAL = /^(?:0|[1-9][0-9]*)$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;

/**
 * The check of `input.act` against the record, in the order of `ACT_CHECK_REASONS` (the module's
 * header). Throws for a clock that is not a finite number, and passes on what the reader throws.
 */
export async function checkAgentAct(input: ActCheckInput): Promise<ActCheckResult> {
  return (await checkAgentActWithReasons(input)).result;
}

/**
 * The check (`checkAgentAct`) and every reason it found, in the order of `ACT_CHECK_REASONS`: for
 * checks 1 to 7, the one that refused. `result.reason` is the first of `found` that fails, else the
 * first of `found`. Throws for a clock (`nowSeconds`) that is not a finite number, the caller's
 * mistake, and passes on what the reader (`chain`) throws: a node that could not be read is not
 * an answer about the act, so no result is given then.
 */
export async function checkAgentActWithReasons(
  input: ActCheckInput,
): Promise<{ result: ActCheckResult; found: ActCheckReason[] }> {
  if (!Number.isFinite(input.nowSeconds))
    throw new Error("checkAgentAct: nowSeconds is not a finite number");
  const now = BigInt(Math.floor(input.nowSeconds));

  // ── 1 to 7: the document alone, to the first refusal ──
  // 1.
  const wire = readAgentAct(input.act);
  if (wire === null) return refusedAlone("act_malformed", null);
  const { typedData, signatures } = wire;
  const { domain, message: m } = typedData;
  // 2. A foreign `types` is refused by the reader, at 1.
  if (
    domain.name !== AGENT_ACT_DOMAIN_NAME ||
    domain.version !== AGENT_ACT_DOMAIN_VERSION ||
    typedData.primaryType !== AGENT_ACT_PRIMARY_TYPE
  )
    return refusedAlone("form_unknown", null);
  // 3.
  if (!AGENT_ACT_STATEMENTS_ACCEPTED.includes(m.statement))
    return refusedAlone("words_unknown", null);
  const digest = agentActDigest(typedData);
  // 4.
  const kind = m.kind;
  if (!isAgentActKind(kind)) return refusedAlone("kind_unknown", digest);
  // 5.
  if (!isAgentActAmount(m.amountUsd)) return refusedAlone("amount_malformed", digest);
  // 6.
  if (BigInt(m.contentHash) === 0n) return refusedAlone("content_missing", digest);
  // 7.
  const issuedAt = BigInt(m.issuedAt);
  const signBefore = BigInt(m.signBefore);
  if (signBefore <= issuedAt || signBefore - issuedAt > BigInt(AGENT_ACT_MAX_WINDOW_SECONDS))
    return refusedAlone("time_not_in_form", digest);

  // ── 8 to 39: every check that has something to read ──
  const found = new Set<ActCheckReason>();
  const namesGuardian = !isAddressEqual(m.guardianWallet, zeroAddress);

  // 8.
  if (issuedAt > now + BigInt(AGENT_ACT_MAX_AHEAD_SECONDS)) found.add("issued_ahead");
  // 9.
  const timePassed = now >= signBefore;
  if (timePassed) found.add("time_passed");
  // 10.
  if (input.content !== undefined && keccak256(input.content) !== m.contentHash)
    found.add("content_mismatch");

  // 11.
  const stated = statedFacts(input.answer);
  if (stated === null) found.add("no_legal_body");
  else {
    // 12.
    if (
      BigInt(domain.chainId) !== stated.chainId ||
      !isAddressEqual(domain.verifyingContract, stated.factory)
    )
      found.add("other_deployment");
    // 13.
    if (m.agentId !== stated.agentId || !isAddressEqual(m.legalBody, stated.legalBody))
      found.add("other_legal_body");
  }

  // 14.
  const charter = publishedCharter(input.answer);
  if (charter === null) found.add("charter_not_published");
  else {
    // 15. and 16.
    const formRecord = recordOfTheForm(charter);
    if (formRecord === null) found.add("form_not_in_record");
    else if (m.record !== formRecord || m.record !== input.recordUrl) found.add("record_mismatch");
  }

  // 17.
  if (
    stated !== null &&
    (m.legalName !== stated.legalName || m.filingNumber !== stated.filingNumber)
  )
    found.add("company_mismatch");

  // 18. The Agent Key: the statement's wallet, which the block must show as separate.
  let agentKey: Address | null = null;
  if (stated !== null && charter !== null) {
    if (showsAgentKey(charter, stated.agentWallet)) agentKey = stated.agentWallet;
    else found.add("no_agent_key");
  }

  // 19. to 23.
  let agentSignature: ActCheckResult["agentSignature"] = null;
  let readAtBlock: string | null = null;
  if (agentKey !== null && stated !== null && !timePassed) {
    const signature = signatures.agentKey;
    if (signature === null) found.add("agent_signature_missing");
    else if (isErc6492Signature(signature)) found.add("agent_signature_wrapped");
    else if (await isPlainSignatureOf(digest, signature, agentKey)) agentSignature = "key";
    else if (input.chain === undefined) found.add("node_needed");
    else {
      const read = await input.chain.erc1271(agentKey, digest, signature);
      if (!(Number.isSafeInteger(read.chainId) && BigInt(read.chainId) === stated.chainId))
        found.add("node_other_chain");
      else {
        readAtBlock = read.block.toString();
        // Only `true` accepts: a reader that answers another value (the raw bytes4, the code
        // itself) never makes a signature the Agent Key's.
        if (read.hasCode === true && read.accepted === true) agentSignature = "erc1271";
        else found.add("agent_signature_not_valid");
      }
    }
  }

  // 24. Only for a document that names a Guardian Wallet, against the block's.
  const guardianRead = namesGuardian && charter !== null;
  let guardianHeld = false;
  if (guardianRead) {
    const held =
      sameAddress(field(charter, "guardianWallet"), m.guardianWallet) &&
      (input.manifest === undefined ||
        stated === null ||
        manifestHolds(input.manifest, stated.oaManifestHash, m.guardianWallet));
    if (held) guardianHeld = true;
    else found.add("guardian_wallet_mismatch");
  }

  // 25. and 26. Against the wallet the document names; never taken to the reader.
  let guardianSigned = false;
  if (namesGuardian && !timePassed) {
    const signature = signatures.guardianWallet;
    if (signature === null) found.add("guardian_signature_missing");
    else if (await isPlainSignatureOf(digest, signature, m.guardianWallet)) guardianSigned = true;
    else found.add("guardian_signature_not_valid");
  }

  // 27.
  if (stated !== null && stated.standing !== "active") found.add("standing_not_active");

  // 28. to 39.
  let grantSays: GrantAllows | null = null;
  /** Checks 38 and 39 read a legal body the document names for the counterparty. */
  let counterpartyNamed = false;
  if (charter !== null) {
    const grant = grantAsItStands(charter);
    if (grant === null) found.add("grant_unreadable");
    else {
      // 29. and 30.
      const recitesIt = m.grantDigest === grant.digest;
      if (!recitesIt)
        found.add(
          grant.earlierDigests.includes(m.grantDigest) ? "grant_version_replaced" : "grant_unknown",
        );
      // 31.
      if (recitesIt && issuedAt < BigInt(grant.publishedAt)) found.add("issued_before_grant");
      // 32. and 33.
      if (grant.state === "revoked") found.add("grant_revoked");
      else if (grant.state === "ended" || !KNOWN_GRANT_STATES.includes(grant.state))
        found.add("grant_ended");
      else if (grant.state === "standing_not_active") found.add("standing_not_active");
      if (recitesIt) {
        // 34. to 36.
        const says = actUnderGrant(grant.choices, kind, m.amountUsd);
        if (says === "kind_not_allowed" || says === "amount_above_limit") found.add(says);
        else {
          grantSays = says;
          if (says === "with_guardian_signature" && !namesGuardian)
            found.add("guardian_signature_required");
        }
        // 37. to 39. A counterparty is another party: a document that names the agent's own legal
        // body names no legal body of the counterparty, whatever answer is given for it.
        if (grant.choices.counterparties === "active_legal_body") {
          if (
            isAddressEqual(m.counterpartyLegalBody, zeroAddress) ||
            isAddressEqual(m.counterpartyLegalBody, m.legalBody)
          )
            found.add("counterparty_not_named");
          else {
            counterpartyNamed = true;
            if (input.counterparty === undefined) found.add("counterparty_not_read");
            else if (
              !readsActive(input.counterparty, m.counterpartyLegalBody, stated?.chainId ?? null)
            )
              found.add("counterparty_not_active");
          }
        }
      }
    }
  }

  const refusal = firstFound(found, "fails");
  const unknown = firstFound(found, "cannot_tell");
  const notTold = [...ACT_CHECK_NOT_TOLD_ALWAYS];
  if (input.content === undefined) notTold.push(ACT_CHECK_NOT_TOLD.contentNotGiven);
  if (grantSays === "agent_alone" && PER_THIRTY_DAYS_KINDS.includes(kind))
    notTold.push(ACT_CHECK_NOT_TOLD.thirtyDays);
  if (agentSignature === "erc1271") notTold.push(ACT_CHECK_NOT_TOLD.accountAccepted);
  if (guardianRead && input.manifest === undefined)
    notTold.push(ACT_CHECK_NOT_TOLD.manifestNotGiven);
  if (counterpartyNamed) notTold.push(ACT_CHECK_NOT_TOLD.counterpartyAsStated);
  return {
    result: {
      verdict: refusal !== null ? "fails" : unknown !== null ? "cannot_tell" : "passes",
      reason: refusal ?? unknown,
      digest,
      signedBy:
        agentSignature === null
          ? null
          : namesGuardian && guardianSigned && guardianHeld
            ? "agent_key_and_guardian_wallet"
            : "agent_key",
      agentSignature,
      readAtBlock,
      grantSays,
      notTold,
    },
    // In the order of the reasons: the grant's state (32 and 33) can add `standing_not_active` (27)
    // after the checks of the digest the document recites.
    found: ACT_CHECK_REASONS.filter((r) => found.has(r)),
  };
}

/** A refusal by one of checks 1 to 7: nothing after it ran, and it is the one reason found. */
function refusedAlone(
  reason: ActCheckReason,
  digest: Hex | null,
): { result: ActCheckResult; found: ActCheckReason[] } {
  return {
    result: {
      verdict: "fails",
      reason,
      digest,
      signedBy: null,
      agentSignature: null,
      readAtBlock: null,
      grantSays: null,
      notTold: [...ACT_CHECK_NOT_TOLD_ALWAYS],
    },
    found: [reason],
  };
}

/** The first reason found, in the order of the check, whose verdict is `verdict`; or null. */
function firstFound(
  found: ReadonlySet<ActCheckReason>,
  verdict: Exclude<ActCheckVerdict, "passes">,
): ActCheckReason | null {
  return (
    ACT_CHECK_REASONS.find((r) => found.has(r) && ACT_CHECK_REASON_VERDICTS[r] === verdict) ?? null
  );
}

function isAgentActKind(kind: string): kind is AgentActKind {
  return (AGENT_ACT_KINDS as readonly string[]).includes(kind);
}

/** Whether `signature` is 65 bytes that recover, by plain ECDSA over `digest`, to `signer`. */
async function isPlainSignatureOf(digest: Hex, signature: Hex, signer: Address): Promise<boolean> {
  if (signature.length !== SIGNATURE_65_HEX_LENGTH) return false;
  try {
    return isAddressEqual(await recoverAddress({ hash: digest, signature }), signer);
  } catch {
    // An r or s out of range, or a v that is no recovery bit.
    return false;
  }
}

// ── Reading the answers: any JSON value, read for the keys the check needs ──

type Fields = Record<string, unknown>;

function isFields(v: unknown): v is Fields {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** `v[key]` when `v` is an object that holds `key` as its own; else undefined. */
function field(v: unknown, key: string): unknown {
  return isFields(v) && Object.hasOwn(v, key) ? v[key] : undefined;
}

function isAnAddress(v: unknown): v is Address {
  return typeof v === "string" && isAddress(v, { strict: false });
}

/** `v` is an address, the same as `address` in any letter case. */
function sameAddress(v: unknown, address: Address): boolean {
  return isAnAddress(v) && isAddressEqual(v, address);
}

/** What the check reads of the statement the caller verified. */
interface StatedFacts {
  chainId: bigint;
  factory: Address;
  agentId: string;
  legalBody: Address;
  agentWallet: Address;
  standing: string;
  legalName: string;
  filingNumber: string;
  /** In lower case. */
  oaManifestHash: string;
}

/** The facts of the answer's statement, or null when the answer carries none (or one whose
 *  message does not hold them in their JSON form). */
function statedFacts(answer: unknown): StatedFacts | null {
  const m = field(field(answer, "statement"), "message");
  const chainId = field(m, "chainId");
  const factory = field(m, "factory");
  const agentId = field(m, "agentId");
  const legalBody = field(m, "legalBody");
  const agentWallet = field(m, "agentWallet");
  const standing = field(m, "standing");
  const legalName = field(m, "legalName");
  const filingNumber = field(m, "filingNumber");
  const oaManifestHash = field(m, "oaManifestHash");
  if (
    typeof chainId !== "string" ||
    !CANONICAL_DECIMAL.test(chainId) ||
    typeof agentId !== "string" ||
    !CANONICAL_DECIMAL.test(agentId) ||
    !isAnAddress(factory) ||
    !isAnAddress(legalBody) ||
    !isAnAddress(agentWallet) ||
    typeof standing !== "string" ||
    typeof legalName !== "string" ||
    typeof filingNumber !== "string" ||
    typeof oaManifestHash !== "string" ||
    !HASH.test(oaManifestHash)
  )
    return null;
  return {
    chainId: BigInt(chainId),
    factory,
    agentId,
    legalBody,
    agentWallet,
    standing,
    legalName,
    filingNumber,
    oaManifestHash: oaManifestHash.toLowerCase(),
  };
}

/** The answer's Charter block when it reads `published`; else null. */
function publishedCharter(answer: unknown): Fields | null {
  const charter = field(answer, "charter");
  return isFields(charter) && charter.status === "published" ? charter : null;
}

/** The address of the agent's lookup the block names for this form, when the block publishes the
 *  form `novi.agent-act/1`; else null. */
function recordOfTheForm(charter: Fields): string | null {
  const actForm = field(charter, "actForm");
  const record = field(actForm, "record");
  return field(actForm, "status") === "published" &&
    field(actForm, "form") === AGENT_ACT_FORM &&
    typeof record === "string"
    ? record
    : null;
}

/** The block shows an Agent Key apart from the Guardian Wallet, and it is `wallet`. */
function showsAgentKey(charter: Fields, wallet: Address): boolean {
  const agentKey = field(charter, "agentKey");
  return (
    field(agentKey, "state") === "separate" &&
    !isAddressEqual(wallet, zeroAddress) &&
    sameAddress(field(agentKey, "address"), wallet)
  );
}

/** The manifest hashes to the statement's `oaManifestHash` and names `guardian` as the
 *  Guardian Wallet. */
function manifestHolds(manifest: string, oaManifestHash: string, guardian: Address): boolean {
  if (typeof manifest !== "string" || keccak256(stringToBytes(manifest)) !== oaManifestHash)
    return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifest);
  } catch {
    return false;
  }
  return sameAddress(field(parsed, "guardian"), guardian);
}

/** The grant as the block shows it, read from its canonical text. */
interface GrantAsItStands {
  /** In lower case. */
  digest: string;
  choices: GrantChoices;
  state: string;
  publishedAt: number;
  /** The digests of the versions a narrowing replaced, in lower case. */
  earlierDigests: string[];
}

/**
 * The block's grant as it stands (`grants[0]`), or null when it cannot be read: no grant, a value
 * not of its type, a canonical text that does not hash to the digest or does not read back as a
 * grant (`grantFromCanonical`).
 */
function grantAsItStands(charter: Fields): GrantAsItStands | null {
  const grants = field(charter, "grants");
  if (!Array.isArray(grants) || grants.length === 0) return null;
  const g: unknown = grants[0];
  const digest = field(g, "digest");
  const canonical = field(g, "canonical");
  const state = field(g, "state");
  const publishedAt = field(g, "publishedAt");
  const history = field(g, "history");
  if (
    typeof digest !== "string" ||
    !HASH.test(digest) ||
    typeof canonical !== "string" ||
    typeof state !== "string" ||
    typeof publishedAt !== "number" ||
    !Number.isSafeInteger(publishedAt) ||
    !Array.isArray(history)
  )
    return null;
  if (keccak256(stringToBytes(canonical)) !== digest.toLowerCase()) return null;
  const grant = grantFromCanonical(canonical);
  if (grant === undefined) return null;
  const earlierDigests = history.map((version: unknown) => field(version, "digest"));
  if (!earlierDigests.every((d): d is string => typeof d === "string" && HASH.test(d))) return null;
  return {
    digest: grant.digest,
    choices: grant.value.choices,
    state,
    publishedAt,
    earlierDigests: earlierDigests.map((d) => d.toLowerCase()),
  };
}

/** The counterparty's answer carries a statement about `legalBody`, for the chain of the agent's
 *  statement, whose standing reads active. */
function readsActive(counterparty: unknown, legalBody: Address, chainId: bigint | null): boolean {
  const m = field(field(counterparty, "statement"), "message");
  return (
    chainId !== null &&
    field(m, "chainId") === chainId.toString() &&
    sameAddress(field(m, "legalBody"), legalBody) &&
    field(m, "standing") === "active"
  );
}
