import type { Metadata } from "next";
import { HomeShell } from "@/components/home/HomeShell";
import { RecordPage } from "@/components/home/RecordPage";
import { loadPublicRecord } from "@/lib/home/publicRecord";
import "../../home.css";
import "../records.css";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const load = await loadPublicRecord(decodeURIComponent(id));
  if (load.kind !== "record") {
    return { title: "Public record · Novi Corpus" };
  }
  return {
    title: `${load.record.legalName} · public record`,
    description: `The legal body linking agent ${load.record.agentId} to ${load.record.legalName}. What anyone can check before dealing with it.`,
  };
}

export default async function RecordDetail({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const load = await loadPublicRecord(decodeURIComponent(id));
  return (
    <HomeShell variant="record">
      <RecordPage load={load} />
    </HomeShell>
  );
}
