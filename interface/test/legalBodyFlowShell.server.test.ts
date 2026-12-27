/**
 * The flow's shell (`LegalBodyFlow.tsx`) and the agent's wallet, read from its source.
 *
 * The derivation decides the wallet phase from the registry's answer, and the step draws it; both
 * are tested on their own. What ties them is the shell: it reads `getAgentWallet` for a draft with
 * an identity, hands the answer to the derivation, renders the step on the wallet phase, and sends
 * a link door's "wallet" refusal back there with the registry read again. A regression in that
 * wiring (the read always null, its `enabled` flipped, the case dropped) would leave every other
 * test green while every draft sits on "checking" or skips to the link, so these guards pin it.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const code = readFileSync(
  fileURLToPath(new URL("../src/components/legalBody/LegalBodyFlow.tsx", import.meta.url)),
  "utf8",
);

/** The source from the first `start` at or after `from` up to the first `end` after it. */
function between(start: string, end: string, from = 0): string {
  const at = code.indexOf(start, from);
  expect(at, start).toBeGreaterThan(-1);
  const to = code.indexOf(end, at + start.length);
  expect(to, end).toBeGreaterThan(at);
  return code.slice(at, to);
}

describe("the access list's line", () => {
  test("FlowLayout renders AccessBanner under SandboxBanner", () => {
    const layout = between("function FlowLayout({", "\n}\n");
    expect(layout).toMatch(/\n\s*access\?: string\[\];\n/);
    expect(layout).toContain("<AccessBanner lines={access ?? []} />");
    expect(layout.indexOf("<AccessBanner")).toBeGreaterThan(layout.indexOf("<SandboxBanner"));
    // Above the step itself, inside the same column as the sandbox banner.
    expect(layout.indexOf("<AccessBanner")).toBeLessThan(layout.indexOf("{children}"));
  });

  /** The `access={accessBannerLines({ ... })}` prop inside one function's body, by its name. */
  function accessPropIn(fn: string): string {
    const body = between(`function ${fn}(`, "\n}\n");
    const at = body.indexOf("access={accessBannerLines({");
    expect(at, `${fn} hands FlowLayout accessBannerLines' answer`).toBeGreaterThan(-1);
    return body.slice(at, body.indexOf("})}", at));
  }

  test("the signed-out layout and the session's layout each hand it accessBannerLines' answer", () => {
    expect(code.split("access={accessBannerLines({")).toHaveLength(3);
    const signedOut = accessPropIn("LegalBodyOpen");
    expect(signedOut).toContain("configRequired: config.accessListRequired === true,");
    expect(signedOut).toContain("signedIn: false,");
    expect(signedOut).toContain("access: null,");
    const session = accessPropIn("LegalBodySession");
    expect(session).toContain("configRequired: config.accessListRequired === true,");
    expect(session).toContain("signedIn: true,");
    expect(session).toContain("access: me?.access,");
    // The session's one read of /world-id/me: no second query for the line.
    expect(code.match(/useWorldIdMeQuery\(/g)).toHaveLength(1);
  });
});

describe("the registry's answer for the draft's identity", () => {
  test("one read of getAgentWallet, on only for a draft with an identity, never retried by itself", () => {
    expect(code.match(/useReadContract\(/g)).toHaveLength(1);
    expect(code).toContain('const walletReadOn = order?.state === "draft" && choices.agentId !== null;');
    const read = between("useReadContract({", "});");
    expect(read).toContain("address: config.identityRegistry,");
    expect(read).toContain("abi: identityRegistryAbi,");
    expect(read).toContain('functionName: "getAgentWallet",');
    expect(read).toContain("args: [BigInt(choices.agentId ?? 0)],");
    expect(read).toContain("chainId: config.chainId,");
    expect(read).toContain("enabled: walletReadOn,");
    expect(read).toContain("retry: false,");
    // Never on focus or on reconnect: a failed read would pull a person off the link step.
    expect(read).toContain("refetchOnWindowFocus: false,");
    expect(read).toContain("refetchOnReconnect: false,");
  });

  test("its answer goes to the derivation and to the steps", () => {
    expect(code).toContain(
      "const agentWallet = choices.agentId === null ? null : agentWalletReadOf(agentWalletQuery);",
    );
    // The derivation's input names it (shorthand for `agentWallet: agentWalletReadOf(...)`).
    expect(between("deriveLegalBodyPhase({", "}),")).toMatch(/\n\s*agentWallet,\n/);
    const kit = between("const kit: LegalBodyStepKit = {", "};");
    expect(kit).toMatch(/\n\s*agentWallet,\n/);
    expect(kit).toMatch(/\n\s*refreshAgentWallet,\n/);
  });

  test("read again only on a click, and only while the read is on", () => {
    const refresh = between("async function refreshAgentWallet()", "\n  }\n");
    expect(refresh).toContain("if (!walletReadOn) return;");
    expect(refresh).toContain("await agentWalletQuery.refetch();");
  });
});

describe("the agreement phase", () => {
  test("a formed company with no pick asks Simplified or Pro before the grant", () => {
    const agreement = between('case "agreement":', 'case "identity":', code.indexOf("function body()"));
    expect(agreement).toContain("askFormModeBeforeGrant(");
    expect(agreement).toContain("<FormModeChoice");
    expect(agreement).toContain("remember({ formMode })");
  });
});

describe("the wallet phase", () => {
  test('case "wallet" renders the agent\'s wallet step, in its draft mode, one per order', () => {
    const wallet = between('case "wallet":', 'case "link":', code.indexOf("function body()"));
    expect(wallet).toContain('key={kit.orderId ?? "none"}');
    expect(wallet).toContain("kit={kit}");
    expect(wallet).toContain("agentId={choices.agentId}");
    expect(wallet).toContain("onSwitchToPro=");
    // The draft is the step's default mode: the shell's read and the derivation drive it.
    expect(wallet).not.toContain("mode=");
  });

  test("a link door's wallet refusal reads the registry again and carries its sentence there", () => {
    const sendBack = code.indexOf("async function sendBack(");
    expect(sendBack).toBeGreaterThan(-1);
    const wallet = between('case "wallet":', "return;", sendBack);
    expect(wallet).toContain('setCarried({ to: "wallet", sentence });');
    expect(wallet).toContain("await refreshAgentWallet();");
  });
});

describe("the account's review line", () => {
  test("the session hands the frame its review lines, from the one read of /world-id/me", () => {
    expect(code.split("review={reviewBannerLines(me?.review)}")).toHaveLength(2);
  });

  test("the frame renders them under the sandbox banner", () => {
    const layout = between("function FlowLayout({", "\n}\n");
    expect(layout).toContain("<ReviewBanner lines={review ?? []} />");
    expect(layout.indexOf("<ReviewBanner")).toBeGreaterThan(layout.indexOf("<SandboxBanner"));
  });
});

describe("the rail preview", () => {
  test("the signed out preview hands the screen a full memory, and a live step change drops the preview without an effect", () => {
    expect(code).toContain("tenant: PREVIEW_TENANT");
    expect(code).toContain("door: previewDoor");
    expect(code).toContain("formMode: previewFormMode");
    expect(code).not.toContain("memory: { tenant: PREVIEW_TENANT, door: previewDoor }");
    expect(code).not.toMatch(/useEffect\(\(\) => \{\s*setPreviewPhase\(null\);\s*\}, \[current\]\)/);
    expect(code).toContain("if (previewFor !== current)");
  });
});

describe("the access line and the review line together", () => {
  test("the frame renders each note once: the sandbox, then access, then review, above the step", () => {
    const layout = between("function FlowLayout({", "\n}\n");
    expect(layout.split("<SandboxBanner")).toHaveLength(2);
    expect(layout.split("<AccessBanner")).toHaveLength(2);
    expect(layout.split("<ReviewBanner")).toHaveLength(2);
    expect(layout.indexOf("<SandboxBanner")).toBeLessThan(layout.indexOf("<AccessBanner"));
    expect(layout.indexOf("<AccessBanner")).toBeLessThan(layout.indexOf("<ReviewBanner"));
    expect(layout.indexOf("<ReviewBanner")).toBeLessThan(layout.indexOf("{children}"));
  });
});

describe("where the Guardian lives holds the human gate", () => {
  test("the shell reads the residence door once, and the gate holds while its answer is not served and no order is placed yet", () => {
    expect(code.match(/useGuardianResidenceQuery\(/g)).toHaveLength(1);
    expect(code).toContain("const residenceQuery = useGuardianResidenceQuery();");
    // The residence step is the first screen of the identity step: it holds the gate the way the
    // identity record does, only where the server asks (`residenceBlocksGate`), and only while a
    // door that reads the declaration is still ahead of the thread (`residenceDoorAhead`).
    expect(code).toContain("const residenceStillAhead = residenceDoorAhead(listsRead, refs);");
    expect(between("const gate = legalBodyGate({", "});").replace(/\s+/g, " ")).toContain(
      "listsRead && residenceStillAhead && (identityBlocksGate(me?.identity) || residenceBlocksGate(residenceQuery.data))",
    );
    // The human step's own Continue follows the same answer.
    expect(code).toContain("residenceAhead={residenceStillAhead}");
  });
});

describe("an identity record that no longer counts holds the human gate only while a door is ahead", () => {
  test("the record is read at the same doors as the residence: a thread that names an order is never held for it", () => {
    // The server reads the identity record where a company or an order is created, and nowhere
    // after, so a record that expired or was revoked never keeps a Guardian off what they hold.
    const gate = between("const gate = legalBodyGate({", "});").replace(/\s+/g, " ");
    expect(gate).toContain(
      "identityBlocks: listsRead && residenceStillAhead && (identityBlocksGate(me?.identity) ||",
    );
    expect(gate).toContain("worldIdSkipped");
    expect(gate.match(/identityBlocksGate\(/g)).toHaveLength(1);
    expect(code).toContain("ordersHeldForSkip");
    expect(code).toContain("ordersRefusedForWorldId(ordersQuery.error)");
  });
});
