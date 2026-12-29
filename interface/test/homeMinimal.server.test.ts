/**
 * The live home page leads with the legal body. Treasury copy belongs to a later product
 * and stays off the home page, its pricing block, and the start copy.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { Hero } from "@/components/home/Hero";
import { HomeSections } from "@/components/home/HomeSections";
import { PricingPlans } from "@/components/home/PricingPlans";
import { START_COPY } from "@/lib/start/copy";

const src = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../src/${path}`, import.meta.url)), "utf8");

const html = (element: Parameters<typeof renderToString>[0]) =>
  renderToString(element).replace(/&#x27;/g, "'");

describe("the live home page names no treasury", () => {
  test("the hero names no treasury", () => {
    expect(html(createElement(Hero)).toLowerCase()).not.toContain("treasury");
  });

  test("the home sections name no treasury", () => {
    expect(html(createElement(HomeSections)).toLowerCase()).not.toContain("treasury");
  });

  test("the pricing plans on the home page name no treasury", () => {
    expect(html(createElement(PricingPlans)).toLowerCase()).not.toContain("treasury");
  });

  test("the dashboard overview names no treasury", () => {
    expect(src("components/agents/DashboardOverview.tsx").toLowerCase()).not.toContain("treasury");
  });
});

describe("the start copy names no treasury", () => {
  test("every start sentence", () => {
    expect(JSON.stringify(START_COPY).toLowerCase()).not.toContain("treasury");
  });
});
