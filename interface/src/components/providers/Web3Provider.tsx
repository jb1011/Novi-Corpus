"use client";

import { type ReactNode } from "react";
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider, createConfig, fallback, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { apiKeys } from "@/lib/api/keys";
import { arcTestnet } from "@/lib/chain";
import { holdAnswered } from "@/lib/legalBody/doorOutcome";

const arcFallbackRpc =
  process.env.NEXT_PUBLIC_ARC_RPC_FALLBACK ?? "https://arc-testnet.drpc.org";

const wagmiConfig = createConfig({
  chains: [arcTestnet],
  connectors: [injected()],
  transports: {
    // Ranked fallback: guardian actions (pause, funding) must survive a single RPC having a bad
    // day — during a live recording the primary blipped and every wallet write on the page died
    // with "RPC Request failed". The chain's configured URL stays first; drpc is the understudy.
    [arcTestnet.id]: fallback([http(), http(arcFallbackRpc)]),
  },
});

// Every door the site calls is a mutation, so one place hears them all: when a door answers with
// the account's hold, `/world-id/me` is read again, and the line above the page agrees with the
// door's sentence on the same page. Any other failure leaves the reads alone.
const queryClient: QueryClient = new QueryClient({
  mutationCache: new MutationCache({
    onError: (error) => {
      if (holdAnswered(error))
        void queryClient.invalidateQueries({ queryKey: [...apiKeys.all, "worldIdMe"] });
    },
  }),
});

export function Web3Provider({ children }: { children: ReactNode }) {
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}
