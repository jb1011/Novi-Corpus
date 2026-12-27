/**
 * The Simplified or Pro choice, rendered as the server renders it.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { FormModeChoice } from "@/components/legalBody/FormModeChoice";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";

const C = LEGAL_BODY_COPY.formMode;

function render(initial: "simplified" | "pro" | null = null): string {
  return renderToString(
    createElement(FormModeChoice, {
      initial,
      onContinue: () => {},
    }),
  ).replace(/&#x27;/g, "'");
}

function radio(html: string, id: string): string | null {
  return html.match(new RegExp(`<input[^>]*value="${id}"[^>]*>`))?.[0] ?? null;
}

function continueButton(html: string): string {
  const buttons = html.match(/<button[^>]*>/g) ?? [];
  expect(buttons).toHaveLength(1);
  return buttons[0] ?? "";
}

const DISABLED = /\sdisabled=""/;
const CHECKED = /\schecked=""/;

describe("the Simplified or Pro choice", () => {
  test("two cards, Continue waiting for a pick", () => {
    const html = render();
    expect(html).toContain(C.title);
    expect(html).toContain(C.simplified.title);
    expect(html).toContain(C.pro.title);
    expect(html).toContain(C.simplified.body);
    expect(html).toContain(C.pro.body);
    expect(radio(html, "simplified")).not.toMatch(CHECKED);
    expect(radio(html, "pro")).not.toMatch(CHECKED);
    expect(continueButton(html)).toMatch(DISABLED);
  });

  test("an initial pick is checked, and Continue is live", () => {
    const html = render("simplified");
    expect(radio(html, "simplified")).toMatch(CHECKED);
    expect(radio(html, "pro")).not.toMatch(CHECKED);
    expect(continueButton(html)).not.toMatch(DISABLED);
  });
});
