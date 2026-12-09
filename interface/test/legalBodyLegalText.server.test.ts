/**
 * A served legal text, rendered as the server renders it: each block an element of its own, the
 * marks it reads not shown, and every other character shown as text, never as HTML. The texts are
 * made up for these tests.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { LegalText } from "@/components/legalBody/LegalText";

const render = (text: string) => renderToStaticMarkup(createElement(LegalText, { text }));

describe("LegalText", () => {
  test("a # line is an <h3> without its mark; ## an <h4>, ### an <h5>", () => {
    const html = render("# A made-up title\n\n## A section\n\n### A part");
    expect(html).toMatch(/<h3[^>]*>A made-up title<\/h3>/);
    expect(html).toMatch(/<h4[^>]*>A section<\/h4>/);
    expect(html).toMatch(/<h5[^>]*>A part<\/h5>/);
    expect(html).not.toContain("#");
  });

  test("a paragraph keeps its line break", () => {
    expect(render("One line,\nanother.")).toMatch(/<p[^>]*whitespace-pre-wrap[^>]*>One line,\nanother.<\/p>/);
  });

  test("a list gives one <li> per line, without the mark", () => {
    const html = render("- (a) first;\n- (b) second.");
    const items = [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) =>
      (m[1] ?? "").replace(/<[^>]*>/g, ""),
    );
    expect(items).toEqual(["(a) first;", "(b) second."]);
    expect(html).toMatch(/^<div[^>]*><ul/);
  });

  test("**a** gives <strong>a</strong>", () => {
    expect(render("**a** b")).toContain("<strong>a</strong> b");
  });

  test("an <img> typed in the text comes out escaped", () => {
    const html = render('<img src=x onerror=alert(1)> and <script>alert(1)</script>');
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; and &lt;script&gt;alert(1)&lt;/script&gt;");
  });

  test("a link opens apart, carries no opener, and shows its address", () => {
    const html = render("At https://example.test/page/.");
    expect(html).toContain(
      '<a href="https://example.test/page/" target="_blank" rel="noopener noreferrer" class="underline">https://example.test/page/</a>.',
    );
  });

  test("no text: an empty box", () => {
    expect(render("")).toMatch(/^<div[^>]*><\/div>$/);
  });
});
