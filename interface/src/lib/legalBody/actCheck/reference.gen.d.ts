/**
 * The types of `reference.gen.js`, the backend's reference check of an agent's signed act as the
 * website runs it. That file is generated (`npm run gen:act-check` in back/backend); these types
 * are copied by hand from the backend's own (`back/backend/src/legalBody/agentActCheck.ts`,
 * `agentAct.ts`, `agentActNode.ts`, `publicStatement.ts`), under the same names, with every
 * reason typed as a string. Import the copy as `./actCheck/reference.gen.js`, with the extension.
 */
import type { Address, Hex, Transport } from "viem";

export interface AgentActMessage {
  statement: string;
  legalName: string;
  filingNumber: string;
  agentId: string;
  legalBody: Address;
  record: string;
  grantDigest: Hex;
  kind: string;
  amountUsd: string;
  counterpartyLegalBody: Address;
  contentHash: Hex;
  guardianWallet: Address;
  issuedAt: string;
  signBefore: string;
}

export interface AgentActTypedData {
  domain: { name: string; version: string; chainId: number; verifyingContract: Address };
  types: {
    EIP712Domain: readonly { name: string; type: string }[];
    AgentAct: readonly { name: string; type: string }[];
  };
  primaryType: string;
  message: AgentActMessage;
}

export interface AgentActWire {
  typedData: AgentActTypedData;
  signatures: { agentKey: Hex | null; guardianWallet: Hex | null };
}

export interface ActChainReader {
  erc1271(
    address: Address,
    digest: Hex,
    signature: Hex,
  ): Promise<{ chainId: number; block: bigint; hasCode: boolean; accepted: boolean }>;
}

export interface ActCheckInput {
  act: unknown;
  answer: unknown;
  recordUrl: string;
  nowSeconds: number;
  manifest?: string;
  counterparty?: unknown;
  chain?: ActChainReader;
  content?: Uint8Array;
}

export interface ActCheckResult {
  verdict: "passes" | "fails" | "cannot_tell";
  reason: string | null;
  digest: Hex | null;
  signedBy: "agent_key" | "agent_key_and_guardian_wallet" | null;
  agentSignature: "key" | "erc1271" | null;
  readAtBlock: string | null;
  grantSays: "agent_alone" | "with_guardian_signature" | null;
  notTold: string[];
}

export declare const ACT_CHECK_REASONS: readonly string[];
export declare const ACT_CHECK_REASON_VERDICTS: Readonly<Record<string, "fails" | "cannot_tell">>;
export declare const ACT_CHECK_SENTENCES: Readonly<Record<string, string>>;
export declare function checkAgentActWithReasons(
  input: ActCheckInput,
): Promise<{ result: ActCheckResult; found: string[] }>;

export declare const AGENT_ACT_FIELDS: readonly { readonly name: string; readonly type: string }[];
export declare const AGENT_ACT_FORM: "novi.agent-act/1";
export declare function readAgentAct(value: unknown): AgentActWire | null;
export declare function agentActDigest(typedData: AgentActTypedData): Hex;

export declare function agentActNodeReader(transport: Transport): ActChainReader;

export declare function verifyPublicStatement(
  signed: unknown,
  opts: { attestor: Address; expectedChainId: number; nowSeconds: number },
): Promise<boolean>;
