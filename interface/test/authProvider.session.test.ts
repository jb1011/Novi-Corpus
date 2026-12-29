/**
 * The signed-in session and a wallet account switch.
 *
 * The agent's wallet step asks the person to switch to the agent's wallet, sign, then switch back
 * to the guardian. Clearing the session on that switch would drop the flow before the sign button
 * can appear.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const source = readFileSync(
  fileURLToPath(new URL("../src/components/onboarding/AuthProvider.tsx", import.meta.url)),
  "utf8",
);

describe("AuthProvider and a wallet account switch", () => {
  test("switching the selected account does not clear the signed-in session", () => {
    expect(source).not.toMatch(
      /session\.address\.toLowerCase\(\)\s*!==\s*address\.toLowerCase\(\)\)\s*clearAuthSession\(\)/,
    );
  });

  test("logout still clears the session", () => {
    expect(source).toContain("clearAuthSession()");
    expect(source).toContain("disconnect()");
  });
});
