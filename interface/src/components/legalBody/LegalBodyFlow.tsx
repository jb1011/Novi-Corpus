"use client";

import {
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useBytecode, useReadContract } from "wagmi";
import { FormationShell } from "@/components/formation/FormationShell";
import { FormationSummary } from "@/components/formation/FormationSummary";
import { AuthProvider, useAuth } from "@/components/onboarding/AuthProvider";
import { StepNav } from "@/components/onboarding/OnboardingFlow";
import { Button, Callout, Card, Spinner, StepHeader } from "@/components/onboarding/primitives";
import { PaymentStep } from "@/components/onboarding/steps/PaymentStep";
import { Web3Provider } from "@/components/providers/Web3Provider";
import { PathChoice } from "@/components/start/PathChoice";
import { FormModeChoice } from "./FormModeChoice";
import {
  useCompaniesQuery,
  useCompanyQuery,
  usePublicConfigQuery,
  useWorldIdMeQuery,
} from "@/lib/api/hooks";
import {
  useGuardianResidenceQuery,
  useLegalBodyConfig,
  useLegalBodyOrderQuery,
  useLegalBodyOrdersQuery,
} from "@/lib/api/legalBodyHooks";
import type {
  Address,
  AuthSession,
  CompanyView,
  LegalBodyConfig,
  LegalBodyOrderView,
} from "@/lib/api/types";
import { arcTestnet } from "@/lib/chain";
import { RAIL_PREVIEW } from "@/lib/formation/railPreview";
import { agentWalletReadOf, type AgentWalletRead } from "@/lib/legalBody/agentWallet";
import {
  agreementReadAfterJump,
  sentenceOnArrival,
  withAgreementRead,
  withRefusedDraft,
  type CarriedSentence,
} from "@/lib/legalBody/agreement";
import { identityRegistryAbi } from "@/lib/legalBody/chain";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";
import {
  deriveLegalBodyPhase,
  selectLegalBodyThread,
  type LegalBodyDerivation,
  type LegalBodyPhase,
  type LegalBodyThreadRef,
} from "@/lib/legalBody/flow";
import {
  accessBannerLines,
  addressAfterContinue,
  anySignInRequired,
  arrivalGateView,
  bannerLines,
  gateViewAfterSignIn,
  identityBlocksGate,
  isSignInRequired,
  legalBodyDoor,
  legalBodyGate,
  ordersRefusedForWorldId,
  reviewBannerLines,
  signInStepState,
  type CodeRead,
  type GateView,
  type LegalBodyDoor,
} from "@/lib/legalBody/gates";
import { returnedFromCheck } from "@/lib/legalBody/identityCheck";
import { afterOrderRefused, linkScreen, type LinkSendBack } from "@/lib/legalBody/link";
import { closedSentence, noticeSentence } from "@/lib/legalBody/notice";
import { askFormModeBeforeGrant, resolvedFormMode } from "@/lib/legalBody/formMode";
import { pointerScreen } from "@/lib/legalBody/paste";
import { residenceBlocksGate, residenceDoorAhead } from "@/lib/legalBody/residence";
import { useWorldIdSkipped } from "@/lib/legalBody/worldIdSkip";
import {
  canJumpTo,
  phaseLabel,
  railCurrentOf,
  railDoneOf,
  railPhaseOf,
  showRail,
  visibleLegalBodyPhases,
  type LegalBodyRailPhase,
} from "@/lib/legalBody/phases";
import {
  arrivalAction,
  arrivalMemory,
  chooserRows,
  companyStepScreen,
  draftChoices,
  flowNowMs,
  identitySuggestionAfter,
  jumpMemoryPatch,
  liveIntent,
  memoryAfterClick,
  memoryAfterThread,
  startAnotherPatch,
  threadDoor,
  threadRefsOf,
  threadWithIntent,
  type IdentitySuggestionEvent,
} from "@/lib/legalBody/resume";
import {
  buildLegalBodyMemory,
  readLegalBodyMemory,
  writeLegalBodyMemory,
  type FormMode,
  type LegalBodyMemory,
  type StoredIntent,
} from "@/lib/legalBody/storage";
import { worldIdGateState, worldIdMeStatus } from "@/lib/legalBody/worldIdGate";
import { readPersistedOnboarding } from "@/lib/onboarding/storage";
import { START_COPY } from "@/lib/start/copy";
import { fullProductHref, pathCards, pathFacts, preselectedPath } from "@/lib/start/paths";
import { AccessBanner } from "./AccessBanner";
import { AgentWalletStep } from "./AgentWalletStep";
import { AgreementStep } from "./AgreementStep";
import { ClosedNotice } from "./ClosedNotice";
import { CompanyStep } from "./CompanyStep";
import { DoneStep, PotBesideTheFlow } from "./DoneStep";
import { FilingStep } from "./FilingStep";
import { Blank } from "./FlowFrame";
import { HumanStep } from "./HumanStep";
import { IdentityStep } from "./IdentityStep";
import { LegalBodyRail } from "./LegalBodyRail";
import { LinkStep } from "./LinkStep";
import { PasteLinkPanel } from "./PasteLinkPanel";
import { PastePointerPanel } from "./PastePointerPanel";
import { PointerStep } from "./PointerStep";
import { ReviewBanner } from "./ReviewBanner";
import { SandboxBanner } from "./SandboxBanner";
import { SignInStep } from "./SignInStep";
import { ThreadChooser } from "./ThreadChooser";

/**
 * The legal-body flow at `/legal-body`: a person gives an agent they already run, on an identity
 * they already hold, a legal body.
 *
 * The server decides where a person is, on every visit. After the deployment's door and the two
 * gates (a signed-in wallet that can be the guardian, a person the real-human check accepts), the
 * tenant's companies and orders and this browser's memory pick the thread
 * (`selectLegalBodyThread`), and the thread's company and order decide the phase
 * (`deriveLegalBodyPhase`). Every decision is a pure function in `src/lib/legalBody`; this file
 * reads, calls them, and renders their answers. Among its reads is the registry's answer for a
 * draft's identity (`getAgentWallet`): no link is offered before the agent has a wallet of its
 * own.
 *
 * Nothing here writes to the server on its own: every write is a click's. The effects are three:
 * an address that names an order or a company (`?order=`, `?company=`, the agents page's links)
 * is taken once the gates are passed (`arrivalAction`), the memory it hands the flow
 * (`arrivalMemory`) written to the store, and the address cleaned; the memory's write once a
 * thread is on screen; and the scroll to the top when the screen changes.
 *
 * The identity check's provider sends the person back here (`?identityCheck=returned`) when the
 * check was started from this page: the session reads the flag as it mounts and holds the human
 * step, with the card's result, until its Continue (`arrivalGateView`), after the sign-in step
 * when the person had to sign in first (`gateViewAfterSignIn`); never the chooser or the thread
 * before it. The return is spent on that Continue, and only the flag leaves the address then, in
 * place (`addressAfterContinue`): an order or a company the address names is the arrival's.
 *
 * Three facts live in this visit's memory only, never in the store: that a draft's agreement was
 * read (so the draft moves on to the identity step, and a reload shows the agreement again); a
 * door's sentence carried back to the step it sends the person to; and the identity already
 * chosen on this visit, which the identity step offers first when the person comes back to it
 * (`identitySuggestionAfter`), so going back never invites a second registration. A "start
 * another" click is not one of them: it is the memory's `startAnother`, so a reload keeps it, and
 * it leaves the store once what it started exists (`intentSpent`).
 */

type AvailableConfig = Extract<LegalBodyConfig, { available: true }>;
type MemoryPatch = Partial<Omit<LegalBodyMemory, "tenant">>;

/** What the shell gives a step after the gates: the thread's facts, and the three ways a step
 *  reaches back into the shell (the memory, a new start, a refusal that means sign in). */
export type LegalBodyStepKit = {
  config: AvailableConfig;
  tenant: Address;
  derivation: LegalBodyDerivation;
  companyId: string | null;
  orderId: string | null;
  company: CompanyView | null;
  order: LegalBodyOrderView | null;
  orders: LegalBodyOrderView[];
  /** A click's change to the memory (the owner choice, an identity, a new company or order). */
  remember: (patch: MemoryPatch) => void;
  /** A new order on this company, or a new declaration. */
  startAnother: (kind: "new_order" | "new_company") => void;
  /** For a failed request: true when it meant "sign in" and the flow went there. */
  routeSignIn: (e: unknown) => boolean;
  /** Which company door this thread is on. */
  door: "declare" | "form";
  /** Simplified or Pro on the form door; Pro on the declare door and until a pick. */
  formMode?: FormMode;
  /** The registry's answer for the draft's identity (`getAgentWallet`), as last read: null while
   *  it is being read, or when there is no identity yet. */
  agentWallet: AgentWalletRead | null;
  /** Reads the registry's answer again; the derivation decides from the new one. */
  refreshAgentWallet: () => Promise<void>;
};

const T = LEGAL_BODY_COPY.thread;
const NO_CODE: CodeRead = { status: "pending", data: undefined };
const NO_COMPANIES: CompanyView[] = [];
const NO_ORDERS: LegalBodyOrderView[] = [];

export function LegalBodyFlow() {
  return (
    <Web3Provider>
      <AuthProvider>
        <Suspense fallback={<Blank />}>
          <LegalBodyHydrated />
        </Suspense>
      </AuthProvider>
    </Web3Provider>
  );
}

const noSubscription = () => () => {};

/** The server renders the blank: the session and the memory live in this browser only. */
function LegalBodyHydrated() {
  const hydrated = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
  if (!hydrated) return <Blank />;
  return <LegalBodyFrame />;
}

/** The page under the hydration guard: the deployment's door, then the flow. Exported for its
 *  test. */
export function LegalBodyFrame() {
  const door = legalBodyDoor(useLegalBodyConfig());
  const { refetch } = usePublicConfigQuery();
  return (
    <FormationShell>
      {door.kind === "open" ? (
        <LegalBodyOpen config={door.config} />
      ) : (
        <DoorScreen door={door} onRetry={() => void refetch()} />
      )}
    </FormationShell>
  );
}

/** The flow before a session: the sign-in step alone. Once signed in, the session's own screen,
 *  remounted for each wallet so one wallet's memory never serves another. */
function LegalBodyOpen({ config }: { config: AvailableConfig }) {
  const { session } = useAuth();
  // Whether the person acted on the sign-in card here: if so, the sign-in step stays on screen
  // after the session appears, with its Continue.
  const [engaged, setEngaged] = useState(false);
  const [previewPhase, setPreviewPhase] = useState<LegalBodyRailPhase | null>(null);
  const [previewFormMode, setPreviewFormMode] = useState<FormMode | null>(null);
  const shown = RAIL_PREVIEW && previewPhase ? previewPhase : "signin";
  const { data: publicConfig } = usePublicConfigQuery();
  const previewDoor = config.formedDoor === "offered" || config.formedDoor === "cap_reached" ? "form" : "declare";
  const previewRemember = (patch: MemoryPatch) => {
    if (patch.formMode !== undefined) setPreviewFormMode(patch.formMode);
  };
  const previewMode = resolvedFormMode({
    door: previewDoor,
    formMode: previewFormMode,
    companyId: null,
  });

  if (!session) {
    return (
      <FlowLayout
        config={config}
        rail={showRail("signin", null)}
        current={shown}
        done={railDoneOf(visibleLegalBodyPhases(config, previewDoor), "signin", null)}
        onJump={(target) => {
          if (!RAIL_PREVIEW) return;
          setPreviewPhase(target === "signin" ? null : target);
        }}
        access={accessBannerLines({
          configRequired: config.accessListRequired === true,
          signedIn: false,
          access: null,
        })}
        signedIn={false}
        door={previewDoor}
      >
        {shown === "signin" ? (
          <SignInStep
            code={NO_CODE}
            expired={false}
            onEngage={() => setEngaged(true)}
            onContinue={() => {}}
            onRetryCheck={() => {}}
          />
        ) : shown === "human" ? (
          <HumanStep
            onEngage={() => {}}
            onContinue={() => setPreviewPhase(null)}
            onBack={() => setPreviewPhase(null)}
            returnPath="/legal-body"
          />
        ) : (
          legalBodyPhaseScreen({
            derivation: previewDerivation(shown),
            kit: previewKit(config, shown, previewRemember, previewMode === "ask" ? "pro" : previewMode),
            publicConfig,
            memory: buildLegalBodyMemory({
              tenant: PREVIEW_TENANT,
              door: previewDoor,
              formMode: previewFormMode,
            }),
            companies: [],
            orders: [],
            company: null,
            door: previewDoor,
            choices: { ownerChoice: null, agentId: shown === "wallet" || shown === "link" ? "0" : null },
            router: { push: () => {} },
            companyQuery: { refetch: () => {} },
            companiesQuery: { refetch: () => {} },
            jump: () => {},
            startAnother: () => {},
            remember: previewRemember,
            agreementRead: () => {},
            backToCompany: () => {},
            refusedDraftIds: [],
            identitySuggestion: null,
            noteIdentity: () => {},
            sendBack: async () => {},
            preview: true,
          })
        )}
      </FlowLayout>
    );
  }
  return (
    <LegalBodySession
      key={session.address.toLowerCase()}
      config={config}
      session={session}
      engaged={engaged}
    />
  );
}

function LegalBodySession({
  config,
  session,
  engaged,
}: {
  config: AvailableConfig;
  session: AuthSession;
  engaged: boolean;
}) {
  const tenant = session.address;
  const token = session.token;
  const router = useRouter();
  const searchParams = useSearchParams();
  // The whole public config: the choice of paths in front of a new company reads its cards and
  // facts from it.
  const { data: publicConfig } = usePublicConfigQuery();

  // Whether the provider sent the person back here from the identity check: read once, as this
  // session mounts, which is after sign-in, so a tab that had no session still has it. Spent on
  // the human step's Continue, with the flag in the address, so a later sign-in (a step's refusal
  // that means sign in) goes back to the thread, not to the human step.
  const [returned, setReturned] = useState(() => returnedFromCheck(searchParams));
  const [view, setView] = useState<GateView>(() => arrivalGateView({ engaged, returned }));
  const [previewPhase, setPreviewPhase] = useState<LegalBodyRailPhase | null>(null);
  const [previewFor, setPreviewFor] = useState<LegalBodyRailPhase | null>(null);
  const [previewFormMode, setPreviewFormMode] = useState<FormMode | null>(null);
  // The token a step's request was refused under: that session is over, whatever it still says.
  const [refusedToken, setRefusedToken] = useState<string | null>(null);
  // An order or a company named in the address, read as this session mounts: the memory it hands
  // the flow, or null when the address names nothing that is a handle. The store and the address
  // are left alone until the gates are passed (`arrivalAction`).
  const [fromAddress] = useState<LegalBodyMemory | null>(() =>
    arrivalMemory(tenant, readLegalBodyMemory(tenant), {
      order: searchParams.get("order"),
      company: searchParams.get("company"),
    }),
  );
  const named = searchParams.has("order") || searchParams.has("company");
  // Whether this mount took the address: it is taken at most once.
  const arrivalTaken = useRef(false);
  // This visit's snapshot of the memory. The store is written once a thread is on screen; the
  // snapshot changes only on a click, so a closed order stays on screen for this visit.
  const [memory, setMemory] = useState<LegalBodyMemory | null>(
    () => fromAddress ?? readLegalBodyMemory(tenant),
  );
  // A "start another" click, until what it starts exists: the memory's, so a reload keeps it.
  const intent = memory?.startAnother ?? null;
  const [mountedAt] = useState(() => Date.now());
  // The draft whose agreement was read on this visit: in memory only, so a reload shows it again.
  const [agreementReadFor, setAgreementReadFor] = useState<string | null>(null);
  // A door's sentence for the step it sends the person back to, until the next click that moves
  // the thread.
  const [carried, setCarried] = useState<CarriedSentence | null>(null);
  // The drafts the link door refused on this visit: none is offered again as a draft to continue.
  const [refusedDraftIds, setRefusedDraftIds] = useState<readonly string[]>([]);
  // The identity already chosen on this visit, offered first on the identity step: in memory only.
  const [identitySuggestion, setIdentitySuggestion] = useState<string | null>(null);

  // Reads only.
  const code = useBytecode({ address: tenant, chainId: arcTestnet.id });
  const meQuery = useWorldIdMeQuery();
  const residenceQuery = useGuardianResidenceQuery();
  const companiesQuery = useCompaniesQuery();
  const ordersQuery = useLegalBodyOrdersQuery();
  const worldIdSkipped = useWorldIdSkipped(tenant);

  const companies = companiesQuery.data?.companies ?? NO_COMPANIES;
  const orders = ordersQuery.data?.orders ?? NO_ORDERS;
  // A skip lets the screens ahead open. The orders list still answers 403 until World ID is on
  // record, so that refusal is read as an empty list while the skip is on.
  const ordersHeldForSkip = worldIdSkipped && ordersRefusedForWorldId(ordersQuery.error);
  const listsRead =
    companiesQuery.data !== undefined &&
    (ordersQuery.data !== undefined || ordersHeldForSkip);
  const listNow = flowNowMs(mountedAt, [companiesQuery.dataUpdatedAt, ordersQuery.dataUpdatedAt]);

  const thread = listsRead
    ? threadWithIntent(
        selectLegalBodyThread({ companies, orders, stored: memory, nowMs: listNow }),
        intent,
        { companies, orders, nowMs: listNow, where: config },
      )
    : null;
  const refs = thread ? threadRefsOf(thread) : null;

  const companyQuery = useCompanyQuery(refs?.companyId);
  const orderQuery = useLegalBodyOrderQuery(refs?.orderId, { pollWhileReserved: true });

  const nowMs = flowNowMs(listNow, [companyQuery.dataUpdatedAt, orderQuery.dataUpdatedAt]);
  // The draft's local choices, for this thread's order only.
  const choices = thread ? draftChoices(memory, thread) : { ownerChoice: null, agentId: null };
  const company =
    companyQuery.data ?? companies.find((c) => c.companyId === refs?.companyId) ?? null;
  const order = orderQuery.data ?? orders.find((o) => o.id === refs?.orderId) ?? null;
  // The wallet the registry names for the draft's identity: the agent's own is asked for between
  // the identity and the link. Read while the order is a draft with an identity, and again only
  // on a click (`refreshAgentWallet`): never on focus, where a failed read would pull a person off
  // the link step.
  const walletReadOn = order?.state === "draft" && choices.agentId !== null;
  const agentWalletQuery = useReadContract({
    address: config.identityRegistry,
    abi: identityRegistryAbi,
    functionName: "getAgentWallet",
    // With no identity the read is disabled, so the 0 standing in for it is never read.
    args: [BigInt(choices.agentId ?? 0)],
    chainId: config.chainId,
    query: {
      enabled: walletReadOn,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
  });
  const agentWallet = choices.agentId === null ? null : agentWalletReadOf(agentWalletQuery);
  const derivation: LegalBodyDerivation | null =
    thread && thread.kind !== "chooser"
      ? withAgreementRead(
          deriveLegalBodyPhase({
            config,
            sessionAddress: tenant,
            nowMs,
            company,
            documents:
              config.environment === "production" ? (companyQuery.data?.documents ?? null) : null,
            orders,
            order,
            ...choices,
            agentWallet,
          }),
          { order, readFor: agreementReadFor },
        )
      : null;

  const expired =
    refusedToken === token ||
    anySignInRequired([
      meQuery.error,
      companiesQuery.error,
      ordersQuery.error,
      companyQuery.error,
      orderQuery.error,
    ]);
  const codeRead: CodeRead = { status: code.status, data: code.data };
  const signIn = signInStepState({ hasSession: true, attempt: null, expired, code: codeRead });
  const me = meQuery.data ?? null;
  const human = worldIdGateState({
    me,
    meStatus: worldIdMeStatus(me, meQuery.error),
    requireRealHuman: true,
    forceRequired: true,
  });
  const residenceStillAhead = residenceDoorAhead(listsRead, refs);
  const gate = legalBodyGate({
    signIn,
    human,
    view,
    // Where the Guardian lives is the identity step's first screen. While a door that reads it is
    // still ahead (no order placed on this thread yet), an answer the beta does not serve yet
    // holds the person on the human step, and so does an identity record that production requires
    // and that is not verified: the same doors read both. A thread that names an order is not
    // held: what exists stays usable, through a record that expired or was revoked. Until both
    // lists are read nothing holds, and the flow shows its own loading screen, so the step never
    // flashes, nor stays on a failed read, for a Guardian it would not hold.
    identityBlocks:
      listsRead &&
      residenceStillAhead &&
      (identityBlocksGate(me?.identity) || residenceBlocksGate(residenceQuery.data)),
    worldIdSkipped,
  });

  // The address's arrival, once the gates are passed, so the session really used takes it (a
  // stale wallet's session, cleared a moment later, never does): the arrival is written to the
  // store, then the address is cleaned so a reload or a later click never applies it again. The
  // write is needed because the thread's own write below compares with the snapshot, which
  // already holds the arrival; declared before it, so a thread on screen in the same render has the
  // last word. A parameter that names nothing writes nothing, and is cleaned all the same.
  useEffect(() => {
    const action = arrivalAction({
      gate,
      named,
      arrival: fromAddress,
      done: arrivalTaken.current,
    });
    if (action.write === null && !action.replace) return;
    arrivalTaken.current = true;
    if (action.write) writeLegalBodyMemory(action.write);
    if (action.replace) router.replace("/legal-body");
  }, [gate, named, fromAddress, router]);

  // The intent stays in the store while it is live; once what it started exists, the thread on
  // screen is the store's and the intent leaves it.
  const toStore =
    gate === "flow" && thread
      ? memoryAfterThread({
          tenant,
          stored: memory,
          thread,
          intent: liveIntent(intent, { companies, orders }),
        })
      : null;
  useStoredThread(toStore);

  const screen =
    gate !== "flow"
      ? gate
      : derivation
        ? `${derivation.phase}:${derivation.companyStep ?? ""}`
        : (thread?.kind ?? "loading");
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [screen, previewPhase]);

  /** A click's change to the memory: written to the store and to this visit's snapshot. A click
   *  that names the thread ends any intent. */
  function remember(patch: MemoryPatch) {
    const next = memoryAfterClick(tenant, toStore ?? memory, patch);
    writeLegalBodyMemory(next);
    setMemory(next);
    setCarried(null);
  }

  /** The registry's answer read again, a click's: the derivation decides from the new one. Never
   *  outside a draft with an identity, the only time the read is on. */
  async function refreshAgentWallet() {
    if (!walletReadOn) return;
    await agentWalletQuery.refetch();
  }

  /** A change to the identity the identity step offers again. Nothing is stored. */
  function noteIdentity(event: IdentitySuggestionEvent) {
    setIdentitySuggestion((current) => identitySuggestionAfter(event, current));
  }

  /** Continue on the agreement: this draft's agreement was read. Nothing is recorded. */
  function agreementRead(orderId: string) {
    setAgreementReadFor(orderId);
    setCarried(null);
  }

  /** The order door refused the company: read it again, and say the door's sentence on the
   *  company step if the derivation goes back there. */
  function backToCompany(sentence: string) {
    setCarried({ to: "company", sentence });
    if (refs?.companyId) void companyQuery.refetch();
    void companiesQuery.refetch();
  }

  /** For a step's failed request: a refusal that means "sign in" goes to the sign-in step, and its
   *  message is never shown. True when it did. */
  function routeSignIn(e: unknown): boolean {
    if (!isSignInRequired(e)) return false;
    setRefusedToken(token);
    setView("signin");
    return true;
  }

  const door = threadDoor(company, memory?.door ?? null);
  const phases = visibleLegalBodyPhases(config, door);
  const current = railCurrentOf(gate, derivation);
  // A live step change drops the preview. Done during render, so the rail never keeps a stale
  // screen after the thread moves, and the hooks rule against setState in an effect stays clean.
  if (previewFor !== current) {
    setPreviewFor(current);
    setPreviewPhase(null);
  }
  const shownCurrent = RAIL_PREVIEW && previewPhase ? previewPhase : current;

  function jump(target: LegalBodyRailPhase) {
    if (RAIL_PREVIEW) {
      setCarried(null);
      setPreviewPhase(target === current ? null : target);
      return;
    }
    if (!canJumpTo(phases, current, target)) return;
    setCarried(null);
    setAgreementReadFor((readFor) => agreementReadAfterJump(target, readFor));
    if (target === "signin" || target === "human") {
      setView(target);
      return;
    }
    // Back into the thread: only the local inputs change, then the derivation decides again. The
    // identity the jump clears is kept as the identity step's suggestion.
    noteIdentity({ kind: "jump", target, agentId: choices.agentId });
    const patch = jumpMemoryPatch(target);
    if (patch) remember(patch);
    setView(null);
  }

  function startAnother(kind: "new_order" | "new_company") {
    noteIdentity({ kind: "start_another" });
    // A closed order shown here is done with: this visit forgets it too.
    remember(startAnotherPatch(kind, { companyId: refs?.companyId ?? null, companies, orders }));
  }

  /** A link door's refusal sent the person elsewhere: go there, with the door's sentence. */
  async function sendBack(to: LinkSendBack, sentence: string) {
    switch (to) {
      case "agreement": {
        // The order read again decides: one that moved on (reserved from another tab, closed) is
        // shown where it now is; a draft that cannot be linked needs a new order, from the
        // agreement, and the refused draft is not offered there again.
        const refused = refs?.orderId ?? null;
        // Every refusal routed here is about the draft, never the identity: the new order offers
        // the draft's identity first. Both updates are functional, so the new order's clear comes
        // first and the re-offer after it.
        const kept = choices.agentId;
        const read = await orderQuery.refetch();
        if (afterOrderRefused(read.data) === "rederive") return;
        setRefusedDraftIds((ids) => withRefusedDraft(ids, refused));
        startAnother("new_order");
        noteIdentity({ kind: "new_order_for", agentId: kept });
        setCarried({ to: "agreement", sentence });
        return;
      }
      case "company":
        backToCompany(sentence);
        return;
      case "identity":
        remember({ agentId: null });
        setCarried({ to: "identity", sentence });
        return;
      case "wallet":
        // The identity names no wallet of the agent's own: the registry read again decides, and
        // the door's sentence waits on the wallet step.
        setCarried({ to: "wallet", sentence });
        await refreshAgentWallet();
        return;
      case "closed":
        // The order read again is closed: the sentence goes to the position a closed order maps to.
        setCarried({ to: railPhaseOf({ phase: "closed" }), sentence });
        return;
    }
  }

  const arrival = sentenceOnArrival(carried, current);

  function choose(ref: LegalBodyThreadRef) {
    remember({ companyId: ref.companyId, orderId: ref.kind === "order" ? ref.orderId : null });
  }

  function previewBody(phase: LegalBodyRailPhase): ReactNode {
    if (phase === "signin")
      return (
        <SignInStep
          code={codeRead}
          expired={expired}
          onEngage={() => setView("signin")}
          onContinue={() => setPreviewPhase(null)}
          onRetryCheck={() => void code.refetch()}
        />
      );
    if (phase === "human")
      return (
        <HumanStep
          residenceAhead={residenceStillAhead}
          onEngage={() => setView("human")}
          onContinue={() => setPreviewPhase(null)}
          onBack={() => setPreviewPhase("signin")}
          returnPath="/legal-body"
        />
      );
    const shownDerivation = previewDerivation(phase, derivation);
    const kit: LegalBodyStepKit = {
      config,
      tenant,
      derivation: shownDerivation,
      companyId: refs?.companyId ?? null,
      orderId: refs?.orderId ?? null,
      company,
      order,
      orders,
      remember: (patch) => {
        if (patch.formMode !== undefined) setPreviewFormMode(patch.formMode);
      },
      startAnother: () => {},
      routeSignIn,
      door,
      formMode: (() => {
        const mode = resolvedFormMode({
          door,
          formMode: previewFormMode ?? memory?.formMode ?? null,
          companyId: refs?.companyId ?? null,
        });
        return mode === "ask" ? "pro" : mode;
      })(),
      agentWallet,
      refreshAgentWallet,
    };
    return legalBodyPhaseScreen({
      derivation: shownDerivation,
      kit,
      publicConfig,
      memory: memory
        ? { ...memory, formMode: previewFormMode ?? memory.formMode }
        : buildLegalBodyMemory({ tenant, door, formMode: previewFormMode }),
      companies,
      orders,
      company,
      door,
      choices: {
        ...choices,
        agentId: choices.agentId ?? (phase === "wallet" || phase === "link" ? "0" : null),
      },
      router: { push: () => {} },
      companyQuery,
      companiesQuery,
      jump,
      startAnother: () => {},
      remember: (patch) => {
        if (patch.formMode !== undefined) setPreviewFormMode(patch.formMode);
      },
      agreementRead: () => {},
      backToCompany: () => {},
      refusedDraftIds,
      identitySuggestion,
      noteIdentity: () => {},
      sendBack: async () => {},
      preview: true,
    });
  }

  function body(): ReactNode {
    if (RAIL_PREVIEW && previewPhase) return previewBody(previewPhase);
    if (gate === "signin")
      return (
        <SignInStep
          code={codeRead}
          expired={expired}
          onEngage={() => setView("signin")}
          onContinue={() => setView(gateViewAfterSignIn(returned))}
          onRetryCheck={() => void code.refetch()}
        />
      );
    if (gate === "human")
      return (
        <HumanStep
          residenceAhead={residenceStillAhead}
          onEngage={() => setView("human")}
          onContinue={() => {
            // The return is spent here: the flag leaves the address in place, with no navigation
            // and no new history entry. An order or a company the address names stays, for the
            // arrival once the gates are passed.
            const address = addressAfterContinue({
              returned,
              path: "/legal-body",
              search: window.location.search,
            });
            if (address !== null) window.history.replaceState(null, "", address);
            setReturned(false);
            setView(null);
          }}
          onBack={() => setView("signin")}
          returnPath="/legal-body"
        />
      );

    if (!thread) {
      const failed = [companiesQuery.error, ordersHeldForSkip ? null : ordersQuery.error].some(
        (e) => e && !isSignInRequired(e),
      );
      return failed ? (
        <ThreadUnreadable
          onRetry={() => {
            void companiesQuery.refetch();
            void ordersQuery.refetch();
          }}
        />
      ) : (
        <ThreadLoading />
      );
    }
    if (thread.kind === "chooser")
      return <ThreadChooser rows={chooserRows(thread.threads, companies, orders)} onChoose={choose} />;
    if (!derivation) return null;

    const kit: LegalBodyStepKit = {
      config,
      tenant,
      derivation,
      companyId: refs?.companyId ?? null,
      orderId: refs?.orderId ?? null,
      company,
      order,
      orders,
      remember,
      startAnother,
      routeSignIn,
      door,
      formMode: (() => {
        const mode = resolvedFormMode({
          door,
          formMode: memory?.formMode ?? null,
          companyId: refs?.companyId ?? null,
        });
        return mode === "ask" ? "pro" : mode;
      })(),
      agentWallet,
      refreshAgentWallet,
    };
    return legalBodyPhaseScreen({
      derivation,
      kit,
      publicConfig,
      memory,
      companies,
      orders,
      company,
      door,
      choices,
      router,
      companyQuery,
      companiesQuery,
      jump,
      startAnother,
      remember,
      agreementRead,
      backToCompany,
      refusedDraftIds,
      identitySuggestion,
      noteIdentity,
      sendBack,
    });
  }

  return (
    <FlowLayout
      config={config}
      rail={showRail(gate, derivation)}
      current={shownCurrent}
      done={railDoneOf(phases, gate, derivation)}
      onJump={jump}
      access={accessBannerLines({
        configRequired: config.accessListRequired === true,
        signedIn: true,
        access: me?.access,
      })}
      door={door}
      review={reviewBannerLines(me?.review)}
      company={company}
      order={order}
      agentId={choices.agentId ?? order?.agentId ?? null}
      agentWallet={agentWallet}
      signedIn
    >
      {worldIdSkipped && gate === "flow" && (
        <Callout tone="warn" className="mb-6">
          {LEGAL_BODY_COPY.human.skipAhead}
        </Callout>
      )}
      {arrival && (
        <Callout tone="warn" className="mb-6">
          {arrival}
        </Callout>
      )}
      {body()}
    </FlowLayout>
  );
}


/** What the flow's one switch reads beside the derivation and the step kit: the session's own
 *  reads and the closures its steps call. */
export type LegalBodyPhaseScreenInput = {
  derivation: LegalBodyDerivation;
  kit: LegalBodyStepKit;
  publicConfig: ReturnType<typeof usePublicConfigQuery>["data"];
  memory: LegalBodyMemory | null;
  companies: readonly CompanyView[];
  orders: readonly LegalBodyOrderView[];
  company: CompanyView | null;
  door: LegalBodyStepKit["door"];
  choices: { ownerChoice: unknown; agentId: string | null };
  router: { push: (href: string) => void };
  companyQuery: { refetch: () => unknown };
  companiesQuery: { refetch: () => unknown };
  jump: (target: LegalBodyRailPhase) => void;
  startAnother: (kind: "new_order" | "new_company") => void;
  remember: (patch: MemoryPatch) => void;
  agreementRead: (orderId: string) => void;
  backToCompany: (sentence: string) => void;
  refusedDraftIds: readonly string[];
  identitySuggestion: string | null;
  noteIdentity: (event: IdentitySuggestionEvent) => void;
  sendBack: (to: LinkSendBack, sentence: string) => Promise<void>;
  /** A rail preview: missing facts still open the screen, and nothing is written. */
  preview?: boolean;
};

/**
 * The flow's one switch: the screen of the thread's phase, as `deriveLegalBodyPhase` decided it.
 * The session calls it with its own reads and closures; nothing here reads or writes anything.
 * Under a closed notice and under the pointer step, the pot of the order (`PotBesideTheFlow`,
 * Ruling R37): the exit card reaches every body R33 names, whatever phase it lands on.
 */
export function legalBodyPhaseScreen(input: LegalBodyPhaseScreenInput): ReactNode {
  const {
    derivation,
    kit,
    publicConfig,
    memory,
    companies,
    orders,
    company,
    door,
    choices,
    router,
    companyQuery,
    companiesQuery,
    jump,
    startAnother,
    remember,
    agreementRead,
    backToCompany,
    refusedDraftIds,
    identitySuggestion,
    noteIdentity,
    sendBack,
    preview = false,
  } = input;
  const { config } = kit;
  const label = LEGAL_BODY_COPY.rail.labels;
  switch (derivation.phase) {
    case "closed":
      // Ruling R37: under the notice, the pot of a body closed here (another deployment on this
      // chain, replaced, superseded): its exit card, or its take off, when it has one.
      return (
        <>
          <ClosedNotice
            sentence={closedSentence(derivation.notice, config.environment)}
            onWayOut={startAnother}
          />
          <PotBesideTheFlow key={"pot:" + (kit.orderId ?? "none")} kit={kit} />
        </>
      );
    case "payment":
      return (
        <PaymentStep
          eyebrow={label.payment}
          companyId={kit.companyId}
          onBack={door === "form" ? () => jump("company") : undefined}
          onComplete={() => {
            void companyQuery.refetch();
            void companiesQuery.refetch();
          }}
        />
      );
    case "filing":
      return <FilingStep key={kit.companyId ?? "filing"} kit={kit} />;
    case "company": {
      // In front of a new company with no door chosen, the choice of paths, in place: a door
      // picked here is remembered, the full product opens the wizard. `companyStepScreen`
      // decides, closed doors included; this renders its answer.
      const cards = pathCards(publicConfig).filter((card) => card.id !== "full");
      const opening = companyStepScreen({
        companyId: kit.companyId,
        company,
        companyStep: derivation.companyStep,
        door: memory?.door ?? null,
        cards,
        declarations: config.declarations === true,
      });
      if (opening === "choice")
        return (
          <PathChoice
            cards={cards}
            initial={preselectedPath(cards, null)}
            facts={pathFacts(publicConfig)}
            back={
              companies.length > 0 || orders.length > 0
                ? { href: "/agents", label: START_COPY.backToAgents }
                : undefined
            }
            onContinue={(path) => {
              if (path === "full") router.push(fullProductHref(readPersistedOnboarding()));
              else remember({ door: path });
            }}
          />
        );
      if (opening === "closed")
        return <StepPlaceholder kit={kit} sentence={LEGAL_BODY_COPY.company.declarationsOff} />;
      const mode = resolvedFormMode({
        door,
        formMode: memory?.formMode ?? null,
        companyId: kit.companyId,
      });
      if (mode === "ask")
        return (
          <FormModeChoice
            initial={null}
            onContinue={(formMode) => remember({ formMode })}
          />
        );
      return (
        // One form per thread: a new declaration never inherits another thread's typing.
        <CompanyStep key={kit.companyId ?? "new"} kit={{ ...kit, formMode: mode }} />
      );
    }
    case "agreement":
      // A company already formed, with no pick and no order yet: ask Simplified or Pro before
      // the grant. A thread that already placed an order keeps the full forms.
      if (
        askFormModeBeforeGrant({
          door,
          formMode: memory?.formMode ?? null,
          orderId: kit.orderId,
        })
      )
        return (
          <FormModeChoice
            initial={null}
            onContinue={(formMode) => remember({ formMode })}
          />
        );
      return (
        // One step per company: a placed order is held across the moment the list names it.
        <AgreementStep
          key={`${kit.companyId ?? "none"}:${kit.formMode ?? "pro"}`}
          kit={kit}
          onRead={agreementRead}
          onBackToCompany={backToCompany}
          refusedDraftIds={refusedDraftIds}
        />
      );
    case "identity":
      // One step per order: a new order never inherits another's typing or reads. The identity
      // already chosen on this visit is offered first.
      return (
        <IdentityStep
          key={kit.orderId ?? "none"}
          kit={kit}
          suggestedAgentId={identitySuggestion}
          onIdentity={noteIdentity}
        />
      );
    case "wallet":
      // One step per order: a click's state never carries over to another order. The registry's
      // answer, read again after the transaction, moves the flow on to the link.
      if (choices.agentId === null) {
        if (!preview) return <StepPlaceholder kit={kit} />;
        return (
          <AgentWalletStep
            key={kit.orderId ?? "none"}
            kit={kit}
            agentId="0"
            onSwitchToPro={kit.formMode === "simplified" ? () => kit.remember({ formMode: "pro" }) : undefined}
          />
        );
      }
      return (
        <AgentWalletStep
          key={kit.orderId ?? "none"}
          kit={kit}
          agentId={choices.agentId}
          onSwitchToPro={kit.formMode === "simplified" ? () => kit.remember({ formMode: "pro" }) : undefined}
        />
      );
    case "link":
      // One step per order: a click's state never carries over to another order. Another key
      // signs on its own panel, which never opens this browser's wallet.
      if (linkScreen(derivation) === "paste")
        return (
          <PasteLinkPanel
            key={kit.orderId ?? "none"}
            kit={kit}
            agentId={choices.agentId}
            onSendBack={(to, sentence) => void sendBack(to, sentence)}
          />
        );
      return (
        <LinkStep
          key={kit.orderId ?? "none"}
          kit={kit}
          agentId={choices.agentId}
          onSendBack={(to, sentence) => void sendBack(to, sentence)}
        />
      );
    case "pointer":
      // One step per order. Another key sends the pointer on its own panel, which never opens
      // this browser's wallet; this wallet writes it on its own step. Under it (Ruling R37), the
      // pot of a body whose pointer was cleared: its exit card, or its take off, when it has one.
      return (
        <>
          {!kit.order ? (
            preview ? (
              <div>
                <StepHeader
                  eyebrow={label.pointer}
                  title={LEGAL_BODY_COPY.pointer.title}
                />
              </div>
            ) : (
              <StepPlaceholder kit={kit} />
            )
          ) : pointerScreen(derivation) === "paste" ? (
            <PastePointerPanel key={kit.orderId ?? "none"} kit={kit} />
          ) : (
            <PointerStep key={kit.orderId ?? "none"} kit={kit} />
          )}
          <PotBesideTheFlow key={"pot:" + (kit.orderId ?? "none")} kit={kit} />
        </>
      );
    case "done":
      // One page per order: the public read is keyed by the order's identity.
      return <DoneStep key={kit.orderId ?? "none"} kit={kit} />;
    default:
      return <StepPlaceholder kit={kit} />;
  }
}

/**
 * The memory's write, once a thread is on screen: the one effect besides the address's arrival and
 * the scroll. It writes only what `memoryAfterThread` says has changed, from the values themselves,
 * so a re-render with the same thread writes nothing. It runs after the arrival's write, so a
 * thread on screen in the same render has the last word.
 */
function useStoredThread(next: LegalBodyMemory | null) {
  const tenant = next?.tenant ?? null;
  const companyId = next?.companyId ?? null;
  const orderId = next?.orderId ?? null;
  const ownerChoice = next?.ownerChoice ?? null;
  const agentId = next?.agentId ?? null;
  const door = next?.door ?? null;
  const formMode = next?.formMode ?? null;
  // The intent by its value: a re-render that rebuilds the same intent writes nothing.
  const startAnother = next?.startAnother ? JSON.stringify(next.startAnother) : null;
  useEffect(() => {
    if (tenant === null) return;
    writeLegalBodyMemory({
      tenant,
      companyId,
      orderId,
      ownerChoice,
      agentId,
      door,
      formMode,
      startAnother: startAnother === null ? null : (JSON.parse(startAnother) as StoredIntent),
    });
  }, [
    tenant,
    companyId,
    orderId,
    ownerChoice,
    agentId,
    door,
    formMode,
    startAnother,
  ]);
}

/* ── The frame ─────────────────────────────────────────────────────────────────────────────── */

const PREVIEW_TENANT = "0x0000000000000000000000000000000000000001" as Address;

function previewDerivation(
  phase: LegalBodyRailPhase,
  live: LegalBodyDerivation | null = null,
): LegalBodyDerivation {
  const threadPhase: LegalBodyPhase = phase === "signin" || phase === "human" ? "company" : phase;
  return {
    phase: threadPhase,
    branch: live?.branch ?? "browser",
    walletStep: threadPhase === "wallet" ? (live?.walletStep ?? "needed") : live?.walletStep,
    companyStep: threadPhase === "company" ? (live?.companyStep ?? "form") : live?.companyStep,
    notice: live?.notice,
  };
}

function previewKit(
  config: AvailableConfig,
  phase: LegalBodyRailPhase,
  remember: (patch: MemoryPatch) => void = () => {},
  formMode: FormMode = "pro",
): LegalBodyStepKit {
  return {
    config,
    tenant: PREVIEW_TENANT,
    derivation: previewDerivation(phase),
    companyId: null,
    orderId: null,
    company: null,
    order: null,
    orders: [],
    remember,
    startAnother: () => {},
    routeSignIn: () => false,
    door: config.formedDoor === "offered" || config.formedDoor === "cap_reached" ? "form" : "declare",
    formMode,
    agentWallet: null,
    refreshAgentWallet: async () => {},
  };
}

function FlowLayout({
  config,
  rail,
  current,
  done,
  onJump,
  access,
  door = "declare",
  review,
  company = null,
  order = null,
  agentId = null,
  agentWallet = null,
  signedIn = false,
  children,
}: {
  config: AvailableConfig;
  /** `showRail`'s answer: a closed order's terminal notice shows no rail. */
  rail: boolean;
  current: LegalBodyRailPhase;
  /** `railDoneOf`'s answer: a closed order ticks the gates only, the done page itself too. */
  done: Record<string, boolean>;
  onJump: (phase: LegalBodyRailPhase) => void;
  /** `accessBannerLines`' answer: the before-sign-in line, or the sentence for an account the
   *  deployment's access list does not hold; none otherwise. */
  access?: string[];
  door?: "declare" | "form";
  /** `reviewBannerLines`' answer for the account: none while signed out or with no hold open. */
  review?: string[];
  company?: CompanyView | null;
  order?: LegalBodyOrderView | null;
  agentId?: string | null;
  agentWallet?: AgentWalletRead | null;
  signedIn?: boolean;
  children: ReactNode;
}) {
  const phases = visibleLegalBodyPhases(config, door ?? "declare");
  const banners = (
    <div className="fbanners">
      <SandboxBanner lines={bannerLines(config)} />
      <AccessBanner lines={access ?? []} />
      <ReviewBanner lines={review ?? []} />
    </div>
  );
  const step = (
    <div className="fcard">
      <div key={current} className="anim-line" style={{ animationDuration: "0.4s" }}>
        {children}
      </div>
    </div>
  );
  if (!rail) {
    return (
      <main className="fwrap fwrap-plain">
        {banners}
        {step}
      </main>
    );
  }
  return (
    <main className="fwrap">
      {banners}
      <LegalBodyRail phases={phases} current={current} done={done} onJump={onJump} />
      {step}
      <FormationSummary
        company={company}
        order={order}
        agentId={agentId}
        agentWallet={agentWallet}
        signedIn={signedIn}
        current={current}
        paymentRequired={config.paymentRequired}
      />
    </main>
  );
}

function DoorScreen({
  door,
  onRetry,
}: {
  door: Exclude<LegalBodyDoor, { kind: "open" }>;
  onRetry: () => void;
}) {
  if (door.kind === "loading") return <main className="min-h-[60vh]" aria-busy />;
  return (
    <main className="fwrap fwrap-plain">
      <div className="fcard">
        <p className="text-[14px] leading-[1.6] text-ink">{door.sentence}</p>
      </div>
      <StepNav>
        {door.kind === "error" ? (
          <Button onClick={onRetry}>{LEGAL_BODY_COPY.door.retry}</Button>
        ) : (
          <Link
            href="/"
            className="rounded-full border hairline-strong px-4 py-2 text-[12.5px] text-muted transition-colors hover:bg-paper-2 hover:text-ink"
          >
            {LEGAL_BODY_COPY.door.home}
          </Link>
        )}
      </StepNav>
    </main>
  );
}

function ThreadLoading() {
  return (
    <div className="flex items-center gap-2 py-8 text-[13px] text-muted">
      <Spinner className="h-3.5 w-3.5" /> {T.loading}
    </div>
  );
}

function ThreadUnreadable({ onRetry }: { onRetry: () => void }) {
  return (
    <div>
      <Callout tone="warn">{T.unreadable}</Callout>
      <StepNav>
        <Button onClick={onRetry}>{T.retry}</Button>
      </StepNav>
    </div>
  );
}

/** A step this page does not render yet: its name, the derivation's notice, and one sentence. */
function StepPlaceholder({
  kit,
  sentence = T.placeholder,
}: {
  kit: LegalBodyStepKit;
  sentence?: string;
}) {
  const eyebrow = phaseLabel(railPhaseOf(kit.derivation));
  const notice = kit.derivation.notice
    ? noticeSentence(kit.derivation.notice, kit.config.environment)
    : null;
  return (
    <div>
      <StepHeader eyebrow={eyebrow} title={eyebrow} />
      {notice && (
        <Callout tone="warn" title={notice.title} className="mb-6">
          {notice.body}
        </Callout>
      )}
      <Card className="p-6">
        <p className="text-[13.5px] leading-[1.6] text-muted">{sentence}</p>
      </Card>
    </div>
  );
}
