import type { Metadata } from "next";
import { HomeShell } from "@/components/home/HomeShell";
import { MarketingMotion } from "@/components/home/MarketingMotion";
import { CareersPage } from "@/components/home/CareersPage";
import "../home.css";
import "../pages.css";

export const metadata: Metadata = {
  title: "Careers · Novi Corpus",
  description:
    "Open roles at Novi Corpus, and how to write to the team while none are listed.",
};

export default function Page() {
  return (
    <HomeShell>
      <MarketingMotion />
      <CareersPage />
    </HomeShell>
  );
}
