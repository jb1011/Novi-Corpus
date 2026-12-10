import { termsParagraphs } from "./agreement";

/**
 * A served legal text read as blocks, for the screen. The texts are markdown of a small kind, and
 * this reads only that kind: a heading line marked `# `, `## ` or `### `, a list of lines marked
 * `- `, `**bold**` words and `https://` addresses. Every other character is shown as typed, and
 * nothing is read as HTML: the blocks hold plain strings, which the screen renders as text.
 */

export type LegalInline =
  | { kind: "text"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "link"; href: string };
export type LegalBlock =
  | { kind: "heading"; level: 1 | 2 | 3; inlines: LegalInline[] }
  | { kind: "paragraph"; inlines: LegalInline[] }
  | { kind: "list"; items: LegalInline[][] };

/** A heading line: one to three marks, one space, then text that holds a character that is not
 *  white space. It is matched against one line at a time. */
const HEADING_LINE = /^(#{1,3}) (.*\S.*)$/;
const LIST_MARK = "- ";
/** Two marks, one or more characters on one line with no `*` among them, two marks. */
const STRONG = /\*\*([^*\n]+)\*\*/g;
const LINK = /https:\/\/\S+/g;
/** Punctuation that ends a sentence or a bracket after an address, left outside the link. */
const LINK_TAIL = /[.,;:)]+$/;
const SCHEME = "https://";

/**
 * A served legal text as blocks. Never throws; reads nothing as HTML. A block whose every line is a
 * heading line gives one heading per line, in order (a title and its subtitle on two lines); a
 * block whose every line starts with `- ` gives a list; any other block, one that mixes these lines
 * with others included, is a paragraph shown as typed.
 */
export function legalTextBlocks(text: string): LegalBlock[] {
  return termsParagraphs(text).flatMap((block): LegalBlock[] => {
    const lines = block.split("\n");
    const headings = lines.map((line) => HEADING_LINE.exec(line));
    if (headings.every((h) => h !== null)) {
      return headings.map((h) => ({
        kind: "heading",
        level: h[1].length as 1 | 2 | 3,
        inlines: inlinesOf(h[2]),
      }));
    }
    if (lines.every((line) => line.startsWith(LIST_MARK))) {
      return [{ kind: "list", items: lines.map((line) => inlinesOf(line.slice(LIST_MARK.length))) }];
    }
    return [{ kind: "paragraph", inlines: inlinesOf(block) }];
  });
}

/** Every character the blocks show, in order: blocks and list items joined by "\n". */
export function legalTextWords(blocks: readonly LegalBlock[]): string {
  return blocks
    .map((b) => (b.kind === "list" ? b.items.map(inlineWords).join("\n") : inlineWords(b.inlines)))
    .join("\n");
}

function inlineWords(inlines: readonly LegalInline[]): string {
  return inlines.map((i) => (i.kind === "link" ? i.href : i.text)).join("");
}

/** The bold words first, then the addresses in the text between them. */
function inlinesOf(s: string): LegalInline[] {
  const out: LegalInline[] = [];
  let at = 0;
  for (const m of s.matchAll(STRONG)) {
    pushLinksAndText(out, s.slice(at, m.index));
    out.push({ kind: "strong", text: m[1] });
    at = m.index + m[0].length;
  }
  pushLinksAndText(out, s.slice(at));
  return out;
}

/** An address loses its trailing punctuation to the text after it. One left with nothing after
 *  its scheme is not an address: it stays in the text. */
function pushLinksAndText(out: LegalInline[], s: string): void {
  let at = 0;
  for (const m of s.matchAll(LINK)) {
    const href = m[0].replace(LINK_TAIL, "");
    if (href.length === SCHEME.length) continue;
    pushText(out, s.slice(at, m.index));
    out.push({ kind: "link", href });
    at = m.index + href.length;
  }
  pushText(out, s.slice(at));
}

/** Text next to text is one piece; an empty piece is none. */
function pushText(out: LegalInline[], text: string): void {
  if (text === "") return;
  const last = out[out.length - 1];
  if (last?.kind === "text") out[out.length - 1] = { kind: "text", text: last.text + text };
  else out.push({ kind: "text", text });
}
