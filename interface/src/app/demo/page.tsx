import type { Metadata } from "next";
import { HomeShell } from "@/components/home/HomeShell";
import { DemoPage } from "@/components/home/DemoPage";
import "../home.css";
import "./demo.css";

export const metadata: Metadata = {
  title: "Request a demo · Novi Corpus",
  description: "See what a legal body changes for an agent: a company, one accountable person, and a public record.",
};

export default function Demo() {
  return (
    <HomeShell>
      <DemoPage />
    </HomeShell>
  );
}
