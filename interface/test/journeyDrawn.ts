/** What a screen of the journey says, without a browser. */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { JourneyRoom } from "@/components/journey/Journey";
import { journeyAt } from "@/lib/journey/samples";
import type { JourneyState, Screen } from "@/lib/journey/state";

/** The question alone: the card and the preview's controls are left out. */
export function drawn(screen: Screen, more: Partial<JourneyState> = {}): string {
  const html = page(screen, more);
  return html.slice(html.indexOf('<form class="j-ask"'), html.indexOf("</form>"));
}

/** The whole page. */
export function page(screen: Screen, more: Partial<JourneyState> = {}): string {
  return renderToString(createElement(JourneyRoom, { initial: { ...journeyAt(screen), ...more } }))
    .replaceAll("<!-- -->", "")
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&");
}
/** What the main button says. */
export const button = (html: string): string =>
  /class="j-go"[^>]*><span>([^<]*)</.exec(html)?.[1] ?? "";
export const locked = (html: string): boolean => /class="j-go" data-locked="true"/.test(html);
export const count = (html: string, what: RegExp): number => (html.match(what) ?? []).length;
