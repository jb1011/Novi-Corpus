import type { Metadata } from "next";
import { HomeShell } from "@/components/home/HomeShell";
import { MarketingMotion } from "@/components/home/MarketingMotion";
import { PaymentsPage } from "@/components/home/PaymentsPage";
import "../home.css";
import "../pages.css";

export const metadata: Metadata = {
  title: "Payments · Novi Corpus",
  description:
    "A grant says what the agent may do. Novi Corpus holds no funds and stops no payment.",
};

export default function Page() {
  return (
    <HomeShell>
      <MarketingMotion />
      <PaymentsPage />
    </HomeShell>
  );
}
