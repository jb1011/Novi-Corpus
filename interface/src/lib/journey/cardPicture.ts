/** The card as a picture to keep or to show, drawn in the browser. */
import type { Card } from "./card";
import { bandLines, initialOf, pathData, ringLines } from "./mark";
import { CARD, LIVE, PREVIEW } from "./words";

const WIDTH = 1200;
const HEIGHT = 1500;
const EDGE = 48;
const INNER = 96;

/** "Atlas 2" as "atlas-2-legal-body.png". */
export const cardFile = (agent: string): string =>
  `${agent
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "agent"}-legal-body.png`;

/** A text cut into lines of at most `wide`, by the width that `measure` gives it. */
export function inLines(text: string, wide: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && measure(`${last} ${word}`) <= wide)
      lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

/** The picture, in the colours and the typeface that `page` has now. */
export async function cardPicture(card: Card, page: Element): Promise<Blob | null> {
  const style = getComputedStyle(page);
  const colour = (name: string) => style.getPropertyValue(`--${name}`).trim();
  const typeface = style.fontFamily;
  await document.fonts.ready;
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const draw = canvas.getContext("2d");
  if (!draw) return null;

  const font = (size: number, weight = 400) => {
    draw.font = `${weight} ${size}px ${typeface}`;
  };
  const wide = WIDTH - 2 * INNER;
  const write = (text: string, y: number, ink: string, align: "left" | "right" = "left") => {
    draw.textAlign = align;
    draw.fillStyle = colour(ink);
    draw.fillText(text, align === "left" ? INNER : WIDTH - INNER, y);
  };
  /** The largest size, of those from `size` down, at which the text is one line. */
  const fit = (text: string, size: number, weight: number) => {
    for (let at = size; ; at -= 4) {
      font(at, weight);
      if (at <= 28 || draw.measureText(text).width <= wide) return;
    }
  };

  draw.fillStyle = colour("bg");
  draw.fillRect(0, 0, WIDTH, HEIGHT);
  draw.fillStyle = colour("panel");
  draw.strokeStyle = colour("line-2");
  draw.lineWidth = 2;
  draw.beginPath();
  draw.roundRect(EDGE, EDGE, WIDTH - 2 * EDGE, HEIGHT - 2 * EDGE, 56);
  draw.fill();
  draw.stroke();

  font(34, 600);
  write(CARD.title[card.of], 142, "ink");
  write(CARD.status[card.status], 142, "ink", "right");

  // The engraving, as at the head of the card.
  const name = card.name ?? "";
  draw.save();
  draw.translate(INNER, 400);
  draw.scale(wide / 320, wide / 320);
  draw.lineWidth = 0.5;
  draw.strokeStyle = colour("engrave");
  bandLines(name, 320, 116).forEach((line) => draw.stroke(new Path2D(pathData(line, false))));
  draw.translate(160, 0);
  draw.scale(0.7, 0.7);
  draw.fillStyle = colour("panel");
  draw.beginPath();
  draw.arc(0, 0, 96, 0, 2 * Math.PI);
  draw.fill();
  draw.lineWidth = 0.8;
  draw.strokeStyle = colour("engrave-strong");
  ringLines(name).forEach((line) => draw.stroke(new Path2D(pathData(line, true))));
  draw.fillStyle = colour("ink");
  draw.beginPath();
  draw.arc(0, 0, 38, 0, 2 * Math.PI);
  draw.fill();
  draw.fillStyle = colour("panel");
  draw.textAlign = "center";
  draw.textBaseline = "middle";
  font(42, 600);
  draw.fillText(initialOf(name), 0, 2);
  draw.restore();

  fit(name, 92, 600);
  write(name, 736, "ink");
  font(38);
  const does = inLines(card.does ?? "", wide, (text) => draw.measureText(text).width).slice(0, 3);
  does.forEach((line, i) => write(line, 800 + i * 50, "muted"));

  const lines: readonly (readonly [string, string, string | null])[] = [
    [LIVE.imageLines.company, card.company?.name ?? "", card.company?.number ?? null],
    [LIVE.imageLines.guardian, card.guardian, null],
  ];
  let y = 1000;
  for (const [label, says, note] of lines) {
    draw.fillStyle = colour("line-2");
    draw.fillRect(INNER, y - 46, wide, 2);
    font(28);
    write(label, y, "muted");
    fit(says, 44, 600);
    write(says, y + 54, "ink");
    if (note !== null) {
      font(28);
      write(CARD.filingNumber(note), y + 98, "muted");
    }
    y += note === null ? 144 : 188;
  }

  font(28);
  write(PREVIEW.sampleImage, HEIGHT - 96, "muted");
  return new Promise((done) => canvas.toBlob(done, "image/png"));
}
