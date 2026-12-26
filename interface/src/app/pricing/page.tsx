import type { Metadata } from "next";
import { HomeShell } from "@/components/home/HomeShell";
import { PricingPage } from "@/components/home/PricingPage";
import "../home.css";
import "./pricing.css";

export const metadata: Metadata = {
  title: "Pricing · Novi Corpus",
  description:
    "One price to form a legal body, one yearly check to keep it standing, and a platform plan when you run many agents.",
};

export default function Pricing() {
  return (
    <HomeShell>
      <PricingPage />
    </HomeShell>
  );
}
