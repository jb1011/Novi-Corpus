/**
 * The settings tenant card, rendered as the server renders it.
 *
 * An account Novi Corpus admits without World ID must never wear the World ID badge, and must
 * never print `novi_exception` where a World ID kind goes.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { TenantRecord } from "@/components/agents/TenantRecord";
import type { WorldIdMe } from "@/lib/api/types";
import { ADMITTED_KIND, ADMITTED_SHORT } from "@/lib/worldIdCredential";

const me = (over: Partial<WorldIdMe> = {}): WorldIdMe => ({
  verified: true,
  required: true,
  credential: "orb",
  realHuman: true,
  ...over,
});

const html = (record: WorldIdMe) =>
  renderToString(
    createElement(TenantRecord, {
      address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      me: record,
      entityCount: 1,
      connections: null,
      passkeys: null,
    }),
  );

describe("TenantRecord: an account Novi Corpus admits without World ID", () => {
  test("the badge and credential say admitted, never World ID or the stored kind", () => {
    const out = html(me({ credential: "novi_exception" }));
    expect(out).toContain(ADMITTED_SHORT);
    expect(out).toContain(ADMITTED_KIND);
    expect(out).not.toContain("World ID verified");
    expect(out).not.toContain("novi_exception");
    expect(out).not.toContain("proof of personhood");
  });

  test("a World ID record still names World ID and the credential", () => {
    const out = html(me());
    expect(out).toContain("World ID verified");
    expect(out).toContain("orb");
    expect(out).toContain("proof of personhood");
    expect(out).not.toContain(ADMITTED_SHORT);
  });
});
