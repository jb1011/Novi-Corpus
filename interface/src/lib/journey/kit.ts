/**
 * The recovery kit: one page with twelve words, made in the founder's own browser.
 *
 * The words never go through the server's door: only the addresses made from them do. They are in
 * the memory of the kit's screen and nowhere else, and they are gone once the founder has shown that
 * the page is kept.
 */
import { KIT } from "./words";

export type Kit = { words: readonly string[]; addresses: readonly string[] };

/** Where a kit comes from. The real version makes it in this browser. */
export interface KitMaker {
  make(): Kit;
}

export const KIT_WORDS = 12;
/** How many of its words the founder gives back. */
export const ASKED = 2;

/** Two places on the page, the lower one first, counted from 1. */
export function placesAsked(random: () => number = Math.random): [number, number] {
  const first = Math.floor(random() * KIT_WORDS);
  const other = Math.floor(random() * (KIT_WORDS - 1));
  const second = other >= first ? other + 1 : other;
  return first < second ? [first + 1, second + 1] : [second + 1, first + 1];
}

const plain = (word: string): string => word.trim().toLowerCase();

export const wordsMatch = (kit: Kit, places: readonly number[], given: readonly string[]): boolean =>
  places.every((place, i) => plain(given[i] ?? "") === plain(kit.words[place - 1]));

/** The page as text, for a message to oneself. */
export const kitText = (kit: Kit): string =>
  [
    KIT.page.title,
    KIT.page.sample,
    kit.words.map((word, i) => `${i + 1}. ${word}`).join("\n"),
    ...KIT.page.lines,
  ].join("\n\n");

/** A message in the founder's own mail program, to nobody yet. */
export const kitMail = (kit: Kit): string =>
  `mailto:?subject=${encodeURIComponent(KIT.page.title)}&body=${encodeURIComponent(kitText(kit).replaceAll("\n", "\r\n"))}`;

/** One kit for all the founder's companies, so its file is named after none of them. */
export const KIT_FILE = "recovery-kit.pdf";

const LETTER_WIDTH = 0.5;
/** A text in lines of about `width` points, at `size`. */
function lines(text: string, size: number, width: number): string[] {
  const most = Math.floor(width / (size * LETTER_WIDTH));
  const out = [""];
  for (const word of text.split(" ")) {
    const last = out[out.length - 1];
    if (last !== "" && last.length + word.length + 1 > most) out.push(word);
    else out[out.length - 1] = last === "" ? word : `${last} ${word}`;
  }
  return out;
}

/**
 * The page as a PDF file: one A4 page, black on white, in the two fonts every reader has.
 *
 * Written by hand because it is one page of plain words, and because nothing else in the browser
 * then gets to read them.
 */
export function kitPdf(kit: Kit): string {
  const LEFT = 64;
  const WIDTH = 467;
  const drawn: string[] = [];
  const write = (font: "F1" | "F2", size: number, x: number, y: number, text: string) =>
    drawn.push(`BT /${font} ${size} Tf ${x} ${y} Td (${text.replace(/[\\()]/g, "\\$&")}) Tj ET`);
  const rule = (y: number) => drawn.push(`0.6 w ${LEFT} ${y} m ${LEFT + WIDTH} ${y} l S`);

  write("F2", 26, LEFT, 752, KIT.page.title);
  write("F1", 11, LEFT, 730, KIT.page.sample);
  rule(708);
  kit.words.forEach((word, i) => {
    const x = LEFT + (i % 3) * 156;
    const y = 672 - Math.floor(i / 3) * 40;
    write("F1", 11, x, y, String(i + 1));
    write("F2", 16, x + 22, y, word);
  });
  rule(524);
  let y = 496;
  for (const text of KIT.page.lines) {
    for (const line of lines(text, 12, WIDTH)) {
      write("F1", 12, LEFT, y, line);
      y -= 17;
    }
    y -= 9;
  }

  const content = drawn.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  let file = "%PDF-1.4\n";
  const starts = objects.map((object, i) => {
    const start = file.length;
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(start).padStart(10, "0");
  });
  const table = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  file += starts.map((start) => `${start} 00000 n \n`).join("");
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return file;
}
