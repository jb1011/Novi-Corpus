/**
 * Every word of the journey, in one place, so that one test reads them all.
 *
 * Working texts, not approved copy. The rules they follow are in the handover, section 9: "wallet",
 * "your account", "DAO LLC", "Novi Corpus", limits that are declared and never enforced, and no
 * long dash. Legal texts are not here: they are served.
 */
import type { Above, ActKey, Counterparties, HeavyAct, HeavyMode } from "@/lib/legalBody/grantForm";
import type { AgentTool, WalletProblem } from "./agent";
import type { Approving, SignedStage } from "./approval";
import type { NameProblem, OwnCompanyProblem, PurposeProblem } from "./company";
import type { PermissionsLine, PermissionsProblem } from "./permissions";
import type { CodeWay, ContactProblem, SocialSecurityProblem } from "./contact";
import type { SampleReturn, SamplePayment, SampleSignIn } from "./sampleServer";
import type { WayThrough } from "./samples";
import type { ApprovalStage, PaymentProblem, ReadBack } from "./server";
import type { CheckKey, PayMethod, RefusedFor, Screen, SignInWay, Way } from "./state";
import type { CardFoot, CardLine, CardStatus } from "./card";
import type { Chapter, FilingStop, Step, WaitingOn } from "./steps";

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

const NTH = ["first", "second", "third"] as const;

/** The agent's name in a sentence, or "your agent" while it has none. */
export const agentWord = (name: string): string => name.trim() || "your agent";
/** The same at the start of a sentence. */
export const agentWordFirst = (name: string): string => name.trim() || "Your agent";

export const CARD = {
  heading: "What you are making",
  open: "Open the card",
  close: "Close the card",
  title: { agent: "Legal body", company: "Company" },
  noName: "Your agent",
  noCompanyName: "Your company",
  noAgent: "No agent yet",
  noAgentNote: "You can add it later.",
  lines: {
    name: "Name",
    does: "What it does",
    may: "Allowed on its own",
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
  change: (line: string) => `Edit: ${line}`,
  /** The lines of the table of what the agent may do. */
  acts: {
    provideServices: "Provide its services",
    acceptEngagement: "Accept jobs",
    issueInvoice: "Send invoices",
    receivePayment: "Receive payments",
    buy: "Buy",
    pay: "Pay",
    engageContractor: "Hire contractors",
    employ: "Employ",
    borrow: "Borrow",
    guarantee: "Guarantee debts",
    transferProperty: "Transfer property",
  } satisfies Record<ActKey | HeavyAct, string>,
  perAct: "Per act",
  per30Days: "Per 30 days",
  allowed: "Allowed",
  /** Under the table, when every limit goes the same way over its amount. */
  above: {
    guardian_signature: "Over any limit: with your signature.",
    not_allowed: "Over any limit: not allowed.",
  } satisfies Record<Above, string>,
  /** Under one act, when the limits go different ways. */
  over: {
    guardian_signature: "Over the limit: with your signature",
    not_allowed: "Over the limit: not allowed",
  } satisfies Record<Above, string>,
  withSignature: "With your signature",
  dealsWith: "Deals with",
  onlyLegalBodies: "Active legal bodies",
  until: "Until",
  /** The limit of one act as a sentence. */
  limit: (perAct: string, per30Days: string | null, signed: boolean) =>
    `up to ${perAct} per act${per30Days === null ? "" : ` and ${per30Days} per 30 days`}. ` +
    (signed ? "Over the limit: with your signature." : "Over the limit: not allowed."),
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
  kit: { none: "Not kept yet", kept: "Kept", recoverable: "Kept and active" },
  filingNumber: (number: string) => `Filing number ${number}`,
  status: {
    draft: "Draft",
    checking: "Checking",
    accepted: "Accepted",
    filing: "Filing",
    filed: "Filed",
    live: "Live",
  } satisfies Record<CardStatus, string>,
  foot: {
    draft: "Nothing is filed yet.",
    own: "Nothing is sent yet.",
    checking: "Novi Corpus is checking it.",
    refused: "Novi Corpus could not accept it.",
    accepted: "Accepted. Only your payment is left.",
    filing: "Wyoming is filing it.",
    names: "Wyoming needs three other names.",
    filed: "Filed. Only your approval is left.",
    alone: "Filed. It needs its agent now.",
    toSign: "Only your approval is left.",
    another: "Its company is filed.",
    live: "Recorded on the Arc network.",
  } satisfies Record<CardFoot, string>,
  seal: "Seal, closed",
  sealEmpty: "The seal goes here",
  price: {
    new: `${PRICE}, paid at "Pay and file".`,
    own: `${PRICE}, paid once we have accepted your company.`,
    agent: `The price of one more agent: ${PRICE}.`,
  },
  publicOpen: "What is public?",
  publicClose: "Hide what is public",
  publicLines: [
    {
      lead: "Anyone can read",
      text: 'the agent\'s name and what it does, marked "given by the founder". The whole Charter, with what the agent may do. The agent\'s wallet address and your account\'s address. That a verified person stands behind it. Whether the company\'s yearly report is in order.',
    },
    {
      lead: "Never public",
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
    yourCompany: "Your company",
    you: "You",
    kit: "Recovery kit",
    pay: "Pay and file",
    check: "Your declaration and our check",
    payAlone: "Pay",
    connect: "Filing, and your agent connects",
    filing: "Filing",
    agentConnects: "Your agent connects",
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
    novi: "Waiting on Novi Corpus",
  } satisfies Record<WaitingOn, string>,
  because: {
    names: "Wyoming refused the names",
    ourCheck: "Not accepted: needs a fix",
  },
  after: {
    agent: "After your agent",
    company: "After its company",
    yourCompany: "After your company",
    you: "After your checks",
    kit: "After your recovery kit",
    pay: "After the payment",
    check: "After our check",
    payAlone: "After the payment",
    connect: "After the filing",
    filing: "After the filing",
    agentConnects: "After your agent connects",
    sign: "After your approval",
    save: "After you save",
    anAgent: "Not yet: add your agent first",
  } satisfies Record<Step | "save" | "anAgent", string>,
  place: (at: number, of: number) => `${at} of ${of}`,
} as const;

export const NAV = {
  back: "Back",
  next: "Continue",
  start: "Start with your agent",
  enter: "Enter",
  nextOn: {
    built: "Make it official",
    ourCheck: "Go to the payment",
    review: `Pay ${PRICE} and file with Wyoming`,
    receipt: "Follow the filing",
    wait: "Go to your approval",
    connect: "Go to your approval",
  } as Partial<Record<Screen, string>>,
  /** Where the next screen is another one than on the main line. */
  toConnect: (agent: string) => `Connect ${agentWord(agent)}`,
  toCompany: "See your company",
  toReview: "Back to your declaration",
  startOver: "Start over",
  startOverSure: "Yes, clear it and start over",
} as const;

/** What a question knows: the names it says, and the way the founder is on. */
export type Names = {
  agent: string;
  company: string;
  way: Way;
  /** The company is one the founder already has. */
  own: boolean;
  /** Wyoming has refused the three names. */
  refused: boolean;
};
export type Question = {
  title: (names: Names) => string;
  line?: (names: Names) => string;
};

/** The question of each screen. `agent` is the name typed, `company` the first name as filed. */
export const QUESTIONS: Record<Screen, Question> = {
  comeBack: {
    title: () => "Welcome back.",
    line: () => "Sign in to pick up where you left off. The button in our emails does the same.",
  },
  arrive: {
    title: () => "Give your agent a legal body.",
    line: () => "Its own Wyoming DAO LLC, and a public record of what it may do.",
  },
  name: {
    title: () => "What is your agent called?",
    line: ({ way, company }) => (way === "agentOnly" ? `It joins ${company}.` : ""),
  },
  does: {
    title: ({ agent }) => `What does ${agentWord(agent)} do?`,
    line: () => "One line, in your own words.",
  },
  may: {
    title: ({ agent }) => `What may ${agentWord(agent)} do on its own?`,
    line: () =>
      "Nothing is chosen for you. Turn on what you want it to do, and give each its own limit.",
  },
  save: {
    title: ({ agent, way }) =>
      way === "companyFirst" ? "Save your company." : `Save ${agentWord(agent)}.`,
    line: ({ way }) =>
      way === "companyFirst"
        ? "Create your account in one tap. You need it from here on."
        : "Create your account in one tap, so you can come back to what you just made.",
  },
  hasCompany: {
    title: ({ agent }) => `Does ${agentWord(agent)} already have a company?`,
  },
  ownCompany: {
    title: () => "Which company is it?",
    line: () => "We compare what you give here with Wyoming's public register.",
  },
  companyName: {
    title: ({ way, refused }) =>
      refused
        ? "Give three other names."
        : way === "companyFirst"
          ? "Name your company."
          : "Name its company.",
    line: ({ refused }) =>
      refused
        ? "Wyoming refused the three you gave. You do not pay again: we file with the new ones."
        : "Three names, in the order you prefer. If a name is taken, Wyoming files the next one.",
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
    line: ({ own }) =>
      own
        ? "Now confirm it is you. First, that one real person stands behind this company."
        : "Before we file, confirm it is you. First, that one real person stands behind this company.",
  },
  residence: {
    title: () => "Where do you live?",
    line: ({ own }) =>
      own
        ? "We can only work with residents of some places."
        : "We can only form companies for residents of some places.",
  },
  identity: {
    title: () => "Confirm your identity.",
    line: ({ own }) =>
      own
        ? "You sign for the company, and a document has to show who you are."
        : "The company is filed in your name, and a document has to show it.",
  },
  reach: {
    title: () => "Where can we reach you?",
    line: ({ own }) =>
      own
        ? "It is how we warn you if anyone tries to take your account, and how we tell you that your company is accepted."
        : "It is how we warn you if anyone tries to take your account. The filing needs it too: you are the person responsible for the company.",
  },
  kit: {
    title: () => "Keep your recovery kit.",
    line: () =>
      "One page with twelve words. It gets your account back if you lose your sign-in, after a 7-day wait. Keep it where you keep your passport.",
  },
  review: {
    title: ({ own }) => (own ? "Check everything, then sign." : "Check everything, then pay."),
    line: ({ own }) =>
      own
        ? "Read the Charter, then sign to confirm you may act for this company. You pay nothing now."
        : "Nothing is paid and nothing is filed yet.",
  },
  ourCheck: {
    title: ({ company }) => company,
    line: () => OUR_CHECK.sent,
  },
  checkout: {
    title: () => `Pay ${PRICE}.`,
    line: ({ own }) =>
      own
        ? "Your company is accepted. If the payment does not go through, nothing is created."
        : "If the payment does not go through, nothing is filed.",
  },
  receipt: {
    title: ({ own }) => (own ? "Paid. Two things are left." : "Paid. The filing has started."),
    line: () => "Here is your receipt, and what happens now.",
  },
  wait: {
    title: ({ company, refused }) => (refused ? "Wyoming refused the three names." : company),
    line: ({ agent, way, refused }) =>
      refused
        ? WAIT.refusedLine
        : way === "companyFirst"
          ? WAIT.waitLine
          : `${WAIT.waitLine} In the meantime, connect ${agentWord(agent)}.`,
  },
  filed: {
    title: ({ company }) => `${company} is filed.`,
    line: () => "It has no agent yet, so it does nothing for now.",
  },
  connect: {
    title: ({ agent }) => `Connect ${agentWord(agent)}.`,
    line: () => "Its company is ready. Your agent proves it controls its wallet, then you give the last approval.",
  },
  sign: {
    title: ({ company, own, way }) =>
      own || way === "agentOnly" ? "One approval is left." : `Wyoming has filed ${company}.`,
    line: ({ agent }) =>
      `This last approval adopts the Charter, links ${agentWord(agent)} to its company, and connects its identity to its legal body.`,
  },
  live: {
    title: ({ agent }) => `${agentWordFirst(agent)} has a legal body.`,
    line: () => "This page is its home from now on: you, the company and the agent, in one place.",
  },
};

export const ARRIVE = {
  price: `${PRICE} to start. Nothing to pay until you have seen everything.`,
  yearly:
    "That covers the filing and the registered agent for the first year. From the second year, the company owes Wyoming an annual report and licence tax every year, and its registered agent is no longer included.",
  yearlyOpen: "What it covers",
  yearlyClose: "Hide what it covers",
} as const;

export const NAME = {
  label: "The name of your agent",
  placeholder: "Atlas",
  hint: "Watch the card: its first letter goes on the mark as you type.",
  record: 'Its name goes on the public record, marked "given by the founder".',
  later: "Add my agent later",
} as const;

export const DOES = {
  label: "What your agent does",
  placeholder: "Describe what it does…",
  ideasLead: "Or start from one of these",
  ideas: [
    "Books freight for small shippers",
    "Answers support tickets",
    "Writes and sells research reports",
  ],
  record: 'This line goes on the public record too, marked "given by the founder".',
  left: (count: number) => `${count} left`,
} as const;

export const MAY = {
  groups: {
    work: { title: "Work and get paid" },
    spend: { title: "Spend" },
  },
  names: {
    provideServices: "Provide its services",
    acceptEngagement: "Accept jobs",
    issueInvoice: "Send invoices",
    receivePayment: "Receive payments",
    buy: "Buy",
    pay: "Pay",
    engageContractor: "Hire a contractor",
    employ: "Employ a person",
    borrow: "Borrow",
    guarantee: "Guarantee a debt",
    transferProperty: "Transfer property",
    counterparties: "Who it may deal with",
    ends: "End date",
  } satisfies Record<PermissionsLine, string>,
  notes: {
    provideServices: "Agree the terms of a service",
    acceptEngagement: "Take on work it is offered",
    issueInvoice: "In the company's name",
    receivePayment: "To the one wallet you declare",
    buy: "Goods or services",
    pay: "What the company owes",
    engageContractor: "For a piece of work",
    employ: "Hire someone as staff",
    borrow: "Money or anything else",
    guarantee: "Answer for what someone else owes",
    transferProperty: "Give up or pledge what the company owns",
  } satisfies Record<ActKey | HeavyAct, string>,
  neededForInvoices: "Needed for invoices",
  limitOf: (line: string) => `${line}: its limit`,
  /** The amounts are in US dollars: the sign sits right before each field, as on the card. */
  alone: "On its own, up to $",
  upTo: "Up to $",
  perAct: "per act",
  andUpTo: "and up to $",
  per30Days: "per 30 days",
  perActLabel: "US dollars per act",
  per30DaysLabel: "US dollars per 30 days",
  amount: "amount",
  /** One box under the limit: ticked, the agent may go above it with the founder's signature. */
  withSignature: "Allow more with your signature",
  aboveNote: {
    guardian_signature: "Anything over the limit waits for you to sign it.",
    not_allowed: "Left unticked, it stops at the limit.",
  } satisfies Record<Above, string>,
  repeat: (count: number) =>
    count === 1 ? "Use the same limit for the other one" : `Use the same limit for the other ${count}`,
  /** What the agent's signature is worth: three lines, with the founder's own amounts in them. */
  signs: {
    title: (agent: string) => `When ${agentWord(agent)} signs`,
    line: (agent: string) =>
      `${agentWordFirst(agent)} signs with its own wallet. What you turned on above decides whether that signature is valid for the company. There is nothing to set here.`,
    /** One example of each act. */
    one: {
      provideServices: "A service",
      acceptEngagement: "A job",
      issueInvoice: "An invoice",
      receivePayment: "A payment received",
      buy: "A purchase",
      pay: "A payment",
      engageContractor: "A contractor",
      employ: "An employee",
      borrow: "A loan",
      guarantee: "A guarantee",
      transferProperty: "A transfer of property",
    } satisfies Record<ActKey | HeavyAct, string>,
    upTo: (one: string, amount: string) => `${one} up to ${amount}`,
    over: (one: string, amount: string) => `${one} over ${amount}`,
    within: "What you turned on, up to its limit",
    beyond: "Over its limit",
    other: "Anything else",
    counts: "Valid for the company",
    countsBeside: "Valid only if you sign it too",
    asChosen: "Depends on what you chose for each act",
    countsNot: "Not valid for the company",
    notOn: "Not valid: you did not turn it on",
  },
  usdc: "One USDC counts as one US dollar.",
  onlyYou: (agent: string) =>
    `${agentWordFirst(agent)} cannot change what it is allowed to do. Only you can.`,
  narrow:
    "You can reduce or remove any of this at any time. To allow more later, you need a new legal body.",
  declared:
    "These limits are declared, not enforced: they are written on a public record, but nothing in Novi Corpus stops the agent from going over them.",
  more: {
    title: "Limits and safeguards",
    line: "These start as shown. Press one to edit it.",
    heavier: {
      title: "Riskier acts",
      note: "Employ, borrow, guarantee a debt, transfer property",
    },
    noneHeavier: "None allowed",
    counterparties: { title: "Who it may deal with", note: "Who can be on the other side of a deal" },
    ends: { title: "End date", note: "When these permissions stop by themselves" },
    noEnd: "No end date",
    noDay: "Pick a day",
  },
  modes: {
    not_allowed: "Not allowed",
    guardian_signature: "With your signature",
    alone: "On its own",
  } satisfies Record<HeavyMode, string>,
  counterparties: {
    anyone: "Anyone",
    active_legal_body: "Only an active legal body",
  } satisfies Record<Counterparties, string>,
  counterpartiesNote:
    "That is, a party that has its own legal body on Novi Corpus, shown as active at the time of the deal.",
  ends: { none: "No end date", date: "Until a day" },
  day: "Day",
  month: "Month",
  year: "Year",
  endsNote: "The last day these permissions apply, in UTC. You can also end them yourself at any time.",
} as const;

export const SAVE = {
  faceTitle: "Continue with Face ID",
  faceBusy: "Waiting for this device",
  faceNote: "Face ID, a fingerprint or your screen lock: whatever this device uses.",
  invitation: "Your invitation code",
  invitationNote: "The beta is by invitation only.",
  invitationMissing: "Type your invitation code first.",
  useWallet: "Use my own wallet",
  useFace: "Use Face ID instead",
  walletLead: "Choose the wallet that signs you in.",
  walletSample: "These are sample wallets. This preview connects to none of yours.",
  walletBusy: "Opening the wallet",
  walletLinks:
    "If you use this wallet for more than one company, anyone can see that they belong together.",
  walletAnother: "Use another address",
  walletSign: "Sign in with this wallet",
  walletSignNote: "One signature. It costs nothing and moves no funds.",
  walletSigning: "Waiting for your wallet",
  later: "Later",
  laterNote: (agent: string) =>
    `Until you save, ${agentWord(agent)} is only kept in this browser. You need your account before "Make it official".`,
  notInvited: {
    faceId: {
      lead: "This code is not on our list.",
      rest: (agent: string) =>
        `The beta is by invitation only. ${agentWordFirst(agent)} stays here, in this browser. Check the code, or come back when you have one.`,
    },
    wallet: {
      lead: "This wallet is not on our list.",
      rest: (agent: string) =>
        `The beta is by invitation only. ${agentWordFirst(agent)} stays here, in this browser. If another address of yours was invited, use that one.`,
    },
  },
  cancelled: "Nothing was made. Try again when you are ready.",
  made: "Your account is ready.",
  keptOn: {
    passwordManager:
      "Your sign-in is backed up by your password manager, so a new phone still has it.",
    thisDevice:
      "Your sign-in is kept on this device only. If you lose the device, your recovery kit is the one way back: you make it before you pay.",
  },
  walletMade: "You sign in with this wallet.",
} as const;

export const COMPANY = {
  kinds: {
    new: {
      title: "No, form one",
      line: "Wyoming files a new DAO LLC for it. You pay once you have seen everything.",
    },
    existing: {
      title: "Yes, in Wyoming",
      line: "A Wyoming LLC or DAO LLC that you already have. You tell us which one.",
    },
  },
  ending: "DAO LLC",
  endingNote: 'Type it without an ending: "DAO LLC" is added at filing.',
  firstLabel: "The name you want",
  firstPlaceholder: "Atlas Freight",
  backups: "In case the name is taken",
  backupLabels: ["", "Second choice", "Third choice"],
  backupPlaceholder: "Another name",
  /** What Wyoming has refused, over the new names. */
  refused: "Refused by Wyoming",
  sendNames: "Send these names to Wyoming",
  sendingNames: "Sending the names",
  startWithAgent: "Start with my agent instead",
  prefer: (name: string) => `Prefer ${name || "this one"}`,
  purposeLabel: "What the company does",
  purposeFrom: (agent: string) => `Taken from what ${agentWord(agent)} does.`,
  purposeCount: (count: number, of: number) => `${count} of ${of}`,
  industry: "Its industry",
  industryNear: "Closest to your description",
  industryChange: "Edit: Its industry",
  industrySample: "A sample of the filing service's list. The full list has more than 800.",
} as const;

/** A company the founder already has. */
export const OWN = {
  name: "Its full legal name",
  namePlaceholder: "Atlas Freight LLC",
  nameNote: "As Wyoming has it, with its ending.",
  number: "Its filing number",
  numberPlaceholder: "2024-001234567",
  numberNote: "The number Wyoming's register gave it. It is on the filing documents.",
  proof: {
    title: "A document that shows it is yours",
    note: "For example the letter from the IRS with the company's tax number and your name on it.",
    choose: "Choose a document",
    drop: "Or drop it here. A PDF or a picture.",
    sending: "Sending the document",
    given: "The document is with us.",
    givenNote: "Seen by us only, for this check. We do not show it again.",
    another: "Use another document",
    wrongType: "This is not a PDF or a picture.",
    wrongTypeNote: "Choose a PDF, a PNG or a JPEG.",
  },
  saveLead: "Save your account first. The document you give next is kept in it.",
  /** What we refused, over the answers that are corrected. */
  correct: "What to correct",
} as const;

/** The declaration that the founder may act for the company, and its reading. Its text is served. */
export const DECLARE = {
  title: "Your declaration",
  note: "You sign that you may act for this company. It names the company, its filing number and your account.",
  open: "Open the declaration",
  readAgain: "Read the declaration again",
  confirm: "I have read the declaration",
  read: "Read. Sign it with the button below.",
  signed: "Signed and sent",
  go: { faceId: "Sign with Face ID", wallet: "Sign with your wallet" } satisfies Record<
    SignInWay,
    string
  >,
  sending: "Sending it to us",
  closed: "You closed the signature before the end, so nothing was sent.",
  closedNote: "Sign when you are ready.",
  price: "What you pay, and when",
  priceNote:
    "Only after we have accepted your company. If we cannot accept it, you pay nothing.",
} as const;

/** Our own check of a company the founder already has. */
export const OUR_CHECK = {
  label: "Our check",
  sent: "We check your declaration by hand. A person does it, so it is not instant.",
  acceptedLine: "Accepted. You pay, connect your agent and give the last approval, in one go.",
  refusedLine: "We could not accept it as it is. Nothing is paid.",
  stops: {
    sent: { title: "Signed and sent", note: "Your declaration and your document" },
    checking: { title: "Our check", note: "Against Wyoming's public register" },
    accepted: { title: "Accepted", note: "Then you pay" },
  },
  now: "Now",
  email: "You can close this page. We'll email you our answer, with a link back here.",
  why: {
    name_mismatch: {
      lead: "The name on the register is another one.",
      note: "Give the name exactly as Wyoming has it, with its ending.",
    },
    filing_not_found: {
      lead: "The register has no company with this filing number.",
      note: "Look at the number on your filing documents, and give it again.",
    },
    not_active: {
      lead: "The register does not show this company as active.",
      note: "Bring it back to good standing with Wyoming first, then send it again.",
    },
    control_not_shown: {
      lead: "The document does not show that the company is yours.",
      note: "Give another one, with the company's name and your own on it.",
    },
    other: {
      lead: "We could not confirm your declaration.",
      note: "Our email says what was missing. Correct it, or answer that email.",
    },
  } satisfies Record<RefusedFor, { lead: string; note: string }>,
  correct: "Correct it",
  instead: "Have a new company formed instead",
} as const;

/** A founder who signs in again. */
export const BACK = {
  door: "I already have an account",
  face: "Sign in with Face ID",
  wallet: "Sign in with my own wallet",
  useFace: "Use Face ID instead",
  walletLead: "Choose the wallet you sign in with.",
  noAccount: {
    faceId: {
      lead: "There is no account with this Face ID.",
      note: "Your account may be with your own wallet, or on another device.",
    },
    wallet: {
      lead: "There is no account with this wallet.",
      note: "Your account may be on another wallet address, or on Face ID.",
    },
  } satisfies Record<SignInWay, { lead: string; note: string }>,
  cancelled: "You are not signed in. Try again when you are ready.",
  startNew: "I have no account yet",
  reading: "Looking for what you started",
  /** Over the question a founder lands on. */
  landed: "Welcome back. Everything is as you left it.",
  found: "You are back. This browser kept what you made.",
  known: "Welcome back. Your checks and your recovery kit are done, so we skip them.",
  nothingOpen: "What is next?",
  nothingOpenLine: "Everything you started is done. Your checks and your recovery kit carry over to the next one.",
  companies: "Your companies",
  addAgent: "Add an agent",
  addAgentTo: (company: string) => `Add an agent to ${company}`,
  addCompany: "Add a company",
  addCompanyNote: "A new one, or one you already have.",
} as const;

/** The end of the way of a company with no agent. */
export const FILED = {
  add: "Add its agent",
  place: "No agent yet",
  noteLead: "What it takes",
  note: "You name it, choose what it may do, and it connects. Then one approval. Your checks, your kit and the filing are done.",
  later: "Not now? Your company stays as it is. Come back at any time and sign in.",
} as const;

/** A list with a search over it. */
export const DIRECTORY = {
  search: "Search the list",
  loading: "Reading the list",
  none: "Nothing in the list has these letters. Try a wider word.",
  count: (count: number) => `${count} in the list`,
  found: (count: number) => `${count} found`,
} as const;

export const BUILT = {
  lines: {
    name: "A name",
    does: "What it does",
    may: "Its limits",
    company: "A company",
  },
  mayCount: (count: number) => `${count} ${count === 1 ? "thing" : "things"} allowed`,
  mayUpTo: (amount: string) => `, up to ${amount} per act`,
  mayOwn: ", each with its own limit",
  backups: (second: string, third: string) => `Then ${second}, then ${third}`,
  change: (line: string) => `Edit: ${line}`,
  next: "What comes next",
  steps: [
    { lead: "Confirm it is you", text: "Four checks, about five minutes." },
    { lead: "Keep your recovery kit", text: "One page, for the day you lose your sign-in." },
    { lead: "Pay, and we file", text: "You read the Charter first. Wyoming takes a few days." },
  ],
  /** The last of them, for a company the founder already has. */
  ownStep: {
    lead: "Sign, and we check",
    text: "You read the Charter and declare that you may act for the company. You pay only once we have accepted it.",
  },
  ownLine: (number: string) => `Filing number ${number}`,
  saveLead: "Save it first. You need your account from here on.",
} as const;

/** What each check says before it starts: how long it takes, and who sees it. */
export const FACTS: Record<CheckKey, { time: string; seen: string }> = {
  person: { time: "About ten seconds", seen: "We learn that you are a real person, never who" },
  residence: { time: "One choice", seen: "Seen by us only" },
  identity: { time: "About two minutes", seen: "Checked by Stripe" },
  reach: { time: "About a minute", seen: "Seen by us and by the filing service" },
};
/** For a company that is not filed by us, nobody else sees it. */
export const SEEN_BY_US = "Seen by us only";
export const FACTS_LABELS = { time: "How long", seen: "Who sees it" } as const;

export const PERSON = {
  show: "Show the code",
  showBusy: "Asking for a code",
  lead: "Scan this with the World App.",
  square: "The code to scan",
  onPhone: "Open the World App",
  codeOpen: "Use a code",
  codeLead: "Type this in the World App.",
  codeNote: "No World App yet? Use a code: it still works after you install the app.",
  codeBack: "Scan the square instead",
  waiting: "Waiting for the World App",
  passed: "You are a real person.",
  passedNote: "We know that you are a real person. We do not know who you are.",
  failed: "The World App did not confirm it.",
  failedNote: "Nothing is lost. Ask for a new code and try again.",
  again: "Show a new code",
} as const;

export const RESIDENCE = {
  list: "The place where you live",
  state: "Which state?",
  busy: "One moment",
  served: (place: string | null) =>
    place === null
      ? "We can form a company for a resident of the place you gave."
      : `We can form a company for a resident of ${place}.`,
  servedOwn: (place: string | null) =>
    place === null
      ? "We can work with a resident of the place you gave."
      : `We can work with a resident of ${place}.`,
  notServedOwn: (place: string | null) =>
    place === null
      ? "We cannot work with residents there yet."
      : `We cannot work with residents of ${place} yet.`,
  notServed: (place: string | null) =>
    place === null
      ? "We cannot form a company for residents there yet."
      : `We cannot form a company for residents of ${place} yet.`,
  notServedNote: "Your answers so far are kept. If this is not where you live, choose again.",
  change: "Choose another place",
} as const;

export const IDENTITY = {
  need: "What you need",
  needs: [
    { lead: "A document", text: "A passport, an identity card or a driving licence." },
    { lead: "A camera", text: "For a photo of it and a short selfie." },
  ],
  name: "Your name is read from the document. You never type it.",
  start: "Continue with Stripe",
  opening: "Opening Stripe",
  reading: "Stripe is checking your document",
  readingNote: "It can take a minute. You can stay here, or come back to this step.",
  passed: "Your identity is confirmed.",
  passedName: (name: string) => `The company is filed in the name of ${name}.`,
  passedNameOwn: (name: string) => `You sign for the company as ${name}.`,
  passedNote: "Not your name? Write to us before you pay.",
  failed: "Stripe could not confirm your document.",
  failedNote:
    "The usual reasons: a blurry photo, an expired document, or a selfie in poor light.",
  again: "Start again with Stripe",
} as const;

export const REACH = {
  stops: {
    email: {
      title: "Your email",
      label: "Email address",
      placeholder: "you@example.com",
      note: "We send you a code.",
      other: "Use another address",
    },
    phone: {
      title: "Your phone",
      label: "Phone number, with its country code",
      placeholder: "+1 307 555 0100",
      note: "We text you a code. If anyone ever uses your recovery kit, we also call this number.",
      other: "Use another number",
    },
  } satisfies Record<CodeWay, Record<string, string>>,
  send: "Send the code",
  sending: "Sending the code",
  sent: (to: string) => `The code is on its way to ${to}.`,
  code: "The 6-digit code",
  wrong: "This is not the code we sent, or it is too old. Type it again, or ask for a new one.",
  newCode: "Send a new code",
  newCodeSent: "A new code is on its way.",
  change: (line: string) => `Edit: ${line}`,
  address: {
    title: "Your address",
    note: "It goes on the filing.",
    noteOwn: "Seen by us only.",
    street: "Street and number",
    more: "Apartment or floor, if there is one",
    city: "City",
    area: "Province or region, if there is one",
    postalCode: "Postal code",
    place: "Country",
    placeChange: "Edit: Country",
    search: "Start typing your address",
    searchHint: "Street and number",
    searching: "Searching",
    none: "No address like this one. Type a little more, or fill it in yourself.",
    silent: "Address suggestions are not working right now. Fill it in yourself.",
    privacy: "Google suggests them. It sees only what you type here.",
    byHand: "Fill it in yourself",
    searchAgain: "Look it up instead",
  },
  confirm: "Confirm",
  confirming: "One moment",
  passed: "It is you. All four checks passed.",
  passedNote: "You only do this once. Another company or agent will not ask again.",
  again: "Use another email or phone",
} as const;

export const KIT = {
  /** The page itself, on the screen, on paper and in the file. */
  page: {
    title: "Recovery kit",
    sample: "Sample page: these words open nothing.",
    lines: [
      "This page gets your Novi Corpus account back if you lose your sign-in, after a 7-day wait.",
      "Keep it where you keep your passport. One kit covers all your companies.",
      "If anyone else ever uses it, we warn you by email, text and phone during those 7 days, and you stop it with your sign-in.",
      "If you lose both your sign-in and this kit, nobody can get the account back. Not us either.",
    ],
  },
  words: "The twelve words",
  ways: "Ways to keep it",
  download: "Download",
  print: "Print",
  mail: "Email it to myself",
  mailNote: "The email opens in your own mail program. We never see your kit.",
  warn: "If anyone else ever uses your kit, we warn you by email, text and phone during those 7 days, and you stop it with your sign-in. You then make a new kit.",
  both: "If you lose both your sign-in and this kit, nobody can get the account back. Not us either.",
  stolen: "The kit does not protect you from a stolen sign-in.",
  oneDevice:
    "Your sign-in is kept on this device only, so this kit is your one way back if you lose the device.",
  moreOpen: "What the kit does not cover",
  moreClose: "Hide what it does not cover",
  more: [
    {
      lead: "A stolen sign-in",
      text: "Someone who can sign in as you can also stop a recovery and replace the kit.",
    },
    {
      lead: "A stolen kit that nobody stops",
      text: "If nobody acts on our warnings within 7 days, whoever has the kit gets the account.",
    },
    {
      lead: "Companies you want to keep apart",
      text: "A recovery brings back all your companies at the same moment. Someone who watches the public record could guess that they belong together.",
    },
    {
      lead: "A new phone",
      text: "You do not need the kit for it, as long as your sign-in is backed up.",
    },
  ],
  kept: "I have kept it",
  askLead: "Now type two of its words.",
  askNote: "Read them on the page you kept. They are checked in this browser and sent nowhere.",
  word: (place: number) => `Word ${place}`,
  check: "Check the two words",
  checking: "One moment",
  wrong: "These are not the words at those numbers.",
  wrongNote:
    "Look at the numbers on your page. Each time this step opens it makes a new kit, so a page you kept earlier has other words.",
  show: "Show the page again",
  approveLead: "Last step: your approval.",
  approveNote:
    "Only you can give it. Without it, somebody who finds this page open could put in a kit of their own.",
  approveSays: "What you approve",
  closed: "You closed the approval before the end, so the kit is not kept yet.",
  closedNote: "The page you kept is still the right one. Approve when you are ready.",
  done: "Kept.",
  doneNote: "Your account is created after the payment, with this kit named in it.",
  another: "Make a new kit",
  anotherNote: "The page you kept before will then stop working.",
} as const;

export const REVIEW = {
  lines: { agent: "Your agent", company: "Its company", you: "You" },
  person: "A verified person",
  place: (place: string) => `Living in ${place}.`,
  email: (email: string) => `Reached at ${email}.`,
  kit: "Your recovery kit is kept.",
  charter: "The Charter of the legal body, as a preview",
  charterNote:
    "Complete except for the company's filed name and filing number, added once Wyoming files. The company's own operating agreement comes later, with the filing documents.",
  charterChanged: "You changed an answer, so the Charter changed.",
  open: "Open and read it",
  readAgain: "Read again",
  read: "Read and confirmed",
  confirm: "I have read the Charter",
  close: "Close this text",
  reading: "One moment",
  charterOwnNote:
    "Complete, with your company's name and filing number. You read the final text again before the last approval.",
  charterNoAgent:
    "The part on what your agent may do is left open: you fill it in when you add your agent.",
  noAgent: "Until it has an agent, the company does nothing. You can add your agent at any time.",
  documentGiven: "The document that shows it is yours is with us.",
  price: "What you pay",
  final: "Once the filing has started it cannot be undone and is not refunded.",
  method: "How you pay",
  methods: {
    card: { title: "By card", line: "On Stripe's own page." },
    usdc: { title: "In USDC", line: "On the Arc network, from any wallet." },
  } satisfies Record<PayMethod, { title: string; line: string }>,
} as const;

/** The Social Security number of a founder in the United States, asked on the review. */
export const TAX_NUMBER = {
  title: "Your Social Security number",
  note: "With it, the company gets its tax number in days instead of weeks.",
  ask: "Do you want to give it?",
  options: { yes: "Yes, I give it", no: "I prefer not to" },
  label: "Social Security number, or ITIN",
  placeholder: "000-00-0000",
  kept: "Encrypted at once, sent once to the filing service, and deleted when the company is filed, or after 7 days if nothing is filed.",
  without: "That is fine. You sign one form while Wyoming files, and the tax number takes longer.",
  given: "Given. We do not show it again.",
  declined: "Not given. You sign one form while Wyoming files.",
  change: (line: string) => `Edit: ${line}`,
  sending: "Sending the number",
} as const;

/** An approval is one prompt of the founder's own sign-in. */
export const APPROVE = {
  go: { faceId: "Approve with Face ID", wallet: "Approve with your wallet" } satisfies Record<
    SignInWay,
    string
  >,
  busy: { faceId: "Waiting for Face ID", wallet: "Waiting for your wallet" } satisfies Record<
    SignInWay,
    string
  >,
  busyOther: "Waiting for the other wallet",
  writing: "Recording it on Arc",
} as const;

export const CHECKOUT = {
  item: "The formation of your company in Wyoming, and its first year",
  itemOwn: "Your agent's legal body, in the company you already have",
  card: {
    line: "You pay on Stripe's own page. We never see your card.",
    go: "Continue to Stripe",
    busy: "Waiting for Stripe",
    other: "Pay in USDC instead",
  },
  usdc: {
    lead: "Choose the wallet that pays.",
    only: "This wallet only pays. It gets no role in your account or your company.",
    from: "This wallet pays",
    another: "Use another wallet",
    go: `Pay ${PRICE} from this wallet`,
    busy: "Waiting for your wallet",
    other: "Pay by card instead",
  },
  failed: {
    refused: "Your card was refused. Your bank can say why.",
    closed: "The payment window was closed before the end.",
    funds: "This wallet does not hold enough USDC on Arc.",
    late: "This payment was open for too long, so it closed.",
  } satisfies Record<PaymentProblem, string>,
  nothing: "Nothing is paid and nothing is filed. You can try again.",
  nothingOwn: "Nothing is paid, and your company stays accepted. You can try again.",
  walletClosed: "The wallet was closed. Choose it again, or choose another one.",
} as const;

export const RECEIPT = {
  title: "Receipt",
  item: "What for",
  method: "Paid by",
  methods: { card: "By card", usdc: "In USDC, on Arc" } satisfies Record<PayMethod, string>,
  reference: "Reference",
  copy: (email: string | null) => `A copy goes to ${email ?? "your email"}.`,
  next: "What happens now",
  steps: (agent: string) => [
    {
      lead: "We create your account",
      text: "With your recovery kit named in it. There is nothing to approve.",
    },
    { lead: "Wyoming files your company", text: "It takes a few days, and it is up to Wyoming." },
    { lead: `${agentWordFirst(agent)} connects`, text: "You can do this while Wyoming files." },
    { lead: "You give the last approval", text: "Then the legal body is live." },
  ],
  /** With no agent yet. */
  stepsAlone: [
    {
      lead: "We create your account",
      text: "With your recovery kit named in it. There is nothing to approve.",
    },
    { lead: "Wyoming files your company", text: "It takes a few days, and it is up to Wyoming." },
    { lead: "You add its agent", text: "Whenever you are ready. Until then, the company does nothing." },
  ],
  /** For a company the founder already has. */
  stepsOwn: (agent: string) => [
    {
      lead: "We create your account",
      text: "With your recovery kit named in it. There is nothing to approve.",
    },
    { lead: `${agentWordFirst(agent)} connects`, text: "It takes about a minute. Have it open and ready." },
    { lead: "You give the last approval", text: "Then the legal body is live." },
  ],
} as const;

const the = (stage: SignedStage | "creating", agent: string): string =>
  ({
    adopting: "the Charter",
    linking: `${agentWord(agent)} to its company`,
    creating: "the legal body, on Arc",
    pointing: `the identity of ${agentWord(agent)} to its legal body`,
  })[stage];

export const WAIT = {
  filing: "The filing",
  /** The line under the title while Wyoming files and nothing is left for the founder. */
  waitLine: "This part is up to Wyoming. It takes a few days.",
  stages: {
    paid: { title: "Paid", note: "" },
    inProgress: { title: "Filing in progress", note: "With the State of Wyoming" },
    filed: { title: "Filed", note: "Wyoming confirmed the name and filing number" },
    complete: { title: "Complete", note: "All the filing documents have arrived" },
  } satisfies Record<FilingStop["stage"], { title: string; note: string }>,
  now: "Now",
  stopped: "Refused",
  refusedLine: "None of them can be used. Give three others, and the filing goes on. You do not pay again.",
  giveNames: "Give three other names",
  /** Wyoming filed another name than the one the founder wanted most. */
  otherName: (at: number) =>
    `Wyoming refused your ${at === 1 ? "first choice" : "first two choices"}, so your ${NTH[at]} is the company's name.`,
  /** For a company whose agent comes later. */
  aloneLine: "Wyoming has filed it.",
  email: "We'll email you at each step, and whenever we need something from you.",
  /** Once Wyoming has filed, the line under the title says what is left. */
  filedLine: (agent: string) => `Wyoming has filed it. Connect ${agentWord(agent)} to go on.`,
  readyLine: (agent: string) =>
    `Wyoming has filed it, and ${agentWord(agent)} is connected. You can give your approval now.`,
  form: {
    title: "One form for you to sign",
    note: "It asks for the company's tax number. The filing service sends it to you while Wyoming files.",
    todo: "To sign",
    signed: "Signed",
  },
  connect: (agent: string) => `Connect ${agentWord(agent)}`,
  lead: (agent: string) =>
    `You give ${agentWord(agent)} one line to run. It proves by itself that it controls its wallet, and the wallet never passes through this page.`,
  ready: "It takes about a minute. Have your agent open and ready.",
  get: "Get the line",
  getBusy: "Preparing the line",
  tools: {
    claudeCode: "Claude Code",
    cursor: "Cursor",
    codex: "Codex",
    other: "Another tool",
  } satisfies Record<AgentTool, string>,
  toolsLabel: "Where your agent runs",
  paste: {
    claudeCode: "Paste this in the session where it runs.",
    cursor: "Paste this in its chat.",
    codex: "Paste this in the session where it runs.",
    other: "Send it this, wherever it reads your messages.",
  } satisfies Record<AgentTool, string>,
  copy: "Copy",
  copied: "Copied",
  code: "Or tell it the code",
  left: "Time left",
  listening: (agent: string) => `Listening for ${agentWord(agent)}`,
  stay: "Stay on this page while it answers. Its proof is only valid for a few minutes.",
  ranOut: "This line has run out of time.",
  ranOutNote: "Nothing is lost. Get a new one when your agent is ready.",
  getNew: "Get a new line",
  answered: (agent: string) => `${agentWordFirst(agent)} has answered.`,
  itsWallet: "Its wallet",
  approve: (agent: string) =>
    `Approve once to record this wallet on the identity of ${agentWord(agent)}. You own that identity. The agent only holds the wallet.`,
  again: (agent: string) =>
    `If the time runs out, this page asks ${agentWord(agent)} again by itself.`,
  askingAgain: (agent: string) => `Asking ${agentWord(agent)} again`,
  askingAgainNote: "The time ran out. You have nothing to do.",
  closed: "You closed the approval before the end, so nothing is recorded yet.",
  closedNote: "Approve when you are ready.",
  connected: (agent: string) => `${agentWordFirst(agent)} is connected.`,
  connectedNote: "Its wallet is now recorded on its identity, so its mark on the card is filled in.",
  brought: (agent: string) => `${agentWordFirst(agent)} came with an identity it already had.`,
  broughtNote:
    "That identity is owned by another wallet, and the agent's wallet is already recorded on it. You have nothing to approve here: the owning wallet signs with you at the end.",
  owner: "Owned by",
  away: "You can close this page. We'll email you when Wyoming has filed.",
  byHand: "Do it by hand",
  byHandBack: "Let the agent do it",
  hand: {
    lead: "Pass the message to your agent yourself.",
    note: "For an agent that cannot answer by itself.",
    wallet: "The wallet of your agent",
    walletHint: "0x...",
    get: "Get the message",
    getBusy: "Preparing the message",
    message: "The message it signs",
    signature: "The signature",
    signatureHint: "0x...",
    check: "Check the signature",
    checking: "Checking the signature",
    wrong: "This signature was not made by that wallet for this message.",
    wrongNote: "Copy the whole message, line by line, and sign it again.",
    ranOut: "The message ran out of time.",
    ranOutNote: "Get a new one: a signature has to be a few minutes old at most.",
    otherWallet: "Use another wallet",
  },
} as const;

export const SIGN = {
  number: "Filing number",
  does: "What you approve",
  parts: {
    adopting: (agent: string) => `Adopts ${the("adopting", agent)}`,
    linking: (agent: string) => `Links ${the("linking", agent)}`,
    pointing: (agent: string) => `Connects ${the("pointing", agent)}`,
  } satisfies Record<SignedStage, (agent: string) => string>,
  by: { you: "You", identityOwner: "The other wallet" } satisfies Record<Approving, string>,
  once: "Face ID asks once, for all three.",
  three: "Your wallet asks three times, once for each.",
  other: (agent: string) =>
    `Another wallet owns the identity of ${agentWord(agent)}. You sign first, then that wallet signs twice. Have it open in this browser.`,
  before: "Before you approve",
  /** Each reads the same while it is open and once it is done. */
  list: {
    filed: "The company, filed by Wyoming",
    accepted: "The company, accepted by Novi Corpus",
    agent: (agent: string) => `${agentWordFirst(agent)}, connected, with its wallet on its identity`,
    charter: "The final Charter, read and confirmed",
    notice: "The notice, sent to your email",
    presence: "Your presence, confirmed in the World App",
  },
  charter: "The Charter of the legal body, final text",
  changed: "What changed since the preview",
  open: "Open and read it",
  readAgain: "Read again",
  confirm: "I have read the final Charter",
  presence: "Show that you are here",
  presenceBusy: "Asking for a code",
  presenceFailed: "The World App did not confirm it.",
  presenceFailedNote: "Nothing is lost. Ask for a new code and try again.",
  sitting:
    "Do this in one go. Once you start the approval, you have ten minutes to finish it. This final text stays valid for 24 hours.",
  stages: {
    adopting: (agent: string) => `Adopting ${the("adopting", agent)}`,
    linking: (agent: string) => `Linking ${the("linking", agent)}`,
    creating: (agent: string) => `Creating ${the("creating", agent)}`,
    pointing: (agent: string) => `Connecting ${the("pointing", agent)}`,
  } satisfies Record<Exclude<ApprovalStage, "live">, (agent: string) => string>,
  working: "One moment",
  done: "Done",
  notYet: "Not yet",
  now: "Now",
  prompt: (at: number, of: number) => `Approval ${at} of ${of}`,
  closed: "The approval was closed before the end.",
  closedNote: "What you already signed is kept. Press the button to carry on from there.",
} as const;

export const LIVE = {
  map: "Where it stands",
  you: "You",
  guardian: "Guardian, a verified person",
  company: "Company",
  /** design/pages/wallet-options.html: a managed treasury belongs to a later product, not to the
   *  live legal body. */
  treasury: "No treasury yet. A company account for funds, with limits and a pause, comes in a later product.",
  others: "Also in this company",
  addAgent: "Add an agent",
  addCompany: "Add a company",
  paidTo: {
    title: (agent: string) => `Say where ${agentWord(agent)} is paid`,
    note: "Its invoices are payable only to the wallet you declare.",
    label: "The wallet that is paid",
    open: "Declare the wallet",
    done: (agent: string) => `${agentWordFirst(agent)} is paid to`,
    closed: "You closed the approval before the end, so no wallet is declared yet.",
    closedNote: "Approve when you are ready.",
  },
  chain: {
    title: "Checked on Arc",
    reading: "Reading it from Arc",
    again: "Read it again",
    lines: {
      account: () => "Your account is yours, with your recovery kit named in it",
      legalBody: () => "The legal body is active, with the Charter you approved",
      identity: (agent: string) => `The identity of ${agentWord(agent)} is connected to this legal body`,
    } satisfies Record<keyof ReadBack, (agent: string) => string>,
    missing: "Not there yet. Read it again in a moment.",
  },
  image: "Save the card as an image",
  imageLines: { company: "Company", guardian: "Guardian" },
} as const;

/** Doors that lead to a screen nobody has drawn yet. */
export const NOT_YET = {
  lostSignIn: { door: "I lost my sign-in", says: "The recovery page is not designed yet." },
  publicRecord: { door: "See the public record", says: "The page that anyone can read is drawn later." },
} as const;

export const LOCKS = {
  name: "Give it a name to go on.",
  does: "Say what it does, in one line.",
  doesTooLong: "Shorten it a little: one line is enough.",
  onLine: (line: string, says: string) => `${line}: ${says.charAt(0).toLowerCase()}${says.slice(1)}`,
  may: {
    noAct: "Turn on at least one thing.",
    invoicesNeedPayments: "Invoices need payments switched on.",
    perAct: "Give the amount per act, in whole US dollars.",
    per30Days: "Give the amount per 30 days, in whole US dollars.",
    per30DaysBelowPerAct: "The amount per 30 days must be at least the amount per act.",
    above: "Say whether it may do more with your signature.",
    tooMuch: "A limit can be at most 1,000,000,000 US dollars.",
    counterparties: "Choose who it may deal with.",
    ends: "Choose whether there is an end date.",
    endsOn: "Give a day that exists: day, month and year.",
    endsPast: "The last day must be after today.",
  } satisfies Record<PermissionsProblem, string>,
  save: "Make your account, or choose Later.",
  hasCompany: "Choose one of the two.",
  ownCompany: {
    name: "Give the company's name.",
    nameLength: "This name is too short, or too long.",
    nameCharacter:
      "The name has a character that Wyoming's register does not take. Letters, digits, spaces and & ' - , . ( ) + are fine.",
    number: "Give its filing number.",
    numberLength: "A filing number has 4 to 32 characters.",
    numberCharacter: "A filing number has only letters, digits and hyphens.",
  } satisfies Record<OwnCompanyProblem, string>,
  proof: "Give a document that shows the company is yours.",
  companyName: {
    missing: (at: number) =>
      at === 0
        ? "Give the name you want."
        : `Give a ${NTH[at]} choice, in case the state refuses the one before.`,
    ending: (at: number) =>
      `Leave the ending out of your ${NTH[at]} choice. "DAO LLC" is added at filing.`,
    tooLong: (at: number) => `Your ${NTH[at]} choice is too long for the state's register.`,
    repeated: (at: number) => `Your ${NTH[at]} choice repeats another one.`,
    refused: (at: number) => `Wyoming has refused your ${NTH[at]} choice already. Give another one.`,
    character: (at: number) =>
      `Your ${NTH[at]} choice has a character the state does not accept. Letters, digits, spaces and & ' - , . ( ) + are fine.`,
  } satisfies Record<NameProblem, (at: number) => string>,
  purpose: {
    missing: "Say what the company does.",
    tooLong: "Keep it to 50 characters: that is the most the filing takes.",
  } satisfies Record<PurposeProblem, string>,
  industry: "Choose its industry.",
  built: "You need your account to go on.",
  check: {
    person: "Scan the code to go on.",
    residence: "Say where you live.",
    identity: "Have your document checked.",
    reach: "Say where we can reach you.",
  } satisfies Record<CheckKey, string>,
  checkFailed: "This check did not pass. You can do it again.",
  notServed: "We cannot form a company for residents there yet.",
  notServedOwn: "We cannot work with residents there yet.",
  state: "Choose the state.",
  reading: "Stripe is still checking.",
  contact: {
    email: "Give your email address.",
    emailWrong: "This email address is not complete.",
    emailCode: "Type the code we sent to your email.",
    phone: "Give your phone number.",
    phoneWrong: "Start with + and the country code, then the number.",
    phoneCode: "Type the code we sent to your phone.",
    street: "Give your address: street and number first.",
    city: "Give your city.",
    postalCode: "Give your postal code.",
    place: "Choose your country.",
  } satisfies Record<ContactProblem, string>,
  number: {
    gives: "Give your Social Security number, or say that you prefer not to.",
    socialSecurity: "The number has nine digits.",
  } satisfies Record<SocialSecurityProblem, string>,
  kit: "Keep the kit, then give two of its words.",
  kitWords: "Give the two words.",
  charter: "Open the Charter, read it and confirm it.",
  charterChanged: "You changed an answer, so the Charter changed. Read it again.",
  declaration: "Open the declaration, read it and confirm it.",
  toSign: "Only your signature on the declaration is left.",
  ourCheck: "Waiting on Novi Corpus.",
  payMethod: "Choose how you pay.",
  payer: "Choose the wallet that pays.",
  checkout: "The filing starts when the payment is in.",
  agent: (agent: string) => `Waiting for ${agentWord(agent)} to answer.`,
  agentAgain: (agent: string) => `Asking ${agentWord(agent)} for a new answer.`,
  wallet: {
    missing: "Give the address of the wallet.",
    notWhole: "A wallet's address is 0x and 40 characters after it.",
    yours: "This is your own wallet. Your agent signs with another one.",
  } satisfies Record<WalletProblem, string>,
  signature: "Paste the whole signature.",
  walletApproval: "Approve once to record its wallet on its identity.",
  wyoming: "Waiting on the State of Wyoming.",
  names: "Wyoming needs three other names.",
  finalCharter: "Read the final Charter and confirm it.",
  notice: "We have not sent the notice to your email yet.",
  presence: "Confirm in the World App that you are here in person.",
  approval: "Everything is ready. The last approval is left.",
} as const;

/** The controls of the preview. They are not part of the product. */
export const PREVIEW = {
  pill: "Preview: nothing here is real",
  heading: "Preview controls",
  note: "Not part of the product. Sample data, kept in this browser only.",
  way: "The way through",
  ways: {
    first: "A first company",
    agentLater: "The agent comes later",
    own: "A company I have",
    moreCompany: "One more company",
    moreAgent: "One more agent",
  } satisfies Record<WayThrough, string>,
  back: "Come back from an email or another device, and find",
  returns: {
    draft: "A draft",
    names: "The names refused",
    filed: "Wyoming has filed",
    accepted: "We accepted the company",
    refused: "We refused the company",
    done: "Everything done",
  } satisfies Record<SampleReturn, string>,
  jump: "Go to a screen of this way, with sample answers before it",
  screens: {
    arrive: "Arrival",
    comeBack: "Coming back",
    ownCompany: "Which company",
    ourCheck: "Our check",
    filed: "Company filed",
    connect: "Connect",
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
  fill: "Fill this screen with a sample",
  signIn: "The next sign-in",
  signIns: {
    works: "Works",
    oneDevice: "Kept on one device",
    known: "Has an account already",
    notInvited: "Not invited",
    cancelled: "Closed",
  } satisfies Record<SampleSignIn, string>,
  checks: "The next check",
  passes: "Passes",
  fails: "Fails",
  approval: "The next approval",
  approvals: { works: "Goes through", closed: "Closed" },
  addresses: "Address suggestions",
  answer: "Answer",
  silent: "Do not answer",
  /** It stands where the product shows the name of Google Maps, as its terms ask. */
  sampleAddresses: "Sample: these towns do not exist. The real addresses will come from Google Maps.",
  payment: "The next payment",
  payments: {
    works: "Goes through",
    refused: "Refused",
    closed: "Closed",
    late: "Too late",
  } satisfies Record<SamplePayment, string>,
  world: "While waiting",
  agentAnswers: "The agent answers",
  agentBrings: "It answers with an identity of its own",
  proofRunsOut: "Its time runs out",
  wyoming: "Sample: Wyoming",
  files: ["files the first name", "files the second", "files the third"],
  refusesAll: "refuses all three",
  novi: "Sample: Novi Corpus",
  accepts: "accepts the company",
  refuses: "refuses it",
  weAnswer: "Our check of a company",
  refusals: {
    name_mismatch: "Another name",
    filing_not_found: "Unknown number",
    not_active: "Not active",
    control_not_shown: "The document",
    other: "Something else",
  } satisfies Record<RefusedFor, string>,
  sampleProof: "Sample: use a sample document",
  documentsAreIn: "Every document is in",
  startOver: "Start over",
  /** What Stripe and the World App do on their own in the product. */
  worldConfirms: "Sample: the World App confirms",
  sampleAnswers: "Sample: the agent answers",
  sampleWallet: "Sample: fill in a wallet",
  sampleSigns: "Sample: the wallet signs it",
  sampleForm: "Sample: sign the form",
  sampleImage: "Sample. This legal body does not exist.",
  codeIs: (code: string) => `Sample: the code is ${code}.`,
  places: "Sample: this preview serves the United States, Spain and France. The real list is not fixed yet.",
  stripe: "Stripe's own page opens here",
  stripeDocument:
    "There, Stripe asks for your document and a short selfie. This sample asks for nothing.",
  stripeDocumentDone: "Sample: finish the check",
  stripeCard: "There, you give your card to Stripe. This sample asks for no card.",
  stripeCardDone: "Sample: pay by card",
  stripeClose: "Close",
} as const;
