/**
 * The guardian record, rendered as the server renders it.
 *
 * An account Novi Corpus admits without World ID must never print `novi_exception` as a World ID
 * kind, and must never say personhood was verified by World ID.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { GuardianRecord } from "@/components/guardian/GuardianRecord";
import type { WorldIdMe } from "@/lib/api/types";
import { ADMITTED_KIND } from "@/lib/worldIdCredential";

const me = (over: Partial<WorldIdMe> = {}): WorldIdMe => ({
  verified: true,
  required: true,
  credential: "orb",
  realHuman: true,
  ...over,
});

const html = (record: WorldIdMe) =>
  renderToString(
    createElement(GuardianRecord, {
      me: record,
      address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      busy: false,
      loading: false,
      struck: false,
      error: null,
      onVerify: () => {},
    }),
  );

const ADMITTED_LINE = ADMITTED_KIND.charAt(0).toUpperCase() + ADMITTED_KIND.slice(1);

describe("GuardianRecord: an account Novi Corpus admits without World ID", () => {
  test("the credential and the footer say admitted, never World ID or the stored kind", () => {
    const out = html(me({ credential: "novi_exception" }));
    expect(out).toContain(ADMITTED_KIND);
    expect(out).toContain(ADMITTED_LINE);
    expect(out).not.toContain("novi_exception");
    expect(out).not.toContain("Orb or document grade");
    expect(out).not.toContain("Personhood verified by World ID");
  });

  test("a World ID record still names the credential and World ID", () => {
    const out = html(me());
    expect(out).toContain("orb");
    expect(out).toContain("Orb or document grade");
    expect(out).toContain("Personhood verified by World ID");
    expect(out).not.toContain(ADMITTED_KIND);
  });
});
