/** The page itself: closed on the public site, and every screen drawn without a browser. */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import JourneyPage, { dynamic, generateMetadata } from "@/app/journey/page";
import { Journey, JourneyRoom } from "@/components/journey/Journey";
import { journeyAt } from "@/lib/journey/samples";
import { SCREENS, type Screen } from "@/lib/journey/state";
import { CARD, PRICE, PREVIEW } from "@/lib/journey/words";

const drawn = (screen: Screen): string =>
  renderToString(createElement(JourneyRoom, { initial: journeyAt(screen) }));

afterEach(() => vi.unstubAllEnvs());

describe("the page", () => {
  test("is not found on the public site", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    expect(() => JourneyPage()).toThrow(/NEXT_HTTP_ERROR_FALLBACK;404/);
    expect(generateMetadata()).toEqual({});
  });

  test.each(["preview", "development", undefined])("opens when VERCEL_ENV is %s", (env) => {
    vi.stubEnv("VERCEL_ENV", env);
    expect(JourneyPage().type).toBe(Journey);
  });

  test("is decided at each request, and asks search engines to stay away", () => {
    expect(dynamic).toBe("force-dynamic");
    expect(generateMetadata().robots).toEqual({ index: false, follow: false });
  });

  test("draws nothing on the server: what the founder made is in the browser", () => {
    expect(renderToString(createElement(Journey))).toBe(
      '<div class="journey" aria-hidden="true"></div>',
    );
  });
});

describe("every screen", () => {
  test.each(SCREENS)("%s is drawn, with the card and the preview's line", (screen) => {
    const html = drawn(screen);
    expect(html).toContain("<h1");
    // A company whose agent comes later has the card to itself.
    expect(html).toContain(CARD.title[screen === "filed" ? "company" : "agent"]);
    expect(html).toContain(PREVIEW.pill);
    // A founder who signs in has a price of their own way, and at the end nothing is left to pay.
    expect(html.includes(PRICE)).toBe(screen !== "live" && screen !== "comeBack");
  });

  test("a line of the card is the same element whether it can be opened or not", () => {
    const lines = (html: string) => html.match(/<(\w+) class="j-line [^>]*>/g) ?? [];
    for (const screen of ["checkout", "receipt"] as const) {
      const html = drawn(screen);
      expect(lines(html).every((line) => line.startsWith("<div")), screen).toBe(true);
      expect(html.includes('class="j-line-open"'), screen).toBe(screen === "checkout");
    }
  });

  test("the path stands beside every screen but the two that open the page and the end", () => {
    for (const screen of SCREENS) {
      const between = !["arrive", "comeBack", "live"].includes(screen);
      expect(drawn(screen).includes("j-rail"), screen).toBe(between);
    }
  });
});
