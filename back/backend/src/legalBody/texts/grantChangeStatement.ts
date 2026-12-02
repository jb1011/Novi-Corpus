/**
 * The words of a change of a grant: what a Guardian signs, inside the typed data of a narrowing or
 * of a revocation (`grantChange.ts`), to narrow or revoke a grant of its Legal Body. Each is a
 * draft, like the Charter it acts under. A changed sentence is a new constant under a new name, and
 * a stored change keeps the words it was signed with. Before a later wording replaces either entry
 * of `GRANT_CHANGE_STATEMENTS`, the stored check (`storedGrantChangeMessage`, `grantChange.ts`)
 * must first accept the earlier words for the rows signed under them; until it does, every stored
 * change of that kind reads `change_not_signed`.
 */

/** The words by which a Guardian narrows a grant: one sentence set, with no field. The message
 *  names the grant, the version narrowed and the version it becomes. */
export const GRANT_NARROWING_STATEMENT_2026_12_DRAFT_1: string =
  "As the Guardian, I narrow the grant named in this message to the version named in this message, under section 5.8 of the Legal Body Charter of the Legal Body named in this message. I understand that the narrowing takes effect when Novi Corpus publishes it in its record, that it does not undo an act that was within the grant when it was made, and that widening the grant again is an amendment of the Charter under section 5.3(b).";

/** The words by which a Guardian revokes a grant: one sentence set, with no field. The message
 *  names the grant and the version revoked. */
export const GRANT_REVOCATION_STATEMENT_2026_12_DRAFT_1: string =
  "As the Guardian, I revoke the grant named in this message, under section 5.8 of the Legal Body Charter of the Legal Body named in this message. I understand that the revocation takes effect when Novi Corpus publishes it in its record, that it does not undo an act that was within the grant when it was made, and that giving the agent authority again is an amendment of the Charter under section 5.3(b).";

/** The words a change of each kind is signed in, by the kind a stored change names: the only words
 *  the server serves for a change, and the only ones a stored change is checked against. Before a
 *  later wording replaces either entry, the stored check (`storedGrantChangeMessage`,
 *  `grantChange.ts`) must first accept the earlier words for the rows signed under them; until it
 *  does, every stored change of that kind reads `change_not_signed`. */
export const GRANT_CHANGE_STATEMENTS: Readonly<{ narrowed: string; revoked: string }> =
  Object.freeze({
    narrowed: GRANT_NARROWING_STATEMENT_2026_12_DRAFT_1,
    revoked: GRANT_REVOCATION_STATEMENT_2026_12_DRAFT_1,
  });
