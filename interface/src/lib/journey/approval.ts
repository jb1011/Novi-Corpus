/**
 * What the founder approves, and with what.
 *
 * An approval is one prompt of the founder's own sign-in: Face ID, or their wallet. This page never
 * holds what signs; it asks, and gets a signature or nothing. The last approval of the journey has
 * three parts (the Charter, the link, the identity) and may take one prompt or three.
 */
import type { ApprovalStage, JourneyServer } from "./server";
import type { JourneyState } from "./state";

/** Who is asked. The identity of an agent may belong to a wallet that is not the founder's. */
export type Approving = "you" | "identityOwner";
export type ApprovalOf = "kit" | "declaration" | "agentWallet" | "paidTo" | SignedStage;

export interface Approver {
  /** The signature, or null when the window was closed. */
  approve(request: { of: ApprovalOf; by: Approving }): Promise<string | null>;
}

/** The parts of the last approval that somebody signs. The legal body is created by us. */
export type SignedStage = Exclude<ApprovalStage, "creating" | "live">;
export const APPROVAL_STAGES: readonly ApprovalStage[] = [
  "adopting",
  "linking",
  "creating",
  "pointing",
  "live",
];

/** One prompt of the last approval, and the parts it signs. */
export type Prompt = { by: Approving; covers: readonly SignedStage[] };

/** The prompts to come, in order: Face ID signs all it can at once, a wallet asks for each part, and
 *  the wallet that owns the agent's identity signs what touches that identity. */
export function promptsOf(state: Pick<JourneyState, "account" | "identityOwner">): Prompt[] {
  const onIdentity: Approving = state.identityOwner === null ? "you" : "identityOwner";
  if (state.account?.way !== "wallet" && onIdentity === "you")
    return [{ by: "you", covers: ["adopting", "linking", "pointing"] }];
  return [
    { by: "you", covers: ["adopting"] },
    { by: onIdentity, covers: ["linking"] },
    { by: onIdentity, covers: ["pointing"] },
  ];
}

export type ApprovalMove =
  | { kind: "stage"; stage: ApprovalStage }
  /** A prompt is open: the one at `at`. */
  | { kind: "asks"; at: number }
  /** The founder closed it. What was signed before it stays signed. */
  | { kind: "closed" };

/** The last approval from where it stands to the end, or to a prompt that is closed. The server says
 *  which part it is at; a prompt opens when its first part comes. */
export async function* runApproval(
  prompts: readonly Prompt[],
  server: Pick<JourneyServer, "startApproval" | "readApproval" | "giveApproval">,
  approver: Approver,
): AsyncGenerator<ApprovalMove> {
  const given = new Set<Prompt>();
  await server.startApproval();
  for (;;) {
    const stage = await server.readApproval();
    yield { kind: "stage", stage };
    if (stage === "live") return;
    const prompt = prompts.find(({ covers }) => covers[0] === stage);
    if (prompt === undefined || given.has(prompt)) continue;
    yield { kind: "asks", at: prompts.indexOf(prompt) };
    const signature = await approver.approve({ of: prompt.covers[0], by: prompt.by });
    if (signature === null) {
      yield { kind: "closed" };
      return;
    }
    await server.giveApproval(prompt.covers, signature);
    given.add(prompt);
  }
}
