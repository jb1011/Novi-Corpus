import { cache } from "react";
import { addressUrl } from "@/lib/chain";
import { shortAddress } from "@/components/onboarding/types";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export type RecordRow = { k: string; v: string; mono?: boolean };
export type RecordEvent = { when: string; title: string; detail: string };
export type RecordLink = { label: string; href: string; hint: string };

export type PublicRecordView = {
  legalName: string;
  agentId: string;
  sandbox: string | null;
  standing: string;
  lastSigned: string;
  statement: RecordRow[];
  statementHref: string;
  grant: RecordRow[];
  schedule: string | null;
  grantHref: string | null;
  pot: { badge: string; rows: RecordRow[]; note: string };
  chain: RecordRow[];
  explorerHref: string | null;
  events: RecordEvent[];
  guardian: { wallet: string; verified: string; since: string; recourse: string };
  documents: RecordLink[];
};

export type PublicRecordLoad =
  | { kind: "record"; record: PublicRecordView }
  | { kind: "empty" }
  | { kind: "unavailable" };

export type RecordListItem = {
  agentId: string;
  legalName: string;
  meta: string;
  standing: string;
  sandbox: boolean;
  linked: string;
};

export type RecordListLoad =
  | { kind: "list"; records: RecordListItem[] }
  | { kind: "empty" }
  | { kind: "unavailable" };

function apiBase(): string | null {
  const configured = process.env.API_PROXY_TARGET?.trim();
  if (configured) return configured.replace(/\/$/, "");
  if (process.env.NODE_ENV === "production") return null;
  return "http://localhost:8789";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stamp(ms: number): { line: string; when: string } {
  const d = new Date(ms);
  const day = d.getUTCDate();
  const mon = MONTHS[d.getUTCMonth()];
  const year = d.getUTCFullYear();
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return {
    line: `${day} ${mon} ${year}, ${hh}:${mm} UTC`,
    when: `${day} ${mon} ${year}\n${hh}:${mm} UTC`,
  };
}

function fromUnix(seconds: number): { line: string; when: string } {
  return stamp(seconds * 1000);
}

function usdc(units: string): string {
  const n = Number(units) / 1e6;
  if (!Number.isFinite(n)) return units;
  return `${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC`;
}

function standingLabel(standing: string): string {
  if (standing === "active") return "Active";
  return standing.charAt(0).toUpperCase() + standing.slice(1);
}

function potOf(pot: unknown): PublicRecordView["pot"] {
  if (pot === null || pot === undefined) {
    return {
      badge: "Not on this record",
      rows: [],
      note: "The guardian has not put a pot on this record.",
    };
  }
  if (!isObject(pot) || !str(pot.address)) {
    return {
      badge: "Not on this record",
      rows: [],
      note: "The guardian has not put a pot on this record.",
    };
  }
  const rows: RecordRow[] = [{ k: "Address", v: shortAddress(pot.address), mono: true }];
  if (str(pot.ceilingUnits)) rows.push({ k: "Ceiling", v: `${usdc(pot.ceilingUnits)} per 30 days` });
  if (str(pot.spentUnits)) rows.push({ k: "Taken", v: usdc(pot.spentUnits) });
  if (str(pot.balanceUnits)) rows.push({ k: "Holds", v: usdc(pot.balanceUnits) });
  rows.push({ k: "Network", v: "Arc" });
  return {
    badge: "On the record by choice",
    rows,
    note: "Only on this record because the guardian put it there. It can be taken off at any time.",
  };
}

function grantRows(grant: Record<string, unknown>): { rows: RecordRow[]; schedule: string | null } {
  const number = num(grant.number);
  const version = num(grant.version);
  const state = str(grant.state);
  const choices = isObject(grant.choices) ? grant.choices : null;
  const rows: RecordRow[] = [];
  if (number !== null && version !== null) {
    rows.push({
      k: "Grant",
      v: `Grant ${number}, version ${version}${state ? `, ${state.replaceAll("_", " ")}` : ""}`,
    });
  }
  const parties = choices && str(choices.counterparties);
  if (parties === "anyone") rows.push({ k: "Counterparties", v: "Anyone" });
  if (parties === "active_legal_body") {
    rows.push({
      k: "Counterparties",
      v: "Only a party whose own legal body reads active in this record at the time of the act",
    });
  }
  if (choices && "endsOn" in choices) {
    rows.push({ k: "Last day", v: choices.endsOn === null ? "Until revoked" : String(choices.endsOn) });
  }
  const history = Array.isArray(grant.history) ? grant.history.length : 0;
  rows.push({
    k: "Changes on this record",
    v: history === 0 ? "None" : `${history} earlier version${history === 1 ? "" : "s"}`,
  });
  return { rows, schedule: str(grant.scheduleA) };
}

function eventsOf(input: {
  agentId: string;
  issuedAt: number | null;
  publishedAt: number | null;
  createdAt: number | null;
  grant: Record<string, unknown> | null;
}): RecordEvent[] {
  const events: { at: number; title: string; detail: string }[] = [];
  if (input.issuedAt !== null) {
    events.push({
      at: input.issuedAt,
      title: "Standing attested",
      detail: "Signed by the attestor key.",
    });
  }
  if (input.grant && num(input.grant.publishedAt) !== null) {
    const version = num(input.grant.version);
    const change = isObject(input.grant.change) ? str(input.grant.change.statement) : null;
    events.push({
      at: num(input.grant.publishedAt)!,
      title: version !== null && version > 1 ? "Grant narrowed" : "Charter adopted, grant given",
      detail: change ?? (version !== null ? `Version ${version}.` : "Signed by the guardian."),
    });
  } else if (input.publishedAt !== null) {
    events.push({
      at: input.publishedAt,
      title: "Charter adopted",
      detail: "Published on this record.",
    });
  }
  if (Array.isArray(input.grant?.history)) {
    for (const earlier of input.grant.history) {
      if (!isObject(earlier) || num(earlier.publishedAt) === null) continue;
      const change = isObject(earlier.change) ? str(earlier.change.statement) : null;
      events.push({
        at: num(earlier.publishedAt)!,
        title: "Grant narrowed",
        detail: change ?? `Version ${num(earlier.version) ?? ""}.`.trim(),
      });
    }
  }
  if (input.createdAt !== null) {
    events.push({
      at: input.createdAt,
      title: "Legal body linked",
      detail: `Agent identity ${input.agentId} bound to the company.`,
    });
  }
  events.sort((a, b) => b.at - a.at);
  return events.map((event) => {
    const when = fromUnix(event.at);
    return { when: when.when, title: event.title, detail: event.detail };
  });
}

function toView(listRow: Record<string, unknown>, body: Record<string, unknown>): PublicRecordView | null {
  const message =
    isObject(body.statement) && isObject(body.statement.message) ? body.statement.message : null;
  const legalName = str(message?.legalName) ?? str(listRow.legalName);
  const agentId = str(message?.agentId) ?? str(listRow.agentId);
  if (!legalName || !agentId) return null;

  const environment = str(message?.environment) ?? str(listRow.environment);
  const sandbox = environment === "sandbox" ? LEGAL_BODY_COPY.done.sandboxStatement : null;
  const standing = standingLabel(str(message?.standing) ?? str(listRow.standing) ?? "unknown");
  const issuedAt = message && str(message.issuedAt) ? Number(message.issuedAt) : null;
  const issued = issuedAt !== null && Number.isFinite(issuedAt) ? fromUnix(issuedAt) : null;
  const linked = str(listRow.linkedSince);
  const linkedMs = linked ? Date.parse(linked) : Number.NaN;
  const linkedStamp = Number.isFinite(linkedMs) ? stamp(linkedMs) : null;
  const filing = str(message?.filingNumber) ?? str(listRow.filingNumber) ?? "";
  const jurisdiction = str(message?.jurisdiction) ?? str(listRow.jurisdiction);
  const filingValue = [jurisdiction === "WY" ? "Wyoming" : jurisdiction, filing, environment]
    .filter(Boolean)
    .join(" · ");
  const guardian =
    isObject(body.charter) && str(body.charter.guardianWallet)
      ? body.charter.guardianWallet
      : str(message?.identityOwnerAtCreation);
  const legalBody = str(message?.legalBody) ?? str(listRow.legalBody);
  const statementHref = str(isObject(body.links) ? body.links.statement : null) ?? str(isObject(listRow.links) ? listRow.links.statement : null);
  const charter = isObject(body.charter) && body.charter.status === "published" ? body.charter : null;
  const grant = charter && Array.isArray(charter.grants) && isObject(charter.grants[0]) ? charter.grants[0] : null;
  const grantText = grant ? grantRows(grant) : { rows: [], schedule: null };
  const charterHref = charter && isObject(charter.text) ? str(charter.text.url) : null;
  const charterVersion = charter && isObject(charter.text) ? str(charter.text.version) : null;
  const publishedAt = charter ? num(charter.publishedAt) : null;
  const createdAt = charter ? num(charter.legalBodyCreatedAt) : null;

  const statement: RecordRow[] = [
    { k: "Company", v: legalName },
    { k: "Filing", v: filingValue, mono: true },
    { k: "Agent", v: `#${agentId} · ERC-8004`, mono: true },
  ];
  if (guardian) statement.push({ k: "Guardian wallet", v: shortAddress(guardian), mono: true });
  if (legalBody) statement.push({ k: "Legal body", v: shortAddress(legalBody), mono: true });
  statement.push({ k: "Status", v: standing });
  if (issued) statement.push({ k: "Signed", v: `${issued.line} · attestor key` });

  const grantSection: RecordRow[] = [];
  if (charter) {
    grantSection.push({
      k: "Charter",
      v: `Legal Body Charter${charterVersion ? `, ${charterVersion}` : ""}${publishedAt ? `, published ${fromUnix(publishedAt).line}` : ""}`,
    });
    grantSection.push(...grantText.rows);
  }

  const chain: RecordRow[] = [];
  if (legalBody) chain.push({ k: "Legal body contract", v: shortAddress(legalBody), mono: true });
  chain.push({ k: "Agent registry", v: agentId, mono: true });
  if (linkedStamp) chain.push({ k: "Linked", v: linkedStamp.line });
  chain.push({ k: "Factory status", v: standing });

  const documents: RecordLink[] = [];
  if (charterHref) documents.push({ label: "Charter", href: charterHref, hint: "Text ↗" });
  if (statementHref) documents.push({ label: "Signed statement", href: statementHref, hint: "JSON ↗" });

  return {
    legalName,
    agentId,
    sandbox,
    standing,
    lastSigned: issued?.line ?? linkedStamp?.line ?? "",
    statement,
    statementHref: statementHref ?? "#",
    grant: grantSection,
    schedule: grantText.schedule,
    grantHref: charterHref,
    pot: potOf(body.pot),
    chain,
    explorerHref: legalBody ? addressUrl(legalBody) : null,
    events: eventsOf({
      agentId,
      issuedAt: issuedAt !== null && Number.isFinite(issuedAt) ? issuedAt : null,
      publishedAt,
      createdAt,
      grant,
    }),
    guardian: {
      wallet: guardian ? shortAddress(guardian) : "",
      verified: message?.guardianHumanVerified === true ? "Verified" : "Not on the record",
      since: linkedStamp?.line ?? "",
      recourse: jurisdiction === "WY" ? "Wyoming" : jurisdiction ?? "",
    },
    documents,
  };
}

async function readJson(url: string): Promise<unknown> {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`record ${response.status}`);
  return response.json();
}

function linkedDay(value: string | null): { ms: number; label: string } | null {
  if (!value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return { ms, label: `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` };
}

const loadBodies = cache(async (): Promise<Record<string, unknown>[] | null> => {
  const base = apiBase();
  if (!base) return null;
  try {
    const transparency = await readJson(`${base}/transparency`);
    if (!isObject(transparency) || !Array.isArray(transparency.legalBodies)) return null;
    return transparency.legalBodies.filter(isObject);
  } catch {
    return null;
  }
});

export const loadRecordList = cache(async (): Promise<RecordListLoad> => {
  const rows = await loadBodies();
  if (rows === null) return { kind: "unavailable" };
  const records = rows
    .map((row) => {
      const agentId = str(row.agentId);
      const legalName = str(row.legalName);
      if (!agentId || !legalName) return null;
      const linked = linkedDay(str(row.linkedSince));
      const filing = str(row.filingNumber);
      const jurisdiction = str(row.jurisdiction) === "WY" ? "Wyoming" : str(row.jurisdiction);
      const meta = [`Agent ${agentId}`, jurisdiction, filing].filter(Boolean).join(" · ");
      return {
        agentId,
        legalName,
        meta,
        standing: standingLabel(str(row.standing) ?? "unknown"),
        sandbox: str(row.environment) === "sandbox",
        linked: linked?.label ?? "",
        ms: linked?.ms ?? 0,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null)
    .sort((a, b) => b.ms - a.ms)
    .map((row) => ({
      agentId: row.agentId,
      legalName: row.legalName,
      meta: row.meta,
      standing: row.standing,
      sandbox: row.sandbox,
      linked: row.linked,
    }));
  if (records.length === 0) return { kind: "empty" };
  return { kind: "list", records };
});

export const loadPublicRecord = cache(async (agentId: string): Promise<PublicRecordLoad> => {
  const base = apiBase();
  if (!base || !agentId) return { kind: "unavailable" };
  try {
    const rows = await loadBodies();
    const listed = rows?.find((row) => str(row.agentId) === agentId) ?? null;
    const body = await readJson(`${base}/legal-bodies/by-agent/${encodeURIComponent(agentId)}`);
    if (!isObject(body)) return { kind: "unavailable" };
    if (body.legalBody === false) return { kind: "empty" };
    const record = toView(listed ?? { agentId }, body);
    return record ? { kind: "record", record } : { kind: "unavailable" };
  } catch {
    return rowsMissing(agentId);
  }
});

async function rowsMissing(agentId: string): Promise<PublicRecordLoad> {
  const rows = await loadBodies();
  if (rows === null) return { kind: "unavailable" };
  return rows.some((row) => str(row.agentId) === agentId) ? { kind: "unavailable" } : { kind: "empty" };
}
