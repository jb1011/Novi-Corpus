import { accessView } from "../access/access";
import { opsLog } from "../observability/opsLog";
import type { ApiDeps } from "./app";
import { errorNameOf } from "./routes/legalBodies";

/**
 * The funnel's first stage, once the account that signs in is known: its first sign-in, kept for
 * good (a later one writes nothing). For every door that opens a session. A record that fails never
 * fails the sign-in, and its ops line names the error only, never the account.
 *
 * Where the access list is required, an account none of whose wallets is on it signs in all the
 * same but is not noted: one ops line, with no address, counts it instead; once listed, its next
 * sign-in notes it. A list that cannot be read notes nothing, and never fails the sign-in either:
 * its own line, `access_list_unreadable`, names the error only, so the operator looks at the list.
 */
export function noteFirstSignIn(
  deps: Pick<ApiDeps, "access" | "tenantFirstSeen">,
  accountId: string,
  at: number,
): void {
  let listed: boolean | undefined;
  try {
    listed = accessView(deps.access, accountId).listed;
  } catch (e) {
    opsLog("access_list_unreadable", { errorName: errorNameOf(e) });
  }
  try {
    if (listed === false) opsLog("sign_in_not_listed", {});
    else if (listed === true) deps.tenantFirstSeen?.recordFirstSeen(accountId, at);
  } catch (e) {
    opsLog("tenant_first_seen_failed", { errorName: errorNameOf(e) });
  }
}
