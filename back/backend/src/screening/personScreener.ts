import type { Secret } from "../formation/pii";
import { OpenSanctionsMatch, type ScreenVerdict } from "./openSanctionsMatch";

/**
 * The person screen (identity check plan, Task 5): the verified person's name, and the birth date
 * when the document gave one, searched against sanctions and politically-exposed-person lists
 * through OpenSanctions' match API. The session service calls it once per completed check.
 *
 * The round trip is `OpenSanctionsMatch`'s (the URL, the two headers, the deadline, the size cap,
 * no redirect, the error rules); this screener builds its one query and keeps only the verdict:
 *
 * - One query, `q`: `{ schema: "Person", properties: { name: [name], birthDate: [date] } }`,
 *   `birthDate` left out when there is none. A blank name, or a birth date not shaped
 *   `YYYY-MM-DD`, is an error and nothing is sent.
 * - `"hit"`, `"clear"` or `"error"`, never a throw. A hit is a review for the caller, never a
 *   refusal here; an error is never read as clear.
 *
 * Each error writes ONE ops line, `person_screen_error { status }`: CRITICAL on a 401, a 402 or a
 * 403 (the key refused, or its credits spent: no screen runs, so no check completes, until a
 * person acts), a warning otherwise. Never the query, the name, the birth date, the key or the
 * body. Nothing of the answer is kept here: the verdict is the only thing returned, and the caller
 * decides what of it to record.
 */

export {
  OPENSANCTIONS_MATCH_URL,
  OPENSANCTIONS_TIMEOUT_MS,
  type ScreenVerdict,
} from "./openSanctionsMatch";

/** The screening seam the identity session service calls. Tests fake it; production is OpenSanctions. */
export interface PersonScreener {
  screenPerson(q: { name: string; birthDate: string | null }): Promise<ScreenVerdict>;
}

/** The person screen keeps the verdict only, never the entries: five results, as pinned. */
const PERSON_RESULT_LIMIT = 5;

export class OpenSanctionsPersonScreener implements PersonScreener {
  readonly #match: OpenSanctionsMatch;

  constructor(opts: {
    apiKey: Secret;
    dataset: string;
    threshold: number;
    fetch?: typeof fetch;
    timeoutMs?: number;
  }) {
    this.#match = new OpenSanctionsMatch({
      ...opts,
      limit: PERSON_RESULT_LIMIT,
      errorEvent: "person_screen_error",
    });
  }

  async screenPerson(q: { name: string; birthDate: string | null }): Promise<ScreenVerdict> {
    const properties: Record<string, string[]> = { name: [q.name] };
    if (q.birthDate !== null) properties.birthDate = [q.birthDate];
    return (await this.#match.match({ schema: "Person", properties })).verdict;
  }
}
