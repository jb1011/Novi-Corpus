/** Everything that moves on /journey is behind the reader's own setting, and stays short. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { MOTION } from "@/lib/journey/motion";

const css = readFileSync(
  fileURLToPath(new URL("../src/app/journey/journey.css", import.meta.url)),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");

const OPENS = "@media (prefers-reduced-motion: no-preference) {";
const start = css.indexOf(OPENS);
const end = (() => {
  let depth = 1;
  for (let i = start + OPENS.length; i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return i;
  }
  return -1;
})();
const moving = css.slice(start, end);
const rest = css.slice(0, start) + css.slice(end);

/** The three moments that may take up to a second (the last one ends with the map drawn around the
 *  card), the ring around the step one is on, and the wheel that turns while something is waited
 *  for. */
const LONGER = /j-(stamp|draw|seal|wave|map|ring|spin)\b/;

/** The large engraving behind the page turns by itself, all the time: far too slowly to pull the
 *  eye, and it stands wherever nothing may move. */
const SLOW = /j-turn\b/;

describe("the movement in journey.css", () => {
  test("is all inside the one block that asks for the reader's setting", () => {
    expect(css.split(OPENS)).toHaveLength(2);
    expect(end).toBeGreaterThan(start);
    expect(rest).not.toMatch(/(^|[\s;{])(animation|transition)(-[a-z]+)?\s*:/);
    expect(moving.match(/animation:/g)!.length).toBeGreaterThan(10);
  });

  test("lasts at most 400 ms, but for the stamp, the shield, the seal and the two rings", () => {
    for (const [declaration] of moving.matchAll(/(animation|transition)\s*:[^;]+;/g)) {
      if (SLOW.test(declaration)) continue;
      const times = [...declaration.matchAll(/([\d.]+)(ms|s)\b/g)].map(
        ([, n, unit]) => Number(n) * (unit === "s" ? 1000 : 1),
      );
      const most = LONGER.test(declaration) ? 1000 : 400;
      for (const time of times) expect(time, declaration).toBeLessThanOrEqual(most);
      // With what comes before it starts, a longer one is still over within its second.
      if (most === 1000)
        expect(times.reduce((all, time) => all + time, 0), declaration).toBeLessThanOrEqual(1000);
    }
  });

  test("only the engraving behind the page goes on by itself, slowly, and it can be stopped", () => {
    const turns = moving.match(/animation:[^;]*j-turn[^;]*;/g) ?? [];
    expect(turns).toHaveLength(1);
    expect(Number(/([\d.]+)s\b/.exec(turns[0] ?? "")?.[1])).toBeGreaterThanOrEqual(240);
    const paused = /([^{}]+)\{\s*animation-play-state: paused;/.exec(moving)?.[1] ?? "";
    expect(paused).toContain('.journey[data-still="true"] .j-backdrop svg');
    expect(paused).toContain(".journey:has(dialog[open]) .j-backdrop svg");
  });

  test("a screen where nothing moves takes no movement away: it would play again after it", () => {
    const still = /\.journey\[data-still="true"\] ::backdrop \{([^}]*)\}/.exec(moving)?.[1] ?? "";
    expect(still).toContain("animation-duration: 0s !important");
    expect(still).toContain("animation-delay: 0s !important");
    expect(still).not.toMatch(/animation(-name)?: none/);
  });

  test("the copy of a question that leaves plays none of its entrances again", () => {
    expect(moving).toMatch(/\.journey \.j-gone \*,[^{]*\{\s*animation: none !important;/);
  });

  test("the same limit holds for what the code moves itself", () => {
    for (const time of Object.values(MOTION)) expect(time).toBeLessThanOrEqual(400);
    // The seal closes, then the card goes to the map: one moment, within its second.
    expect(MOTION.hold + MOTION.move).toBeLessThanOrEqual(1000);
  });
});
