import type { Metadata } from "next";
import { HomeShell } from "@/components/home/HomeShell";
import { MarketingMotion } from "@/components/home/MarketingMotion";
import { GuardianshipPage } from "@/components/home/GuardianshipPage";
import "../home.css";
import "../pages.css";

export const metadata: Metadata = {
  title: "Guardianship · Novi Corpus",
  description:
    "One verified human answers for the company. The public record does not publish the guardian name.",
};

export default function Page() {
  return (
    <HomeShell>
      <MarketingMotion />
      <GuardianshipPage />
    </HomeShell>
  );
}
