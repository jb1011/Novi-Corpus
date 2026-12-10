import { type LegalText, defineLegalText } from "./index";

/**
 * The declaration of where the Guardian lives: the Guardian chooses a country, and for the United
 * States a state, and confirms the statement below. The statement is the text's template. The
 * question and the help a screen shows above the choice are two constants beside it, words of the
 * same version, as the adoption's rule sits beside the adoption's words. A screen shows all three
 * word for word. None has a placeholder: the place chosen is kept beside the version, not in the
 * words.
 *
 * A changed statement, question or help is a new version: new constants under new names, a new
 * entry at the end of the list of versions, and the three names served moved to it in the same
 * commit.
 */

/** The question a screen asks above the list of countries. */
export const GUARDIAN_RESIDENCE_QUESTION_2026_12_DRAFT_1: string = "Where do you live?";

/** The help a screen shows under the question. */
export const GUARDIAN_RESIDENCE_HELP_2026_12_DRAFT_1: string =
  "Choose the country where you have your home. It is not always the country of your passport. If you live in the United States, choose your state too.";

/** The statement the Guardian confirms: one sentence set, with no field. */
export const GUARDIAN_RESIDENCE_DECLARATION_2026_12_DRAFT_1: LegalText<Record<string, never>> =
  defineLegalText<Record<string, never>>({
    id: "guardian-residence-declaration",
    version: "2026-12-draft-1",
    status: "draft",
    template:
      "I live in the country, and for the United States the state, that I have chosen here. If that changes, I will tell Novi Corpus before I place another order.",
  });

/**
 * Every version of the declaration, oldest first. A changed text is a NEW entry at the end. An
 * entry is never edited or removed: a stored declaration names the version it was made under.
 */
export const GUARDIAN_RESIDENCE_DECLARATION_VERSIONS: readonly LegalText<Record<string, never>>[] =
  Object.freeze([GUARDIAN_RESIDENCE_DECLARATION_2026_12_DRAFT_1]);

/** The declaration a deployment asks, where it asks one. */
export const GUARDIAN_RESIDENCE_DECLARATION: LegalText<Record<string, never>> =
  GUARDIAN_RESIDENCE_DECLARATION_2026_12_DRAFT_1;

/** The question served: the one of the declaration served. */
export const GUARDIAN_RESIDENCE_QUESTION: string = GUARDIAN_RESIDENCE_QUESTION_2026_12_DRAFT_1;

/** The help served: the one of the declaration served. */
export const GUARDIAN_RESIDENCE_HELP: string = GUARDIAN_RESIDENCE_HELP_2026_12_DRAFT_1;

/**
 * What the residence doors answer beside a declaration that waits for an operator's decision: the
 * post, beside the row it has just written, and the read, beside the current declaration. The
 * sentence of the gate's refusal `residence_under_review` without its last words, "Nothing was
 * changed.": the post has just written a row, and the read refuses nothing. Not a refusal, so not
 * a code of `sentences.ts`, and not words the Guardian confirms, so not part of the declaration's
 * version.
 */
export const GUARDIAN_RESIDENCE_HELD_SENTENCE: string =
  "We are checking by hand what you told us about where you live, which can take up to two working days.";
