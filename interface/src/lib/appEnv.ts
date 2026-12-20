/**
 * The website's local / production switch.
 *
 * `local` talks to the API on this machine, where World ID runs in World's sandbox.
 * Anything else, including unset, is production: the live API and real World ID.
 *
 * `APP_ENV` is the setting. `NEXT_PUBLIC_APP_ENV` is the same value, copied into the
 * browser bundle so sign in can follow it.
 */
export type AppEnv = "local" | "production";

export const LOCAL_API_TARGET = "http://localhost:8789";
export const PRODUCTION_API_TARGET = "https://api.novicorpus.com";

function rawAppEnv(env: Record<string, string | undefined>): string {
  return (env.APP_ENV ?? env.NEXT_PUBLIC_APP_ENV ?? "").trim();
}

export function readAppEnv(
  env: Record<string, string | undefined> = process.env,
): AppEnv {
  return rawAppEnv(env) === "local" ? "local" : "production";
}

export function isLocalAppEnv(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return readAppEnv(env) === "local";
}

/** Where the `/backend` proxy and the public record reads send API calls. */
export function apiProxyTarget(
  env: Record<string, string | undefined> = process.env,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): string {
  if (isLocalAppEnv(env)) return LOCAL_API_TARGET;
  const configured = env.API_PROXY_TARGET?.trim();
  if (configured) return configured.replace(/\/$/, "");
  if (rawAppEnv(env) === "production") return PRODUCTION_API_TARGET;
  if (nodeEnv === "production") {
    throw new Error(
      "API_PROXY_TARGET is required in production. Set it to your backend HTTPS URL.",
    );
  }
  return LOCAL_API_TARGET;
}

/** Same as `apiProxyTarget`, but a missing production target is `null` rather than a throw. */
export function apiProxyTargetOrNull(
  env: Record<string, string | undefined> = process.env,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): string | null {
  try {
    return apiProxyTarget(env, nodeEnv);
  } catch {
    return null;
  }
}
