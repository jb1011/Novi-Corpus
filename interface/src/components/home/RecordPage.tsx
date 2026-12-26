import type { ReactNode } from "react";
import Link from "next/link";
import { ExternalMark, leavesApp } from "@/components/home/ExternalMark";
import type { PublicRecordLoad, PublicRecordView, RecordRow } from "@/lib/home/publicRecord";

function Row({ k, v, mono }: RecordRow) {
  return (
    <div className="row">
      <span className="k">{k}</span>
      <span className={mono ? "v mono" : "v"}>{v}</span>
    </div>
  );
}

function Event({ when, title, detail }: { when: string; title: string; detail: string }) {
  return (
    <div className="event">
      <div className="when">
        {when.split("\n").map((line, index, lines) => (
          <span key={line}>
            {line}
            {index < lines.length - 1 ? <br /> : null}
          </span>
        ))}
      </div>
      <div className="what">
        <b>{title}</b>
        <span>{detail}</span>
      </div>
    </div>
  );
}

function Frame({ children, recordsBase }: { children: ReactNode; recordsBase: string }) {
  return (
    <div className="pub">
      <div className="pub-top">
        <Link href={recordsBase} style={{ fontSize: 13, color: "var(--dim)" }}>
          ← All records
        </Link>
        <span className="badge">Readable with no account</span>
      </div>
      {children}
    </div>
  );
}

function Record({ record, recordsBase }: { record: PublicRecordView; recordsBase: string }) {
  return (
    <Frame recordsBase={recordsBase}>
      <div className="pub-head">
        <div>
          <div className="eyebrow">
            <span className="bar" />
            <span>Public record · legal body</span>
          </div>
          <h1 style={{ marginTop: 16 }}>
            {record.legalName} <span style={{ color: "var(--dim)" }}>#{record.agentId}</span>
          </h1>
          <div className="sub">
            The legal body linking this agent to {record.legalName}. What anyone can check before dealing with it.
          </div>
          {record.sandbox ? <div className="sub">{record.sandbox}</div> : null}
        </div>
        <div style={{ textAlign: "right" }}>
          <div className="pill live" style={{ justifyContent: "center" }}>
            <i />
            {record.standing}
          </div>
          {record.lastSigned ? (
            <div style={{ fontSize: 12, color: "var(--dim)", marginTop: 10 }}>Last signed {record.lastSigned}</div>
          ) : null}
        </div>
      </div>

      <div className="pub-grid">
        <div style={{ display: "grid", gap: 20 }}>
          <div className="panel">
            <div className="panel-head">
              <h2>1 · Signed statement</h2>
              <span className="badge ok">Signed by Novi</span>
            </div>
            <div className="body">
              <div className="kv">
                {record.statement.map((row) => (
                  <Row key={row.k} {...row} />
                ))}
              </div>
              <div className="small" style={{ marginTop: 12 }}>
                This is the identity card. Novi signs it, so a reader can check it was not altered.{" "}
                <a href={record.statementHref} style={{ color: "var(--blue-hi)" }}>
                  Read it as JSON
                  {leavesApp(record.statementHref) ? <ExternalMark /> : null}
                </a>
              </div>
            </div>
          </div>

          {record.grant.length > 0 ? (
            <div className="panel">
              <div className="panel-head">
                <h2>2 · Charter and grant</h2>
              </div>
              <div className="body">
                <div className="kv">
                  {record.grant.map((row) => (
                    <Row key={row.k} {...row} />
                  ))}
                </div>
                {record.schedule ? (
                  <div className="small" style={{ marginTop: 12, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                    {record.schedule}
                  </div>
                ) : null}
                {record.grantHref ? (
                  <div className="small" style={{ marginTop: 12 }}>
                    The grant is declared in full, and every narrowing stays readable.{" "}
                    <a href={record.grantHref} style={{ color: "var(--blue-hi)" }}>
                      Open the grant and its history
                      {leavesApp(record.grantHref) ? <ExternalMark /> : null}
                    </a>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="panel">
            <div className="panel-head">
              <h2>3 · The pot</h2>
              <span className="badge">{record.pot.badge}</span>
            </div>
            <div className="body">
              {record.pot.rows.length > 0 ? (
                <div className="kv">
                  {record.pot.rows.map((row) => (
                    <Row key={row.k} {...row} />
                  ))}
                </div>
              ) : null}
              <div className="small" style={{ marginTop: record.pot.rows.length > 0 ? 12 : 0 }}>
                {record.pot.note}
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2>4 · The chain</h2>
              <span className="pill live">
                <i />
                Arc
              </span>
            </div>
            <div className="body">
              <div className="kv">
                {record.chain.map((row) => (
                  <Row key={row.k} {...row} />
                ))}
              </div>
              {record.explorerHref ? (
                <div className="small" style={{ marginTop: 12 }}>
                  The statement is checked against this contract, so nobody can quietly edit the record.{" "}
                  <a href={record.explorerHref} style={{ color: "var(--blue-hi)" }}>
                    Open on the explorer
                    {leavesApp(record.explorerHref) ? <ExternalMark /> : null}
                  </a>
                </div>
              ) : null}
            </div>
          </div>

          {record.events.length > 0 ? (
            <div className="panel">
              <div className="panel-head">
                <h2>Record</h2>
                <span className="badge">Signed entries</span>
              </div>
              <div className="body" style={{ paddingTop: 6 }}>
                {record.events.map((event) => (
                  <Event key={`${event.when}-${event.title}`} when={event.when} title={event.title} detail={event.detail} />
                ))}
              </div>
            </div>
          ) : null}
        </div>

        <div style={{ display: "grid", gap: 16, alignContent: "start" }}>
          <div className="verify">
            <div className="ic">✓</div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 500 }}>Signed by Novi&apos;s attestor key</div>
              <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
                Every entry here is signed at the time it happens. You can check the signature without an account.
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2>What this never contains</h2>
            </div>
            <div className="body">
              <div className="kv">
                <Row k="Guardian's name" v="Not on the record" />
                <Row k="Identity documents" v="Not on the record" />
                <Row k="Email" v="Not on the record" />
                <Row k="Screening checks" v="Private" />
              </div>
              <div className="small" style={{ marginTop: 12 }}>
                The guardian appears here only as a wallet. Their name comes out under lawful process, never on this page.
              </div>
            </div>
          </div>

          {record.guardian.wallet ? (
            <div className="panel">
              <div className="panel-head">
                <h2>Guardian</h2>
                <span className="badge ok">{record.guardian.verified === "Verified" ? "Verified human" : "Wallet"}</span>
              </div>
              <div className="body">
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <div className="avatar lg mono" style={{ fontSize: 11 }}>
                    0x
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 14 }} className="mono">
                      {record.guardian.wallet}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--dim)" }}>The only wallet that signs for this legal body</div>
                  </div>
                </div>
                <div className="kv" style={{ marginTop: 14 }}>
                  <Row k="Personhood" v={record.guardian.verified} />
                  {record.guardian.since ? <Row k="Since" v={record.guardian.since} /> : null}
                  {record.guardian.recourse ? <Row k="Recourse" v={record.guardian.recourse} /> : null}
                </div>
              </div>
            </div>
          ) : null}

          {record.documents.length > 0 ? (
            <div className="panel">
              <div className="panel-head">
                <h2>Documents</h2>
              </div>
              <div className="body" style={{ display: "grid", gap: 12 }}>
                {record.documents.map((doc) => (
                  <a key={doc.label} href={doc.href} style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                    <span>
                      {doc.label}
                      {leavesApp(doc.href) ? <ExternalMark /> : null}
                    </span>
                    <span style={{ color: "var(--dim)" }}>{doc.hint}</span>
                  </a>
                ))}
                <div className="small" style={{ marginTop: 6 }}>
                  Documents are hashed into the record. Altering one breaks the hash.
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </Frame>
  );
}

export function RecordPage({
  load,
  recordsBase = "/records",
}: {
  load: PublicRecordLoad;
  recordsBase?: string;
}) {
  if (load.kind === "empty") {
    return (
      <Frame recordsBase={recordsBase}>
        <p className="sub">No legal body is linked yet.</p>
      </Frame>
    );
  }
  if (load.kind === "unavailable") {
    return (
      <Frame recordsBase={recordsBase}>
        <p className="sub">The legal body list could not be read just now.</p>
      </Frame>
    );
  }
  return <Record record={load.record} recordsBase={recordsBase} />;
}
