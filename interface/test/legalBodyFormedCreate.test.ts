/**
 * The formed door's create, once per mount: the gate and its run (`formedCreate`, whose header
 * tells why). The run is checked with a plain `{ current }` object and real async chains.
 */
import { describe, expect, test } from "vitest";
import {
  formedAttemptAfter,
  formedCreateControls,
  mayStartFormedCreate,
  runFormedCreate,
  type FormedCreateAttempt,
} from "@/lib/legalBody/formedCreate";

/** A wait the test opens by hand. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((done) => {
    open = done;
  });
  return { opened, open };
}

/** One macrotask: every chain started so far has reached its first wait. */
const tick = () => new Promise<void>((done) => setTimeout(done, 0));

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

describe("a click's run", () => {
  test("two calls in one tick: one chain runs", async () => {
    const ref = { current: "idle" as FormedCreateAttempt };
    let runs = 0;
    const chain = async (hold: () => void) => {
      runs += 1;
      await tick();
      hold();
    };
    await Promise.all([runFormedCreate(ref, chain), runFormedCreate(ref, chain)]);
    expect(runs).toBe(1);
    expect(ref.current).toBe("created");
  });

  test("a call while a chain waits (between the party's create and the company's) is refused", async () => {
    const ref = { current: "idle" as FormedCreateAttempt };
    const party = gate();
    let firstRuns = 0;
    let secondRuns = 0;
    const first = runFormedCreate(ref, async (hold) => {
      firstRuns += 1;
      await party.opened;
      hold();
    });
    await tick();
    expect(ref.current).toBe("running");
    await runFormedCreate(ref, async () => {
      secondRuns += 1;
    });
    expect(secondRuns).toBe(0);
    party.open();
    await first;
    expect(firstRuns).toBe(1);
    expect(ref.current).toBe("created");
  });

  test("a chain that ends before a company exists lets go: a retry runs", async () => {
    const ref = { current: "idle" as FormedCreateAttempt };
    let runs = 0;
    // The step's failures say their sentence and return: no company, no throw.
    const refused = async () => {
      runs += 1;
      await tick();
    };
    await runFormedCreate(ref, refused);
    expect(ref.current).toBe("idle");
    await runFormedCreate(ref, refused);
    expect(runs).toBe(2);
  });

  test("a chain that throws before a company exists lets go, and the throw reaches the caller", async () => {
    const ref = { current: "idle" as FormedCreateAttempt };
    await expect(
      runFormedCreate(ref, async () => {
        await tick();
        throw new Error("before the company");
      }),
    ).rejects.toThrow("before the company");
    expect(ref.current).toBe("idle");
    let retried = 0;
    await runFormedCreate(ref, async () => {
      retried += 1;
    });
    expect(retried).toBe(1);
  });

  test("once the chain holds a company, a later call is refused", async () => {
    const ref = { current: "idle" as FormedCreateAttempt };
    await runFormedCreate(ref, async (hold) => {
      await tick();
      hold();
    });
    expect(ref.current).toBe("created");
    let later = 0;
    await runFormedCreate(ref, async () => {
      later += 1;
    });
    expect(later).toBe(0);
    expect(ref.current).toBe("created");
  });

  test("a chain that throws after the company exists still holds it", async () => {
    const ref = { current: "idle" as FormedCreateAttempt };
    await expect(
      runFormedCreate(ref, async (hold) => {
        await tick();
        hold();
        throw new Error("after the company");
      }),
    ).rejects.toThrow("after the company");
    expect(ref.current).toBe("created");
    let later = 0;
    await runFormedCreate(ref, async () => {
      later += 1;
    });
    expect(later).toBe(0);
  });
});

describe("the button, the fields and the created sentence", () => {
  test("before any create: the button and the fields are live, and nothing is said", () => {
    expect(formedCreateControls({ created: false, pending: false, namesMissing: false })).toEqual({
      disabled: false,
      loading: false,
      fieldsDisabled: false,
      createdSentence: false,
    });
  });

  test("while a create runs: the button shows its loading state, and nothing is said yet", () => {
    expect(formedCreateControls({ created: false, pending: true, namesMissing: false })).toEqual({
      disabled: false,
      loading: true,
      fieldsDisabled: false,
      createdSentence: false,
    });
  });

  test("once a company exists: the button and the fields are locked for good, and the step says so", () => {
    for (const pending of [false, true])
      for (const namesMissing of [false, true])
        expect(formedCreateControls({ created: true, pending, namesMissing })).toEqual({
          disabled: true,
          loading: false,
          fieldsDisabled: true,
          createdSentence: true,
        });
  });

  test("production with no names on the identity record: the button is locked, the fields are not, nothing created is said", () => {
    expect(formedCreateControls({ created: false, pending: false, namesMissing: true })).toEqual({
      disabled: true,
      loading: false,
      fieldsDisabled: false,
      createdSentence: false,
    });
  });
});
