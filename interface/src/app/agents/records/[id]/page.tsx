import { AgentShell } from "@/components/agents/AgentShell";
import { RequireAuth } from "@/components/agents/RequireAuth";
import { RecordPage } from "@/components/home/RecordPage";
import { loadPublicRecord } from "@/lib/home/publicRecord";
import "../../../home.css";
import "../../../records/records.css";

export const dynamic = "force-dynamic";

export default async function AgentsRecordDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const load = await loadPublicRecord(decodeURIComponent(id));
  return (
    <RequireAuth>
      <AgentShell>
        <div className="home2 dash-records">
          <RecordPage load={load} recordsBase="/agents/records" />
        </div>
      </AgentShell>
    </RequireAuth>
  );
}
