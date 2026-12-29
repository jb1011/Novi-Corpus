"use client";

import { Suspense, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useBytecode } from "wagmi";
import { FormationRail } from "@/components/formation/FormationRail";
import { FormationShell } from "@/components/formation/FormationShell";
import { FormationSummary } from "@/components/formation/FormationSummary";
import { AccessBanner } from "@/components/legalBody/AccessBanner";
import { Blank } from "@/components/legalBody/FlowFrame";
import { HumanStep } from "@/components/legalBody/HumanStep";
import { ReviewBanner } from "@/components/legalBody/ReviewBanner";
import { SignInStep } from "@/components/legalBody/SignInStep";
import { AuthProvider, useAuth } from "@/components/onboarding/AuthProvider";
import { StepNav } from "@/components/onboarding/OnboardingFlow";
import { Button, Callout } from "@/components/onboarding/primitives";
import { Web3Provider } from "@/components/providers/Web3Provider";
import { useCompaniesQuery, usePublicConfigQuery, useWorldIdMeQuery } from "@/lib/api/hooks";
import type { AuthSession, PublicConfig } from "@/lib/api/types";
import { arcTestnet } from "@/lib/chain";
import {
  accessBannerLines,
  accessListOn,
  addressAfterContinue,
  anySignInRequired,
  arrivalGateView,
  gateViewAfterSignIn,
  identityBlocksGate,
  legalBodyGate,
  reviewBannerLines,
  signInStepState,
  type CodeRead,
  type GateView,
} from "@/lib/legalBody/gates";
import { returnedFromCheck } from "@/lib/legalBody/identityCheck";
import { readLegalBodyMemory, writeLegalBodyMemory } from "@/lib/legalBody/storage";
import { RAIL_PREVIEW } from "@/lib/formation/railPreview";
import { LEGAL_BODY_COPY } from "@/lib/legalBody/copy";
import { worldIdGateState, worldIdMeStatus } from "@/lib/legalBody/worldIdGate";
import { useWorldIdSkipped } from "@/lib/legalBody/worldIdSkip";
import { readPersistedOnboarding } from "@/lib/onboarding/storage";
import { START_COPY } from "@/lib/start/copy";
import {
  fullProductHref,
  parsePathParam,
  pathFacts,
  preselectedPath,
  startContinue,
  startDestination,
  type PathCard,
  type PathId,
} from "@/lib/start/paths";
import { PathChoice } from "./PathChoice";

/**
 * The start at `/start`: the one way in. Sign in with a wallet, pass the World ID check, then
 * choose a path.
 *
 * The deployment's config decides first (`startDestination`): which cards there are, or that there
 * is nothing to choose. Then the legal-body flow's two gates, composed from the same pure
 * functions `/legal-body` uses, so a person who passes them here passes them there. Where the
 * full product is offered, a gate that stops a legal body shows one link past it
 * (`escapeToFullProduct`).
 *
 * Where the deployment's access list is on, one line sits above every screen here, as above the
 * flow and the agent pages (`accessBannerLines`): before sign-in, which wallet to sign in with; once
 * signed in, for an account the list does not hold, the sentence the server's doors answer. The
 * human step then offers that account no verification, and the line says why.
 *
 * The choice hands over and leaves (`startContinue`): a legal-body path writes the per-account
 * memory (`newCompanyHandover`, which knows the companies there are at the click) and opens
 * `/legal-body`; the full product opens the wizard. `?path=` only picks which card opens
 * selected, among the cards there are. Nothing here writes to the server.
 *
 * Once signed in, an account under review sees one line above every screen here, as above the
 * flow and the agent pages (`reviewBannerLines`, from the same read of `/me`), under the access
 * list's line when both show. Signed out, there is no review line: the review state needs a session.
 *
 * The identity check's provider sends the person back here (`?identityCheck=returned`) when the
 * check was started from this page: the session reads the flag as it mounts and holds the human
 * step, with the card's result, until its Continue (`arrivalGateView`), after the sign-in step
 * when the person had to sign in first (`gateViewAfterSignIn`). The return is spent on that
 * Continue, and the flag leaves the address then, in place, with no navigation
 * (`addressAfterContinue`): before it, a reload holds the human step again, which only shows the
 * result once more.
 */

const NO_CODE: CodeRead = { status: "pending", data: undefined };

type StartPhase = "signin" | "human" | "path";

const START_PHASES: { id: StartPhase; label: string }[] = [
  { id: "signin", label: LEGAL_BODY_COPY.rail.labels.signin },
  { id: "human", label: LEGAL_BODY_COPY.rail.labels.human },
  { id: "path", label: START_COPY.path },
];

function startPaymentRequired(config: PublicConfig | undefined): boolean {
  const bodies = config?.legalBodies;
  return bodies !== undefined && bodies.available === true && bodies.paymentRequired;
}

function StartFrame({
  current,
  signedIn,
  paymentRequired,
  onJump,
  banners,
  children,
}: {
  current: StartPhase;
  signedIn: boolean;
  paymentRequired: boolean;
  onJump: (phase: StartPhase) => void;
  banners: ReactNode;
  children: ReactNode;
}) {
  const done: Record<string, boolean> = {
    signin: current !== "signin",
    human: current === "path",
  };
  return (
    <main className="fwrap">
      <div className="fbanners">{banners}</div>
      <FormationRail
        phases={START_PHASES}
        current={current}
        done={done}
        onJump={onJump}
        heading={START_COPY.eyebrow}
        currentTag={LEGAL_BODY_COPY.rail.inProgress}
        preview={RAIL_PREVIEW}
      />
      <div className="fcard">{children}</div>
      <FormationSummary
        company={null}
        order={null}
        agentId={null}
        agentWallet={null}
        signedIn={signedIn}
        current={current}
        paymentRequired={paymentRequired}
      />
    </main>
  );
}

export function StartFlow() {
  return (
    <Web3Provider>
      <AuthProvider>
        <Suspense fallback={<Blank />}>
          <StartHydrated />
        </Suspense>
      </AuthProvider>
    </Web3Provider>
  );
}

const noSubscription = () => () => {};

/** The server renders the blank: the session and the memory live in this browser only. */
function StartHydrated() {
  const hydrated = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
  if (!hydrated) return <Blank />;
  return (
    <FormationShell>
      <StartDestination />
    </FormationShell>
  );
}

/** The page under the frame, as the deployment's config decides it. Exported for its test. */
export function StartDestination() {
  const { data, isError, refetch } = usePublicConfigQuery();
  const destination = startDestination({
    status: data ? "ready" : isError ? "error" : "loading",
    config: data,
  });
  switch (destination.kind) {
    case "loading":
      return <main className="min-h-[60vh]" aria-busy />;
    case "error":
      return (
        <StartNotice sentence={START_COPY.unreadable}>
          <Button onClick={() => void refetch()}>{START_COPY.retry}</Button>
        </StartNotice>
      );
    case "none":
      return (
        <StartNotice sentence={START_COPY.none}>
          <Link
            href="/"
            className="rounded-full border hairline-strong px-4 py-2 text-[12.5px] text-muted transition-colors hover:bg-paper-2 hover:text-ink"
          >
            {START_COPY.home}
          </Link>
        </StartNotice>
      );
    case "full_only":
      return <FullProductOnly />;
    case "choice":
      return <StartOpen cards={destination.cards} config={data} />;
  }
}

/** The start before a session: the sign-in step alone. Once signed in, the session's own screen,
 *  remounted for each wallet so one wallet's memory never serves another. */
function StartOpen({ cards, config }: { cards: PathCard[]; config: PublicConfig | undefined }) {
  const { session } = useAuth();
  // Whether the person acted on the sign-in card here: if so, the sign-in step stays on screen
  // after the session appears, with its Continue.
  const [engaged, setEngaged] = useState(false);
  const [preview, setPreview] = useState<StartPhase | null>(null);
  const shown = RAIL_PREVIEW && preview ? preview : "signin";

  if (!session) {
    return (
      <StartFrame
        current={shown}
        signedIn={false}
        paymentRequired={startPaymentRequired(config)}
        onJump={(phase) => {
          if (!RAIL_PREVIEW) return;
          setPreview(phase === "signin" ? null : phase);
        }}
        banners={
          <AccessBanner
            lines={accessBannerLines({
              configRequired: accessListOn(config?.legalBodies),
              signedIn: false,
              access: null,
            })}
          />
        }
      >
        {shown === "human" ? (
          <HumanStep
            onEngage={() => {}}
            onContinue={() => setPreview(null)}
            onBack={() => setPreview(null)}
            returnPath="/start"
          />
        ) : shown === "path" ? (
          <PathChoice
            cards={cards.filter((card) => card.id !== "full")}
            initial={null}
            facts={pathFacts(config)}
            busy={false}
            onContinue={() => {}}
          />
        ) : (
          <SignInStep
            code={NO_CODE}
            expired={false}
            onEngage={() => setEngaged(true)}
            onContinue={() => {}}
            onRetryCheck={() => {}}
          />
        )}
      </StartFrame>
    );
  }
  return (
    <StartSession
      key={session.address.toLowerCase()}
      cards={cards}
      config={config}
      session={session}
      engaged={engaged}
    />
  );
}

function StartSession({
  cards,
  config,
  session,
  engaged,
}: {
  cards: PathCard[];
  config: PublicConfig | undefined;
  session: AuthSession;
  engaged: boolean;
}) {
  const tenant = session.address;
  const router = useRouter();
  const searchParams = useSearchParams();
  const wanted = parsePathParam(searchParams.get("path"));
  // Whether the provider sent the person back here from the identity check: read once, as this
  // session mounts, which is after sign-in, so a tab that had no session still has it. Spent on
  // the human step's Continue, with the flag in the address, so a later sign-in (a session that
  // ended) goes back to the choice.
  const [returned, setReturned] = useState(() => returnedFromCheck(searchParams));
  const [view, setView] = useState<GateView>(() => arrivalGateView({ engaged, returned }));
  const [preview, setPreview] = useState<StartPhase | null>(null);

  // Reads only.
  const code = useBytecode({ address: tenant, chainId: arcTestnet.id });
  const meQuery = useWorldIdMeQuery();
  const companiesQuery = useCompaniesQuery();

  // The gate, from the legal-body flow's own decisions: what passes here passes on `/legal-body`.
  const expired = anySignInRequired([meQuery.error, companiesQuery.error]);
  const codeRead: CodeRead = { status: code.status, data: code.data };
  const signIn = signInStepState({ hasSession: true, attempt: null, expired, code: codeRead });
  const me = meQuery.data ?? null;
  const human = worldIdGateState({
    me,
    meStatus: worldIdMeStatus(me, meQuery.error),
    requireRealHuman: true,
    forceRequired: true,
  });
  const worldIdSkipped = useWorldIdSkipped(tenant);
  const gate = legalBodyGate({
    signIn,
    human,
    view,
    identityBlocks: identityBlocksGate(me?.identity),
    worldIdSkipped,
  });
  const legalCards = cards.filter((card) => card.id !== "full");
  const escape = false;
  // The access list's line, above whichever screen this returns, from the same read of `/me`.
  const accessLine = (
    <AccessBanner
      lines={accessBannerLines({
        configRequired: accessListOn(config?.legalBodies),
        signedIn: true,
        access: me?.access,
      })}
    />
  );

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [gate]);

  // The account's review line, above whichever screen this returns, from the same read of `/me`.
  const reviewLine = <ReviewBanner lines={reviewBannerLines(me?.review)} />;

  const companies = companiesQuery.data?.companies;

  /** Continue: `startContinue` decides. A legal-body path is handed over through the memory, with
   *  the companies there are at the click; the full product opens the wizard where it was left.
   *  Continue waits for the list (`busy`), so a null answer only guards a click the button
   *  refuses. */
  function choose(path: PathId) {
    const next = startContinue({
      path,
      tenant,
      stored: readLegalBodyMemory(tenant),
      companies,
      wizard: readPersistedOnboarding(),
    });
    if (next === null) return;
    if (next.write) writeLegalBodyMemory(next.write);
    router.push(next.href);
  }

  const paymentRequired = startPaymentRequired(config);
  const banners = (
    <>
      {accessLine}
      {reviewLine}
    </>
  );
  const livePhase: StartPhase = gate === "signin" ? "signin" : gate === "human" ? "human" : "path";
  const shownPhase = RAIL_PREVIEW && preview ? preview : livePhase;

  function jump(phase: StartPhase) {
    if (RAIL_PREVIEW) {
      setPreview(phase === livePhase ? null : phase);
      return;
    }
    if (phase === "signin" || phase === "human") setView(phase);
  }

  if (shownPhase === "signin")
    return (
      <StartFrame
        current={shownPhase}
        signedIn
        paymentRequired={paymentRequired}
        onJump={jump}
        banners={banners}
      >
        <SignInStep
          code={codeRead}
          expired={expired}
          onEngage={() => setView("signin")}
          onContinue={() => setView(gateViewAfterSignIn(returned))}
          onRetryCheck={() => void code.refetch()}
        />
        {escape && <EscapeLink />}
      </StartFrame>
    );
  if (shownPhase === "human")
    return (
      <StartFrame
        current={shownPhase}
        signedIn
        paymentRequired={paymentRequired}
        onJump={jump}
        banners={banners}
      >
        <HumanStep
          onEngage={() => setView("human")}
          onContinue={() => {
            // The return is spent here: the flag leaves the address in place, with no navigation
            // and no new history entry, and every other part of the query stays.
            const address = addressAfterContinue({
              returned,
              path: "/start",
              search: window.location.search,
            });
            if (address !== null) window.history.replaceState(null, "", address);
            setReturned(false);
            setView(null);
          }}
          onBack={() => setView("signin")}
          returnPath="/start"
        />
        {escape && <EscapeLink />}
      </StartFrame>
    );

  // A refusal that means "sign in" never gets here: it is the sign-in step's `expired`.
  if (shownPhase === "path" && !companies && companiesQuery.error && livePhase === "path")
    return (
      <StartFrame
        current="path"
        signedIn
        paymentRequired={paymentRequired}
        onJump={jump}
        banners={banners}
      >
        <Callout tone="warn">{START_COPY.companiesUnreadable}</Callout>
        <StepNav>
          <Button onClick={() => void companiesQuery.refetch()}>{START_COPY.retry}</Button>
        </StepNav>
      </StartFrame>
    );
  return (
    <StartFrame
      current={shownPhase}
      signedIn
      paymentRequired={paymentRequired}
      onJump={jump}
      banners={banners}
    >
      <PathChoice
        cards={legalCards}
        initial={preselectedPath(legalCards, wanted)}
        facts={pathFacts(config)}
        busy={!companies}
        onContinue={choose}
      />
    </StartFrame>
  );
}

/** The one muted sentence past a gate that stops a legal body, to the full product. */
function EscapeLink() {
  return (
    <p className="mt-6 text-[12.5px] leading-[1.6] text-muted">
      {START_COPY.escape.sentence}{" "}
      <Link
        href={fullProductHref(readPersistedOnboarding())}
        className="text-ink underline underline-offset-2"
      >
        {START_COPY.escape.link}
      </Link>
    </p>
  );
}

/** A deployment that offers the full product alone: the wizard, where it was left. */
function FullProductOnly() {
  const router = useRouter();
  useEffect(() => {
    router.replace(fullProductHref(readPersistedOnboarding()));
  }, [router]);
  return <main className="min-h-[60vh]" aria-busy />;
}

function StartNotice({ sentence, children }: { sentence: string; children: ReactNode }) {
  return (
    <main className="fwrap fwrap-plain">
      <div className="fcard">
        <p className="text-[14px] leading-[1.6] text-ink">{sentence}</p>
        <StepNav>{children}</StepNav>
      </div>
    </main>
  );
}
