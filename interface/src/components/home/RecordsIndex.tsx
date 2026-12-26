import Link from "next/link";
import type { RecordListLoad } from "@/lib/home/publicRecord";

export function RecordsIndex({
  load,
  recordsBase = "/records",
}: {
  load: RecordListLoad;
  recordsBase?: string;
}) {
  return (
    <div className="rec-index">
      <div className="eyebrow">
        <span className="bar" />
        <span>Public records</span>
      </div>
      <h1>Companies anyone can check.</h1>
      <p className="lead">Standing anyone can check, on a public page.</p>

      {load.kind === "unavailable" ? <p className="sub">The legal body list could not be read just now.</p> : null}
      {load.kind === "empty" ? <p className="sub">No legal body is linked yet.</p> : null}

      {load.kind === "list" ? (
        <div className="rec-list">
          {load.records.map((record) => (
            <Link key={record.agentId} className="rec-row" href={`${recordsBase}/${record.agentId}`}>
              <span>
                <b>
                  {record.legalName}
                  {record.sandbox ? <span className="badge">Sandbox</span> : null}
                </b>
                <span className="meta">{record.meta}</span>
                {record.linked ? <span className="meta">Linked {record.linked}</span> : null}
              </span>
              <span className={record.standing === "Active" ? "pill live" : "pill"}>
                <i />
                {record.standing}
              </span>
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}
