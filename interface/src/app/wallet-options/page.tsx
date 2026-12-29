import type { Metadata } from "next";
import { HomeShell } from "@/components/home/HomeShell";
import { MarketingMotion } from "@/components/home/MarketingMotion";
import { WalletOptionsPage } from "@/components/home/WalletOptionsPage";
import "../home.css";
import "../pages.css";

export const metadata: Metadata = {
  title: "Wallet options · Novi Corpus",
  description:
    "The guardian wallet signs. Novi Corpus does not take custody of that wallet.",
};

export default function Page() {
  return (
    <HomeShell>
      <MarketingMotion />
      <WalletOptionsPage />
    </HomeShell>
  );
}
