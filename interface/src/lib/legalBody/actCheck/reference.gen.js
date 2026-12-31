// GENERATED from back/backend/src/legalBody/agentActWebsiteCopy.ts by `npm run gen:act-check` in back/backend: never edit by hand.

// src/legalBody/agentActCheck.ts
import {
  isAddress as isAddress2,
  isAddressEqual,
  isErc6492Signature,
  keccak256 as keccak2565,
  recoverAddress as recoverAddress2,
  stringToBytes as stringToBytes3,
  zeroAddress as zeroAddress2
} from "viem";

// src/legalBody/agentAct.ts
import {
  getAddress as getAddress2,
  hashTypedData as hashTypedData2,
  zeroAddress
} from "viem";

// src/persistence/legalBodyInput.ts
import { getAddress, isAddress } from "viem";
function isIntegerWithin(value, min, max) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}
var ECDSA_SIGNATURE = /^0x[0-9a-fA-F]{130}$/;
var UINT256_MAX = 2n ** 256n - 1n;

// src/legalBody/grant.ts
import { keccak256 as keccak2563, stringToBytes } from "viem";

// src/oa/manifest.ts
import { keccak256 as keccak2562 } from "viem";

// src/oa/generator.ts
import { keccak256, toHex } from "viem";

// src/policy/units.ts
import { formatUnits, parseUnits } from "viem";

// src/oa/manifest.ts
var JcsError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "JcsError";
  }
};
function canonicalizeJcs(value) {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new JcsError(`JCS: ${String(value)} is not a serializable JSON number`);
    if (!Number.isInteger(value))
      throw new JcsError(
        `JCS: ${value} is not an integer — this schema is integers-only so the canonical form is reproducible outside JavaScript`
      );
    if (!Number.isSafeInteger(value))
      throw new JcsError(`JCS: ${value} exceeds the safe-integer range and cannot round-trip`);
    return String(value === 0 ? 0 : value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalizeJcs).join(",")}]`;
  if (typeof value === "object") {
    const keys = Object.keys(value).sort();
    const parts = keys.map((k) => {
      const v = value[k];
      if (v === void 0)
        throw new JcsError(
          `JCS: key "${k}" is undefined — an omitted key silently changes the anchor, so it must be an explicit null`
        );
      return `${JSON.stringify(k)}:${canonicalizeJcs(v)}`;
    });
    return `{${parts.join(",")}}`;
  }
  throw new JcsError(`JCS: unsupported value of type ${typeof value}`);
}

// src/legalBody/grant.ts
var GRANT_AMOUNT_MAX = 1e9;
var GRANT_PROBLEMS_MAX = 20;
var GRANT_ACT_KINDS = [
  "provideServices",
  "acceptEngagement",
  "issueInvoice",
  "receivePayment",
  "buy",
  "pay",
  "engageContractor"
];
var GRANT_HEAVY_ACTS = ["employ", "borrow", "guarantee", "transferProperty"];
var ROOT_KEYS = ["acts", "heavyActs", "counterparties", "endsOn"];
var ACT_SETTING_KEYS = ["allowed", "perAct", "above"];
var SPEND_SETTING_KEYS = ["allowed", "perAct", "per30Days", "above"];
var RECEIVE_PAYMENT_KEYS = ["allowed"];
var HEAVY_SETTING_KEYS = ["mode", "perAct"];
var ABOVE = ["guardian_signature", "not_allowed"];
var MODES = ["not_allowed", "guardian_signature", "alone"];
var COUNTERPARTIES = ["anyone", "active_legal_body"];
var MUST_BE_AN_OBJECT = "must be an object";
var NOT_A_FIELD = "is not a field of a grant";
var REQUIRED = "is required";
var TRUE_OR_FALSE = "must be true or false";
var AMOUNT = "must be a whole number of US dollars from 1 to 1,000,000,000";
var AT_LEAST_PER_ACT = "must be at least the amount per act";
var ABOVE_PROBLEM = "must be guardian_signature or not_allowed";
var ABSENT_WHEN_NOT_ALLOWED = "must be absent when the act is not allowed";
var INVOICES_NEED_PAYMENT = "must be true when invoices are allowed";
var MODE_PROBLEM = "must be not_allowed, guardian_signature or alone";
var ABSENT_UNLESS_ALONE = "must be absent unless the mode is alone";
var COUNTERPARTIES_PROBLEM = "must be anyone or active_legal_body";
var DATE_PROBLEM = "must be null or a calendar date written YYYY-MM-DD";
var AFTER_TODAY = "must be after today (UTC)";
var MORE_PROBLEMS = `has more problems than the ${GRANT_PROBLEMS_MAX} listed`;
var isFields = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var own = (o, key) => Object.hasOwn(o, key) ? o[key] : void 0;
var NAMEABLE_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
var at = (path, key) => {
  const segment = NAMEABLE_KEY.test(key) ? key : "(unnamed)";
  return path === "" ? segment : `${path}.${segment}`;
};
var refuse = (problems, field2, problem) => {
  problems.push({ field: field2, problem });
  return void 0;
};
function checkKeys(path, o, keys, required, problems) {
  for (const key of Object.keys(o))
    if (!keys.includes(key)) problems.push({ field: at(path, key), problem: NOT_A_FIELD });
  for (const key of required)
    if (!Object.hasOwn(o, key)) problems.push({ field: at(path, key), problem: REQUIRED });
}
function member(o, path, key, read, problems) {
  return Object.hasOwn(o, key) ? read(at(path, key), o[key], problems) : void 0;
}
function container(field2, raw, keys, problems) {
  if (!isFields(raw)) return refuse(problems, field2, MUST_BE_AN_OBJECT);
  checkKeys(field2, raw, keys, keys, problems);
  return raw;
}
var isWholeFromOne = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
var readAmount = (field2, raw, problems) => isWholeFromOne(raw) && raw <= GRANT_AMOUNT_MAX ? raw : refuse(problems, field2, AMOUNT);
function readOneOf(field2, raw, values, problem, problems) {
  const found = values.find((v) => v === raw);
  return found === void 0 ? refuse(problems, field2, problem) : found;
}
function readAllowed(field2, raw, keys, problems) {
  if (!isFields(raw)) return refuse(problems, field2, MUST_BE_AN_OBJECT);
  checkKeys(field2, raw, keys, [], problems);
  const allowed = own(raw, "allowed");
  if (typeof allowed !== "boolean") return refuse(problems, at(field2, "allowed"), TRUE_OR_FALSE);
  if (allowed) return raw;
  for (const key of keys)
    if (key !== "allowed" && Object.hasOwn(raw, key))
      problems.push({ field: at(field2, key), problem: ABSENT_WHEN_NOT_ALLOWED });
  return false;
}
var readAct = (field2, raw, problems) => {
  const o = readAllowed(field2, raw, ACT_SETTING_KEYS, problems);
  if (o === void 0) return void 0;
  if (o === false) return { allowed: false };
  const perAct = readAmount(at(field2, "perAct"), own(o, "perAct"), problems);
  const above = readOneOf(at(field2, "above"), own(o, "above"), ABOVE, ABOVE_PROBLEM, problems);
  if (perAct === void 0 || above === void 0) return void 0;
  return { allowed: true, perAct, above };
};
var readSpend = (field2, raw, problems) => {
  const o = readAllowed(field2, raw, SPEND_SETTING_KEYS, problems);
  if (o === void 0) return void 0;
  if (o === false) return { allowed: false };
  const perAct = readAmount(at(field2, "perAct"), own(o, "perAct"), problems);
  const per30Days = readAmount(at(field2, "per30Days"), own(o, "per30Days"), problems);
  if (perAct !== void 0 && per30Days !== void 0 && per30Days < perAct)
    problems.push({ field: at(field2, "per30Days"), problem: AT_LEAST_PER_ACT });
  const above = readOneOf(at(field2, "above"), own(o, "above"), ABOVE, ABOVE_PROBLEM, problems);
  if (perAct === void 0 || per30Days === void 0 || above === void 0) return void 0;
  return { allowed: true, perAct, per30Days, above };
};
var readReceivePayment = (field2, raw, problems) => {
  const o = readAllowed(field2, raw, RECEIVE_PAYMENT_KEYS, problems);
  return o === void 0 ? void 0 : { allowed: o !== false };
};
var allowedOf = (acts, kind) => {
  const setting = own(acts, kind);
  return isFields(setting) ? own(setting, "allowed") : void 0;
};
var readActs = (field2, raw, problems) => {
  const o = container(field2, raw, GRANT_ACT_KINDS, problems);
  if (o === void 0) return void 0;
  const provideServices = member(o, field2, "provideServices", readAct, problems);
  const acceptEngagement = member(o, field2, "acceptEngagement", readAct, problems);
  const issueInvoice = member(o, field2, "issueInvoice", readAct, problems);
  const receivePayment = member(o, field2, "receivePayment", readReceivePayment, problems);
  const buy = member(o, field2, "buy", readSpend, problems);
  const pay = member(o, field2, "pay", readSpend, problems);
  const engageContractor = member(o, field2, "engageContractor", readSpend, problems);
  if (allowedOf(o, "issueInvoice") === true && allowedOf(o, "receivePayment") === false)
    problems.push({
      field: at(at(field2, "receivePayment"), "allowed"),
      problem: INVOICES_NEED_PAYMENT
    });
  if (provideServices === void 0 || acceptEngagement === void 0 || issueInvoice === void 0 || receivePayment === void 0 || buy === void 0 || pay === void 0 || engageContractor === void 0)
    return void 0;
  return {
    provideServices,
    acceptEngagement,
    issueInvoice,
    receivePayment,
    buy,
    pay,
    engageContractor
  };
};
var readHeavyAct = (field2, raw, problems) => {
  if (!isFields(raw)) return refuse(problems, field2, MUST_BE_AN_OBJECT);
  checkKeys(field2, raw, HEAVY_SETTING_KEYS, [], problems);
  const mode = readOneOf(at(field2, "mode"), own(raw, "mode"), MODES, MODE_PROBLEM, problems);
  if (mode === void 0) return void 0;
  if (mode === "alone") {
    const perAct = readAmount(at(field2, "perAct"), own(raw, "perAct"), problems);
    return perAct === void 0 ? void 0 : { mode, perAct };
  }
  if (Object.hasOwn(raw, "perAct"))
    problems.push({ field: at(field2, "perAct"), problem: ABSENT_UNLESS_ALONE });
  return { mode };
};
var readHeavyActs = (field2, raw, problems) => {
  const o = container(field2, raw, GRANT_HEAVY_ACTS, problems);
  if (o === void 0) return void 0;
  const employ = member(o, field2, "employ", readHeavyAct, problems);
  const borrow = member(o, field2, "borrow", readHeavyAct, problems);
  const guarantee = member(o, field2, "guarantee", readHeavyAct, problems);
  const transferProperty = member(o, field2, "transferProperty", readHeavyAct, problems);
  if (employ === void 0 || borrow === void 0 || guarantee === void 0 || transferProperty === void 0)
    return void 0;
  return { employ, borrow, guarantee, transferProperty };
};
var readCounterparties = (field2, raw, problems) => readOneOf(field2, raw, COUNTERPARTIES, COUNTERPARTIES_PROBLEM, problems);
var DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
var DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function isCalendarDate(s) {
  const m = DATE.exec(s);
  if (m === null) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const leap = year % 4 === 0 && year % 100 !== 0 || year % 400 === 0;
  const last = month === 2 && leap ? 29 : DAYS_IN_MONTH[month - 1];
  return last !== void 0 && day >= 1 && day <= last;
}
var endsAfterToday = (endsOn, todayUtc) => endsOn === null || endsOn > todayUtc;
var readEndsOn = (todayUtc) => (field2, raw, problems) => {
  if (raw === null) return null;
  if (typeof raw !== "string" || !isCalendarDate(raw))
    return refuse(problems, field2, DATE_PROBLEM);
  return todayUtc === void 0 || endsAfterToday(raw, todayUtc) ? raw : refuse(problems, field2, AFTER_TODAY);
};
function readRoot(raw, todayUtc, problems) {
  if (!isFields(raw)) return refuse(problems, "grant", MUST_BE_AN_OBJECT);
  checkKeys("", raw, ROOT_KEYS, ROOT_KEYS, problems);
  const acts = member(raw, "", "acts", readActs, problems);
  const heavyActs = member(raw, "", "heavyActs", readHeavyActs, problems);
  const counterparties = member(raw, "", "counterparties", readCounterparties, problems);
  const endsOn = member(raw, "", "endsOn", readEndsOn(todayUtc), problems);
  if (acts === void 0 || heavyActs === void 0 || counterparties === void 0 || endsOn === void 0)
    return void 0;
  return { acts, heavyActs, counterparties, endsOn };
}
function listedProblems(problems) {
  if (problems.length <= GRANT_PROBLEMS_MAX) return problems;
  return [...problems.slice(0, GRANT_PROBLEMS_MAX), { field: "grant", problem: MORE_PROBLEMS }];
}
function readChoices(raw, todayUtc) {
  const problems = [];
  const choices = readRoot(raw, todayUtc, problems);
  if (choices !== void 0 && problems.length === 0) return { choices };
  return { problems: listedProblems(problems) };
}
function checkGrantChoices(raw) {
  return readChoices(raw, void 0);
}
var GRANT_SCHEMA = "novi.legal-body-grant/1";
var VALUE_KEYS = ["schema", "number", "version", "choices"];
function deepFreeze(o) {
  if (typeof o === "object" && o !== null) {
    for (const v of Object.values(o)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}
function buildGrant(choices, { number, version }) {
  if (!isWholeFromOne(number) || !isWholeFromOne(version))
    throw new Error("grant: number and version must each be a whole number of at least 1");
  const checked = checkGrantChoices(choices);
  if (!("choices" in checked)) throw new Error("grant: the choices are not in canonical form");
  if (grantAllowsNothing(checked.choices))
    throw new Error("grant: the choices allow nothing, and a grant allows something");
  const value = deepFreeze({
    schema: GRANT_SCHEMA,
    number,
    version,
    choices: checked.choices
  });
  const canonical = canonicalizeJcs(value);
  const digest = keccak2563(stringToBytes(canonical));
  return Object.freeze({ value, canonical, digest, scheduleA: writeScheduleA(value, digest) });
}
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return void 0;
  }
}
function grantFromCanonical(canonical) {
  const o = parseJson(canonical);
  if (!isFields(o)) return void 0;
  if (Object.keys(o).length !== VALUE_KEYS.length || !VALUE_KEYS.every((k) => Object.hasOwn(o, k)))
    return void 0;
  if (o.schema !== GRANT_SCHEMA) return void 0;
  let grant;
  try {
    grant = buildGrant(o.choices, {
      number: o.number,
      version: o.version
    });
  } catch {
    return void 0;
  }
  return grant.canonical === canonical ? grant : void 0;
}
function grantAllowsNothing(choices) {
  return GRANT_ACT_KINDS.every((kind) => !choices.acts[kind].allowed) && GRANT_HEAVY_ACTS.every((act) => choices.heavyActs[act].mode === "not_allowed");
}
var GRANT_LINE_WORDS = Object.freeze({
  "acts.provideServices": "entering agreements for services the Company provides",
  "acts.acceptEngagement": "accepting engagements",
  "acts.issueInvoice": "issuing invoices in the Company's name",
  "acts.receivePayment": "receiving payment to the wallet named in Schedule B",
  "acts.buy": "buying goods or services",
  "acts.pay": "paying",
  "acts.engageContractor": "engaging a contractor for work",
  "heavyActs.employ": "employing a person",
  "heavyActs.borrow": "borrowing",
  "heavyActs.guarantee": "guaranteeing anyone's obligation",
  "heavyActs.transferProperty": "transferring or encumbering the Company's property, other than paying within this grant"
});
var NOT_ALLOWED = "not allowed";
var WITH_GUARDIAN_SIGNATURE = "only with the Guardian Wallet's signature beside the agent's";
var AGENT_ALONE = "the agent alone";
var GRANT_SETTING_WORDS = Object.freeze({
  not_allowed: NOT_ALLOWED,
  guardian_signature: WITH_GUARDIAN_SIGNATURE,
  alone: AGENT_ALONE
});
var GRANT_COUNTERPARTY_WORDS = Object.freeze({
  anyone: "anyone",
  active_legal_body: "only a party whose own legal body reads active in Novi Corpus's record at the time of the act"
});
var FORM_WORDS = Object.freeze({
  lines: GRANT_LINE_WORDS,
  settings: GRANT_SETTING_WORDS,
  counterparties: GRANT_COUNTERPARTY_WORDS
});
var IN_US_DOLLARS = "Amounts are in US dollars (USD); one USDC counts as one US dollar (section 5.2).";
var SCHEDULE_A_DECLARED_SENTENCE = "Every limit in this grant is declared (section 5.5): nothing of Novi Corpus's stops the agent from exceeding it.";
var MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December"
];
function groupDigits(n) {
  if (!isWholeFromOne(n))
    throw new Error("grant: an amount must be a whole number of US dollars of at least 1");
  const digits = String(n);
  let out = "";
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += ",";
    out += digits[i];
  }
  return out;
}
var aloneUpTo = (perAct, unit) => `${AGENT_ALONE}, up to USD ${groupDigits(perAct)} per ${unit}`;
var aboveWords = (above) => above === "guardian_signature" ? WITH_GUARDIAN_SIGNATURE : NOT_ALLOWED;
function actWords(setting, unit, afterUnit = "") {
  if (!setting.allowed) return NOT_ALLOWED;
  return `${aloneUpTo(setting.perAct, unit)}${afterUnit}; above that amount, ${aboveWords(setting.above)}`;
}
function spendWords(setting, unit) {
  if (!setting.allowed) return NOT_ALLOWED;
  return `${aloneUpTo(setting.perAct, unit)} and USD ${groupDigits(setting.per30Days)} per thirty days; above those amounts, ${aboveWords(setting.above)}`;
}
function heavyWords(setting, unit) {
  if (setting.mode === "not_allowed") return NOT_ALLOWED;
  if (setting.mode === "guardian_signature") return WITH_GUARDIAN_SIGNATURE;
  return `${aloneUpTo(setting.perAct, unit)}; above that amount, ${WITH_GUARDIAN_SIGNATURE}`;
}
function endWords(endsOn) {
  if (endsOn === null) return "revoked";
  const m = DATE.exec(endsOn);
  const month = m === null ? void 0 : MONTHS[Number(m[2]) - 1];
  if (m === null || month === void 0 || !isCalendarDate(endsOn))
    throw new Error("grant: the end date is not a calendar date");
  return `the end of ${Number(m[3])} ${month} ${m[1]} (UTC), unless revoked earlier`;
}
function namesAnAmount(choices) {
  return GRANT_ACT_KINDS.some((kind) => kind !== "receivePayment" && choices.acts[kind].allowed) || GRANT_HEAVY_ACTS.some((act) => choices.heavyActs[act].mode === "alone");
}
var listItems = (items) => items.map((item, i) => `${item}${i === items.length - 1 ? "." : ";"}`);
function writeScheduleA(value, digest) {
  const { acts, heavyActs, counterparties, endsOn } = value.choices;
  const name = GRANT_LINE_WORDS;
  return [
    `Grant ${value.number}, version ${value.version}. Digest ${digest}. In force from the time stated in section 5.3(a) until ${endWords(endsOn)}. Counterparties: ${GRANT_COUNTERPARTY_WORDS[counterparties]}.`,
    "",
    "Acts of section 5.2:",
    "",
    ...listItems([
      `- (a) ${name["acts.provideServices"]}: ${actWords(acts.provideServices, "agreement")}`,
      `- (b) ${name["acts.acceptEngagement"]}: ${actWords(acts.acceptEngagement, "engagement")}`,
      `- (c) ${name["acts.issueInvoice"]}: ${actWords(acts.issueInvoice, "invoice", ", payable only to the wallet named in Schedule B")}`,
      `- (d) ${name["acts.receivePayment"]}: ${acts.receivePayment.allowed ? "allowed" : NOT_ALLOWED}`,
      `- (e) ${name["acts.buy"]}: ${spendWords(acts.buy, "purchase")}`,
      `- (f) ${name["acts.pay"]}: ${spendWords(acts.pay, "payment")}`,
      `- (g) ${name["acts.engageContractor"]}: ${spendWords(acts.engageContractor, "engagement")}`
    ]),
    "",
    "Acts of section 5.6:",
    "",
    ...listItems([
      `- (h) ${name["heavyActs.employ"]}: ${heavyWords(heavyActs.employ, "employment")}`,
      `- (i) ${name["heavyActs.borrow"]}: ${heavyWords(heavyActs.borrow, "loan")}`,
      `- (j) ${name["heavyActs.guarantee"]}: ${heavyWords(heavyActs.guarantee, "guarantee")}`,
      `- (k) ${name["heavyActs.transferProperty"]}: ${heavyWords(heavyActs.transferProperty, "transfer")}`
    ]),
    "",
    namesAnAmount(value.choices) ? `${IN_US_DOLLARS} ${SCHEDULE_A_DECLARED_SENTENCE}` : SCHEDULE_A_DECLARED_SENTENCE
  ].join("\n");
}

// src/legalBody/statement.ts
import {
  hashTypedData,
  keccak256 as keccak2564,
  recoverAddress,
  stringToBytes as stringToBytes2
} from "viem";
var EIP712_DOMAIN_FIELDS = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" }
];

// src/legalBody/texts/agentActStatement.ts
var AGENT_ACT_STATEMENT_2026_12_DRAFT_1 = "This document is an act made in the name of the Company named here, through the agent named here, under the grant whose digest is recited here, in the form of sections 5.4 and 5.6 of the Legal Body Charter of the Legal Body named here. It is signed with the Agent Key. Where a Guardian Wallet is named here, it is signed with the Guardian Wallet too: each signs this same document before the time stated here, a signature given after that time has no effect, and an act so signed binds the Company where a grant in force calls for that signature. A signature on this document counts for no other document. What the agent may do is read in the record named here.";
var AGENT_ACT_WORDS = Object.freeze({
  statement: AGENT_ACT_STATEMENT_2026_12_DRAFT_1,
  version: "2026-12-draft-1",
  status: "draft"
});
var AGENT_ACT_STATEMENTS_ACCEPTED = Object.freeze([
  AGENT_ACT_STATEMENT_2026_12_DRAFT_1
]);

// src/legalBody/agentAct.ts
var AGENT_ACT_FORM = "novi.agent-act/1";
var AGENT_ACT_DOMAIN_NAME = "Novi Corpus Agent Act";
var AGENT_ACT_DOMAIN_VERSION = "1";
var AGENT_ACT_PRIMARY_TYPE = "AgentAct";
var AGENT_ACT_FIELDS = frozenDeep([
  { name: "statement", type: "string" },
  { name: "legalName", type: "string" },
  { name: "filingNumber", type: "string" },
  { name: "agentId", type: "uint256" },
  { name: "legalBody", type: "address" },
  { name: "record", type: "string" },
  { name: "grantDigest", type: "bytes32" },
  { name: "kind", type: "string" },
  { name: "amountUsd", type: "string" },
  { name: "counterpartyLegalBody", type: "address" },
  { name: "contentHash", type: "bytes32" },
  { name: "guardianWallet", type: "address" },
  { name: "issuedAt", type: "uint256" },
  { name: "signBefore", type: "uint256" }
]);
var AGENT_ACT_TYPE_STRING = `${AGENT_ACT_PRIMARY_TYPE}(${AGENT_ACT_FIELDS.map(
  (f) => `${f.type} ${f.name}`
).join(",")})`;
var AGENT_ACT_KINDS = [...GRANT_ACT_KINDS, ...GRANT_HEAVY_ACTS];
var AGENT_ACT_AMOUNT_NOT_STATED = "not stated";
var AGENT_ACT_AMOUNT_PATTERN = /^(0|[1-9][0-9]{0,12})\.[0-9]{2}$/;
var AGENT_ACT_MAX_WINDOW_SECONDS = 259200;
var AGENT_ACT_MAX_AHEAD_SECONDS = 60;
function isAgentActAmount(value) {
  return typeof value === "string" && (value === AGENT_ACT_AMOUNT_NOT_STATED || AGENT_ACT_AMOUNT_PATTERN.test(value));
}
function agentActDigest(typedData) {
  const parameters = {
    domain: typedData.domain,
    types: typedData.types,
    primaryType: typedData.primaryType,
    message: { ...typedData.message }
  };
  return hashTypedData2(parameters);
}
var AGENT_KEY_SIGNATURE_MAX_BYTES = 8192;
var ADDRESS_SPELLING = /^0x[0-9a-fA-F]{40}$/;
var HASH_SPELLING = /^0x[0-9a-fA-F]{64}$/;
var HEX_SPELLING = /^0x[0-9a-fA-F]*$/;
var CANONICAL_DECIMAL = /^(?:0|[1-9][0-9]{0,77})$/;
var CANONICAL_TIME = /^(?:0|[1-9][0-9]{0,14})$/;
var UINT256_MAX2 = 2n ** 256n - 1n;
var WIRE_KEYS = ["typedData", "signatures"];
var TYPED_DATA_KEYS = ["domain", "types", "primaryType", "message"];
var DOMAIN_KEYS = EIP712_DOMAIN_FIELDS.map((f) => f.name);
var TYPES_KEYS = ["EIP712Domain", AGENT_ACT_PRIMARY_TYPE];
var FIELD_KEYS = ["name", "type"];
var MESSAGE_KEYS = AGENT_ACT_FIELDS.map((f) => f.name);
var SIGNATURES_KEYS = ["agentKey", "guardianWallet"];
function readAgentAct(value) {
  if (!hasExactly(value, WIRE_KEYS)) return null;
  const typedData = readTypedData(value.typedData);
  const signatures = readSignatures(value.signatures);
  if (typedData === null || signatures === null) return null;
  if (signatures.guardianWallet !== null && typedData.message.guardianWallet === zeroAddress)
    return null;
  return { typedData, signatures };
}
function readTypedData(v) {
  if (!hasExactly(v, TYPED_DATA_KEYS) || !isTheFormsTypes(v.types)) return null;
  const primaryType = v.primaryType;
  const domain = readDomain(v.domain);
  const message = readMessage(v.message);
  if (typeof primaryType !== "string" || domain === null || message === null) return null;
  return {
    domain,
    types: { EIP712Domain: EIP712_DOMAIN_FIELDS, AgentAct: AGENT_ACT_FIELDS },
    primaryType,
    message
  };
}
function readDomain(v) {
  if (!hasExactly(v, DOMAIN_KEYS)) return null;
  const chainId = v.chainId;
  if (!isIntegerWithin(chainId, 1, Number.MAX_SAFE_INTEGER)) return null;
  return allRead({
    name: readString(v.name),
    version: readString(v.version),
    chainId,
    verifyingContract: readAddress(v.verifyingContract)
  });
}
function readMessage(v) {
  if (!hasExactly(v, MESSAGE_KEYS)) return null;
  return allRead({
    statement: readString(v.statement),
    legalName: readString(v.legalName),
    filingNumber: readString(v.filingNumber),
    agentId: readAgentId(v.agentId),
    legalBody: readAddress(v.legalBody),
    record: readString(v.record),
    grantDigest: readHash(v.grantDigest),
    kind: readString(v.kind),
    amountUsd: readString(v.amountUsd),
    counterpartyLegalBody: readAddress(v.counterpartyLegalBody),
    contentHash: readHash(v.contentHash),
    guardianWallet: readAddress(v.guardianWallet),
    issuedAt: readTime(v.issuedAt),
    signBefore: readTime(v.signBefore)
  });
}
function readSignatures(v) {
  if (!hasExactly(v, SIGNATURES_KEYS)) return null;
  const agentKey = v.agentKey;
  const guardianWallet = v.guardianWallet;
  if (agentKey !== null && !isAgentKeySignature(agentKey)) return null;
  if (guardianWallet !== null && !(typeof guardianWallet === "string" && ECDSA_SIGNATURE.test(guardianWallet)))
    return null;
  return {
    agentKey: lowerOrNull(agentKey),
    guardianWallet: lowerOrNull(guardianWallet)
  };
}
function isTheFormsTypes(v) {
  return hasExactly(v, TYPES_KEYS) && sameFields(v.EIP712Domain, EIP712_DOMAIN_FIELDS) && sameFields(v[AGENT_ACT_PRIMARY_TYPE], AGENT_ACT_FIELDS);
}
function sameFields(v, fields) {
  if (!Array.isArray(v) || v.length !== fields.length) return false;
  return fields.every((f, i) => {
    const given = v[i];
    return hasExactly(given, FIELD_KEYS) && given.name === f.name && given.type === f.type;
  });
}
function readString(v) {
  return typeof v === "string" ? v : null;
}
function readAgentId(v) {
  return typeof v === "string" && CANONICAL_DECIMAL.test(v) && BigInt(v) <= UINT256_MAX2 ? v : null;
}
function readTime(v) {
  return typeof v === "string" && CANONICAL_TIME.test(v) ? v : null;
}
function readAddress(v) {
  if (typeof v !== "string" || !ADDRESS_SPELLING.test(v)) return null;
  const checksummed = getAddress2(v);
  const digits = v.slice(2);
  const mixedCase = /[a-f]/.test(digits) && /[A-F]/.test(digits);
  return mixedCase && checksummed !== v ? null : checksummed;
}
function readHash(v) {
  return typeof v === "string" && HASH_SPELLING.test(v) ? v.toLowerCase() : null;
}
function isAgentKeySignature(v) {
  if (typeof v !== "string" || !HEX_SPELLING.test(v) || v.length % 2 !== 0) return false;
  const bytes = (v.length - 2) / 2;
  return bytes >= 1 && bytes <= AGENT_KEY_SIGNATURE_MAX_BYTES;
}
function lowerOrNull(v) {
  return v === null ? null : v.toLowerCase();
}
function hasExactly(v, keys) {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  return Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
}
function allRead(o) {
  return Object.values(o).includes(null) ? null : o;
}
var AGENT_ACT_FIELD_STATES = {
  statement: "The words of this form, word for word.",
  legalName: "The Company's legal name, as the signed statement of the legal body states it.",
  filingNumber: "The Company's filing number, as the signed statement of the legal body states it.",
  agentId: "The Agent Identity's number, as the signed statement states it.",
  legalBody: "The Legal Body's address, as the signed statement states it.",
  record: "Where the record can be read: the address of this agent's lookup, as the record's Charter block gives it (actForm.record).",
  grantDigest: "The digest of the grant the act is made under, as the record's Charter block shows it for the grant as it stands.",
  kind: "The kind of act: one of the eleven kinds a grant names.",
  amountUsd: "The whole value of the act in US dollars, with two decimals, or the words: not stated.",
  counterpartyLegalBody: "The address of the counterparty's own legal body, or the zero address when the document names none.",
  contentHash: "keccak256 of the bytes of what the act is about, as the two parties hold it. Never zero.",
  guardianWallet: "The zero address for an act the agent signs alone. The Guardian Wallet of the legal body for an act made with the Guardian Wallet's signature beside the agent's.",
  issuedAt: "When the document was issued, in unix seconds.",
  signBefore: "The time before which the document is signed, in unix seconds: after issuedAt, and at most 259200 seconds (72 hours) after it."
};
var AGENT_ACT_RULES = [
  "The Agent Key signs the EIP-712 digest of the document, before the time the document states. Its signature is a plain signature of that key, or, where the Agent Key is an account that holds code, one that account accepts under ERC-1271 at the block read. A signature wrapped under ERC-6492 is not taken.",
  "Where the document names a Guardian Wallet, the Guardian Wallet signs the same digest, with a plain signature of its key, before the time the document states. A signature given after that time has no effect (section 5.6 of the Charter).",
  "A document that states a time that is not after its issue, or that is more than 72 hours after its issue, is not in this form.",
  "The amount is stated only for a value in US dollars or in USDC, one USDC counting as one US dollar. A value in anything else, or one that cannot be stated, is written: not stated. The act is then above every amount (section 5.2 of the Charter). This record names no price source.",
  "Where the grant covers only a party whose own legal body reads active in this record, the document names that legal body.",
  "Every limit of a grant is declared: nothing of Novi Corpus's stops the agent from exceeding it. This record keeps no list of the acts an agent signs."
];
function frozenDeep(value) {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const inner of Object.values(value)) frozenDeep(inner);
    Object.freeze(value);
  }
  return value;
}
var AGENT_ACT_FORM_DOCUMENT = frozenDeep({
  form: AGENT_ACT_FORM,
  words: { version: AGENT_ACT_WORDS.version, status: AGENT_ACT_WORDS.status },
  domain: { name: AGENT_ACT_DOMAIN_NAME, version: AGENT_ACT_DOMAIN_VERSION },
  domainNote: "chainId and verifyingContract are the chain id and the factory that the signed statement of the legal body names.",
  primaryType: AGENT_ACT_PRIMARY_TYPE,
  types: {
    EIP712Domain: EIP712_DOMAIN_FIELDS.map((f) => ({ name: f.name, type: f.type })),
    AgentAct: AGENT_ACT_FIELDS.map((f) => ({ name: f.name, type: f.type }))
  },
  typeString: AGENT_ACT_TYPE_STRING,
  statement: AGENT_ACT_WORDS.statement,
  fields: AGENT_ACT_FIELDS.map((f) => ({
    name: f.name,
    type: f.type,
    states: AGENT_ACT_FIELD_STATES[f.name]
  })),
  kinds: [...AGENT_ACT_KINDS],
  amount: { pattern: AGENT_ACT_AMOUNT_PATTERN.source, notStated: AGENT_ACT_AMOUNT_NOT_STATED },
  maxSignWindowSeconds: AGENT_ACT_MAX_WINDOW_SECONDS,
  priceSource: null,
  rules: [...AGENT_ACT_RULES]
});

// src/legalBody/agentActGrant.ts
var CENTS_PER_DOLLAR = 100n;
function actUnderGrant(choices, kind, amountUsd) {
  const cents = amountInCents(amountUsd);
  switch (kind) {
    case "provideServices":
    case "acceptEngagement":
    case "issueInvoice":
    case "buy":
    case "pay":
    case "engageContractor": {
      const setting = choices.acts[kind];
      if (!setting.allowed) return "kind_not_allowed";
      if (withinPerAct(cents, setting.perAct)) return "agent_alone";
      return setting.above === "guardian_signature" ? "with_guardian_signature" : "amount_above_limit";
    }
    case "receivePayment":
      return choices.acts.receivePayment.allowed ? "agent_alone" : "kind_not_allowed";
    case "employ":
    case "borrow":
    case "guarantee":
    case "transferProperty": {
      const setting = choices.heavyActs[kind];
      if (setting.mode === "not_allowed") return "kind_not_allowed";
      if (setting.mode === "guardian_signature") return "with_guardian_signature";
      if (setting.mode === "alone")
        return withinPerAct(cents, setting.perAct) ? "agent_alone" : "with_guardian_signature";
      throw new Error("actUnderGrant: the grant's mode for this act is not one a grant has");
    }
    default:
      throw new Error("actUnderGrant: the kind is not one of the eleven kinds a grant names");
  }
}
function amountInCents(amountUsd) {
  if (amountUsd === AGENT_ACT_AMOUNT_NOT_STATED) return null;
  if (!AGENT_ACT_AMOUNT_PATTERN.test(amountUsd))
    throw new Error(
      "actUnderGrant: the amount is neither US dollars with two decimals nor the words: not stated"
    );
  return BigInt(amountUsd.replace(".", ""));
}
function withinPerAct(cents, perAct) {
  return cents !== null && cents <= BigInt(perAct) * CENTS_PER_DOLLAR;
}

// src/legalBody/agentActCheck.ts
var ACT_CHECK_REASONS = Object.freeze([
  "act_malformed",
  "form_unknown",
  "words_unknown",
  "kind_unknown",
  "amount_malformed",
  "content_missing",
  "time_not_in_form",
  "issued_ahead",
  "time_passed",
  "content_mismatch",
  "no_legal_body",
  "other_deployment",
  "other_legal_body",
  "charter_not_published",
  "form_not_in_record",
  "record_mismatch",
  "company_mismatch",
  "no_agent_key",
  "agent_signature_missing",
  "agent_signature_wrapped",
  "agent_signature_not_valid",
  "node_needed",
  "node_other_chain",
  "guardian_wallet_mismatch",
  "guardian_signature_missing",
  "guardian_signature_not_valid",
  "standing_not_active",
  "grant_unreadable",
  "grant_version_replaced",
  "grant_unknown",
  "issued_before_grant",
  "grant_revoked",
  "grant_ended",
  "kind_not_allowed",
  "amount_above_limit",
  "guardian_signature_required",
  "counterparty_not_named",
  "counterparty_not_active",
  "counterparty_not_read"
]);
var ACT_CHECK_REASON_VERDICTS = Object.freeze(
  Object.fromEntries(
    ACT_CHECK_REASONS.map((reason) => [
      reason,
      reason === "node_needed" || reason === "node_other_chain" || reason === "counterparty_not_read" ? "cannot_tell" : "fails"
    ])
  )
);
var ACT_CHECK_SENTENCES = Object.freeze({
  act_malformed: "This is not a signed act in the form: a key, a value or a spelling is not the form's.",
  form_unknown: "The domain or the types are not those of the form novi.agent-act/1.",
  words_unknown: "The words in the document are not the words of the form.",
  kind_unknown: "The kind of act is not one of the eleven kinds a grant names.",
  amount_malformed: "The amount is neither US dollars with two decimals nor the words: not stated.",
  content_missing: "The document names no content: its content hash is zero.",
  time_not_in_form: "The time the document states is not after its issue, or is more than 72 hours after it.",
  issued_ahead: "The document states an issue time that has not come yet.",
  time_passed: "The time the document states has passed. A signature shown now cannot be told from one given after that time, so the document is answered as not signed.",
  content_mismatch: "The content given does not hash to the content hash the document states.",
  no_legal_body: "The record states no legal body for this agent.",
  other_deployment: "The document is made for another chain or another factory than the legal body's.",
  other_legal_body: "The document names another agent or another legal body than the record's.",
  charter_not_published: "The record does not show a Charter for this legal body now, so it shows no grant an act could be made under.",
  form_not_in_record: "The record does not publish this form for this legal body.",
  record_mismatch: "The document does not name the place where this record is read.",
  company_mismatch: "The document does not state the Company's legal name and filing number as the record states them.",
  no_agent_key: "The record shows no Agent Key apart from the Guardian Wallet: the agent can make no act under the Charter (section 4).",
  agent_signature_missing: "The document carries no signature of the Agent Key.",
  agent_signature_wrapped: "The Agent Key's signature is wrapped for an account that is not deployed (ERC-6492). The form takes none.",
  agent_signature_not_valid: "The signature is not the Agent Key's: it is not the key's own, and the account does not accept it.",
  node_needed: "The signature is not a plain signature of the Agent Key. Whether an account that holds code accepts it can be read only from a node of the chain: give one.",
  node_other_chain: "The node given is on another chain than the legal body's.",
  guardian_wallet_mismatch: "The document names a Guardian Wallet that is not the one the record shows.",
  guardian_signature_missing: "The document names the Guardian Wallet and carries no signature of it.",
  guardian_signature_not_valid: "The second signature is not a plain signature of the Guardian Wallet's key.",
  standing_not_active: "The standing of the legal body does not read active.",
  grant_unreadable: "The grant in the record does not hash to its digest.",
  grant_version_replaced: "The document recites a version of the grant that the Guardian has since narrowed. Ask for a document that recites the grant as it stands.",
  grant_unknown: "The document recites a digest that is no version of the grant in the record.",
  issued_before_grant: "The document states an issue time before the record first showed this version of the grant.",
  grant_revoked: "The Guardian revoked the grant.",
  grant_ended: "The last day of the grant has passed, or the record gives the grant a state this check does not know.",
  kind_not_allowed: "The grant does not allow this kind of act.",
  amount_above_limit: "The amount is above the amount the grant names for this kind of act, and the grant does not allow the act above it.",
  guardian_signature_required: "The grant allows this act only with the Guardian Wallet's signature beside the agent's, and the document names no Guardian Wallet.",
  counterparty_not_named: "The grant covers only a party whose own legal body reads active in the record, and the document names no legal body of the counterparty: it names none, or it names the agent's own.",
  counterparty_not_active: "The legal body the document names for the counterparty does not read active in the record.",
  counterparty_not_read: "The grant covers only a party whose own legal body reads active in the record. Give the record's answer for the legal body the document names."
});
var ACT_CHECK_NOT_TOLD = Object.freeze({
  /** Always. */
  limitsDeclared: "Every limit of the grant is declared: nothing of Novi Corpus's stops the agent from exceeding it.",
  /** Always. */
  amountAsStated: "The amount is the one the document states. Compare it with what the document is about.",
  /** Always. */
  kindAsStated: "The kind of act is the one the document states. What the content amounts to is not read.",
  /** Always. */
  whenSigned: "When each signature was given: only that it is shown before the time the document states.",
  /** Always. */
  blockNotSigned: "The grant, the Agent Key's state and the Guardian Wallet are read from the record's Charter block, which Novi Corpus does not sign.",
  /** When the content was not given to a check that came to compare it. */
  contentNotGiven: "The content was not given, so its hash was not compared.",
  /** When the kind is buying, paying or engaging a contractor and the grant lets the agent act
   *  alone. */
  thirtyDays: "The amount per thirty days: this record keeps no list of an agent's acts, so the acts of the last thirty days cannot be added up.",
  /** When the Agent Key's signature was accepted under ERC-1271. */
  accountAccepted: "An account that holds code accepted the signature at the block read. Who controls such an account can change.",
  /** When the document names a Guardian Wallet, the check read the block's, and the manifest was
   *  not given. */
  manifestNotGiven: "The Guardian Wallet was read from the record's Charter block and was not held to the manifest the legal body commits to.",
  /** When the grant the document recites covers only a party whose own legal body reads active,
   *  and the document names a legal body that is neither the zero address nor the agent's own,
   *  whatever the verdict. */
  counterpartyAsStated: "The counterparty's legal body is the one the document states. The check tells whether it reads active in the record, not whether it is the legal body of the party the agent deals with: compare the two."
});
var ACT_CHECK_NOT_TOLD_ALWAYS = Object.freeze([
  ACT_CHECK_NOT_TOLD.limitsDeclared,
  ACT_CHECK_NOT_TOLD.amountAsStated,
  ACT_CHECK_NOT_TOLD.kindAsStated,
  ACT_CHECK_NOT_TOLD.whenSigned,
  ACT_CHECK_NOT_TOLD.blockNotSigned
]);
var PER_THIRTY_DAYS_KINDS = ["buy", "pay", "engageContractor"];
var KNOWN_GRANT_STATES = [
  "in_force",
  "standing_not_active",
  "ended",
  "revoked"
];
var SIGNATURE_65_HEX_LENGTH = 2 + 130;
var CANONICAL_DECIMAL2 = /^(?:0|[1-9][0-9]*)$/;
var HASH = /^0x[0-9a-fA-F]{64}$/;
async function checkAgentActWithReasons(input) {
  if (!Number.isFinite(input.nowSeconds))
    throw new Error("checkAgentAct: nowSeconds is not a finite number");
  const now = BigInt(Math.floor(input.nowSeconds));
  const wire = readAgentAct(input.act);
  if (wire === null) return refusedAlone("act_malformed", null);
  const { typedData, signatures } = wire;
  const { domain, message: m } = typedData;
  if (domain.name !== AGENT_ACT_DOMAIN_NAME || domain.version !== AGENT_ACT_DOMAIN_VERSION || typedData.primaryType !== AGENT_ACT_PRIMARY_TYPE)
    return refusedAlone("form_unknown", null);
  if (!AGENT_ACT_STATEMENTS_ACCEPTED.includes(m.statement))
    return refusedAlone("words_unknown", null);
  const digest = agentActDigest(typedData);
  const kind = m.kind;
  if (!isAgentActKind(kind)) return refusedAlone("kind_unknown", digest);
  if (!isAgentActAmount(m.amountUsd)) return refusedAlone("amount_malformed", digest);
  if (BigInt(m.contentHash) === 0n) return refusedAlone("content_missing", digest);
  const issuedAt = BigInt(m.issuedAt);
  const signBefore = BigInt(m.signBefore);
  if (signBefore <= issuedAt || signBefore - issuedAt > BigInt(AGENT_ACT_MAX_WINDOW_SECONDS))
    return refusedAlone("time_not_in_form", digest);
  const found = /* @__PURE__ */ new Set();
  const namesGuardian = !isAddressEqual(m.guardianWallet, zeroAddress2);
  if (issuedAt > now + BigInt(AGENT_ACT_MAX_AHEAD_SECONDS)) found.add("issued_ahead");
  const timePassed = now >= signBefore;
  if (timePassed) found.add("time_passed");
  if (input.content !== void 0 && keccak2565(input.content) !== m.contentHash)
    found.add("content_mismatch");
  const stated = statedFacts(input.answer);
  if (stated === null) found.add("no_legal_body");
  else {
    if (BigInt(domain.chainId) !== stated.chainId || !isAddressEqual(domain.verifyingContract, stated.factory))
      found.add("other_deployment");
    if (m.agentId !== stated.agentId || !isAddressEqual(m.legalBody, stated.legalBody))
      found.add("other_legal_body");
  }
  const charter = publishedCharter(input.answer);
  if (charter === null) found.add("charter_not_published");
  else {
    const formRecord = recordOfTheForm(charter);
    if (formRecord === null) found.add("form_not_in_record");
    else if (m.record !== formRecord || m.record !== input.recordUrl) found.add("record_mismatch");
  }
  if (stated !== null && (m.legalName !== stated.legalName || m.filingNumber !== stated.filingNumber))
    found.add("company_mismatch");
  let agentKey = null;
  if (stated !== null && charter !== null) {
    if (showsAgentKey(charter, stated.agentWallet)) agentKey = stated.agentWallet;
    else found.add("no_agent_key");
  }
  let agentSignature = null;
  let readAtBlock = null;
  if (agentKey !== null && stated !== null && !timePassed) {
    const signature = signatures.agentKey;
    if (signature === null) found.add("agent_signature_missing");
    else if (isErc6492Signature(signature)) found.add("agent_signature_wrapped");
    else if (await isPlainSignatureOf(digest, signature, agentKey)) agentSignature = "key";
    else if (input.chain === void 0) found.add("node_needed");
    else {
      const read = await input.chain.erc1271(agentKey, digest, signature);
      if (!(Number.isSafeInteger(read.chainId) && BigInt(read.chainId) === stated.chainId))
        found.add("node_other_chain");
      else {
        readAtBlock = read.block.toString();
        if (read.hasCode === true && read.accepted === true) agentSignature = "erc1271";
        else found.add("agent_signature_not_valid");
      }
    }
  }
  const guardianRead = namesGuardian && charter !== null;
  let guardianHeld = false;
  if (guardianRead) {
    const held = sameAddress(field(charter, "guardianWallet"), m.guardianWallet) && (input.manifest === void 0 || stated === null || manifestHolds(input.manifest, stated.oaManifestHash, m.guardianWallet));
    if (held) guardianHeld = true;
    else found.add("guardian_wallet_mismatch");
  }
  let guardianSigned = false;
  if (namesGuardian && !timePassed) {
    const signature = signatures.guardianWallet;
    if (signature === null) found.add("guardian_signature_missing");
    else if (await isPlainSignatureOf(digest, signature, m.guardianWallet)) guardianSigned = true;
    else found.add("guardian_signature_not_valid");
  }
  if (stated !== null && stated.standing !== "active") found.add("standing_not_active");
  let grantSays = null;
  let counterpartyNamed = false;
  if (charter !== null) {
    const grant = grantAsItStands(charter);
    if (grant === null) found.add("grant_unreadable");
    else {
      const recitesIt = m.grantDigest === grant.digest;
      if (!recitesIt)
        found.add(
          grant.earlierDigests.includes(m.grantDigest) ? "grant_version_replaced" : "grant_unknown"
        );
      if (recitesIt && issuedAt < BigInt(grant.publishedAt)) found.add("issued_before_grant");
      if (grant.state === "revoked") found.add("grant_revoked");
      else if (grant.state === "ended" || !KNOWN_GRANT_STATES.includes(grant.state))
        found.add("grant_ended");
      else if (grant.state === "standing_not_active") found.add("standing_not_active");
      if (recitesIt) {
        const says = actUnderGrant(grant.choices, kind, m.amountUsd);
        if (says === "kind_not_allowed" || says === "amount_above_limit") found.add(says);
        else {
          grantSays = says;
          if (says === "with_guardian_signature" && !namesGuardian)
            found.add("guardian_signature_required");
        }
        if (grant.choices.counterparties === "active_legal_body") {
          if (isAddressEqual(m.counterpartyLegalBody, zeroAddress2) || isAddressEqual(m.counterpartyLegalBody, m.legalBody))
            found.add("counterparty_not_named");
          else {
            counterpartyNamed = true;
            if (input.counterparty === void 0) found.add("counterparty_not_read");
            else if (!readsActive(input.counterparty, m.counterpartyLegalBody, stated?.chainId ?? null))
              found.add("counterparty_not_active");
          }
        }
      }
    }
  }
  const refusal = firstFound(found, "fails");
  const unknown = firstFound(found, "cannot_tell");
  const notTold = [...ACT_CHECK_NOT_TOLD_ALWAYS];
  if (input.content === void 0) notTold.push(ACT_CHECK_NOT_TOLD.contentNotGiven);
  if (grantSays === "agent_alone" && PER_THIRTY_DAYS_KINDS.includes(kind))
    notTold.push(ACT_CHECK_NOT_TOLD.thirtyDays);
  if (agentSignature === "erc1271") notTold.push(ACT_CHECK_NOT_TOLD.accountAccepted);
  if (guardianRead && input.manifest === void 0)
    notTold.push(ACT_CHECK_NOT_TOLD.manifestNotGiven);
  if (counterpartyNamed) notTold.push(ACT_CHECK_NOT_TOLD.counterpartyAsStated);
  return {
    result: {
      verdict: refusal !== null ? "fails" : unknown !== null ? "cannot_tell" : "passes",
      reason: refusal ?? unknown,
      digest,
      signedBy: agentSignature === null ? null : namesGuardian && guardianSigned && guardianHeld ? "agent_key_and_guardian_wallet" : "agent_key",
      agentSignature,
      readAtBlock,
      grantSays,
      notTold
    },
    // In the order of the reasons: the grant's state (32 and 33) can add `standing_not_active` (27)
    // after the checks of the digest the document recites.
    found: ACT_CHECK_REASONS.filter((r) => found.has(r))
  };
}
function refusedAlone(reason, digest) {
  return {
    result: {
      verdict: "fails",
      reason,
      digest,
      signedBy: null,
      agentSignature: null,
      readAtBlock: null,
      grantSays: null,
      notTold: [...ACT_CHECK_NOT_TOLD_ALWAYS]
    },
    found: [reason]
  };
}
function firstFound(found, verdict) {
  return ACT_CHECK_REASONS.find((r) => found.has(r) && ACT_CHECK_REASON_VERDICTS[r] === verdict) ?? null;
}
function isAgentActKind(kind) {
  return AGENT_ACT_KINDS.includes(kind);
}
async function isPlainSignatureOf(digest, signature, signer) {
  if (signature.length !== SIGNATURE_65_HEX_LENGTH) return false;
  try {
    return isAddressEqual(await recoverAddress2({ hash: digest, signature }), signer);
  } catch {
    return false;
  }
}
function isFields2(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function field(v, key) {
  return isFields2(v) && Object.hasOwn(v, key) ? v[key] : void 0;
}
function isAnAddress(v) {
  return typeof v === "string" && isAddress2(v, { strict: false });
}
function sameAddress(v, address) {
  return isAnAddress(v) && isAddressEqual(v, address);
}
function statedFacts(answer) {
  const m = field(field(answer, "statement"), "message");
  const chainId = field(m, "chainId");
  const factory = field(m, "factory");
  const agentId = field(m, "agentId");
  const legalBody = field(m, "legalBody");
  const agentWallet = field(m, "agentWallet");
  const standing = field(m, "standing");
  const legalName = field(m, "legalName");
  const filingNumber = field(m, "filingNumber");
  const oaManifestHash = field(m, "oaManifestHash");
  if (typeof chainId !== "string" || !CANONICAL_DECIMAL2.test(chainId) || typeof agentId !== "string" || !CANONICAL_DECIMAL2.test(agentId) || !isAnAddress(factory) || !isAnAddress(legalBody) || !isAnAddress(agentWallet) || typeof standing !== "string" || typeof legalName !== "string" || typeof filingNumber !== "string" || typeof oaManifestHash !== "string" || !HASH.test(oaManifestHash))
    return null;
  return {
    chainId: BigInt(chainId),
    factory,
    agentId,
    legalBody,
    agentWallet,
    standing,
    legalName,
    filingNumber,
    oaManifestHash: oaManifestHash.toLowerCase()
  };
}
function publishedCharter(answer) {
  const charter = field(answer, "charter");
  return isFields2(charter) && charter.status === "published" ? charter : null;
}
function recordOfTheForm(charter) {
  const actForm = field(charter, "actForm");
  const record = field(actForm, "record");
  return field(actForm, "status") === "published" && field(actForm, "form") === AGENT_ACT_FORM && typeof record === "string" ? record : null;
}
function showsAgentKey(charter, wallet) {
  const agentKey = field(charter, "agentKey");
  return field(agentKey, "state") === "separate" && !isAddressEqual(wallet, zeroAddress2) && sameAddress(field(agentKey, "address"), wallet);
}
function manifestHolds(manifest, oaManifestHash, guardian) {
  if (typeof manifest !== "string" || keccak2565(stringToBytes3(manifest)) !== oaManifestHash)
    return false;
  let parsed;
  try {
    parsed = JSON.parse(manifest);
  } catch {
    return false;
  }
  return sameAddress(field(parsed, "guardian"), guardian);
}
function grantAsItStands(charter) {
  const grants = field(charter, "grants");
  if (!Array.isArray(grants) || grants.length === 0) return null;
  const g = grants[0];
  const digest = field(g, "digest");
  const canonical = field(g, "canonical");
  const state = field(g, "state");
  const publishedAt = field(g, "publishedAt");
  const history = field(g, "history");
  if (typeof digest !== "string" || !HASH.test(digest) || typeof canonical !== "string" || typeof state !== "string" || typeof publishedAt !== "number" || !Number.isSafeInteger(publishedAt) || !Array.isArray(history))
    return null;
  if (keccak2565(stringToBytes3(canonical)) !== digest.toLowerCase()) return null;
  const grant = grantFromCanonical(canonical);
  if (grant === void 0) return null;
  const earlierDigests = history.map((version) => field(version, "digest"));
  if (!earlierDigests.every((d) => typeof d === "string" && HASH.test(d))) return null;
  return {
    digest: grant.digest,
    choices: grant.value.choices,
    state,
    publishedAt,
    earlierDigests: earlierDigests.map((d) => d.toLowerCase())
  };
}
function readsActive(counterparty, legalBody, chainId) {
  const m = field(field(counterparty, "statement"), "message");
  return chainId !== null && field(m, "chainId") === chainId.toString() && sameAddress(field(m, "legalBody"), legalBody) && field(m, "standing") === "active";
}

// src/legalBody/agentActNode.ts
import {
  BaseError,
  ExecutionRevertedError,
  createPublicClient,
  encodeFunctionData
} from "viem";
var ERC1271_ABI = [
  {
    type: "function",
    name: "isValidSignature",
    stateMutability: "view",
    inputs: [
      { name: "hash", type: "bytes32" },
      { name: "signature", type: "bytes" }
    ],
    outputs: [{ name: "", type: "bytes4" }]
  }
];
var ERC1271_ACCEPTS = `0x1626ba7e${"00".repeat(28)}`;
function agentActNodeReader(transport) {
  const client = createPublicClient({ transport, ccipRead: false });
  return {
    async erc1271(address, digest, signature) {
      const block = await client.getBlockNumber({ cacheTime: 0 });
      const chainId = await client.getChainId();
      const code = await client.getCode({ address, blockNumber: block });
      if (code === void 0 || code === "0x")
        return { chainId, block, hasCode: false, accepted: false };
      let data;
      try {
        ({ data } = await client.call({
          to: address,
          data: encodeFunctionData({
            abi: ERC1271_ABI,
            functionName: "isValidSignature",
            args: [digest, signature]
          }),
          blockNumber: block
        }));
      } catch (e) {
        if (isRevert(e)) return { chainId, block, hasCode: true, accepted: false };
        throw e;
      }
      return { chainId, block, hasCode: true, accepted: acceptsIn(data) };
    }
  };
}
function isRevert(e) {
  return e instanceof BaseError && e.walk((cause) => cause instanceof ExecutionRevertedError) !== null;
}
function acceptsIn(data) {
  return data !== void 0 && data.length >= ERC1271_ACCEPTS.length && data.slice(0, ERC1271_ACCEPTS.length).toLowerCase() === ERC1271_ACCEPTS;
}

// src/legalBody/publicStatement.ts
import {
  getAddress as getAddress3,
  isAddress as isAddress3,
  isAddressEqual as isAddressEqual2,
  keccak256 as keccak2566,
  stringToBytes as stringToBytes4,
  verifyTypedData,
  zeroAddress as zeroAddress3
} from "viem";

// src/util/wyomingCalendar.ts
var WYOMING_TIME_ZONE = "America/Denver";
var CALENDAR_DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
var WYOMING_DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: WYOMING_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});
function isCalendarDate2(s) {
  if (typeof s !== "string") return false;
  const parts = CALENDAR_DATE.exec(s);
  if (!parts) return false;
  const [year, month, day] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const leap = year % 4 === 0 && year % 100 !== 0 || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return year >= 1 && daysInMonth !== void 0 && day >= 1 && day <= daysInMonth;
}

// src/legalBody/attestation.ts
var ATTESTATION_STATES = ["pending", "active", "revoked"];

// src/legalBody/filings.ts
var FILING_STATUSES = [
  "not_yet_due",
  "filed",
  "past_due_unverified",
  "unverified"
];

// src/legalBody/standing.ts
var STANDINGS = ["pending", "active", "unknown", "inactive"];
var PUBLIC_BINDING_STATES = ["linked", "broken"];

// src/legalBody/publicStatement.ts
var PUBLIC_STATEMENT_DOMAIN_NAME = "Novi Corpus Attestation";
var PUBLIC_STATEMENT_DOMAIN_VERSION = "2";
var PUBLIC_STATEMENT_PRIMARY_TYPE = "LegalBodyStatement";
var PUBLIC_STATEMENT_TTL_SECONDS = 300;
var PUBLIC_STATEMENT_CLOCK_SKEW_SECONDS = 60;
var PUBLIC_STATEMENT_JURISDICTION = "WY";
var PUBLIC_STATEMENT_ENTITY_TYPE = "LLC";
var FIELDS = [
  { name: "chainId", type: "uint256" },
  { name: "identityRegistry", type: "address" },
  { name: "factory", type: "address" },
  { name: "legalBody", type: "address" },
  { name: "agentId", type: "uint256" },
  { name: "agentWallet", type: "address" },
  { name: "identityOwnerAtCreation", type: "address" },
  { name: "bindingState", type: "string" },
  { name: "identityOwnerIsContract", type: "bool" },
  { name: "agentWalletIsContract", type: "bool" },
  { name: "standing", type: "string" },
  { name: "attestationState", type: "string" },
  { name: "jurisdiction", type: "string" },
  { name: "entityType", type: "string" },
  { name: "legalName", type: "string" },
  { name: "filingNumber", type: "string" },
  { name: "source", type: "string" },
  { name: "environment", type: "string" },
  { name: "controlVerified", type: "bool" },
  { name: "existenceCheckedAt", type: "uint256" },
  { name: "filedAt", type: "string" },
  { name: "einIssued", type: "bool" },
  { name: "filingStatus", type: "string" },
  { name: "lastFiledPeriod", type: "uint256" },
  { name: "lastFiledAt", type: "string" },
  { name: "lastFiledConfirmedBy", type: "string" },
  { name: "nextDue", type: "string" },
  { name: "oaManifestHash", type: "bytes32" },
  { name: "oaManifestVersion", type: "uint256" },
  { name: "guardianHumanVerified", type: "bool" },
  { name: "observedAtBlock", type: "uint256" },
  { name: "issuedAt", type: "uint256" },
  { name: "expiresAt", type: "uint256" }
];
var LEGAL_BODY_STATEMENT_TYPES = { LegalBodyStatement: FIELDS };
function publicStatementDomain(chainId) {
  return { name: PUBLIC_STATEMENT_DOMAIN_NAME, version: PUBLIC_STATEMENT_DOMAIN_VERSION, chainId };
}
function statementMessage(s) {
  return Object.fromEntries(FIELDS.map(({ name }) => [name, s[name]]));
}
var UINT256_MAX3 = 2n ** 256n - 1n;
var CANONICAL_DECIMAL3 = /^(0|[1-9][0-9]{0,77})$/;
var LOWER_BYTES32 = /^0x[0-9a-f]{64}$/;
var ENUMERATIONS = {
  bindingState: PUBLIC_BINDING_STATES,
  standing: STANDINGS,
  attestationState: ATTESTATION_STATES,
  jurisdiction: [PUBLIC_STATEMENT_JURISDICTION],
  entityType: [PUBLIC_STATEMENT_ENTITY_TYPE],
  source: ["customer", "novi"],
  environment: ["sandbox", "production"],
  filingStatus: FILING_STATUSES,
  lastFiledConfirmedBy: ["", "operator"]
};
var ALLOWED = ENUMERATIONS;
var DATE_FIELDS = /* @__PURE__ */ new Set([
  "filedAt",
  "lastFiledAt",
  "nextDue"
]);
function statementFromJson(j) {
  if (typeof j !== "object" || j === null || Array.isArray(j))
    throw new Error("statement: not a JSON object");
  const o = j;
  if (Object.keys(o).length !== FIELDS.length || !FIELDS.every(({ name }) => Object.hasOwn(o, name)))
    throw new Error(`statement: the keys are not exactly its ${FIELDS.length} fields`);
  const s = {};
  for (const { name, type } of FIELDS) s[name] = fieldFromJson(name, type, o[name]);
  return s;
}
function fieldFromJson(name, type, v) {
  switch (type) {
    case "uint256":
      if (typeof v !== "string" || !CANONICAL_DECIMAL3.test(v) || BigInt(v) > UINT256_MAX3)
        throw new Error(`statement: ${name} is not a uint256 written as a canonical decimal`);
      return BigInt(v);
    case "address":
      if (typeof v !== "string" || !isAddress3(v, { strict: false }) || getAddress3(v) !== v)
        throw new Error(`statement: ${name} is not an address in its EIP-55 form`);
      return v;
    case "bytes32":
      if (typeof v !== "string" || !LOWER_BYTES32.test(v))
        throw new Error(`statement: ${name} is not 32 bytes in lower-case hex`);
      return v;
    case "bool":
      if (typeof v !== "boolean") throw new Error(`statement: ${name} is not a boolean`);
      return v;
    case "string": {
      if (typeof v !== "string") throw new Error(`statement: ${name} is not a string`);
      const allowed = ALLOWED[name];
      if (allowed !== void 0 && !allowed.includes(v))
        throw new Error(`statement: ${name} is not one of its values`);
      if (DATE_FIELDS.has(name) && v !== "" && !isCalendarDate2(v))
        throw new Error(`statement: ${name} is neither "" nor a calendar date`);
      return v;
    }
  }
}
var ENVELOPE_KEYS = ["domain", "primaryType", "message", "attestor", "signature"];
var DOMAIN_KEYS2 = ["name", "version", "chainId"];
var SIGNATURE = /^0x[0-9a-f]{130}$/;
var SECP256K1_HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
function isCanonicalSignature(signature) {
  const v = Number.parseInt(signature.slice(130, 132), 16);
  const s = BigInt(`0x${signature.slice(66, 130)}`);
  return (v === 27 || v === 28) && s <= SECP256K1_HALF_N;
}
function hasExactly2(v, keys) {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  return Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
}
async function verifyPublicStatement(signed, opts) {
  try {
    if (!hasExactly2(signed, ENVELOPE_KEYS)) return false;
    const { domain, primaryType, message, attestor, signature } = signed;
    const expected = publicStatementDomain(opts.expectedChainId);
    if (!hasExactly2(domain, DOMAIN_KEYS2)) return false;
    if (domain.name !== expected.name || domain.version !== expected.version || domain.chainId !== expected.chainId)
      return false;
    if (primaryType !== PUBLIC_STATEMENT_PRIMARY_TYPE) return false;
    if (typeof attestor !== "string" || !isAddress3(attestor)) return false;
    if (typeof signature !== "string" || !SIGNATURE.test(signature)) return false;
    if (!isCanonicalSignature(signature)) return false;
    const s = statementFromJson(message);
    if (s.chainId !== BigInt(opts.expectedChainId)) return false;
    if (!Number.isFinite(opts.nowSeconds)) return false;
    const now = BigInt(Math.floor(opts.nowSeconds));
    if (now < s.issuedAt - BigInt(PUBLIC_STATEMENT_CLOCK_SKEW_SECONDS) || now > s.expiresAt)
      return false;
    if (s.expiresAt - s.issuedAt !== BigInt(PUBLIC_STATEMENT_TTL_SECONDS)) return false;
    return await verifyTypedData({
      address: opts.attestor,
      domain: expected,
      types: LEGAL_BODY_STATEMENT_TYPES,
      primaryType: PUBLIC_STATEMENT_PRIMARY_TYPE,
      message: statementMessage(s),
      signature
    });
  } catch {
    return false;
  }
}
export {
  ACT_CHECK_REASONS,
  ACT_CHECK_REASON_VERDICTS,
  ACT_CHECK_SENTENCES,
  AGENT_ACT_FIELDS,
  AGENT_ACT_FORM,
  agentActDigest,
  agentActNodeReader,
  checkAgentActWithReasons,
  readAgentAct,
  verifyPublicStatement
};
