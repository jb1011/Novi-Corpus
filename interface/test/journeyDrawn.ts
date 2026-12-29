/** What a screen of the journey says, without a browser. */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { JourneyRoom } from "@/components/journey/Journey";
import { journeyAt } from "@/lib/journey/samples";
import type { JourneyState, Screen } from "@/lib/journey/state";

/** The question alone: the card and the preview's controls are left out. */
export function drawn(screen: Screen, more: Partial<JourneyState> = {}): string {
  const html = renderToString(
    createElement(JourneyRoom, { initial: { ...journeyAt(screen), ...more } }),
  ).replaceAll("<!-- -->", "");
  return html
    .slice(html.indexOf('<form class="j-ask"'), html.indexOf("</form>"))
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&");
}
export const locked = (html: string): boolean => /class="j-go" data-locked="true"/.test(html);
export const count = (html: string, what: RegExp): number => (html.match(what) ?? []).length;
