"use client";

import dynamic from "next/dynamic";
import { useCallback, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccessBanner } from "@/components/legalBody/AccessBanner";
import { Button, Callout, Card, Spinner } from "@/components/onboarding/primitives";
import { useAuth } from "@/components/onboarding/AuthProvider";
import { usePublicConfigQuery } from "@/lib/api/hooks";
import { accessBannerLines, accessListOn } from "@/lib/legalBody/gates";
import { authPanelState } from "./authPanel";
import { shortenErr } from "@/lib/errors";

/** DiceBear's portrait package breaks the server bundle, same as the agent face. */
const PeekingVoxel = dynamic(
  () => import("@/components/agents/PeekingVoxel").then((mod) => mod.PeekingVoxel),
  { ssr: false },
);

export function RequireAuth({ children }: { children: ReactNode }) {
  const { session } = useAuth();

  // Session lives in sessionStorage; the server always sees "logged out". So the server and the
  // hydration pass render the loading state, and the branch below is taken only once the client
  // has hydrated: false on the server and while hydrating, true from the first client render
  // after that, with nothing to subscribe to. Branching earlier would show a signed-in guardian
  // the sign-in panel until hydration caught up.
  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  if (!hydrated) {
    return <LoadingState />;
  }

  if (session) return <>{children}</>;

  return <SignInWall />;
}

/**
 * The sign-in wall, once hydrated and with no session. Exported for its test. Where the
 * deployment's access list is on, the line before sign-in sits above the card, as on the flow and
 * the start: which wallet to sign in with.
 */
export function SignInWall() {
  const { isConnected, isConnecting, isLoggingIn, connectWallet, login } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const { data: config } = usePublicConfigQuery();
  const access = accessBannerLines({
    configRequired: accessListOn(config?.legalBodies),
    signedIn: false,
    access: null,
  });

  const panel = authPanelState({ isConnected, isConnecting, isLoggingIn });

  // Every rejection on this surface used to be discarded by `void connectWallet()`: a rejected
  // request, a locked wallet, a wallet already mid-connect (-32002), a SIWE verify that failed —
  // all of them left the button exactly as it was and printed an unhandled rejection to a console
  // nobody had open. The wizard's own connect has always caught and shown these
  // (`WelcomeStep.handleConnect`), which is why the same wallet appeared to work there and to be
  // dead here.
  const run = useCallback(
    async (action: () => Promise<void>, fallback: string) => {
      setError(null);
      try {
        await action();
      } catch (e) {
        setError(e instanceof Error ? shortenErr(e.message) : fallback);
      }
    },
    [],
  );

  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-5 py-24">
      {access.length > 0 && (
        // Clear of the face that peeks over the card's top edge (`.voxel-peek`, 4.35rem tall).
        <div className="w-full max-w-md pb-10">
          <AccessBanner lines={access} />
        </div>
      )}
      <div className="relative z-10 w-full max-w-md">
        <PeekingVoxel />
        <Card className="relative z-10 w-full p-6 text-center">
          <h1 className="text-[22px] font-medium text-ink">Sign in to continue</h1>
          <p className="mt-2 text-[13px] leading-relaxed text-muted">
            Connect the wallet you use as guardian. A first sign-in opens your account.
          </p>
          <div className="mt-6 flex flex-col gap-3">
            <Button
              onClick={() =>
                void (panel.action === "connect"
                  ? run(connectWallet, "Wallet connection failed.")
                  : run(login, "Sign-in failed."))
              }
              loading={panel.pending}
            >
              {panel.label}
            </Button>
            {error ? (
              <Callout tone="warn" title="Something went wrong" className="text-left">
                {error}
              </Callout>
            ) : null}
          </div>
        </Card>
      </div>
    </div>
  );
}

export function LoadingState({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-24 text-[13px] text-muted">
      <Spinner className="h-4 w-4 text-accent-soft" />
      {label}
    </div>
  );
}
