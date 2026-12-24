"use client";

/**
 * The legal-body flow's hooks: thin wrappers over `legalBodyClient`.
 *
 * Authenticated keys are scoped by the session's token, like the companies hooks, so a sign-out
 * cannot leave one tenant's orders in another's cache; the token is the one `useAuthToken` reads,
 * for queries and mutations alike. A mutation without a session refuses before any request leaves
 * the browser: the flow renders the sign-in before any of its steps, and a hook here never opens a
 * sign-in prompt of its own.
 *
 * No hook here writes on mount. Every write is a mutation a click calls; the two decisions a hook
 * makes about time, the poll interval and whether the orders list is asked again after a failure,
 * are `orderPollInterval`'s and `retryRead`'s, pure functions with tests. The one exception is
 * outside this file: `useIdentityCheck` reads an open identity check back when its card mounts.
 */
import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { useConfig, usePublicClient, useWriteContract } from "wagmi";
import { getConnection } from "wagmi/actions";
import { arcTestnet } from "@/lib/chain";
import { readRecordUntilWallet, recordNamesWallet } from "@/lib/legalBody/agentWalletStep";
import { sendAllowedCall, type CallContext, type WriteRequest } from "@/lib/legalBody/chain";
import { sameAddress } from "@/lib/legalBody/flow";
import { stepLifetime } from "@/lib/legalBody/lifetime";
import {
  lastReadAtMs,
  noticePollInterval,
  orderPollInterval,
  presencePollInterval,
  retryRead,
} from "@/lib/legalBody/polling";
import { type PotAddresses, potAddresses } from "@/lib/legalBody/safePot";
import { type PotRaw, readPotRaw, readPotRawAfter } from "@/lib/legalBody/safePotRules";
import { getTransparency } from "./client";
import { useAuthToken, usePublicConfigQuery } from "./hooks";
import { apiKeys } from "./keys";
import {
  abandonCompany,
  abandonLegalBodyOrder,
  adoptOrder,
  adoptionMessage,
  createCustomerCompany,
  createLegalBodyOrder,
  declareGuardianResidence,
  declareOrderPot,
  getBinding,
  getGrantForm,
  getGrantSafety,
  getGuardianEmail,
  getGuardianResidence,
  getIdentityCheckSession,
  getLegalBodyAgreement,
  getLegalBodyByAgent,
  getLegalBodyOrder,
  getOrderGrant,
  getOrderPot,
  getPresenceCheck,
  grantRevocationMessage,
  listLegalBodyOrders,
  previewGrant,
  recordGuardianEmail,
  refreshBinding,
  requestGasSeed,
  requestLinkMessage,
  requestPresenceCheck,
  requestStatementMessage,
  revokeOrderGrant,
  startIdentityCheck,
  submitLink,
  syncIdentityCheck,
  takePotOffRecord,
  type PublicRead,
} from "./legalBodyClient";
import { ApiError } from "./types";
import type {
  Address,
  CustomerCompanyInput,
  CustomerStatementInput,
  GuardianNoticeEcho,
  GuardianResidenceDeclaration,
  Hex,
  LegalBodyByAgent,
  LegalBodyConfig,
  LinkTypedDataWire,
  OrderGrantView,
  OrderPotView,
} from "./types";

/** The token a mutation sends, or a refusal before any request: the flow signs in first. */
function requireToken(token: string | undefined): string {
  if (!token) throw new ApiError(401, { code: "unauthorized", message: "sign-in required" });
  return token;
}

/* ── Config ──────────────────────────────────────────────────────────────────────────────── */

/**
 * `/config.legalBodies`, from the one public config query. `ready` carries the deployment's answer;
 * a deployment that does not serve the field offers no legal-body door, which reads as
 * `{ available: false }`. A config already read stays `ready` through a failed retry.
 */
export function useLegalBodyConfig(): {
  status: "loading" | "error" | "ready";
  config: LegalBodyConfig | null;
} {
  const { data, isError } = usePublicConfigQuery();
  if (data) return { status: "ready", config: data.legalBodies ?? { available: false } };
  return { status: isError ? "error" : "loading", config: null };
}

/* ── Orders: reads ───────────────────────────────────────────────────────────────────────── */

/** The tenant's orders. A refusal (a 401, the 403 of an account the real-human check does not
 *  accept) is said at once, never retried (`retryRead`): "My agents" would otherwise wait seconds
 *  on a spinner for an answer it already has, and the flow on its way to the sign-in step. */
export function useLegalBodyOrdersQuery() {
  const token = useAuthToken();
  return useQuery({
    queryKey: apiKeys.legalBodyOrders(token ?? ""),
    queryFn: () => listLegalBodyOrders(token!),
    enabled: !!token,
    retry: retryRead,
  });
}

/** One order. With `pollWhileReserved`, it is read again every 5 s while it is `reserved`, and
 *  not at all in any other state. */
export function useLegalBodyOrderQuery(
  id: string | null | undefined,
  options: { pollWhileReserved: boolean },
) {
  const token = useAuthToken();
  const { pollWhileReserved } = options;
  return useQuery({
    queryKey: apiKeys.legalBodyOrder(token ?? "", id ?? ""),
    queryFn: () => getLegalBodyOrder(token!, id!),
    enabled: !!token && !!id,
    refetchInterval: (query) => {
      const order = query.state.data;
      return pollWhileReserved && order ? orderPollInterval(order.state) : false;
    },
  });
}

/** The order's frozen agreement: the same bytes for the life of the order, so read once. */
export function useLegalBodyAgreementQuery(id: string | null | undefined) {
  const token = useAuthToken();
  return useQuery({
    queryKey: apiKeys.legalBodyAgreement(token ?? "", id ?? ""),
    queryFn: () => getLegalBodyAgreement(token!, id!),
    enabled: !!token && !!id,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useLegalBodyBindingQuery(id: string | null | undefined) {
  const token = useAuthToken();
  return useQuery({
    queryKey: apiKeys.legalBodyBinding(token ?? "", id ?? ""),
    queryFn: () => getBinding(token!, id!),
    enabled: !!token && !!id,
  });
}

/* ── The company ─────────────────────────────────────────────────────────────────────────── */

/** The statement to sign. Writes nothing, so it invalidates nothing. */
export function useStatementMessageMutation() {
  const token = useAuthToken();
  return useMutation({
    mutationFn: (input: CustomerStatementInput) =>
      requestStatementMessage(requireToken(token), input),
  });
}

/** The company, from the signed statement. The flow reads the tenant's companies next, so the list
 *  is read again before the mutation settles. */
export function useCreateCustomerCompanyMutation() {
  const queryClient = useQueryClient();
  const token = useAuthToken();
  return useMutation({
    mutationFn: (input: CustomerCompanyInput) => createCustomerCompany(requireToken(token), input),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: apiKeys.companies(token ?? "") });
    },
  });
}

/** The adoption to sign; `echo` is the version of the Guardian's notice the agreement's answer
 *  carried, where it carried one. */
export function useAdoptionMessageMutation(orderId: string) {
  const token = useAuthToken();
  return useMutation({
    mutationFn: (echo?: GuardianNoticeEcho) => adoptionMessage(requireToken(token), orderId, echo),
  });
}

export function useAdoptOrderMutation(orderId: string) {
  const queryClient = useQueryClient();
  const token = useAuthToken();
  return useMutation({
    mutationFn: (body: { issuedAt: string; signature: Hex; guardianNoticeVersion?: string }) =>
      adoptOrder(requireToken(token), orderId, body),
    onSuccess: async () => {
      if (!token) return;
      await queryClient.invalidateQueries({ queryKey: apiKeys.legalBodyOrder(token, orderId) });
      await queryClient.invalidateQueries({ queryKey: apiKeys.legalBodyOrders(token) });
    },
  });
}

/* ── Where the Guardian lives ────────────────────────────────────────────────────────────── */

/**
 * `GET /guardian-residence`, for the signed-in account. Not retried by itself. A backend without
 * the door answers 404, and the step reads any failed read as not asked: it shows nothing, and the
 * doors still answer with their own sentences.
 */
export function useGuardianResidenceQuery() {
  const token = useAuthToken();
  return useQuery({
    queryKey: apiKeys.guardianResidence(token ?? ""),
    queryFn: () => getGuardianResidence(token as string),
    enabled: !!token,
    retry: false,
  });
}

/** One declaration, by a click. Read again once it settles, taken or refused: a refusal may say
 *  the words or the notice changed, and the gate reads the new answer. */
export function useDeclareGuardianResidenceMutation() {
  const queryClient = useQueryClient();
  const token = useAuthToken();
  return useMutation({
    mutationFn: (body: GuardianResidenceDeclaration) =>
      declareGuardianResidence(requireToken(token), body),
    onSettled: async () => {
      if (!token) return;
      await queryClient.invalidateQueries({ queryKey: apiKeys.guardianResidence(token) });
    },
  });
}

export function useAbandonCompanyMutation() {
  const queryClient = useQueryClient();
  const token = useAuthToken();
  return useMutation({
    mutationFn: (companyId: string) => abandonCompany(requireToken(token), companyId),
    onSuccess: async (_data, companyId) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: apiKeys.companies(token ?? "") }),
        queryClient.invalidateQueries({ queryKey: apiKeys.company(token ?? "", companyId) }),
      ]);
    },
  });
}

/* ── Orders: writes ──────────────────────────────────────────────────────────────────────── */

/** The order, with its grant where the agreement takes one: with none, no `grant` key is sent
 *  (`createLegalBodyOrder`). The list is read again once the order is placed. */
export function useCreateLegalBodyOrderMutation() {
  const queryClient = useQueryClient();
  const token = useAuthToken();
  return useMutation({
    mutationFn: ({ companyId, grant }: { companyId: string; grant?: Record<string, unknown> }) =>
      createLegalBodyOrder(requireToken(token), companyId, grant),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: apiKeys.legalBodyOrders(token ?? "") });
    },
  });
}

export function useAbandonLegalBodyOrderMutation(id: string) {
  const queryClient = useQueryClient();
  const token = useAuthToken();
  return useMutation({
    mutationFn: () => abandonLegalBodyOrder(requireToken(token), id),
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: apiKeys.legalBodyOrder(token ?? "", id) }),
        queryClient.invalidateQueries({ queryKey: apiKeys.legalBodyOrders(token ?? "") }),
      ]);
    },
  });
}

/** The link to sign. Writes nothing, so it invalidates nothing. */
export function useLinkMessageMutation(id: string) {
  const token = useAuthToken();
  return useMutation({
    mutationFn: (body: { agentId: string; ttlSeconds?: number }) =>
      requestLinkMessage(requireToken(token), id, body),
  });
}

/** Reads again everything a link or a refresh can move: the order, the list and the binding. */
function useInvalidateOrder(id: string) {
  const queryClient = useQueryClient();
  const token = useAuthToken();
  return useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: apiKeys.legalBodyOrder(token ?? "", id) }),
      queryClient.invalidateQueries({ queryKey: apiKeys.legalBodyOrders(token ?? "") }),
      queryClient.invalidateQueries({ queryKey: apiKeys.legalBodyBinding(token ?? "", id) }),
    ]);
  }, [queryClient, token, id]);
}

/**
 * The signed link. Resolves with the door's answer, a 422 refusal included (`linkSubmitOutcome`
 * reads it). Whatever the door answered, an error included, the order may have moved, so the
 * order, the list and the binding are read again before the mutation settles.
 */
export function useSubmitLinkMutation(id: string) {
  const token = useAuthToken();
  const invalidate = useInvalidateOrder(id);
  return useMutation({
    mutationFn: (body: { message: LinkTypedDataWire["message"]; signature: Hex }) =>
      submitLink(requireToken(token), id, body),
    onSettled: invalidate,
  });
}

/** One binding check now, a click's continuation after the pointer transaction (`refreshPlan`
 *  says when). Reads again what the link does. */
export function useRefreshBindingMutation(id: string) {
  const token = useAuthToken();
  const invalidate = useInvalidateOrder(id);
  return useMutation({
    mutationFn: () => refreshBinding(requireToken(token), id),
    onSettled: invalidate,
  });
}

/** A little native gas for the identity's owner. The order does not change, so nothing is read
 *  again; `gasSeedOutcome` reads a refusal's code. */
export function useGasSeedMutation(id: string) {
  const token = useAuthToken();
  return useMutation({
    mutationFn: () => requestGasSeed(requireToken(token), id),
  });
}

/* ── The identity check ──────────────────────────────────────────────────────────────────── */

/** The tenant's open identity check session, ids and counts only. A refusal (the 404 of a
 *  deployment that does not run the check automatically, a 401) is said at once (`retryRead`).
 *  Read again at every mount, whatever the cache holds: the card reads a session back only over a
 *  read made after it mounted (`providerReadStep`). */
export function useIdentityCheckSessionQuery(options: { enabled: boolean }) {
  const token = useAuthToken();
  return useQuery({
    queryKey: apiKeys.identityCheckSession(token ?? ""),
    queryFn: () => getIdentityCheckSession(token!),
    enabled: options.enabled && !!token,
    retry: retryRead,
    refetchOnMount: "always",
  });
}

/** Reads again the two things a check can move: the World ID record, with its identity block, and
 *  the open session. */
export function useInvalidateIdentity() {
  const queryClient = useQueryClient();
  const token = useAuthToken();
  return useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: apiKeys.worldIdMe(token ?? "") }),
      queryClient.invalidateQueries({ queryKey: apiKeys.identityCheckSession(token ?? "") }),
    ]);
  }, [queryClient, token]);
}

/**
 * Starts the guardian's identity check, or reuses the one under way. On success nothing is read
 * again: the browser leaves for the provider's page. A refusal may mean the record moved (a review
 * stands, a session is held), so both reads are asked again. The names are the mutation's
 * variables, in memory only: never a query key, never stored.
 *
 * TanStack keeps a mutation's variables in its cache until the mutation is reset and collected.
 * The caller resets it once it settles (`useIdentityCheck`), and `gcTime: 0` collects it then, so
 * the names leave memory with the request.
 */
export function useStartIdentityCheckMutation() {
  const token = useAuthToken();
  const invalidate = useInvalidateIdentity();
  return useMutation({
    mutationFn: (input: { firstName: string; lastName: string; returnPath: string }) =>
      startIdentityCheck(requireToken(token), input),
    onError: invalidate,
    gcTime: 0,
  });
}

/** Reads the open session back from the provider. Whatever it answered, a refusal included, the
 *  record may have moved, so both reads are asked again before the mutation settles. */
export function useSyncIdentityCheckMutation() {
  const token = useAuthToken();
  const invalidate = useInvalidateIdentity();
  return useMutation({
    mutationFn: () => syncIdentityCheck(requireToken(token)),
    onSettled: invalidate,
  });
}

/* ── The company's pot ───────────────────────────────────────────────────────────────────── */

/** The order's noted pot (`{ pot: null }` for none). Read once, and again only when a screen asks
 *  after a transaction: never polled, never retried, never read again on focus, as the by-agent
 *  record. */
export function useOrderPotQuery(id: string | null | undefined, enabled: boolean) {
  const token = useAuthToken();
  return useQuery({
    queryKey: apiKeys.legalBodyOrderPot(token ?? "", id ?? ""),
    queryFn: () => getOrderPot(token!, id!),
    enabled: enabled && !!token && !!id,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/** The order's grant as it stands, which caps the pot's ceiling and says whether it holds the pot
 *  (`potGrantHold`: revoked, ended, or allowing no spending). The Guardian can revoke it from the
 *  grant card: the card's panel then reads the grant again in the click and writes the answer into
 *  this key (`useReadOrderGrantNow`), so the card and the pot's card show the grant as it stands
 *  then, with no read of their own. A failure is shown with its retry, never retried by itself. */
export function useOrderGrantQuery(id: string | null | undefined, enabled: boolean) {
  const token = useAuthToken();
  return useQuery({
    queryKey: apiKeys.legalBodyOrderGrant(token ?? "", id ?? ""),
    queryFn: () => getOrderGrant(token!, id!),
    enabled: enabled && !!token && !!id,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/** `GET /pot` read now, a click's own read: a request made in the click, never the cached answer
 *  (a stale "no note" is the one way left to plan a pot at another address). Its answer becomes the
 *  pot query's data, so the card reads what the click read. A failure throws, a missing session
 *  as a 401 before any request. */
export function useReadOrderPotNow(id: string) {
  const queryClient = useQueryClient();
  const token = useAuthToken();
  return useCallback(async (): Promise<OrderPotView | null> => {
    const t = requireToken(token);
    const answer = await getOrderPot(t, id);
    queryClient.setQueryData(apiKeys.legalBodyOrderPot(t, id), answer);
    return answer.pot;
  }, [queryClient, token, id]);
}

/** One read of a pot's raw facts, saying what it was read for and when: a card drawn from it judges
 *  the facts against the key they were read for, never against a key named since. */
export type PotRawRead = {
  pot: Address;
  agentWallet: Address;
  raw: PotRaw;
  /** When the read was answered, in milliseconds since the epoch. */
  readAt: number;
};

/**
 * The raw pot query's options, pure so they can be tested on their own: one query keyed by the
 * chain and the two addresses; nothing is read until both are given and the chain has the pot's
 * table. Never retried, never read again on focus or on reconnect. While the next read loads (a key
 * named since, after a transaction), the last read stays as the query's data
 * (`keepPreviousData`), so a card drawn from it stays where it is, with what it says, instead of
 * leaving the page and coming back empty; its data says what it was read for.
 *
 * `notBefore`, the block of the last transaction a card saw go through (null for none), keys the
 * query too: the read is then made at or after it, and asked again a few times while a node behind
 * it finds no pot (`readPotRawAfter`), so the card never contradicts the Done it just said.
 */
export function potRawQueryOptions(p: {
  chainId: number;
  pot: Address | null;
  agentWallet: Address | null;
  client: Parameters<typeof readPotRaw>[0] | undefined;
  addresses: PotAddresses | null;
  notBefore?: bigint | null;
}) {
  const { chainId, pot, agentWallet, client, addresses } = p;
  const notBefore = p.notBefore ?? null;
  return queryOptions({
    queryKey: apiKeys.potRaw(chainId, pot ?? "", agentWallet ?? "", notBefore),
    queryFn: async ({ signal }): Promise<PotRawRead> => {
      if (!client || addresses === null || pot === null || agentWallet === null)
        throw new Error("no pot to read");
      const raw =
        notBefore === null
          ? await readPotRaw(client, addresses, { pot, agentWallet })
          : await readPotRawAfter(
              client,
              addresses,
              { pot, agentWallet, notBefore },
              { alive: () => !signal.aborted },
            );
      return { pot, agentWallet, raw, readAt: Date.now() };
    },
    enabled: !!client && addresses !== null && pot !== null && agentWallet !== null,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    placeholderData: keepPreviousData,
  });
}

/**
 * A pot's raw facts, as one block answered them (`readPotRaw`), through the public client of
 * `chainId`: the noted pot read for the record's agent wallet (`potRawQueryOptions`). Read once as
 * the done page shows it, and again only when a screen asks after a transaction: never retried,
 * never polled, never read again on focus or on reconnect. A failed read is the query's error,
 * never an answer.
 */
export function usePotRawQuery(
  chainId: number,
  pot: Address | null,
  agentWallet: Address | null,
  notBefore: bigint | null = null,
) {
  const client = usePublicClient({ chainId });
  return useQuery(
    potRawQueryOptions({
      chainId,
      pot,
      agentWallet,
      client,
      addresses: potAddresses(chainId),
      notBefore,
    }),
  );
}

/** The guardian's note of the pot, before its setup transaction. The answer is the noted pot as the
 *  server now holds it, so it becomes the pot query's data. */
export function useDeclarePotMutation(id: string) {
  const queryClient = useQueryClient();
  const token = useAuthToken();
  return useMutation({
    mutationFn: (body: Parameters<typeof declareOrderPot>[2]) =>
      declareOrderPot(requireToken(token), id, body),
    onSuccess: (pot) => {
      queryClient.setQueryData(apiKeys.legalBodyOrderPot(token ?? "", id), { pot });
    },
  });
}

/** The pot off the public record. The answer is the noted pot with `onRecord` false, so it becomes
 *  the pot query's data. */
export function useTakePotOffRecordMutation(id: string) {
  const queryClient = useQueryClient();
  const token = useAuthToken();
  return useMutation({
    mutationFn: () => takePotOffRecord(requireToken(token), id),
    onSuccess: (pot) => {
      queryClient.setQueryData(apiKeys.legalBodyOrderPot(token ?? "", id), { pot });
    },
  });
}

/* ── The grant at the order, and the steps before its signature ──────────────────────────── */

/** The grant's form on this deployment: whether its agreement takes a grant, and the form's rules,
 *  read as untrusted JSON by `readGrantForm`. The same for the whole visit, so read once: never
 *  stale, never read again on focus, and never retried (a failure is shown with its retry). */
export function useGrantFormQuery() {
  const token = useAuthToken();
  return useQuery({
    queryKey: apiKeys.grantForm(token ?? ""),
    queryFn: () => getGrantForm(token!),
    enabled: !!token,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
}

/** The grant as the agreement would state it. Writes nothing, so it invalidates nothing. */
export function useGrantPreviewMutation() {
  const token = useAuthToken();
  return useMutation({
    mutationFn: (grant: Record<string, unknown>) => previewGrant(requireToken(token), grant),
  });
}

/**
 * One order's steps before its grant is served for signature. Never retried: a failure is shown
 * with its retry. Read again on focus, as the notice is sent by a job on the server while the page
 * may be in the background. `pollUntilMs` is the end of a wait a click started, in milliseconds
 * since the epoch, or null for none: during it the steps are read every `NOTICE_POLL_MS` while the
 * notice is neither sent nor failed (`noticePollInterval`), judged by the query's own last read
 * (`lastReadAtMs`), the same read the screen judges the wait by. No clock is read here.
 */
export function useGrantSafetyQuery(
  id: string,
  options: { enabled: boolean; pollUntilMs: number | null },
) {
  const token = useAuthToken();
  return useQuery({
    queryKey: apiKeys.grantSafety(token ?? "", id),
    queryFn: () => getGrantSafety(token!, id),
    enabled: options.enabled && !!token && !!id,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: (query) =>
      noticePollInterval(query.state.data, options.pollUntilMs, lastReadAtMs(query.state)),
  });
}

/** The address for the Guardian's notices, read under the order whose company may offer one while
 *  none is recorded. Never retried: a failure is shown with its retry. */
export function useGuardianEmailQuery(orderId: string, enabled: boolean) {
  const token = useAuthToken();
  return useQuery({
    queryKey: apiKeys.guardianEmail(token ?? "", orderId),
    queryFn: () => getGuardianEmail(token!, orderId),
    enabled: enabled && !!token && !!orderId,
    retry: false,
  });
}

/** The address recorded, by a click. Read again once it settles, recorded or refused: every order's
 *  read of the address, which is the tenant's (the key's prefix without the order), and this
 *  order's steps, whose notice goes to the address recorded. */
export function useRecordGuardianEmailMutation(orderId: string) {
  const queryClient = useQueryClient();
  const token = useAuthToken();
  return useMutation({
    mutationFn: (email: string) => recordGuardianEmail(requireToken(token), email),
    onSettled: async () => {
      if (!token) return;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: [...apiKeys.all, "guardianEmail", token] }),
        queryClient.invalidateQueries({ queryKey: apiKeys.grantSafety(token, orderId) }),
      ]);
    },
  });
}

/* ── The presence check in World App, before the grant is served for signature ─────────────── */

/** The presence check asked for, by a click, with the version of the Guardian's notice on screen
 *  where the agreement carried one. Read again once it settles, opened or refused: this order's
 *  steps, whose presence block now reads the request, and whose notice the request may have
 *  queued. */
export function useRequestPresenceMutation(orderId: string) {
  const queryClient = useQueryClient();
  const token = useAuthToken();
  return useMutation({
    mutationFn: (echo?: GuardianNoticeEcho) =>
      requestPresenceCheck(requireToken(token), orderId, echo),
    onSettled: async () => {
      if (!token) return;
      await queryClient.invalidateQueries({ queryKey: apiKeys.grantSafety(token, orderId) });
    },
  });
}

/**
 * One presence check of the order, read by its id while its request waits for World App: every
 * `PRESENCE_POLL_MS` while it is pending, until its wait is over (`presencePollInterval`, judged by
 * the query's own last read, `lastReadAtMs`). Never retried on its own and never read on focus:
 * the poll is the only timer. Once a read finds the check settled (passed, failed, expired), the
 * order's steps are read again, so the signature follows the check: a read after a read, never a
 * write. `check` is null while no check was opened on this visit: nothing is read.
 */
export function usePresenceCheckQuery(
  orderId: string,
  check: { checkId: string; expiresAt: number } | null,
) {
  const queryClient = useQueryClient();
  const token = useAuthToken();
  const checkId = check?.checkId ?? "";
  const expiresAt = check?.expiresAt ?? 0;
  return useQuery({
    queryKey: apiKeys.presenceCheck(token ?? "", orderId, checkId),
    queryFn: async () => {
      const status = await getPresenceCheck(token!, orderId, checkId);
      if (status.status !== "pending")
        void queryClient.invalidateQueries({ queryKey: apiKeys.grantSafety(token!, orderId) });
      return status;
    },
    enabled: check !== null && !!token && !!orderId,
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: (query) =>
      presencePollInterval({
        status: query.state.data,
        error: query.state.error,
        expiresAt,
        readAtMs: lastReadAtMs(query.state),
      }),
  });
}

/* ── The grant's revocation ──────────────────────────────────────────────────────────────── */

/** The revocation of the order's grant as it stands, to sign, asked in a click. Writes nothing, so
 *  nothing is read again; the answer is untrusted JSON for the screen to check. */
export function useGrantRevocationMessageMutation(orderId: string) {
  const token = useAuthToken();
  return useMutation({
    mutationFn: () => grantRevocationMessage(requireToken(token), orderId),
  });
}

/** The Guardian's signed revocation, sent in a click. Nothing is read again here: the screen reads
 *  the grant now (`useReadOrderGrantNow`) with the time this answers. */
export function useRevokeOrderGrantMutation(orderId: string) {
  const token = useAuthToken();
  return useMutation({
    mutationFn: (body: { issuedAt: string; signature: Hex }) =>
      revokeOrderGrant(requireToken(token), orderId, body),
  });
}

/**
 * `GET /grant` read now, a click's own read after a revocation: a request made in the click, never
 * the cached answer. Its answer becomes the grant query's data, so the cards read what the click
 * read. A read that fails, or that has no session to read with, answers null and never throws;
 * where it fails, `fallbackRevokedAt` (the time the revocation door answered, or null) is written
 * into the kept answer when that holds a grant and the time is a number, so the card shows the
 * grant revoked without a second read.
 */
export function useReadOrderGrantNow(id: string) {
  const queryClient = useQueryClient();
  const token = useAuthToken();
  return useCallback(
    async (fallbackRevokedAt: number | null): Promise<OrderGrantView | null> => {
      if (!token) return null;
      const key = apiKeys.legalBodyOrderGrant(token, id);
      try {
        const answer = await getOrderGrant(token, id);
        queryClient.setQueryData(key, answer);
        return answer;
      } catch {
        if (typeof fallbackRevokedAt === "number")
          queryClient.setQueryData<OrderGrantView>(key, (kept) =>
            kept !== undefined && kept.grant !== null
              ? { ...kept, revokedAt: fallbackRevokedAt }
              : kept,
          );
        return null;
      }
    },
    [queryClient, token, id],
  );
}

/* ── Public reads ────────────────────────────────────────────────────────────────────────── */

/**
 * The public statement by agent, from the API's own origin with no token. Never polled and never
 * retried: the read never throws, and a "could not check" answer is shown as such, not asked
 * again in a loop against a public limiter. One exception, bounded: after the agent's wallet step
 * wrote the agent's wallet on the done page, it is asked again until it names that wallet
 * (`useRecordAfterWallet`), and never again once the limiter refuses.
 */
export function useLegalBodyByAgentQuery(agentId: string | null | undefined, enabled: boolean) {
  const token = useAuthToken();
  return useQuery({
    queryKey: apiKeys.legalBodyByAgent(agentId ?? ""),
    queryFn: () => getLegalBodyByAgent(agentId!, token),
    enabled: enabled && !!agentId,
    retry: false,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });
}

/**
 * The done page's record after the agent's wallet step wrote the agent's wallet in place: the step
 * reports the wallet it saw set (`onWalletSet`), and the record is asked again until it names it
 * (`readRecordUntilWallet`, bounded). While the record is known to be behind that wallet
 * (`behind`), the page draws the pot from no record, as before the record's first read, never from
 * a record known stale; once it names the wallet, or the asks run out, from the record as read.
 * Nothing is read on mount. React state only.
 */
export function useRecordAfterWallet(
  read: PublicRead<LegalBodyByAgent> | undefined,
  refetch: () => Promise<{ data?: PublicRead<LegalBodyByAgent> }>,
): { behind: boolean; onWalletSet: (wallet: Address) => void } {
  const [life] = useState(() => stepLifetime());
  useEffect(() => {
    life.begin();
    return () => life.end();
  }, [life]);
  // The wallet whose record is being asked for, read only in the handler and the loop.
  const asking = useRef<Address | null>(null);
  const [awaited, setAwaited] = useState<Address | null>(null);
  const onWalletSet = useCallback(
    (wallet: Address) => {
      if (asking.current !== null && sameAddress(asking.current, wallet)) return;
      asking.current = wallet;
      setAwaited(wallet);
      void readRecordUntilWallet(
        { wallet, read: async () => (await refetch()).data },
        {
          alive: () => life.alive() && asking.current === wallet,
          wait: (ms) =>
            new Promise<void>((done) => {
              if (!life.later(done, ms)) done();
            }),
        },
      ).then(() => {
        if (asking.current !== wallet) return;
        asking.current = null;
        if (life.alive()) setAwaited(null);
      });
    },
    [life, refetch],
  );
  return { behind: awaited !== null && !recordNamesWallet(read, awaited), onWalletSet };
}

/** The public transparency page's data, from the API's own origin with no token. A failure is
 *  shown once with its retry, not retried against the public limiter. */
export function useTransparencyQuery() {
  return useQuery({
    queryKey: apiKeys.transparency(),
    queryFn: getTransparency,
    retry: false,
  });
}

/* ── The wallet ──────────────────────────────────────────────────────────────────────────── */

/** The chains this site is configured for: wagmi's config holds `arcTestnet` alone. */
const CONFIGURED_CHAIN_IDS: readonly number[] = [arcTestnet.id];

/**
 * The one way the flow asks a wallet to write: `sendAllowedCall`, so the allowlist and the chain
 * checks come first, then one `writeContract` of the request it checked.
 *
 * The wallet's chain is the connection's (`getConnection(config).chainId`, the chain wagmi's
 * `useConnection` reports), never `useChainId()`. wagmi's store adopts a connection's
 * chain only when that chain is configured, so with `[arcTestnet]` alone `useChainId()` reports
 * Arc testnet whatever network the wallet sits on: the `wallet_on_another_chain` sentence would
 * never show, and wagmi would refuse the send itself with its own error instead. The connection's
 * chain tracks the wallet. The connected account is read from the same connection: a pot call is
 * sent only from the order's guardian's own account.
 *
 * Both are read AT THE SEND, from wagmi's store, never from the render that made this function: a
 * click's continuation calls it after its own awaits, and an account switched meanwhile is the one
 * the wallet would send from, so it is the one the allowlist checks.
 *
 * The cast is the only one of the flow: wagmi resolves the `register` overloads from literal
 * argument tuples, and the request here carries the arguments the allowlist checked as a wide
 * array.
 */
export function useAllowedWrite() {
  const config = useConfig();
  const { writeContractAsync } = useWriteContract();
  const writeContract = useCallback(
    (req: WriteRequest) => writeContractAsync(req as Parameters<typeof writeContractAsync>[0]),
    [writeContractAsync],
  );
  return useCallback(
    (req: WriteRequest, ctx: CallContext) => {
      const { address, chainId } = getConnection(config);
      return sendAllowedCall(req, ctx, {
        walletChainId: chainId,
        walletAddress: address,
        configuredChainIds: CONFIGURED_CHAIN_IDS,
        writeContract,
      });
    },
    [config, writeContract],
  );
}

/** The wallet's account and chain at the moment of asking, from wagmi's store: never those of the
 *  render that made the function. A click's continuation asks it after its own awaits. */
export function useWalletNow() {
  const config = useConfig();
  return useCallback((): { address: Address | null; chainId: number | undefined } => {
    const { address, chainId } = getConnection(config);
    return { address: address ?? null, chainId };
  }, [config]);
}
