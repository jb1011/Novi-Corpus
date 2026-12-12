import type { Metadata } from "next";
import { SignActPage } from "@/components/legalBody/SignActPage";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";

/** Kept out of search results while the page is rough. */
export const metadata: Metadata = {
  title: LEGAL_BODY_COPY.signAct.title,
  robots: { index: false, follow: false },
};

/** `/legal-body/sign-act`: the page where the Guardian signs an act beside the agent. Everything
 *  it shows is read in the browser, on a click; the page brings its own providers. */
export default function LegalBodySignActPage() {
  return <SignActPage />;
}
