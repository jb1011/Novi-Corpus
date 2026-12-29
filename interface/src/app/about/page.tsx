import type { Metadata } from "next";
import { HomeShell } from "@/components/home/HomeShell";
import { MarketingMotion } from "@/components/home/MarketingMotion";
import { AboutPage } from "@/components/home/AboutPage";
import "../home.css";
import "../pages.css";

export const metadata: Metadata = {
  title: "About · Novi Corpus",
  description:
    "Novi Corpus gives an agent a company, one person who answers for it, and a public record anyone can check.",
};

export default function Page() {
  return (
    <HomeShell>
      <MarketingMotion />
      <AboutPage />
    </HomeShell>
  );
}
