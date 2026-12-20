/**
 * APP_ENV=local talks to the API on this machine. APP_ENV=production talks to the live API
 * unless API_PROXY_TARGET is set. Unset keeps the previous proxy defaults.
 */
import { afterEach, expect, test, vi } from "vitest";
import {
  LOCAL_API_TARGET,
  PRODUCTION_API_TARGET,
  apiProxyTarget,
  apiProxyTargetOrNull,
  isLocalAppEnv,
  readAppEnv,
} from "@/lib/appEnv";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

test("local is the only value that turns the sandbox path on", () => {
  expect(readAppEnv({ APP_ENV: "local" })).toBe("local");
  expect(isLocalAppEnv({ APP_ENV: "local" })).toBe(true);
  expect(readAppEnv({ APP_ENV: "production" })).toBe("production");
  expect(readAppEnv({ APP_ENV: "" })).toBe("production");
  expect(readAppEnv({})).toBe("production");
  expect(readAppEnv({ NEXT_PUBLIC_APP_ENV: "local" })).toBe("local");
});

test("local always proxies to the API on this machine", () => {
  expect(
    apiProxyTarget({ APP_ENV: "local", API_PROXY_TARGET: "https://api.novicorpus.com" }, "development"),
  ).toBe(LOCAL_API_TARGET);
});

test("production uses API_PROXY_TARGET when set, otherwise the live API", () => {
  expect(apiProxyTarget({ APP_ENV: "production" }, "development")).toBe(PRODUCTION_API_TARGET);
  expect(
    apiProxyTarget(
      { APP_ENV: "production", API_PROXY_TARGET: "https://api.example.test/" },
      "development",
    ),
  ).toBe("https://api.example.test");
});

test("unset keeps the previous defaults", () => {
  expect(apiProxyTarget({}, "development")).toBe(LOCAL_API_TARGET);
  expect(apiProxyTarget({ API_PROXY_TARGET: "http://backend.test" }, "development")).toBe(
    "http://backend.test",
  );
  expect(apiProxyTargetOrNull({}, "production")).toBeNull();
});

test("local sign in uses localhost even when the env file still names the live domain", async () => {
  vi.stubEnv("APP_ENV", "local");
  vi.stubEnv("NEXT_PUBLIC_APP_ENV", "local");
  vi.stubEnv("NEXT_PUBLIC_SIWE_DOMAIN", "www.novicorpus.com");
  vi.resetModules();
  const { SIWE_DOMAIN } = await import("@/lib/api/config");
  expect(SIWE_DOMAIN).toBe("localhost");
});
