import type { Metadata } from "next";
import { HomeShell } from "@/components/home/HomeShell";
import { MarketingMotion } from "@/components/home/MarketingMotion";
import { SettlementPage } from "@/components/home/SettlementPage";
import "../home.css";
import "../pages.css";

export const metadata: Metadata = {
  title: "Settlement · Novi Corpus",
  description:
    "A counterparty checks the company, the link, and the signed act. Invoices and jobs come later.",
};

export default function Page() {
  return (
    <HomeShell>
      <MarketingMotion />
      <SettlementPage />
    </HomeShell>
  );
}
