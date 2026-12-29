import type { Metadata } from "next";
import { HomeShell } from "@/components/home/HomeShell";
import { MarketingMotion } from "@/components/home/MarketingMotion";
import { IdentityLinkPage } from "@/components/home/IdentityLinkPage";
import "../home.css";
import "../pages.css";

export const metadata: Metadata = {
  title: "Identity link · Novi Corpus",
  description:
    "The legal body is the public link. The agent identity names the company, and the company names the agent.",
};

export default function Page() {
  return (
    <HomeShell>
      <MarketingMotion />
      <IdentityLinkPage />
    </HomeShell>
  );
}
