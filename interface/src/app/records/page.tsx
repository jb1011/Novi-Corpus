import type { Metadata } from "next";
import { HomeShell } from "@/components/home/HomeShell";
import { RecordsIndex } from "@/components/home/RecordsIndex";
import { loadRecordList } from "@/lib/home/publicRecord";
import "../home.css";
import "./records.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Public records · Novi Corpus",
  description: "Standing anyone can check, on a public page.",
};

export default async function Records() {
  const load = await loadRecordList();
  return (
    <HomeShell>
      <RecordsIndex load={load} />
    </HomeShell>
  );
}
