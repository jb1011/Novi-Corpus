"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useLayoutEffect, type ReactNode } from "react";
import { AccessBanner } from "@/components/legalBody/AccessBanner";
import { ReviewBanner } from "@/components/legalBody/ReviewBanner";
import { useAuth } from "@/components/onboarding/AuthProvider";
import { shortAddress } from "@/components/onboarding/types";
import { useWorldIdMeQuery } from "@/lib/api/hooks";
import { accessBannerLines, reviewBannerLines } from "@/lib/legalBody/gates";

const THEME_KEY = "novi-mock-theme";

const NAV = [
  { href: "/agents", label: "Overview", match: (path: string) => path === "/agents" },
  { href: "/guardian", label: "Guardian", match: (path: string) => path === "/guardian" },
  {
    href: "/agents/companies",
    label: "Companies",
    match: (path: string) => path.startsWith("/agents/companies"),
  },
  {
    href: "/agents/records",
    label: "Records",
    match: (path: string) => path.startsWith("/agents/records"),
  },
  {
    href: "/agents/account",
    label: "Settings",
    match: (path: string) => path.startsWith("/agents/account"),
  },
] as const;

function initials(address: string | undefined): string {
  if (!address) return "G";
  return address.slice(2, 4).toUpperCase();
}

function framedInDash(path: string): boolean {
  return (
    path === "/agents" ||
    path === "/guardian" ||
    path.startsWith("/agents/records") ||
    path.startsWith("/agents/companies") ||
    path.startsWith("/agents/account")
  );
}

function crumbOf(path: string): string {
  if (path === "/guardian") return "Guardian";
  if (path.startsWith("/agents/companies")) return "Companies";
  if (path.startsWith("/agents/records")) return "Records";
  if (path.startsWith("/agents/account")) return "Settings";
  if (path.startsWith("/agents/connect")) return "Connect";
  if (path.startsWith("/agents/") && path !== "/agents") return "Agent";
  return "Overview";
}

export function AgentShell({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "/agents";
  const { session } = useAuth();
  const address = session?.address;
  const mark = initials(address);

  useLayoutEffect(() => {
    const saved = localStorage.getItem(THEME_KEY);
    const next = saved === "light" || saved === "dark" ? saved : "light";
    document.documentElement.setAttribute("data-theme", next);
  }, []);

  function chooseTheme(next: "dark" | "light") {
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem(THEME_KEY, next);
  }

  return (
    <div className="dash">
      <div className="app">
        <aside className="side">
          <Link className="brand" href="/">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/home/lockup.svg" alt="Novi Corpus" />
          </Link>
          <div className="ws">
            <div className="av">{mark}</div>
            <div>
              <div style={{ color: "var(--ink)" }}>Guardian</div>
              <div style={{ fontSize: 11, color: "var(--dim)" }}>
                {address ? shortAddress(address) : "Signed in"}
              </div>
            </div>
          </div>
          <nav className="snav">
            {NAV.map((item) => (
              <Link key={item.href} href={item.href} className={item.match(pathname) ? "on" : undefined}>
                <NavIcon name={item.label} />
                {item.label}
              </Link>
            ))}
          </nav>
          <div className="grow" />
          <div className="pill live" style={{ justifyContent: "center" }}>
            <i />
            Arc testnet
          </div>
          <div className="me">
            <div className="av">{mark}</div>
            <div>
              <div style={{ color: "var(--ink)" }}>{address ? shortAddress(address) : "Guardian"}</div>
              <div style={{ fontSize: 11, color: "var(--dim)" }}>Owner · guardian</div>
            </div>
          </div>
        </aside>

        <div className="main">
          <div className="appbar">
            <div className="crumb">
              Workspace <span style={{ margin: "0 8px" }}>/</span> <b>{crumbOf(pathname)}</b>
            </div>
            <div className="right">
              <div className="switch" data-switch>
                <button type="button" data-theme-set="dark" aria-label="Dark" onClick={() => chooseTheme("dark")}>
                  <MoonIcon />
                </button>
                <button type="button" data-theme-set="light" aria-label="Light" onClick={() => chooseTheme("light")}>
                  <SunIcon />
                </button>
              </div>
              <Link className="btn sm" href="/guardian">
                Guardian view
              </Link>
              <Link className="btn sm primary" href="/start">
                Link an agent
              </Link>
            </div>
          </div>
          <nav className="mobnav">
            {NAV.map((item) => (
              <Link key={item.href} href={item.href} className={item.match(pathname) ? "on" : undefined}>
                {item.label}
              </Link>
            ))}
          </nav>
          <div className="content">
            <AccountAccess />
            <AccountReview />
            {framedInDash(pathname) ? children : <div className="legacy">{children}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

function AccountReview() {
  const { session } = useAuth();
  const signedIn = !!session?.token;
  const { data: me } = useWorldIdMeQuery({ enabled: signedIn });
  return <ReviewBanner lines={reviewBannerLines(signedIn ? me?.review : null)} />;
}

function AccountAccess() {
  const { session } = useAuth();
  const signedIn = !!session?.token;
  const { data: me } = useWorldIdMeQuery({ enabled: signedIn });
  return (
    <AccessBanner
      lines={accessBannerLines({ configRequired: false, signedIn, access: me?.access })}
    />
  );
}

function NavIcon({ name }: { name: (typeof NAV)[number]["label"] }) {
  if (name === "Overview")
    return (
      <svg className="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
        <path d="M4 12l8-8 8 8M6 10v9h12v-9" />
      </svg>
    );
  if (name === "Guardian")
    return (
      <svg className="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
        <circle cx="12" cy="8" r="3.5" />
        <path d="M5 20c0-4 3.1-6 7-6s7 2 7 6" />
      </svg>
    );
  if (name === "Companies")
    return (
      <svg className="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
        <path d="M4 20V8l8-4 8 4v12" />
        <path d="M9 20v-6h6v6" />
      </svg>
    );
  if (name === "Records")
    return (
      <svg className="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
        <path d="M6 3h12v18l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 21z" />
        <path d="M9 8h6M9 12h6" />
      </svg>
    );
  return (
    <svg className="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3v3M12 18v3M3 12h3M18 12h3" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z" />
    </svg>
  );
}

function SunIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6 16.8 7.2M7.2 16.8 5.6 18.4" />
    </svg>
  );
}
