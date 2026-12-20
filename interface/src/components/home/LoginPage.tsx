"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { authPanelState } from "@/components/agents/authPanel";
import { AccessBanner } from "@/components/legalBody/AccessBanner";
import { useAuth } from "@/components/onboarding/AuthProvider";
import { usePublicConfigQuery } from "@/lib/api/hooks";
import { shortenErr } from "@/lib/errors";
import { accessBannerLines, accessListOn } from "@/lib/legalBody/gates";

export function LoginPage() {
  const router = useRouter();
  const { session, isConnected, isConnecting, isLoggingIn, connectWallet, login } = useAuth();
  const { data: config } = usePublicConfigQuery();
  const [error, setError] = useState<string | null>(null);
  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  useEffect(() => {
    if (hydrated && session) router.replace("/agents");
  }, [hydrated, session, router]);

  const access = accessBannerLines({
    configRequired: accessListOn(config?.legalBodies),
    signedIn: false,
    access: null,
  });
  const panel = authPanelState({ isConnected, isConnecting, isLoggingIn });

  const run = useCallback(async (action: () => Promise<void>, fallback: string) => {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? shortenErr(e.message) : fallback);
    }
  }, []);

  if (!hydrated || session) {
    return (
      <div className="login-wrap">
        <p className="login-wait">Loading…</p>
      </div>
    );
  }

  return (
    <div className="login-wrap">
      {access.length > 0 && (
        <div className="login-access">
          <AccessBanner lines={access} />
        </div>
      )}
      <div className="login-card">
        <h1>Sign in</h1>
        <p>Connect the wallet you use as guardian. A first sign in opens your account.</p>
        <button
          type="button"
          className="btn primary"
          disabled={panel.pending}
          onClick={() =>
            void (panel.action === "connect"
              ? run(connectWallet, "Wallet connection failed.")
              : run(login, "Sign in failed."))
          }
        >
          {panel.pending ? "Waiting for the wallet…" : panel.label}
        </button>
        {error ? <p className="login-error">{error}</p> : null}
      </div>
    </div>
  );
}
