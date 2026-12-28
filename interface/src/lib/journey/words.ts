/**
 * Every word of the journey, in one place, so that one test reads them all.
 *
 * Working texts, not approved copy. The rules they follow are in the handover, section 9: "wallet",
 * "your account", "DAO LLC", "Novi Corpus", limits that are declared and never enforced, and no
 * long dash. Legal texts are not here: they are served.
 */
import type { ActKey } from "@/lib/legalBody/grantForm";
import type { NameProblem, PurposeProblem } from "./company";
import type { PermissionsProblem } from "./permissions";
import type { CheckKey, Screen } from "./state";
import type { CardLine, CardStatus } from "./card";
import type { Chapter, Step, WaitingOn } from "./steps";

/** Not decided. Shown as it is until Martin gives the number. */
export const PRICE = "[PRICE]";

export const PAGE = {
  title: "Give your agent a legal body | Novi Corpus",
  setUp: "Set up",
  home: "Novi Corpus, home",
  dark: "Dark",
  light: "Light",
  theme: "Colours of the page",
} as const;

const ACT_WORDS: Record<ActKey, string> = {
  provideServices: "provide its services",
  acceptEngagement: "accept jobs",
  issueInvoice: "send invoices",
  receivePayment: "receive payments",
  buy: "buy",
  pay: "pay",
  engageContractor: "hire contractors",
};

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
/** The agent's name in a sentence, or "your agent" while it has none. */
export const agentWord = (name: string): string => name.trim() || "your agent";
/** The same at the start of a sentence. */
export const agentWordFirst = (name: string): string => name.trim() || "Your agent";

export const CARD = {
  heading: "What you are making",
  open: "Open the card",
  close: "Close the card",
  title: "Legal body",
  noName: "Your agent",
  lines: {
    name: "Name",
    does: "What it does",
    may: "May, on its own",
    company: "Company",
    guardian: "Guardian",
    kit: "Recovery kit",
  } satisfies Record<CardLine, string>,
  blank: {
    name: "Not named yet",
    does: "What it does",
    may: "Not chosen yet",
    company: "No company yet",
  },
  change: (line: string) => `Change: ${line}`,
  acts: (acts: readonly ActKey[]) => `${capital(acts.map((act) => ACT_WORDS[act]).join(", "))}.`,
  limits: (perAct: string, per30Days: string | null, signed: boolean) =>
    `Up to ${perAct} US dollars per act${per30Days === null ? "" : `, ${per30Days} over thirty days`}. ` +
    (signed ? "Above that, with your signature." : "Nothing above that."),
  guardian: (passed: number, of: number) =>
    passed === 0
      ? "Not confirmed yet"
      : passed < of
        ? `${passed} of ${of} checks passed`
        : "A verified person",
  checks: {
    person: "A real person",
    residence: "Where you live",
    identity: "Your identity",
    reach: "Where to reach you",
  } satisfies Record<CheckKey, string>,
  checkPassed: (check: string) => `${check}: passed`,
  checkTodo: (check: string) => `${check}: not yet`,
  kit: { none: "Not kept yet", kept: "Kept", recoverable: "Recoverable" },
  filingNumber: (number: string) => `Filing number ${number}`,
  status: { draft: "Draft", filing: "Filing", filed: "Filed", live: "Live" } satisfies Record<
    CardStatus,
    string
  >,
  foot: {
    draft: "Nothing is filed yet.",
    filing: "With the State of Wyoming.",
    filed: "Filed. Your approval is left.",
    live: "Recorded on Arc.",
  } satisfies Record<CardStatus, string>,
  seal: "Seal, closed",
  sealEmpty: "The seal goes here",
  price: `${PRICE}, paid at "Pay and file".`,
  publicOpen: "What is public?",
  publicClose: "Hide what is public",
  publicLines: [
    {
      lead: "Anyone can read",
      text: 'the agent\'s name and what it does, marked "given by the founder". The whole Charter, with what the agent may do. The agent\'s wallet address and your account\'s address. That a verified person stands behind it. Whether the company\'s yearly report is in order.',
    },
    {
      lead: "Not on that record",
      text: "your name, your documents, your address, your email and your phone.",
    },
  ],
} as const;

export const PATH = {
  heading: "Your path",
  open: "Show your path",
  close: "Close your path",
  chapters: {
    build: "Build it",
    official: "Make it official",
    life: "Bring it to life",
  } satisfies Record<Chapter, string>,
  chapterLines: {
    build: "Your agent and its company. A few minutes.",
    official: "Confirm it is you, keep your recovery kit, then pay and we file.",
    life: "Your agent connects, and you give the last approval.",
  } satisfies Record<Chapter, string>,
  steps: {
    agent: "Your agent",
    company: "Its company",
    you: "You",
    kit: "Recovery kit",
    pay: "Pay and file",
    connect: "Filing, and your agent connects",
    sign: "Sign",
  } satisfies Record<Step, string>,
  count: (done: number, of: number) => `${done} of ${of}`,
  folded: (at: number, of: number, chapter: string) => `${at} of ${of}: ${chapter}`,
  now: "Now",
  todo: "To do",
  done: "Done",
  notSaved: "Done, not saved yet",
  waiting: {
    you: "Waiting on you",
    agent: "Waiting on your agent",
    wyoming: "Waiting on the State of Wyoming",
  } satisfies Record<WaitingOn, string>,
  after: {
    agent: "After your agent",
    company: "After its company",
    you: "After your checks",
    kit: "After your recovery kit",
    pay: "After the payment",
    connect: "After the filing",
    sign: "After your approval",
    save: "After you save",
  } satisfies Record<Step | "save", string>,
  place: (at: number, of: number) => `${at} of ${of}`,
} as const;

export const NAV = {
  back: "Back",
  next: "Continue",
  start: "Start with your agent",
  enter: "Enter",
  nextOn: {
    built: "Make it official",
    review: "Go to the payment",
    receipt: "Follow the filing",
    wait: "Go to your approval",
  } as Partial<Record<Screen, string>>,
} as const;

export type Question = {
  title: (names: { agent: string; company: string }) => string;
  line?: (names: { agent: string; company: string }) => string;
};

/** The question of each screen. `agent` is the name typed, `company` the first name as filed. */
export const QUESTIONS: Record<Screen, Question> = {
  arrive: {
    title: () => "Give your agent a legal body.",
    line: () => "Its own Wyoming DAO LLC, and a public record of what it may do.",
  },
  name: { title: () => "What is your agent called?" },
  does: {
    title: ({ agent }) => `What does ${agentWord(agent)} do?`,
    line: () => "One line, in your words.",
  },
  may: {
    title: ({ agent }) => `What may ${agentWord(agent)} do on its own?`,
    line: () => "Nothing is chosen for you. Turn on what you want it to do.",
  },
  save: {
    title: ({ agent }) => `Save ${agentWord(agent)}.`,
    line: () =>
      "One touch makes your account, so you can come back to what you just made. The beta opens by invitation.",
  },
  hasCompany: {
    title: ({ agent }) => `Does ${agentWord(agent)} already have a company?`,
  },
  companyName: {
    title: () => "Name its company.",
    line: () =>
      'Three names, in the order you prefer: the state may refuse one that is taken. "DAO LLC" is added at filing.',
  },
  companyDoes: {
    title: () => "What does the company do?",
    line: () => "One short line and its industry. Both go on the filing.",
  },
  built: {
    title: ({ agent }) => `${agentWordFirst(agent)} is built.`,
    line: () =>
      "All of it is on the card. So far you have only given answers: nothing is filed, nothing is paid.",
  },
  person: {
    title: () => "Show that you are a real person.",
    line: () =>
      "A code to scan with the World App. About ten seconds. We learn that you are one person, never who.",
  },
  residence: {
    title: () => "Where do you live?",
    line: () => "We can only form companies for residents of some places. Seen by us only.",
  },
  identity: {
    title: () => "Confirm your identity.",
    line: () =>
      "A photo of your document and a short selfie, checked by Stripe. About two minutes. The company is filed in your name.",
  },
  reach: {
    title: () => "Where can we reach you?",
    line: () =>
      "Your email and phone, each with a code, and your address. They go on the filing: you are the person responsible for the company.",
  },
  kit: {
    title: () => "Keep your recovery kit.",
    line: () =>
      "One page with twelve words. It gets your account back if you lose your sign-in, after a 7-day wait.",
  },
  review: {
    title: () => "Check everything, then pay.",
    line: () => "Once the filing has started it cannot be undone and is not refunded.",
  },
  checkout: {
    title: () => `Pay ${PRICE}.`,
    line: () => "By card, or in USDC from any wallet. If the payment fails, nothing is filed.",
  },
  receipt: {
    title: () => "Paid. The filing has started.",
    line: () =>
      "We create your account with your kit named in it, and Wyoming files the company. There is nothing to approve.",
  },
  wait: {
    title: ({ company }) => company,
    line: ({ agent }) =>
      `Wyoming controls this part. Nothing will move here for a few days, and that is normal. Meanwhile, connect ${agentWord(agent)}.`,
  },
  sign: {
    title: ({ company }) => `Wyoming has filed ${company}.`,
    line: ({ agent }) =>
      `The last approval adopts the Charter, links ${agentWord(agent)} to its company, and points its identity to its legal body.`,
  },
  live: {
    title: ({ agent }) => `${agentWordFirst(agent)} has a legal body.`,
    line: () => "This is its place from now on: you, the company, the agent.",
  },
};

export const ARRIVE = {
  price: `${PRICE} to start. Nothing to pay until you have seen everything.`,
  yearly:
    "That covers the filing and the first year's registered agent. Each year after: Wyoming's annual report and licence tax, and the registered agent.",
  yearlyOpen: "What it covers",
  yearlyClose: "Hide what it covers",
} as const;

export const NAME = {
  label: "The name of your agent",
  placeholder: "Atlas",
  hint: "Watch the card: the lines of its mark weave as you type.",
  record: 'Its name goes on the public record, marked "given by the founder".',
} as const;

/** Doors that lead to a screen nobody has drawn yet. */
export const NOT_YET = {
  haveAccount: { door: "I already have an account", says: "Coming back is drawn in a later round of this preview." },
  lostSignIn: { door: "I lost my sign-in", says: "The recovery page is not designed yet." },
  agentLater: {
    door: "Add my agent later",
    says: "This way through, a company first and its agent later, is drawn in a later round of this preview.",
  },
} as const;

const NTH = ["first", "second", "third"] as const;

export const LOCKS = {
  name: "Give it a name to go on.",
  does: "Say what it does, in one line.",
  may: {
    noAct: "Turn on at least one thing.",
    invoicesNeedPayments: "Invoices need payments switched on.",
    perAct: "Give the amount per act, in whole US dollars.",
    per30Days: "Give the amount over thirty days, in whole US dollars.",
    per30DaysBelowPerAct: "The thirty-day amount must be at least the amount per act.",
    above: "Choose what happens above the amount.",
  } satisfies Record<PermissionsProblem, string>,
  save: "Make your account, or choose Later.",
  hasCompany: "Choose one of the two.",
  companyName: {
    missing: (at: number) => `Give a ${NTH[at]} name. The state may refuse one that is taken.`,
    ending: (at: number) =>
      `Leave the ending out of the ${NTH[at]} name. "DAO LLC" is added at filing.`,
    tooLong: (at: number) => `The ${NTH[at]} name is too long for the state's register.`,
    repeated: (at: number) => `The ${NTH[at]} name repeats another one.`,
    character: (at: number) =>
      `The ${NTH[at]} name has a character the state does not accept. Letters, digits, spaces and & ' - , . ( ) + are fine.`,
  } satisfies Record<NameProblem, (at: number) => string>,
  purpose: {
    missing: "Say what the company does.",
    tooLong: "Keep it to 50 characters: that is the most the filing takes.",
  } satisfies Record<PurposeProblem, string>,
  industry: "Choose its industry.",
  built: "From here on you need your account.",
  check: {
    person: "Scan the code to go on.",
    residence: "Say where you live.",
    identity: "Have your document checked.",
    reach: "Confirm both codes.",
  } satisfies Record<CheckKey, string>,
  checkFailed: "This check did not pass. You can do it again.",
  kit: "Keep the kit, then give two of its words.",
  charter: "Open the Charter, read it and confirm it.",
  charterChanged: "You changed an answer, so the Charter changed. Read it again.",
  checkout: "The filing starts when the payment is in.",
  agent: (agent: string) => `Waiting for ${agentWord(agent)} to answer.`,
  walletApproval: "One approval from you writes its wallet on its identity.",
  wyoming: "Waiting on the State of Wyoming.",
  finalCharter: "Read the final Charter and confirm it.",
  presence: "Confirm in the World App that you are here in person.",
  approval: "Everything is ready. The last approval is left.",
} as const;

/** The controls of the preview. They are not part of the product. */
export const PREVIEW = {
  pill: "Preview: nothing here is real",
  heading: "Preview controls",
  note: "Not part of the product. Sample data, kept in this browser only.",
  jump: "Go to a screen, with sample answers before it",
  screens: {
    arrive: "Arrival",
    name: "Name",
    does: "What it does",
    may: "Permissions",
    save: "Save",
    hasCompany: "A company?",
    companyName: "Three names",
    companyDoes: "Purpose",
    built: "Built",
    person: "Real person",
    residence: "Residence",
    identity: "Identity",
    reach: "Contact",
    kit: "Kit",
    review: "Review",
    checkout: "Payment",
    receipt: "Receipt",
    wait: "The wait",
    sign: "Sign",
    live: "Live",
  } satisfies Record<Screen, string>,
  checks: "The next check",
  passes: "Passes",
  fails: "Fails",
  payment: "The next payment",
  world: "While waiting",
  agentAnswers: "The agent answers",
  wyomingFiles: "Wyoming files",
  startOver: "Start over",
  emptyTitle: "This screen is not drawn yet",
  emptyLine: (round: number) =>
    `It comes in round ${round}. The sample answer goes through the real state, so the card, the path and the lock react as they will.`,
  sample: "Give a sample answer",
  sampleBusy: "One moment",
  sampleDone: "Answered with a sample.",
  paymentFailed: "The payment did not go through. Nothing is filed. You can try again.",
} as const;
