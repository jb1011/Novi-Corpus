"use client";

import Link from "next/link";
import { useLayoutEffect, type ReactNode } from "react";
import { useAuth } from "@/components/onboarding/AuthProvider";

const THEME_KEY = "novi-mock-theme";

/** The formation mockup's frame: the set up bar, the theme switch, and a way out. */
export function FormationShell({ children }: { children: ReactNode }) {
  const { session } = useAuth();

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
    <div className="fsetup">
      <header className="topbar">
        <div className="in">
          <Link className="brand" href="/">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/home/lockup.svg" alt="Novi Corpus" />
          </Link>
          <span className="badge">Set up</span>
          <div className="top-actions">
            <div className="switch" data-switch>
              <button type="button" data-theme-set="dark" aria-label="Dark" onClick={() => chooseTheme("dark")}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                  <path d="M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z" />
                </svg>
              </button>
              <button type="button" data-theme-set="light" aria-label="Light" onClick={() => chooseTheme("light")}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6 16.8 7.2M7.2 16.8 5.6 18.4" />
                </svg>
              </button>
            </div>
            <Link className="btn sm" href={session ? "/agents" : "/"}>
              Save and exit
            </Link>
          </div>
        </div>
      </header>
      {children}
    </div>
  );
}
