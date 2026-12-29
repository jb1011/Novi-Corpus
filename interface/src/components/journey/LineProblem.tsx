import {
  permissionsProblems,
  type Permissions,
  type PermissionsLine,
  type PermissionsProblem,
} from "@/lib/journey/permissions";
import { LOCKS } from "@/lib/journey/words";

/** Problems worth saying beside the line while it is being filled. What is only missing is not one:
 *  the reason beside the button asks for it. */
const SAID_ON_THE_LINE: readonly PermissionsProblem[] = ["per30DaysBelowPerAct", "tooMuch", "endsPast"];

export function LineProblem({
  permissions,
  line,
}: {
  permissions: Permissions;
  line: PermissionsLine;
}) {
  const problem = permissionsProblems(permissions).find((found) => found.line === line)?.problem;
  return problem !== undefined && SAID_ON_THE_LINE.includes(problem) ? (
    <p className="j-problem">{LOCKS.may[problem]}</p>
  ) : null;
}
