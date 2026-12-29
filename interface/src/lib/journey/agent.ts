/** Connecting the agent: the tools it may run in, and what the founder types when they do it by
 *  hand. The sentences are in `words.ts`. */

/** Where an agent runs. The line to give it is the same; where to paste it is not. */
export const AGENT_TOOLS = ["claudeCode", "cursor", "codex", "other"] as const;
export type AgentTool = (typeof AGENT_TOOLS)[number];

const WALLET = /^0x[0-9a-fA-F]{40}$/;
const SIGNATURE = /^0x[0-9a-fA-F]{130,}$/;

export type WalletProblem = "missing" | "notWhole" | "yours";
/** What is wrong with a wallet's address, or null. The agent's wallet is never the founder's own:
 *  a signature must say which of the two acted. */
export function walletProblem(typed: string, own: string | null): WalletProblem | null {
  const address = typed.trim();
  if (address === "") return "missing";
  if (!WALLET.test(address)) return "notWhole";
  return own !== null && address.toLowerCase() === own.toLowerCase() ? "yours" : null;
}

export const signatureIsWhole = (typed: string): boolean => SIGNATURE.test(typed.trim());

/** Seconds left on a clock, never below zero. */
export const secondsLeft = (expiresAt: number, now: number): number =>
  Math.max(0, Math.ceil((expiresAt - now) / 1000));

/** 272 as "4:32". */
export const clock = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
