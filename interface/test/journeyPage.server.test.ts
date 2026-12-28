/** The page itself: closed on the public site, and every screen drawn without a browser. */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import JourneyPage, { dynamic, generateMetadata } from "@/app/journey/page";
import { Journey, JourneyRoom } from "@/components/journey/Journey";
import { journeyAt } from "@/lib/journey/samples";
import { SCREENS, newJourney, type Screen } from "@/lib/journey/state";
import { CARD, PRICE, PREVIEW } from "@/lib/journey/words";

const drawn = (screen: Screen): string =>
  renderToString(createElement(JourneyRoom, { initial: journeyAt(screen, newJourney()) }));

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
    expect(html).toContain(CARD.title);
    expect(html).toContain(PREVIEW.pill);
    expect(html).toContain(PRICE);
  });

  test("only the arrival has no path beside it", () => {
    for (const screen of SCREENS) {
      expect(drawn(screen).includes("j-rail"), screen).toBe(screen !== "arrive");
    }
  });
});
