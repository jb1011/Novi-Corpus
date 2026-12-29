"use client";

import { AgentShell } from "@/components/agents/AgentShell";
import { DashboardOverview } from "@/components/agents/DashboardOverview";
import { RequireAuth } from "@/components/agents/RequireAuth";

export default function AgentsPage() {
  return (
    <RequireAuth>
      <AgentShell>
        <DashboardOverview />
      </AgentShell>
    </RequireAuth>
  );
}
