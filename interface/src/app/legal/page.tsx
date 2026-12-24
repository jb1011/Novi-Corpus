import type { Metadata } from "next";
import { HomeShell } from "@/components/home/HomeShell";
import { MarketingMotion } from "@/components/home/MarketingMotion";
import { LegalPage } from "@/components/home/LegalPage";
import "../home.css";
import "../pages.css";

export const metadata: Metadata = {
  title: "Legal · Novi Corpus",
  description:
    "Terms, privacy, and the notices that govern the service.",
};

export default function Page() {
  return (
    <HomeShell>
      <MarketingMotion />
      <LegalPage />
    </HomeShell>
  );
}
