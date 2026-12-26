import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Hex } from "viem";
import { callerOf } from "../../accounts/caller";
import type { AuthVars } from "../../auth/middleware";
import { formationUnavailableMessage } from "../../formation";
import { abandonFormedCompany } from "../../formation/abandonFormed";
import type { CreateCompanyDeps } from "../../formation/company";
import {
  type CustomerCompanyInput,
  type CustomerStatementInput,
  abandonCustomerCompany,
  createCustomerCompany,
  prepareCustomerStatement,
} from "../../legalBody/customerCompany";
import { draftTextRefusal } from "../../legalBody/draftTextRefusal";
import {
  type AcceptEvidenceResult,
  EVIDENCE_MAX_BYTES,
  EVIDENCE_MAX_CONCURRENT,
  EVIDENCE_MAX_PRESENT_PER_COMPANY,
  EVIDENCE_MAX_ROWS_PER_COMPANY,
  type EvidenceKind,
  acceptEvidence,
} from "../../legalBody/evidence";
import { CUSTOMER_PROVIDER } from "../../legalBody/provider";
import {
  type StatementTypedDataWire,
  buildStatementMessage,
  statementTypedDataWire,
} from "../../legalBody/statement";
import { LegalTextNotApprovedError, type LegalTextStatus } from "../../legalBody/texts/index";
import type { CompanyRecord } from "../../persistence/companyRepository";
import { withScreening } from "../../screening/screen";
import { readCappedStream } from "../../util/readStreamCapped";
import type { ApiDeps } from "../app";
import { ApiError, readJson, requireOwnedCompany } from "../errors";

/**
 * THE DOORS FOR A CUSTOMER'S OWN COMPANY: an existing Wyoming LLC its guardian declares, with a
 * signed statement of authority, as the company behind a legal body.
 *
 *  - `POST /companies/customer/statement-message` answers the statement to sign, as typed data;
 *  - `POST /companies/customer` creates the company from the signed statement;
 *  - `POST /companies/:companyId/abandon` gives up an unchecked one, or a company formed for a
 *    legal body that nothing has filed yet (it dispatches by provider);
 *  - `POST /companies/:companyId/evidence` takes a PDF for the operator to check the declaration
 *    against. The tenant lists and downloads it through the document routes.
 *
 * Every rule lives in the domain functions (`legalBody/customerCompany.ts`, `legalBody/evidence.ts`);
 * these handlers decide only what is a well-formed HTTP request. They are mounted under the
 * `/companies` session protection, and only where the deployment wires their dependencies: nowhere
 * without the legal-body factory, and on a production deployment only where it charges.
 *
 * Nothing here echoes a declarant's name or title. The one response that carries them is the typed
 * data the tenant itself asked for, which is the sentence its own wallet is about to show it.
 */

/** The largest body a JSON door reads, in bytes. A declaration is a few hundred. The evidence door
 *  reads a file, not JSON, under its own cap, EVIDENCE_MAX_BYTES. */
export const CUSTOMER_DOOR_MAX_BODY_BYTES = 8 * 1024;

/** The statement-message door's answer: the statement to sign, as EIP-712 typed data in its
 *  JSON-safe form, and the version and the status of its wording. */
export interface StatementMessageAnswer {
  typedData: StatementTypedDataWire;
  wordingVersion: string;
  textStatus: LegalTextStatus;
  /** What the adoption of the agreement this deployment serves asks of the company, or null. */
  adoptionRule: string | null;
}

const EVIDENCE_KINDS: readonly EvidenceKind[] = ["existence", "control"];
/** The sha256 parameter: 64 hexadecimal digits, with or without 0x, in either case. */
const SHA256_PARAM = /^(?:0x)?[0-9a-fA-F]{64}$/;

/** A Content-Type's media type, without its parameters, in lower case: HTTP compares it so. */
function mediaTypeOf(header: string | undefined): string {
  return (header ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

/**
 * The company an upload is for: the tenant's own (an unknown one and another tenant's are one 404),
 * declared by its customer (a formation company is a 409), and not abandoned (the same 404 as an
 * unknown company: an abandoned company takes nothing more, and says nothing about itself).
 */
function uploadableCompany(
  cc: NonNullable<ApiDeps["customerCompanies"]>,
  c: Parameters<typeof requireOwnedCompany>[1],
): CompanyRecord {
  const company = requireOwnedCompany(cc, c);
  if (company.provider !== CUSTOMER_PROVIDER)
    throw new ApiError("conflict", 409, "evidence is uploaded only for a declared company");
  if (company.status === "abandoned") throw new ApiError("not_found", 404, "company not found");
  return company;
}

/** The kind and the sha256 from the query, well-formed, or every bad one named without its value.
 *  The sha256 is answered in the spelling the index keeps: 0x and lower-case hex. */
function evidenceParams(query: (key: string) => string | undefined): {
  kind: EvidenceKind;
  sha256: Hex;
} {
  const kind = query("kind");
  const sha256 = query("sha256");
  const problems: { field: string; problem: string }[] = [];
  if (kind === undefined) problems.push({ field: "kind", problem: "is required" });
  else if (!EVIDENCE_KINDS.includes(kind as EvidenceKind))
    problems.push({ field: "kind", problem: "must be existence or control" });
  if (sha256 === undefined) problems.push({ field: "sha256", problem: "is required" });
  else if (!SHA256_PARAM.test(sha256))
    problems.push({ field: "sha256", problem: "must be the file's sha256: 64 hexadecimal digits" });
  if (problems.length > 0 || kind === undefined || sha256 === undefined)
    throw new ApiError(
      "validation_error",
      400,
      "the upload's kind or sha256 is not valid",
      problems,
    );
  return {
    kind: kind as EvidenceKind,
    sha256: `0x${sha256.replace(/^0x/, "").toLowerCase()}`,
  };
}

function payloadTooLarge(): ApiError {
  return new ApiError(
    "payload_too_large",
    413,
    `the file must be at most ${EVIDENCE_MAX_BYTES} bytes`,
  );
}

/** The refusal an upload the domain turned down is answered with. */
function uploadRefusal(problem: Extract<AcceptEvidenceResult, { ok: false }>["problem"]): ApiError {
  switch (problem) {
    case "empty":
      return new ApiError("validation_error", 400, "the uploaded file is not valid", [
        { field: "body", problem: "is empty" },
      ]);
    case "not_pdf":
      return new ApiError("validation_error", 400, "the uploaded file is not valid", [
        { field: "body", problem: "must be a PDF, which starts with %PDF-" },
      ]);
    case "too_large":
      return payloadTooLarge();
    case "content_mismatch":
      return new ApiError(
        "content_mismatch",
        400,
        "the file received does not have the sha256 given: it was changed on the way, or the hash is another file's; nothing was stored",
      );
    case "too_many":
      return new ApiError(
        "conflict",
        409,
        `this company holds as many uploads as it may: ${EVIDENCE_MAX_PRESENT_PER_COMPANY} kept, ${EVIDENCE_MAX_ROWS_PER_COMPANY} in all`,
      );
  }
}

/** A draft wording on a production deployment, answered as the refusal it is: the deployment
 *  cannot take a declaration until its wording is approved. */
async function servingApprovedWording<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof LegalTextNotApprovedError) throw draftTextRefusal();
    throw err;
  }
}

/**
 * What the abandon door needs for a company formed for a legal body: the formed door's own
 * dependency set (`ApiDeps.formation.companyDeps`) and its write-lock transaction. Absent on a
 * deployment that forms nothing.
 */
export interface FormedAbandonDeps {
  companyDeps: Omit<CreateCompanyDeps, "transaction">;
  transaction: <T>(fn: () => T) => T;
}

export function mountCustomerCompanyRoutes(
  app: Hono<{ Variables: AuthVars }>,
  cc: NonNullable<ApiDeps["customerCompanies"]>,
  formed: FormedAbandonDeps | undefined,
): void {
  // On every door, the abandon door included: it reads no body, and still bounds what a caller may
  // send it. A declared length over the limit is refused before a byte is read.
  const limit = bodyLimit({
    maxSize: CUSTOMER_DOOR_MAX_BODY_BYTES,
    onError: () => {
      throw new ApiError(
        "payload_too_large",
        413,
        `the body must be at most ${CUSTOMER_DOOR_MAX_BODY_BYTES} bytes`,
      );
    },
  });

  /**
   * The statement to sign, as EIP-712 typed data in its JSON-safe form, with the version and the
   * status of its wording. The human, on production the identity record, the wording, the synthetic
   * rule and the field rules are all checked BEFORE anything is rendered, so a caller any of them
   * refuses is never shown a sentence. On production the declarant's name in it is the one written
   * from the identity record.
   * It writes no declaration (the statement only becomes one once it comes back signed); its door
   * checks record their verdicts as rows of the screenings table.
   */
  app.post("/companies/customer/statement-message", limit, async (c) => {
    const body = (await readJson(c)) as CustomerStatementInput;
    const caller = callerOf(c);
    // Through the door checks' two passes (`withScreening`): a wallet or a declared name with no
    // verdict younger than a day is asked about, then the door runs again.
    const { fields } = await servingApprovedWording(() =>
      withScreening(cc.screening, caller.accountId, () =>
        prepareCustomerStatement(cc, caller, body),
      ),
    );
    // The server's clock, the one the create judges the statement's freshness by.
    const issuedAt = BigInt(Math.floor((cc.now ?? Date.now)() / 1000));
    const message = buildStatementMessage(fields, cc.text, issuedAt);
    const answer: StatementMessageAnswer = {
      typedData: statementTypedDataWire(cc.chainId, cc.factory, message),
      wordingVersion: message.wordingVersion,
      textStatus: cc.text.status,
      // Said beside the statement, never part of it: what is signed is the typed data above.
      adoptionRule: cc.adoptionRule ?? null,
    };
    return c.json(answer);
  });

  /**
   * The company, from the signed statement: 201 with its id. The same statement with the same
   * signature, already used by this tenant, answers the same id with a 200, so a client that
   * retries after a lost response neither creates a second company nor meets a cap its own first
   * request filled. Not for an account taken off the access list in between: the list is read
   * first, so its retry is answered `access_by_invitation`.
   */
  app.post("/companies/customer", limit, async (c) => {
    const body = (await readJson(c)) as CustomerCompanyInput;
    const caller = callerOf(c);
    // Through the two passes, as the statement door: the create's checks come before any write.
    const { companyId, created } = await servingApprovedWording(() =>
      withScreening(cc.screening, caller.accountId, () => createCustomerCompany(cc, caller, body)),
    );
    return c.json({ companyId }, created ? 201 : 200);
  });

  /**
   * Abandon the tenant's own company, by its provider:
   *  - a customer's own company, while nobody has checked it, nothing has been paid and no legal
   *    body stands open on it; its declarant's personal data is erased in the same transaction
   *    (`abandonCustomerCompany`);
   *  - a company formed through doola for a legal body, while nothing has reached doola; its
   *    party is erased in the same transaction, and a settled payment stays for the operator's
   *    refund (`abandonFormedCompany`). On a deployment that forms nothing, 503;
   *  - any other company, 409.
   * Unknown and not-yours are one 404; any other refusal is a 409.
   */
  app.post("/companies/:companyId/abandon", limit, (c) => {
    const tenantId = c.get("tenantId");
    const company = requireOwnedCompany(cc, c);
    if (company.provider === CUSTOMER_PROVIDER)
      abandonCustomerCompany(cc, tenantId, company.companyId);
    // 'doola' is the formation provider, as `countChargeableFormedLegalBodies` counts it.
    else if (company.provider === "doola" && company.purposeKind === "legal_body") {
      if (formed === undefined)
        throw new ApiError("unavailable", 503, formationUnavailableMessage());
      abandonFormedCompany(
        { ...formed.companyDeps, transaction: formed.transaction },
        tenantId,
        company.companyId,
      );
    } else
      throw new ApiError(
        "conflict",
        409,
        "only a declared company, or a company formed for a legal body, can be abandoned this way",
      );
    return c.body(null, 204);
  });

  /**
   * The tenants with an upload being read. One upload per tenant, so the set's size is also the
   * number being read: in the process, since a process builds one app. Held from the last check
   * before the body is read to the answer.
   */
  const uploading = new Set<string>();

  /**
   * An evidence file: the raw PDF as the body, `kind` and `sha256` in the query. 201 with
   * `{ docId, sha256, size }`; the same body with a 200 for a file the company already holds.
   *
   * Before a byte is read, in this order: the session (the `/companies` protection), the company
   * (see `uploadableCompany`), the content type, the kind and the hash, and a declared length over
   * the cap; then one upload at a time per tenant, and EVIDENCE_MAX_CONCURRENT in the process. No
   * JSON body limit: the body is a file, read under its own cap, and cut off once it passes it.
   */
  app.post("/companies/:companyId/evidence", async (c) => {
    uploadableCompany(cc, c);
    if (mediaTypeOf(c.req.header("content-type")) !== "application/pdf")
      throw new ApiError(
        "unsupported_media_type",
        415,
        "the body must be the PDF itself, sent as application/pdf",
      );
    const { kind, sha256 } = evidenceParams((key) => c.req.query(key));
    const declared = Number(c.req.header("content-length") ?? Number.NaN);
    if (Number.isFinite(declared) && declared > EVIDENCE_MAX_BYTES) throw payloadTooLarge();

    const tenantId = c.get("tenantId");
    if (uploading.has(tenantId))
      throw new ApiError(
        "rate_limited",
        429,
        "this tenant is already uploading a file: send the next one when it is done",
      );
    if (uploading.size >= EVIDENCE_MAX_CONCURRENT)
      throw new ApiError(
        "unavailable",
        503,
        "too many files are being uploaded: try again shortly",
      );
    uploading.add(tenantId);
    try {
      const bytes = await readCappedStream(
        {
          body: c.req.raw.body,
          contentLength: c.req.header("content-length"),
          readAll: async () => Buffer.from(await c.req.arrayBuffer()),
        },
        EVIDENCE_MAX_BYTES,
        { declared: payloadTooLarge, streamed: payloadTooLarge },
      );
      // Again, now that the body is in: the company may have been abandoned while it arrived.
      // Nothing awaits from here to the write, so nothing else in this process runs in between.
      const company = uploadableCompany(cc, c);
      const result = acceptEvidence(cc, {
        companyId: company.companyId,
        kind,
        expectedSha256: sha256,
        bytes,
      });
      if (!result.ok) throw uploadRefusal(result.problem);
      return c.json(
        { docId: result.docId, sha256: result.sha256, size: result.size },
        result.duplicate ? 200 : 201,
      );
    } finally {
      uploading.delete(tenantId);
    }
  });
}
