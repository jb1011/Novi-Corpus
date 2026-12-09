/**
 * A served legal text read as blocks: headings, paragraphs and lists, with bold words and
 * addresses inside them. The renderer reads only the marks the served texts use and shows anything
 * else as typed, and it never loses or adds a character of the words.
 *
 * Every text here is made up for these tests. None is a copy of a served text: only the marks and
 * the shape (a title, a heading, a list, an address ending a sentence) follow the served ones.
 */
import { describe, expect, test } from "vitest";
import {
  type LegalBlock,
  type LegalInline,
  legalTextBlocks,
  legalTextWords,
} from "@/lib/legalBody/legalText";

const text = (t: string): LegalInline => ({ kind: "text", text: t });
const strong = (t: string): LegalInline => ({ kind: "strong", text: t });
const link = (href: string): LegalInline => ({ kind: "link", href });
const paragraph = (...inlines: LegalInline[]): LegalBlock => ({ kind: "paragraph", inlines });

describe("rule 1: blocks between blank lines, each trimmed", () => {
  test("a blank line may hold spaces or tabs; CRLF and CR line ends are normalised", () => {
    expect(legalTextBlocks("  One.  \r\n \t \r\nTwo.\r\rThree.\n\n\n")).toEqual([
      paragraph(text("One.")),
      paragraph(text("Two.")),
      paragraph(text("Three.")),
    ]);
  });

  test("no text, or only blank lines: no block", () => {
    expect(legalTextBlocks("")).toEqual([]);
    expect(legalTextBlocks("\n \n\t\n")).toEqual([]);
  });
});

describe("rule 2: a heading line is its mark, a space and text", () => {
  test("#, ## and ### give levels 1, 2 and 3, the mark and its space not shown", () => {
    expect(legalTextBlocks("# One\n\n## Two\n\n### Three")).toEqual([
      { kind: "heading", level: 1, inlines: [text("One")] },
      { kind: "heading", level: 2, inlines: [text("Two")] },
      { kind: "heading", level: 3, inlines: [text("Three")] },
    ]);
  });

  test("a block whose every line is a heading line: one heading per line, in order", () => {
    expect(legalTextBlocks('# A made-up title of "Example"\n## Its made-up subtitle\n\nA paragraph.')).toEqual([
      { kind: "heading", level: 1, inlines: [text('A made-up title of "Example"')] },
      { kind: "heading", level: 2, inlines: [text("Its made-up subtitle")] },
      paragraph(text("A paragraph.")),
    ]);
  });

  test("a block that mixes heading lines with other lines is a paragraph, as typed", () => {
    expect(legalTextBlocks("# A title\nA plain line.")).toEqual([paragraph(text("# A title\nA plain line."))]);
    expect(legalTextBlocks("# A title\n#tag")).toEqual([paragraph(text("# A title\n#tag"))]);
    expect(legalTextBlocks("# A title\n- an item")).toEqual([paragraph(text("# A title\n- an item"))]);
  });

  test("four marks, no space, or no text after the mark: a paragraph as typed", () => {
    expect(legalTextBlocks("#### Four")).toEqual([paragraph(text("#### Four"))]);
    expect(legalTextBlocks("#tag")).toEqual([paragraph(text("#tag"))]);
    expect(legalTextBlocks("#  ")).toEqual([paragraph(text("#"))]);
    expect(legalTextBlocks("# A title\n##  \n## Another")).toEqual([
      paragraph(text("# A title\n##  \n## Another")),
    ]);
  });
});

describe("rule 3: a block whose every line starts with '- ' is a list", () => {
  test("one item per line, the mark and its space not shown", () => {
    expect(legalTextBlocks("- (a) first;\n- (b) second.")).toEqual([
      { kind: "list", items: [[text("(a) first;")], [text("(b) second.")]] },
    ]);
  });

  test("a mark with no space after it is not a list mark", () => {
    expect(legalTextBlocks("-one\n- two")).toEqual([paragraph(text("-one\n- two"))]);
  });
});

describe("rule 4: every other block is a paragraph", () => {
  test("a single line break stays inside its paragraph", () => {
    expect(legalTextBlocks("First line,\nsecond line.")).toEqual([
      paragraph(text("First line,\nsecond line.")),
    ]);
  });

  test("a block that mixes list lines and other lines is a paragraph, as typed", () => {
    expect(legalTextBlocks("It holds when:\n- (a) one;\n- (b) two.")).toEqual([
      paragraph(text("It holds when:\n- (a) one;\n- (b) two.")),
    ]);
  });
});

describe("rule 5: **words** on one line are strong", () => {
  test("in a paragraph, a heading and a list item, the four marks not shown", () => {
    expect(legalTextBlocks("**Lead.** Then plain.\n\n## A **bold** word\n\n- **Item** one")).toEqual([
      paragraph(strong("Lead."), text(" Then plain.")),
      { kind: "heading", level: 2, inlines: [text("A "), strong("bold"), text(" word")] },
      { kind: "list", items: [[strong("Item"), text(" one")]] },
    ]);
  });

  test("an unpaired **, empty marks, a * between the marks, or a line break between them: as typed", () => {
    expect(legalTextBlocks("An unpaired ** stays.")).toEqual([paragraph(text("An unpaired ** stays."))]);
    expect(legalTextBlocks("****")).toEqual([paragraph(text("****"))]);
    expect(legalTextBlocks("**a*b**")).toEqual([paragraph(text("**a*b**"))]);
    expect(legalTextBlocks("**one\ntwo**")).toEqual([paragraph(text("**one\ntwo**"))]);
  });
});

describe("rule 6: an https:// address is a link, shown as the address itself", () => {
  test("a trailing . , ; : or ) is left outside the link", () => {
    expect(legalTextBlocks("Read it at https://example.test/a/.")).toEqual([
      paragraph(text("Read it at "), link("https://example.test/a/"), text(".")),
    ]);
    expect(legalTextBlocks("(see https://example.test/b), then https://example.test/c;")).toEqual([
      paragraph(
        text("(see "),
        link("https://example.test/b"),
        text("), then "),
        link("https://example.test/c"),
        text(";"),
      ),
    ]);
  });

  test("http://, a bare domain, a bracketed link and https:// with nothing after it are text", () => {
    for (const typed of [
      "http://example.test",
      "example.test",
      "[words](example.test)",
      "Nothing after https:// here.",
      "Only https://. here.",
    ]) {
      expect(legalTextBlocks(typed)).toEqual([paragraph(text(typed))]);
    }
  });
});

describe("rule 7: nothing else is read", () => {
  test("_, a backtick, >, |, a numbered line and anything between < and > are shown as typed", () => {
    const typed = "_under_ `code`\n> quote\n| a | b |\n1. one\n<b>bold</b>";
    expect(legalTextBlocks(typed)).toEqual([paragraph(text(typed))]);
  });
});

describe("legalTextWords: every character the blocks show", () => {
  test("blocks and list items are joined by a line break", () => {
    expect(legalTextWords(legalTextBlocks("# Title\n\n**A** b https://example.test.\n\n- one\n- two"))).toBe(
      "Title\nA b https://example.test.\none\ntwo",
    );
  });
});

/** Made up: the shape of the first twelve lines of a notice, none of its words. */
const NOTICE_SHAPED = [
  "# A made-up notice, for this test only",
  "",
  "This paragraph is invented. Its longer version would be at https://example.test/notice/.",
  "",
  "**A bold lead-in.** The rest of the sentence is plain.",
  "",
  "## A made-up section",
  "",
  "- **First item**, its first words in bold.",
  "- A second item, with a hyphen-joined word.",
  "- A third item, the last one.",
  "",
].join("\n");

/** Made up: the shape of a Schedule A, a line, a blank line and eleven list lines. */
const SCHEDULE_SHAPED = [
  "Grant 1, version 1. A made-up line, for this test only.",
  "",
  ..."abcdefghijk".split("").map((c, i) => `- (${c}) a made-up act: not allowed${i === 10 ? "." : ";"}`),
].join("\n");

const FIXTURES: [string, string][] = [
  ["a notice-shaped text", NOTICE_SHAPED],
  ["a Schedule A-shaped text", SCHEDULE_SHAPED],
  ["a title and a subtitle on two lines", "# A made-up title\n## A made-up subtitle\n\nA paragraph."],
  ["a text of only marks", "# \n\n**\n\n- "],
  ["a text with CRLF line ends", "# A title\r\n\r\nOne line,\r\nanother.\r\n\r\n- one\r\n- two\r\n"],
  ["the empty text", ""],
  ["an unpaired ** and a #hashtag", "An unpaired ** stays, and so does a #hashtag.\n\n#hashtag\n\n**bold** and **"],
];

/** The marks the renderer may take away, and white space, removed: what is left must be equal. */
const bare = (s: string) => s.replace(/[#*\-\s]/g, "");

test.each(FIXTURES)("no character is lost or added: %s", (_name, typed) => {
  expect(bare(legalTextWords(legalTextBlocks(typed)))).toBe(bare(typed));
});

/** The marks put back: the inverse of the reading, so a lost "#", "*" or "-" is seen too. */
const inlineTyped = (inlines: readonly LegalInline[]) =>
  inlines
    .map((i) => (i.kind === "strong" ? `**${i.text}**` : i.kind === "link" ? i.href : i.text))
    .join("");
const typedAgain = (blocks: readonly LegalBlock[]) =>
  blocks
    .map((b) =>
      b.kind === "heading"
        ? `${"#".repeat(b.level)} ${inlineTyped(b.inlines)}`
        : b.kind === "list"
          ? b.items.map((item) => `- ${inlineTyped(item)}`).join("\n")
          : inlineTyped(b.inlines),
    )
    .join("\n");
/** Runs of white space as one space: the reading trims blocks and drops blank lines. */
const spaced = (s: string) => s.replace(/\s+/g, " ").trim();

test.each(FIXTURES)("with its marks put back, the text is the one typed: %s", (_name, typed) => {
  expect(spaced(typedAgain(legalTextBlocks(typed)))).toBe(spaced(typed));
});

test("the shaped texts read as the blocks they look like", () => {
  expect(legalTextBlocks(NOTICE_SHAPED).map((b) => b.kind)).toEqual([
    "heading",
    "paragraph",
    "paragraph",
    "heading",
    "list",
  ]);
  const schedule = legalTextBlocks(SCHEDULE_SHAPED);
  expect(schedule.map((b) => b.kind)).toEqual(["paragraph", "list"]);
  expect(schedule[1]?.kind === "list" && schedule[1].items.length).toBe(11);
});

test("markup is never read as markup", () => {
  const blocks = legalTextBlocks('<img src=x onerror=alert(1)> [a](javascript:alert(1)) http://x.test');
  expect(blocks).toEqual([{ kind: "paragraph", inlines: [{ kind: "text", text: '<img src=x onerror=alert(1)> [a](javascript:alert(1)) http://x.test' }] }]);
});
