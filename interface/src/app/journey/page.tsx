import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Journey } from "@/components/journey/Journey";
import { journeyIsOpen } from "@/lib/journey/gate";
import { PAGE } from "@/lib/journey/words";
import "./journey.css";

const isOpen = () => journeyIsOpen(process.env.VERCEL_ENV);

/** Closed, the page gives away nothing, its title included. */
export function generateMetadata(): Metadata {
  return isOpen() ? { title: PAGE.title, robots: { index: false, follow: false } } : {};
}

/** Decided at each request, so that a build made for a preview cannot open the page on the public
 *  site. */
export const dynamic = "force-dynamic";

/** `/journey`: the new onboarding, on sample data. No page links to it. */
export default function JourneyPage() {
  if (!isOpen()) notFound();
  return <Journey />;
}
