/**
 * What stands in the place of the Charter and of the declaration in the preview. They are no legal
 * texts and say so in their first line: they have the parts of the real ones, the founder's own
 * answers, and a line where the words will be. Those words are served by the server, and are not
 * written here.
 */
import { mayLine, mayOf } from "./card";
import type { Draft } from "./server";

const PLACE = "Sample line. The words of the Charter on this subject stand here.";
/** In the place of everything about an agent that comes later. */
export const LATER = "You choose this when you add your agent";
const parts = (title: string, lines: readonly string[]): string =>
  [`## ${title}`, lines.map((line) => `- ${line}`).join("\n"), PLACE].filter(Boolean).join("\n\n");

export function sampleCharter(
  draft: Draft,
  filed: { name: string; number: string } | null = null,
): string {
  const alone = draft.way === "companyFirst";
  return [
    "Sample text for this preview. It is not the Charter, and it binds nobody.",
    filed === null ? "# The Charter, as a preview" : "# The Charter, final text",
    "Below are the parts of the Charter, with the answers you gave. The real text is written in full.",
    parts("The agent", [
      `Its name: ${alone ? LATER : draft.agentName.trim()}`,
      `What it does: ${alone ? LATER : draft.agentDoes.trim()}`,
    ]),
    parts(
      "What it may do on its own",
      alone ? [LATER] : (mayOf(draft.permissions)?.rows.map(mayLine) ?? []),
    ),
    parts("The Guardian", ["You, a verified person"]),
    parts("Its company", [
      `Its filed name: ${filed?.name ?? "added when Wyoming files it"}`,
      `Its filing number: ${filed?.number ?? "added when Wyoming files it"}`,
    ]),
    parts("How it is changed", []),
    parts("What is on the public record", []),
    parts("How it ends", []),
    "End of the sample.",
  ].join("\n\n");
}

/** The company's name and number are the founder's; the account is the one their kit names. */
export function sampleDeclaration({ name, number }: { name: string; number: string }): string {
  return [
    "Sample text for this preview. It is not the declaration, and it binds nobody.",
    "# The declaration, as a sample",
    "Below is what the declaration names. Its real words are not written yet.",
    parts("The company", [`Its name: ${name.trim()}`, `Its filing number: ${number.trim()}`]),
    parts("Who signs", ["You, as the person who may act for this company"]),
    parts("The account it names", ["Your account with Novi Corpus, with your recovery kit in it"]),
    "End of the sample.",
  ].join("\n\n");
}
