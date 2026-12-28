/**
 * The agent's mark: fine woven lines, as on an engraved certificate, drawn from its name.
 *
 * With no name the lines lie flat: plain rings and plain rules. The first letter sets how many
 * petals the weave has, and each letter after it deepens and turns the weave, so typing builds the
 * mark up instead of replacing it. The same name always gives the same mark. Every mark has the
 * same number of lines and points, so one can move into another.
 */
const TAU = Math.PI * 2;

/** Two families of lines that cross, as an engraver's lathe draws them. */
const FAMILIES = 2;
export const RING_LINES = 16;
export const RING_POINTS = 240;
export const BAND_LINES = 18;
export const BAND_POINTS = 160;

export type Line = readonly (readonly [number, number])[];

type Recipe = {
  petals: number;
  ripples: number;
  /** How deep the lines cross, from 0 (flat) to 1. */
  weave: number;
  ripple: number;
  /** How far the second family stands from the first, in turns of a petal. */
  apart: number;
  turn: number;
};

function lettersOf(name: string): number[] {
  return [...name.normalize("NFC").trim().toLowerCase()]
    .filter((letter) => letter.trim() !== "")
    .map((letter) => letter.codePointAt(0)!);
}

function recipeOf(name: string): Recipe {
  const letters = lettersOf(name);
  if (letters.length === 0)
    return { petals: 9, ripples: 2, weave: 0, ripple: 0, apart: 0.25, turn: 0 };
  let hash = 2166136261;
  for (const letter of letters) hash = Math.imul(hash ^ letter, 16777619) >>> 0;
  const part = (shift: number) => ((hash >>> shift) % 32) / 31;
  const grown = Math.min(1, 0.4 + letters.length * 0.15);
  return {
    petals: 7 + (letters[0] % 7),
    ripples: 2 + ((hash >>> 4) % 2),
    weave: grown * (0.78 + 0.22 * part(8)),
    ripple: grown * (0.15 + 0.85 * part(13)),
    apart: 0.16 + 0.18 * part(18),
    turn: part(23),
  };
}

/** The place of line `k` of `lines`: its family, and how far it swings, from -1 to 1. */
function placeOf(k: number, lines: number): { family: number; swing: number } {
  const own = lines / FAMILIES;
  return { family: Math.floor(k / own), swing: -1 + (2 * (k % own)) / (own - 1) };
}

/** The woven ring, around 0,0, inside a radius of 100. Its middle, up to 44, stays empty. */
export function ringLines(name: string): Line[] {
  const { petals, ripples, weave, ripple, apart, turn } = recipeOf(name);
  return Array.from({ length: RING_LINES }, (_, k) => {
    const { family, swing } = placeOf(k, RING_LINES);
    const flat = (k - (RING_LINES - 1) / 2) * 2.5 * (1 - weave);
    return Array.from({ length: RING_POINTS }, (_, i) => {
      const angle = (TAU * i) / RING_POINTS;
      const radius =
        72 +
        flat +
        19 * weave * swing * Math.sin(petals * angle + TAU * apart * family) +
        5 * ripple * Math.cos(petals * ripples * angle + TAU * turn);
      const at = angle - Math.PI / 2;
      return [radius * Math.cos(at), radius * Math.sin(at)] as const;
    });
  });
}

/** The woven band behind the ring: `width` wide, centred on y = 0. */
export function bandLines(name: string, width: number, height: number): Line[] {
  const { petals, weave, ripple, apart, turn } = recipeOf(name);
  const waves = petals / 2;
  return Array.from({ length: BAND_LINES }, (_, k) => {
    const { family, swing } = placeOf(k, BAND_LINES);
    const flat = (k / (BAND_LINES - 1) - 0.5) * height * 0.7 * (1 - weave);
    return Array.from({ length: BAND_POINTS + 1 }, (_, i) => {
      const along = i / BAND_POINTS;
      const y =
        flat +
        height *
          (0.38 * weave * swing * Math.sin(TAU * waves * along + TAU * apart * family) +
            0.07 * ripple * Math.sin(TAU * waves * 2 * along + TAU * turn));
      return [along * width, y] as const;
    });
  });
}

/** The large engraving behind the page: rings of fine petals around 0,0, up to a radius of 100. */
export function houseLines(): Line[] {
  const rings = 30;
  return Array.from({ length: rings }, (_, k) => {
    const middle = 40 + (58 * k) / (rings - 1);
    return Array.from({ length: 360 }, (_, i) => {
      const angle = (TAU * i) / 360;
      const radius = middle + 5 * Math.sin(18 * angle + (TAU * k) / 6);
      return [radius * Math.cos(angle), radius * Math.sin(angle)] as const;
    });
  });
}

/** Between two marks of the same shape: 0 is `from`, 1 is `to`. */
export function between(from: readonly Line[], to: readonly Line[], share: number): Line[] {
  return to.map((line, k) =>
    line.map(([x, y], i) => {
      const [fromX, fromY] = from[k][i];
      return [fromX + (x - fromX) * share, fromY + (y - fromY) * share] as const;
    }),
  );
}

export function pathData(line: Line, closed: boolean): string {
  const points = line.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`);
  return `M${points.join("L")}${closed ? "Z" : ""}`;
}

/** The same closed line as curves, for a mark drawn so large that straight pieces would show. */
export function curveData(line: Line): string {
  const middle = (i: number) => {
    const [ax, ay] = line[i % line.length];
    const [bx, by] = line[(i + 1) % line.length];
    return `${((ax + bx) / 2).toFixed(2)} ${((ay + by) / 2).toFixed(2)}`;
  };
  const curves = line.map((_, i) => {
    const [x, y] = line[(i + 1) % line.length];
    return `Q${x.toFixed(2)} ${y.toFixed(2)} ${middle(i + 1)}`;
  });
  return `M${middle(0)}${curves.join("")}Z`;
}

/** The letter in the middle of the mark. */
export function initialOf(name: string): string {
  const first = [...name.normalize("NFC").trim()][0];
  return first === undefined ? "" : first.toUpperCase();
}
