import { redactPii } from "../formation/pii";

/**
 * S5 — the money-path decision trail. One JSON line per event to stdout -> journald; no new
 * infra, `journalctl | grep` is the v1 query tool. This gap cost us twice in one week: an
 * undiagnosable World verify failure and an unexplainable Turnkey quota exhaustion.
 *
 * NEVER pass secrets in `fields` — amounts, paths, reasons, ids, addresses only (same discipline
 * as env.ts's redact()). Events are flat and grep-able: `journalctl -u legalbody-api | grep opslog`.
 */

/**
 * The fields whose VALUES are free text, and therefore the fields that can carry text we did not
 * write (design §4).
 *
 * Everything else an ops line holds is ours: an id, a count, a state, an event name. These four
 * are where a third party's sentence ends up — a provider's validation error quoting the field it
 * refused, an exception message embedding the request body — and that sentence is the one leak
 * vector for an SSN that no producer can be trusted to close on its own. So the redaction is
 * HERE, at the write, rather than at each of the dozens of call sites.
 */
const FREE_TEXT_FIELD = /error|message|reason|detail/i;

/** Whoever else reads the process's lines as they are written: the API's alert forwarder. */
export type OpsLineTap = (event: string, fields: Readonly<Record<string, unknown>>) => void;

let tap: OpsLineTap | undefined;

/**
 * One tap per process, or none (`undefined`). It gets each line's event and its fields as written
 * (free text redacted), after the line. A tap that throws changes nothing for the caller: the line
 * is the record, the tap a convenience.
 */
export function setOpsLineTap(next: OpsLineTap | undefined): void {
  tap = next;
}

export function opsLog(event: string, fields: Record<string, unknown> = {}): void {
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields))
    safe[k] = typeof v === "string" && FREE_TEXT_FIELD.test(k) ? redactPii(v) : v;
  console.log(JSON.stringify({ opslog: event, at: new Date().toISOString(), ...safe }));
  if (tap === undefined) return;
  try {
    tap(event, safe);
  } catch {
    // The line is written; a broken tap must never break the caller.
  }
}
