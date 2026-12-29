/**
 * What stands in the place of the Charter in the preview. It is no legal text and says so in its
 * first line: it has the real one's parts, the founder's own answers, and a line where the words
 * will be. Those words are served by the server, and are not written here.
 */
import { mayLine, mayOf } from "./card";
import type { Draft } from "./server";

const PLACE = "Sample line. The words of the Charter on this subject stand here.";
const parts = (title: string, lines: readonly string[]): string =>
  [`## ${title}`, lines.map((line) => `- ${line}`).join("\n"), PLACE].filter(Boolean).join("\n\n");

export function sampleCharter(
  draft: Draft,
  filed: { name: string; number: string } | null = null,
): string {
  return [
    "Sample text for this preview. It is not the Charter, and it binds nobody.",
    filed === null ? "# The Charter, as a preview" : "# The Charter, final text",
    "Below are the parts of the Charter, with the answers you gave. The real text is written in full.",
    parts("The agent", [`Its name: ${draft.agentName.trim()}`, `What it does: ${draft.agentDoes.trim()}`]),
    parts("What it may do on its own", mayOf(draft.permissions)?.rows.map(mayLine) ?? []),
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
