import { isLocalAppEnv } from "@/lib/appEnv";

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "/backend";

/**
 * The API's own origin, for the two public legal-body reads and for the page where the Guardian
 * signs an act beside the agent, which reads the record through it (`recordPins` takes it only as
 * an absolute address). They use it so the browser is its own caller to the public limiter, rather
 * than the proxy calling for everyone at once. Everything authenticated keeps `API_URL`. Unset,
 * this is `API_URL`.
 */
export const PUBLIC_API_ORIGIN = (process.env.NEXT_PUBLIC_PUBLIC_API_ORIGIN ?? API_URL).replace(/\/+$/, "");

/**
 * The address that signs the record's statements, as the website's host sets it. The page where
 * the Guardian signs an act beside the agent checks the record's statement against it, and checks
 * and signs nothing when it is unset or not an address (`recordPins` reads it). The raw value.
 */
export const RECORD_ATTESTOR = process.env.NEXT_PUBLIC_RECORD_ATTESTOR;

export const SIWE_DOMAIN = isLocalAppEnv()
  ? "localhost"
  : (process.env.NEXT_PUBLIC_SIWE_DOMAIN ??
    (process.env.NODE_ENV === "production" ? "" : "localhost"));

export const ENS_PARENT_NAME =
  process.env.NEXT_PUBLIC_ENS_PARENT_NAME ?? "novicorpus.eth";

export const ENS_EXPLORER_URL =
  process.env.NEXT_PUBLIC_ENS_EXPLORER_URL ?? "https://sepolia.app.ens.domains";

const AUTH_STORAGE_KEY = "pa-auth-session";
export const AUTH_SESSION_EVENT = "pa-auth-session-change";

export function subscribeAuthSession(onStoreChange: () => void) {
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(AUTH_SESSION_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(AUTH_SESSION_EVENT, onStoreChange);
  };
}

export function notifyAuthSessionChange() {
  invalidateAuthSessionCache();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(AUTH_SESSION_EVENT));
  }
}

type StoredAuthSession = {
  token: string;
  address: `0x${string}`;
  expiresAt: number;
};

let cachedAuthSessionRaw: string | null | undefined;
let cachedAuthSession: StoredAuthSession | null = null;

function parseAuthSession(raw: string | null): StoredAuthSession | null {
  if (!raw) return null;
  try {
    const session = JSON.parse(raw) as StoredAuthSession;
    if (session.expiresAt * 1000 <= Date.now()) {
      sessionStorage.removeItem(AUTH_STORAGE_KEY);
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

function invalidateAuthSessionCache() {
  cachedAuthSessionRaw = undefined;
}

/** Stable snapshot for useSyncExternalStore — returns the same object until storage changes. */
export function getAuthSessionSnapshot(): StoredAuthSession | null {
  if (typeof window === "undefined") return null;
  const raw = sessionStorage.getItem(AUTH_STORAGE_KEY);
  if (raw === cachedAuthSessionRaw) return cachedAuthSession;
  cachedAuthSessionRaw = raw;
  cachedAuthSession = parseAuthSession(raw);
  return cachedAuthSession;
}

export function loadAuthSession() {
  if (typeof window === "undefined") return null;
  return getAuthSessionSnapshot();
}

export function saveAuthSession(session: {
  token: string;
  address: `0x${string}`;
  expiresAt: number;
}) {
  sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
  notifyAuthSessionChange();
}

export function clearAuthSession() {
  sessionStorage.removeItem(AUTH_STORAGE_KEY);
  notifyAuthSessionChange();
}
