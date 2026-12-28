/** The card and the agent's mark: what is on them is true, and nothing more. */
import { describe, expect, test } from "vitest";
import { cardOf, groupDigits } from "@/lib/journey/card";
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
import { journeyAt } from "@/lib/journey/samples";
import { SCREENS, applyEvent, newJourney } from "@/lib/journey/state";
import { isStill } from "@/lib/journey/steps";

describe("the card", () => {
  test("starts as an outline", () => {
    const card = cardOf(newJourney());
    expect([card.name, card.does, card.may, card.company]).toEqual([null, null, null, null]);
    expect(card.checks.every(({ passed }) => !passed)).toBe(true);
    expect([card.kit, card.status, card.filled, card.sealed]).toEqual(["none", "draft", false, false]);
  });

  test("says what the agent may do, and its limits once they are whole", () => {
    expect(cardOf(journeyAt("save")).may).toBe(
      "Provide its services, accept jobs, send invoices, receive payments, buy. " +
        "Up to 500 US dollars per act, 2,000 over thirty days. Above that, with your signature.",
    );
    const half = journeyAt("save");
    const card = cardOf({ ...half, permissions: { ...half.permissions, above: "" } });
    expect(card.may).toBe("Provide its services, accept jobs, send invoices, receive payments, buy.");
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
