import type { Metadata } from "next";
import { GrantNoticePage } from "@/components/legalBody/GrantNoticePage";

/** Kept out of search results: the page shows nothing without the token after the link's `#`. */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

/** `/legal-body/notice#t=<token>`: the page a notice to the Guardian's recorded email address links
 *  to. Everything it shows is read in the browser, with the token from the fragment. */
export default function LegalBodyNoticePage() {
  return <GrantNoticePage />;
}
