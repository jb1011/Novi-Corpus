/**
 * The empty header and footer links now open the approved marketing pages.
 * Copy comes from the signed off drafts, without the mockup draft line.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { AboutPage } from "@/components/home/AboutPage";
import { CareersPage } from "@/components/home/CareersPage";
import { GuardianshipPage } from "@/components/home/GuardianshipPage";
import { IdentityLinkPage } from "@/components/home/IdentityLinkPage";
import { LegalPage } from "@/components/home/LegalPage";
import { PaymentsPage } from "@/components/home/PaymentsPage";
import { SettlementPage } from "@/components/home/SettlementPage";
import { WalletOptionsPage } from "@/components/home/WalletOptionsPage";

const src = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../src/${path}`, import.meta.url)), "utf8");

describe("the marketing shell links", () => {
  test("open the new pages, the docs site, and the lookup API", () => {
    const shell = src("components/home/HomeShell.tsx");
    expect(shell).toContain('href="/about"');
    expect(shell).toContain('href="/careers"');
    expect(shell).toContain('href="/legal"');
    expect(shell).toContain('href="/identity-link"');
    expect(shell).toContain('href="/guardianship"');
    expect(shell).toContain('href="/wallet-options"');
    expect(shell).toContain('href="/payments"');
    expect(shell).toContain('href="/settlement"');
    expect(shell).toContain('href="https://docs.novicorpus.com"');
    expect(shell).toContain('href="https://docs.novicorpus.com/developers/lookup-api/"');
    expect(shell).toContain("ExternalMark");
    expect(shell).not.toContain("Custody with us, with you, or with a guardian.");
    expect(shell).not.toContain("Paid per call, final in under a second.");
    expect(shell).not.toContain("Invoices and jobs, settled on Arc.");
    expect(shell).not.toContain('href="/transparency"');
    expect(shell).not.toContain('href="/personhood"');
    expect(shell).not.toContain('href="/proof"');
  });

  test("retired public routes open the pages that replaced them", () => {
    expect(src("app/transparency/page.tsx")).toContain('permanentRedirect("/records")');
    expect(src("app/personhood/page.tsx")).toContain('permanentRedirect("/guardianship")');
    expect(src("app/proof/page.tsx")).toContain('permanentRedirect("/guardianship")');
    expect(src("components/legalBody/GuardianIdentityCard.tsx")).toContain('href="/guardianship"');
    expect(src("components/legalBody/GuardianIdentityCard.tsx")).not.toContain('href="/personhood"');
  });

  test("mark links that leave the app with a small external icon", () => {
    const legal = renderToString(createElement(LegalPage));
    expect(legal).toContain('class="ext"');
    expect(legal.match(/class="ext"/g)?.length).toBe(5);
    expect(legal).toContain('aria-hidden="true"');

    const about = renderToString(createElement(AboutPage));
    expect(about).not.toContain('class="ext"');

    const record = src("components/home/RecordPage.tsx");
    expect(record).toContain("ExternalMark");
    expect(record).not.toContain("↗");
  });
});

describe("the approved marketing pages", () => {
  test("keep the signed off copy and drop the draft line", () => {
    const about = renderToString(createElement(AboutPage));
    expect(about).toContain("A legal body for an agent.");
    expect(about).toContain("No money. No keys. No identity.");
    expect(about).toContain("No custody");
    expect(about).not.toContain("Draft mockup");

    const careers = renderToString(createElement(CareersPage));
    expect(careers).toContain("More roles coming soon.");
    expect(careers).not.toContain("None listed.");
    expect(careers).toContain('href="/demo"');
    expect(careers).not.toContain("Draft mockup");

    const legal = renderToString(createElement(LegalPage));
    expect(legal).toContain("The notices that govern the service.");
    expect(legal).toContain("https://docs.novicorpus.com/policies/terms/");
    expect(legal).toContain("Novi Corpus is not a law firm.");

    const identity = renderToString(createElement(IdentityLinkPage));
    expect(identity).toContain("The agent and the company name each other.");
    expect(identity).toContain("Five minutes");
    expect(identity).toContain("node-co");

    const guardianship = renderToString(createElement(GuardianshipPage));
    expect(guardianship).toContain("One person answers for the company.");
    expect(guardianship).toContain("The name stays unpublished.");
    expect(guardianship).toContain("North Carolina");

    const wallets = renderToString(createElement(WalletOptionsPage));
    expect(wallets).toContain("The guardian wallet signs.");
    expect(wallets).toContain("The keys stay with you.");
    expect(wallets).not.toContain("Wallet custody is not part of that product.");

    const payments = renderToString(createElement(PaymentsPage));
    expect(payments).toContain("The live product holds no money.");
    expect(payments).toContain("Anyone can read it");

    const settlement = renderToString(createElement(SettlementPage));
    expect(settlement).toContain("A counterparty checks the record.");
    expect(settlement).toContain("Novi Corpus takes no share of what the agent earns.");
  });
});
