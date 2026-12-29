/** The card and the agent's mark: what is on them is true, and nothing more. */
import { describe, expect, test } from "vitest";
import { cardOf, dayInWords, groupDigits, mayInShort, mayLine, type MayRow } from "@/lib/journey/card";
import {
  BAND_LINES,
  RING_LINES,
  RING_POINTS,
  bandLines,
  between,
  initialOf,
  pathData,
  ringLines,
} from "@/lib/journey/mark";
import { emptyPermissions, type Permissions } from "@/lib/journey/permissions";
import { journeyAt } from "@/lib/journey/samples";
import { SCREENS, applyEvent, newJourney } from "@/lib/journey/state";
import { isStill } from "@/lib/journey/steps";
import { CARD } from "@/lib/journey/words";

describe("the card", () => {
  test("starts as an outline", () => {
    const card = cardOf(newJourney());
    expect([card.name, card.does, card.may, card.company]).toEqual([null, null, null, null]);
    expect(card.checks.every(({ passed }) => !passed)).toBe(true);
    expect([card.kit, card.status, card.filled, card.sealed]).toEqual(["none", "draft", false, false]);
  });

  const { permissions } = journeyAt("save");
  const { acts } = permissions;
  const mayWith = (more: Partial<Permissions>) =>
    cardOf({ ...journeyAt("save"), permissions: { ...permissions, ...more } }).may;

  /** A line of the table as it is read: its name, then what stands in its columns. */
  const read = ({ says, perAct, per30Days, words }: MayRow) =>
    [says, perAct, per30Days, words].filter((cell) => cell !== null);

  test("says what the agent may do as a table, each act with its own amounts", () => {
    const may = mayWith({})!;
    expect(may.rows.map(read)).toEqual([
      ["Provide its services", "1,000"],
      ["Accept jobs", "1,000"],
      ["Send invoices", "5,000"],
      ["Receive payments"],
      ["Buy", "300", "2,000"],
    ]);
    expect([may.thirty, may.above]).toEqual([true, "guardian_signature"]);
    expect(mayWith({ acts: { ...acts, buy: { ...acts.buy, allowed: false } } })?.thirty).toBe(false);
  });

  test("a limit is on it once it is whole, and what holds for all once all are", () => {
    const may = mayWith({ acts: { ...acts, buy: { ...acts.buy, above: "" } } })!;
    const buy = may.rows.find(({ of }) => of === "buy")!;
    expect(read(buy)).toEqual(["Buy"]);
    // It takes an amount, so its place in the table is a blank and not a tick.
    expect(buy.limited).toBe(true);
    expect(may.above).toBeNull();
  });

  test("marks the acts that may go above their limit, when only some may", () => {
    const closed = (act: "buy" | "issueInvoice") => ({ ...acts[act], above: "not_allowed" as const });
    const some = mayWith({ acts: { ...acts, buy: closed("buy"), issueInvoice: closed("issueInvoice") } })!;
    expect(some.above).toBe("some");
    expect(some.rows.filter(({ signed }) => signed).map(({ of }) => of)).toEqual([
      "provideServices",
      "acceptEngagement",
    ]);
    const none = mayWith({ acts: { ...emptyPermissions().acts, buy: closed("buy") } })!;
    expect(none.above).toBe("not_allowed");
  });

  const changed: Partial<Permissions> = {
    heavyActs: {
      ...permissions.heavyActs,
      employ: { mode: "guardian_signature", perAct: "" },
      borrow: { mode: "alone", perAct: "1,000" },
    },
    counterparties: "active_legal_body",
    ends: "date",
    endsOn: "2999-6-30",
  };

  test("says what the founder changed in the three more settings, a line each", () => {
    expect(mayWith(changed)?.rows.slice(5).map(read)).toEqual([
      ["Employ", CARD.withSignature],
      ["Borrow", "1,000"],
      [CARD.dealsWith, CARD.onlyLegalBodies],
      [CARD.until, "30 June 2999"],
    ]);
    // Borrowing on its own stops at its amount, so not every line goes above with a signature.
    expect(mayWith(changed)?.above).toBe("some");
    expect(mayInShort({ ...permissions, ...changed })).toContain("7 things");
    expect(dayInWords("2027-01-05")).toBe("5 January 2027");
  });

  test("an end date that is over, or that is no day, is not on it", () => {
    for (const endsOn of ["2020-12-31", "2027-6-", ""])
      expect(mayWith({ ends: "date", endsOn })?.rows.map(({ of }) => of), endsOn).not.toContain("ends");
  });

  test("the same lines are sentences in a text", () => {
    expect(mayWith(changed)?.rows.map(mayLine)).toEqual([
      "Provide its services: up to 1,000 US dollars per act. Above that, with your signature.",
      "Accept jobs: up to 1,000 US dollars per act. Above that, with your signature.",
      "Send invoices: up to 5,000 US dollars per act. Above that, with your signature.",
      "Receive payments",
      "Buy: up to 300 US dollars per act, 2,000 over thirty days. Above that, with your signature.",
      "Employ: With your signature",
      "Borrow: up to 1,000 US dollars per act. Nothing above that.",
      "Deals with: Active legal bodies",
      "Until: 30 June 2999",
    ]);
  });

  test("the company goes from its first name to its filed name and number", () => {
    expect(cardOf(journeyAt("companyDoes")).company).toEqual({
      name: "Atlas Freight DAO LLC",
      number: null,
    });
    const filed = applyEvent(journeyAt("wait"), {
      type: "filing",
      stage: "filed",
      name: "Atlas Shipping Desk DAO LLC",
      number: "N-1",
      refusedNames: [],
    });
    expect(cardOf(filed).company).toEqual({ name: "Atlas Shipping Desk DAO LLC", number: "N-1" });
    expect(cardOf(filed).status).toBe("filed");
  });

  test("the kit is kept before the payment, and the account recoverable only after it", () => {
    expect(cardOf(journeyAt("review")).kit).toBe("kept");
    expect(cardOf(journeyAt("receipt")).kit).toBe("recoverable");
  });

  test("a verified person only after the four checks", () => {
    expect(cardOf(journeyAt("identity")).guardian).toBe("2 of 4 checks passed");
    expect(cardOf(journeyAt("kit")).guardian).toBe("A verified person");
  });

  test("the mark fills with the wallet, and the seal closes only at the end", () => {
    for (const screen of SCREENS) {
      const card = cardOf(journeyAt(screen));
      expect(card.sealed, screen).toBe(screen === "live");
      expect(card.filled, screen).toBe(screen === "sign" || screen === "live");
      expect(card.still, screen).toBe(isStill(screen));
    }
  });

  test("groups digits by three", () => {
    expect([1, 999, 1000, 1250000].map(groupDigits)).toEqual(["1", "999", "1,000", "1,250,000"]);
  });
});

describe("the mark", () => {
  test("is the same for the same name, whatever its case and spaces around it", () => {
    expect(ringLines("Atlas")).toEqual(ringLines("  atlas "));
    expect(ringLines("Atlas")).not.toEqual(ringLines("Atlax"));
  });

  test("lies flat with no name, and never leaves its place with one", () => {
    const radii = (name: string) =>
      ringLines(name).flatMap((line) => line.map(([x, y]) => Math.hypot(x, y)));
    const flat = ringLines("").map((line) => line.map(([x, y]) => Math.hypot(x, y)));
    for (const line of flat) expect(Math.max(...line) - Math.min(...line)).toBeLessThan(1e-9);
    for (const name of ["a", "Atlas", "Z", "éclair", "東京", "a very long name for one agent", "🙂"]) {
      expect(Math.min(...radii(name)), name).toBeGreaterThan(44);
      expect(Math.max(...radii(name)), name).toBeLessThan(100);
    }
  });

  test("every mark has the same shape, so one moves into another", () => {
    const from = ringLines("");
    const to = ringLines("Atlas");
    expect(to).toHaveLength(RING_LINES);
    expect(to.every((line) => line.length === RING_POINTS)).toBe(true);
    expect(between(from, to, 1)).toEqual(to);
    expect(bandLines("Atlas", 320, 96)).toHaveLength(BAND_LINES);
    expect(pathData([[0, 0], [1.25, -2]], true)).toMatch(/^M0\.0 0\.0L1\.[23] -2\.0Z$/);
  });

  test("carries the first letter", () => {
    expect([initialOf(" atlas"), initialOf(""), initialOf("élan")]).toEqual(["A", "", "É"]);
  });
});
