/**
 * What the preview keeps in the browser, so that a founder who reloads lands on their open step
 * with the card as they left it. The real version keeps all of it on the server.
 *
 * `KEPT` is the whole list. A field that is not on it is not saved, and no personal field and no
 * word of the recovery kit is ever in the state this reads from.
 */
import {
  ABOVE_VALUES,
  ACT_LINES,
  COUNTERPARTY_VALUES,
  HEAVY_ACTS,
  HEAVY_MODES,
  emptyGrantFormState,
  type GrantFormState,
} from "@/lib/legalBody/grantForm";
import { emptyPermissions, type Permissions } from "./permissions";
import {
  CHECKS,
  FILING_STAGES,
  PAY_METHODS,
  SCREENS,
  newJourney,
  type CheckState,
  type JourneyState,
} from "./state";
import { landing } from "./steps";

export const STORAGE_NAME = "novi-journey-preview";
const VERSION = 3;

export const KEPT = [
  "screen",
  "agentName",
  "agentDoes",
  "permissions",
  "account",
  "saveLater",
  "companyKind",
  "companyNames",
  "companyPurpose",
  "companyIndustry",
  "checks",
  "kitKept",
  "charterReadOf",
  "payMethod",
  "paymentReference",
  "filing",
  "filedName",
  "filingNumber",
  "agentWallet",
  "walletWritten",
  "finalCharterRead",
  "presenceConfirmed",
  "live",
] as const satisfies readonly (keyof JourneyState)[];

export function toKept(state: JourneyState): string {
  const kept = Object.fromEntries(KEPT.map((field) => [field, state[field]]));
  return JSON.stringify({ version: VERSION, kept });
}

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string";
const isTextOrNull = (v: unknown): v is string | null => v === null || isText(v);
const isFlag = (v: unknown): v is boolean => typeof v === "boolean";
const oneOf = <T extends string>(values: readonly T[], v: unknown): v is T =>
  values.some((value) => value === v);

function readPermissions(v: unknown): Permissions | null {
  if (!isFields(v) || !isFields(v.acts)) return null;
  const permissions = emptyPermissions();
  for (const { key } of ACT_LINES) {
    const on = v.acts[key];
    if (!isFlag(on)) return null;
    permissions.acts[key] = on;
  }
  const { perAct, per30Days, above } = v;
  if (!isText(perAct) || !isText(per30Days)) return null;
  if (above !== "" && !oneOf(ABOVE_VALUES, above)) return null;
  const full = v.full === null ? null : readFull(v.full);
  if (full === undefined) return null;
  return { ...permissions, perAct, per30Days, above, full };
}

/** The full form as it was left, or undefined when it is not one. */
function readFull(v: unknown): GrantFormState | undefined {
  if (!isFields(v) || !isFields(v.acts) || !isFields(v.heavyActs)) return undefined;
  const grant = emptyGrantFormState();
  for (const { key } of ACT_LINES) {
    const line = v.acts[key];
    if (!isFields(line)) return undefined;
    const { allowed, perAct, per30Days, above } = line;
    if (!isFlag(allowed) || !isText(perAct) || !isText(per30Days)) return undefined;
    if (above !== "" && !oneOf(ABOVE_VALUES, above)) return undefined;
    grant.acts[key] = { allowed, perAct, per30Days, above };
  }
  for (const act of HEAVY_ACTS) {
    const line = v.heavyActs[act];
    if (!isFields(line) || !oneOf(HEAVY_MODES, line.mode) || !isText(line.perAct)) return undefined;
    grant.heavyActs[act] = { mode: line.mode, perAct: line.perAct };
  }
  const { counterparties, ends, endsOn } = v;
  if (counterparties !== "" && !oneOf(COUNTERPARTY_VALUES, counterparties)) return undefined;
  if (!oneOf(["", "none", "date"], ends) || !isText(endsOn)) return undefined;
  return { ...grant, counterparties, ends, endsOn };
}

function readAccount(v: unknown): JourneyState["account"] | undefined {
  if (v === null) return null;
  if (!isFields(v) || !oneOf(["faceId", "wallet"], v.way)) return undefined;
  const keptOn = v.keptOn;
  if (keptOn !== null && !oneOf(["passwordManager", "thisDevice"], keptOn)) return undefined;
  if (!isTextOrNull(v.address)) return undefined;
  return { way: v.way, keptOn, address: v.address };
}

/** A saved journey, read as untrusted text: the journey on the screen it lands on, or null when
 *  anything in it is not what this version writes. Never throws. */
export function fromKept(saved: string | null): JourneyState | null {
  if (saved === null) return null;
  let read: unknown;
  try {
    read = JSON.parse(saved);
  } catch {
    return null;
  }
  if (!isFields(read) || read.version !== VERSION || !isFields(read.kept)) return null;
  const k = read.kept;
  const permissions = readPermissions(k.permissions);
  const account = readAccount(k.account);
  const checks = { ...newJourney().checks };
  if (!isFields(k.checks)) return null;
  for (const check of CHECKS) {
    const state = k.checks[check];
    if (!oneOf<CheckState>(["todo", "passed", "failed"], state)) return null;
    checks[check] = state;
  }
  const names = k.companyNames;
  if (
    permissions === null ||
    account === undefined ||
    !oneOf(SCREENS, k.screen) ||
    !isText(k.agentName) ||
    !isText(k.agentDoes) ||
    !isFlag(k.saveLater) ||
    !oneOf(["", "new", "existing"], k.companyKind) ||
    !Array.isArray(names) ||
    names.length !== 3 ||
    !names.every(isText) ||
    !isText(k.companyPurpose) ||
    !isText(k.companyIndustry) ||
    !isFlag(k.kitKept) ||
    !isTextOrNull(k.charterReadOf) ||
    (k.payMethod !== null && !oneOf(PAY_METHODS, k.payMethod)) ||
    !isTextOrNull(k.paymentReference) ||
    !oneOf(FILING_STAGES, k.filing) ||
    !isTextOrNull(k.filedName) ||
    !isTextOrNull(k.filingNumber) ||
    !isTextOrNull(k.agentWallet) ||
    !isFlag(k.walletWritten) ||
    !isFlag(k.finalCharterRead) ||
    !isFlag(k.presenceConfirmed) ||
    !isFlag(k.live)
  )
    return null;
  return landing({
    screen: k.screen,
    agentName: k.agentName,
    agentDoes: k.agentDoes,
    permissions,
    account,
    saveLater: k.saveLater,
    companyKind: k.companyKind,
    companyNames: [names[0], names[1], names[2]],
    companyPurpose: k.companyPurpose,
    companyIndustry: k.companyIndustry,
    checks,
    kitKept: k.kitKept,
    charterReadOf: k.charterReadOf,
    payMethod: k.payMethod,
    paymentReference: k.paymentReference,
    filing: k.filing,
    filedName: k.filedName,
    filingNumber: k.filingNumber,
    agentWallet: k.agentWallet,
    walletWritten: k.walletWritten,
    finalCharterRead: k.finalCharterRead,
    presenceConfirmed: k.presenceConfirmed,
    live: k.live,
  });
}

/** Both fall silent where the browser keeps nothing: a private window, or no window at all. */
export function readSaved(): JourneyState | null {
  try {
    return fromKept(window.localStorage.getItem(STORAGE_NAME));
  } catch {
    return null;
  }
}

export function save(state: JourneyState): void {
  try {
    window.localStorage.setItem(STORAGE_NAME, toKept(state));
  } catch {
    // Nothing to do: the journey goes on in this tab.
  }
}
