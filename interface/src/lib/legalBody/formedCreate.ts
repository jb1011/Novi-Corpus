/**
 * The formed door's "Create the company", once per mount.
 *
 * A formed company is a filing: on production a second company is a second real filing. So the
 * step creates at most one company while it is on screen, whatever the clicks. A click's attempt is
 * held in a ref from the first line of its handler (`mayStartFormedCreate`, then `running`), which
 * refuses a double click in one tick and a click between the party's create and the company's. It
 * becomes `created` the moment the company exists, and is let go only when the attempt ends before
 * that (`formedAttemptAfter`).
 *
 * The create reads the tenant's companies list again before it settles, so the flow moves on to the
 * company's next step and the step leaves the page. If the page is still on the step once a company
 * exists (the list's read failed, or did not hold it yet), the button stays locked and the step says
 * the company is created and to reload (`formedCreateControls`).
 */

/** A click's attempt: none, one running, or a company that exists for this mount. */
export type FormedCreateAttempt = "idle" | "running" | "created";

/** A click may start a create only when no attempt runs and no company exists for this mount. */
export function mayStartFormedCreate(attempt: FormedCreateAttempt): boolean {
  return attempt === "idle";
}

/** The attempt once a click's chain has ended: a company that exists keeps it for the life of the
 *  step; an attempt that ended before one existed lets go, so the next click may try again. */
export function formedAttemptAfter(attempt: FormedCreateAttempt): FormedCreateAttempt {
  return attempt === "created" ? "created" : "idle";
}

export type FormedCreateControls = {
  /** The button takes no click. */
  disabled: boolean;
  /** The button shows that a create is running. */
  loading: boolean;
  /** The step says the company is created and to reload the page. */
  createdSentence: boolean;
};

/**
 * The button and the created sentence, from the step's state: `created` once a company exists for
 * this mount, `pending` while the party's or the company's create runs, `namesMissing` on production
 * when the identity record has no names yet. A step that moves on leaves the page, so the sentence
 * is read only on a page that did not.
 */
export function formedCreateControls(input: {
  created: boolean;
  pending: boolean;
  namesMissing: boolean;
}): FormedCreateControls {
  if (input.created) return { disabled: true, loading: false, createdSentence: true };
  return { disabled: input.namesMissing, loading: input.pending, createdSentence: false };
}
