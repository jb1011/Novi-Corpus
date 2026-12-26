'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { shortAddress } from '@/components/onboarding/types';
import { ExternalMark } from '@/components/home/ExternalMark';
import { getAuthSessionSnapshot, subscribeAuthSession } from '@/lib/api/config';

const THEME_KEY = 'novi-mock-theme';

export function HomeShell({ children, variant = "site" }: { children?: ReactNode; variant?: "site" | "record" }) {
  const pathname = usePathname();
  const onHome = pathname === '/';
  const how = onHome ? '#how' : '/#how';
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const megaRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number | null>(null);

  useLayoutEffect(() => {
    const saved = localStorage.getItem(THEME_KEY);
    const next = saved === 'light' || saved === 'dark' ? saved : 'light';
    document.documentElement.setAttribute('data-theme', next);
  }, []);

  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 8);
      if (window.scrollY > 60) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onClick = (e: MouseEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (megaRef.current?.contains(target) || btnRef.current?.contains(target)) return;
      setOpen(false);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('keydown', onKey);
    document.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('scroll', onScroll);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('click', onClick);
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
    };
  }, []);

  function openMenu() {
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    setOpen(true);
  }

  function closeMenu(delay = 0) {
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setOpen(false), delay);
  }

  function chooseTheme(next: 'dark' | 'light') {
    const style = document.createElement('style');
    style.appendChild(document.createTextNode('*,*::before,*::after{transition:none !important}'));
    document.head.appendChild(style);
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem(THEME_KEY, next);
    void document.body.offsetHeight;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        style.remove();
      });
    });
  }

  return (
    <div className="home2">
      <header className={scrolled ? 'topbar scrolled' : 'topbar'} id="topbar">
        <div className="in">
          <Link className="brand" href="/">
            {/* Plain img so the lockup keeps the mockup height and the light theme invert. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/home/lockup.svg" alt="Novi Corpus" />
          </Link>

          {variant === "record" ? (
            <span className="badge" style={{ marginLeft: 6 }}>Public record</span>
          ) : (
          <nav className="nav" style={{ gap: 22 }}>
            <button
              ref={btnRef}
              className="nav-link"
              id="prodBtn"
              type="button"
              aria-expanded={open}
              aria-controls="mega"
              onMouseEnter={openMenu}
              onMouseLeave={() => closeMenu(160)}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (hideTimer.current) window.clearTimeout(hideTimer.current);
                setOpen((value) => !value);
              }}
            >
              Products
              <svg className="cv" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M6 9l6 6 6-6" />
              </svg>
            </button>
            <a className="nav-link" href={how}>How it works</a>
            <Link className={pathname === '/pricing' ? 'nav-link on' : 'nav-link'} href="/pricing">Pricing</Link>
            <Link className={pathname === '/records' ? 'nav-link on' : 'nav-link'} href="/records">Records</Link>
          </nav>
          )}

          <div className="top-actions">
            <div className="switch" data-switch>
              <button type="button" data-theme-set="dark" aria-label="Dark" onClick={() => chooseTheme('dark')}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                  <path d="M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z" />
                </svg>
              </button>
              <button type="button" data-theme-set="light" aria-label="Light" onClick={() => chooseTheme('light')}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6 16.8 7.2M7.2 16.8 5.6 18.4" />
                </svg>
              </button>
            </div>
            {variant === "record" ? (
              <Link className="btn sm" href="/agents">Open app</Link>
            ) : (
              <>
                <HomeAccountButton />
                <Link className="btn sm primary" href="/start">Get started</Link>
              </>
            )}
          </div>
        </div>
      </header>

      {variant === "site" && (
      <div
        className={open ? 'mega open' : 'mega'}
        id="mega"
        role="menu"
        aria-label="Products"
        ref={megaRef}
        onMouseEnter={openMenu}
        onMouseLeave={() => closeMenu(160)}
      >
        <div className="sheet">
          <div className="col">
            <span className="tag">Company</span>
            <Link className="item" href="/start?path=form"><b>Form a company</b><span>A Wyoming DAO LLC, filed and linked to the agent.</span></Link>
            <Link className="item" href="/start?path=declare"><b>Bring your own company</b><span>Link an entity you already own.</span></Link>
            <Link className="item" href="/records"><b>Public records</b><span>Standing anyone can check, on a public page.</span></Link>
          </div>
          <div className="col">
            <span className="tag">Agents</span>
            <Link className="item" href="/start"><b>Bring your own agent</b><span>Attach an agent you already run.</span></Link>
            <Link className="item" href="/identity-link"><b>Identity link</b><span>Its identity is bound to the company.</span></Link>
            <Link className="item" href="/guardianship"><b>Guardianship</b><span>One verified human, named in the filing.</span></Link>
          </div>
          <div className="col">
            <span className="tag">Money</span>
            <Link className="item" href="/wallet-options"><b>Wallet options</b><span>The guardian wallet signs. Novi Corpus holds no keys.</span></Link>
            <Link className="item" href="/payments"><b>Payments</b><span>A grant says what the agent may do.</span></Link>
            <Link className="item" href="/settlement"><b>Settlement</b><span>Invoices and jobs come later.</span></Link>
          </div>
          <div className="promo">
            <div>
              <div className="mini">Start here</div>
              <h4>A legal body for your agent, in minutes.</h4>
            </div>
            <Link className="btn primary" href="/start">Create a legal body</Link>
          </div>
        </div>
      </div>
      )}

      <main>
        {children}
        {variant === "site" && (
        <footer className="f2">
          <div className="wrap">
            <div className="cols">
              <div>
                <Link className="brand" href="/">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/home/lockup.svg" alt="Novi Corpus" />
                </Link>
                <p className="small" style={{ marginTop: 14, maxWidth: 260 }}>Legal bodies for AI agents. Built on Arc, settled in USDC.</p>
              </div>
              <div>
                <h5>Product</h5>
                <Link href="/start?path=form">Form a company</Link>
                <Link href="/start?path=declare">Bring your own</Link>
                <Link href="/records">Public records</Link>
              </div>
              <div>
                <h5>Money</h5>
                <Link href="/wallet-options">Wallet options</Link>
                <Link href="/payments">Payments</Link>
                <Link href="/settlement">Settlement</Link>
              </div>
              <div>
                <h5>Platform</h5>
                <Link href="/pricing">Pricing</Link>
                <a href="https://docs.novicorpus.com">Docs<ExternalMark /></a>
                <a href="https://docs.novicorpus.com/developers/lookup-api/">API<ExternalMark /></a>
              </div>
              <div>
                <h5>Company</h5>
                <Link href="/about">About</Link>
                <Link href="/careers">Careers</Link>
                <Link href="/legal">Legal</Link>
              </div>
            </div>
            <div className="base">
              <span>© 2026 NoviCorpus, Inc.</span>
            </div>
          </div>
        </footer>
        )}
      </main>
    </div>
  );
}

function HomeAccountButton() {
  const session = useSyncExternalStore(subscribeAuthSession, getAuthSessionSnapshot, () => null);
  if (!session) {
    return (
      <Link className="btn sm" href="/login">
        Sign in
      </Link>
    );
  }
  return (
    <Link className="btn sm account" href="/agents">
      <i aria-hidden="true" />
      <span className="addr">{shortAddress(session.address)}</span>
      Dashboard
    </Link>
  );
}
