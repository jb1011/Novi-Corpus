/**
 * The formed door's create, once per mount (`formedCreate`).
 *
 * A formed company is a filing: on production a second company is a second real filing. A click's
 * attempt is held from its first line, so a double click in one tick and a click between the
 * party's create and the company's start nothing; it is let go only when the attempt ends before a
 * company exists. Once one exists the button stays locked, and while the page has not moved on the
 * step says the company is created and to reload.
 */
import { describe, expect, test } from "vitest";
import {
  formedAttemptAfter,
  formedCreateControls,
  mayStartFormedCreate,
  type FormedCreateAttempt,
} from "@/lib/legalBody/formedCreate";

describe("may a click start a create", () => {
  test.each<[FormedCreateAttempt, boolean]>([
    ["idle", true],
    // A double click in one tick, or a click between the party's create and the company's.
    ["running", false],
    // A company exists for this mount.
    ["created", false],
  ])("%s: %s", (attempt, may) => {
    expect(mayStartFormedCreate(attempt)).toBe(may);
  });
});

describe("the attempt once a click's chain has ended", () => {
  test("an attempt that ended before a company existed lets go: the next click may try again", () => {
    expect(formedAttemptAfter("running")).toBe("idle");
    expect(mayStartFormedCreate(formedAttemptAfter("running"))).toBe(true);
  });

  test("a company that exists keeps the attempt for the life of the step", () => {
    expect(formedAttemptAfter("created")).toBe("created");
    expect(mayStartFormedCreate(formedAttemptAfter("created"))).toBe(false);
  });

  test("an idle attempt stays idle", () => {
    expect(formedAttemptAfter("idle")).toBe("idle");
  });
});

describe("the button and the created sentence", () => {
  test("before any create: the button is live, and nothing is said", () => {
    expect(formedCreateControls({ created: false, pending: false, namesMissing: false })).toEqual({
      disabled: false,
      loading: false,
      createdSentence: false,
    });
  });

  test("while a create runs: the button shows its loading state, and nothing is said yet", () => {
    expect(formedCreateControls({ created: false, pending: true, namesMissing: false })).toEqual({
      disabled: false,
      loading: true,
      createdSentence: false,
    });
  });

  test("once a company exists: the button is locked for good, and the step says so", () => {
    for (const pending of [false, true])
      for (const namesMissing of [false, true])
        expect(formedCreateControls({ created: true, pending, namesMissing })).toEqual({
          disabled: true,
          loading: false,
          createdSentence: true,
        });
  });

  test("production with no names on the identity record: the button is locked, nothing created is said", () => {
    expect(formedCreateControls({ created: false, pending: false, namesMissing: true })).toEqual({
      disabled: true,
      loading: false,
      createdSentence: false,
    });
  });
});
