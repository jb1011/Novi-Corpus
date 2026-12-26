import { AgentShell } from "@/components/agents/AgentShell";
import { RequireAuth } from "@/components/agents/RequireAuth";
import { RecordsIndex } from "@/components/home/RecordsIndex";
import { loadRecordList } from "@/lib/home/publicRecord";
import "../../home.css";
import "../../records/records.css";

export const dynamic = "force-dynamic";

export default async function AgentsRecordsPage() {
  const load = await loadRecordList();
  return (
    <RequireAuth>
      <AgentShell>
        <div className="home2 dash-records">
          <RecordsIndex load={load} recordsBase="/agents/records" />
        </div>
      </AgentShell>
    </RequireAuth>
  );
}
