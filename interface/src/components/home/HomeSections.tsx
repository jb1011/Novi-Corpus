"use client";

import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { PricingPlans } from "@/components/home/PricingPlans";

const TABS = ["guardian", "company", "body", "money"] as const;
type TabId = (typeof TABS)[number];

const TAB_LABEL: Record<TabId, string> = {
  guardian: "Guardian",
  company: "Company",
  body: "Legal body",
  money: "Money",
};

export function HomeSections() {
  const rootRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<TabId>("guardian");

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const staticView = new URLSearchParams(location.search).has("static");
    const reveals = root.querySelectorAll(".reveal");
    let io: IntersectionObserver | undefined;
    if (reduce || staticView) {
      reveals.forEach((el) => el.classList.add("in"));
    } else {
      io = new IntersectionObserver(
        (entries) => {
          entries.forEach((en) => {
            if (!en.isIntersecting) return;
            en.target.classList.add("in");
            io?.unobserve(en.target);
          });
        },
        { rootMargin: "0px 0px -8% 0px", threshold: 0.12 },
      );
      reveals.forEach((el) => io?.observe(el));
    }
    const aio = new IntersectionObserver(
      (entries) => {
        entries.forEach((en) => {
          if (!en.isIntersecting) return;
          en.target.classList.add("lit");
          aio.unobserve(en.target);
        });
      },
      { threshold: 0.4 },
    );
    root.querySelectorAll(".attest").forEach((el) => aio.observe(el));
    return () => {
      io?.disconnect();
      aio.disconnect();
    };
  }, []);

  function showTab(id: TabId) {
    setTab(id);
  }

  function onTabKey(e: KeyboardEvent<HTMLButtonElement>, id: TabId) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const i = TABS.indexOf(id);
    const next =
      TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
    showTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  }

  return (
    <div ref={rootRef}>
      <section className="sec wrap" id="how">
        <div className="sec-head center">
          <div className="eyebrow reveal" style={{ justifyContent: "center" }}>
            <span className="bar" />
            <span>How it works</span>
            <span className="bar" />
          </div>
          <h2 className="reveal">The four parts of a legal body.</h2>
        </div>

        <div className="tabs" role="tablist" aria-label="How it works">
          {TABS.map((id) => (
            <button
              key={id}
              id={`tab-${id}`}
              className={tab === id ? "tab on" : "tab"}
              type="button"
              role="tab"
              aria-selected={tab === id}
              aria-controls={`t-${id}`}
              data-tab={id}
              onClick={() => showTab(id)}
              onKeyDown={(e) => onTabKey(e, id)}
            >
              {TAB_LABEL[id]}
            </button>
          ))}
        </div>

        <div className="tab-shell">
          <Panel id="guardian" tab={tab} accent="acc-blue">
            <GuardianViz />
            <div className="info">
              <h3>A real person stands behind it.</h3>
              <p className="sub">
                Every legal body has one guardian, verified as a human, named in
                the filing.
              </p>
              <div className="ilist">
                <Item
                  title="One human, one account"
                  text="World ID proves one real person holds the account."
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  >
                    <circle cx="12" cy="8" r="3.2" />
                    <path d="M5 20c1-4 3.6-6 7-6s6 2 7 6" />
                  </svg>
                </Item>
                <Item
                  title="Named in the filing"
                  text="The guardian is named on the public record."
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  >
                    <path d="M6 3h8l4 4v14H6z" />
                    <path d="M14 3v4h4M9 12h6M9 16h4" />
                  </svg>
                </Item>
                <Item
                  title="Someone to answer"
                  text="Disputes have a person and a court behind them."
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  >
                    <path d="M12 4v16M7 20h10" />
                    <path d="M5 8h14M8 8l-3 6h6zM16 8l-3 6h6z" />
                  </svg>
                </Item>
              </div>
            </div>
          </Panel>

          <Panel id="company" tab={tab} accent="acc-gold">
            <CompanyViz />
            <div className="info">
              <h3>A real company, filed in Wyoming.</h3>
              <p className="sub">
                A DAO LLC with a registered agent and a state behind it.
              </p>
              <div className="ilist">
                <Item
                  title="Why Wyoming"
                  text="The statute recognises a company run by a smart contract, with one person in control."
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  >
                    <path d="M4 20V9l8-4 8 4v11M9 20v-6h6v6M4 20h16" />
                  </svg>
                </Item>
                <Item
                  title="Filed with the state"
                  text="State fee paid, registered agent named, documents on the record."
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                  >
                    <path d="M20 6L9 17l-5-5" />
                  </svg>
                </Item>
                <Item
                  title="One company, many agents"
                  text="One filing covers every agent the body runs."
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  >
                    <path d="M12 3l8 4-8 4-8-4z" />
                    <path d="M4 12l8 4 8-4M4 17l8 4 8-4" />
                  </svg>
                </Item>
              </div>
            </div>
          </Panel>

          <Panel id="body" tab={tab} accent="acc-mint">
            <BodyViz />
            <div className="info">
              <h3>The bridge between the two.</h3>
              <p className="sub">
                The legal body is what ties a company to an agent, and makes the
                link checkable.
              </p>
              <div className="ilist">
                <Item
                  title="Identity bound"
                  text="The agent's on-chain identity becomes the agent of record of that company."
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  >
                    <path d="M9 7H7a5 5 0 000 10h2M15 7h2a5 5 0 010 10h-2M8 12h8" />
                  </svg>
                </Item>
                <Item
                  title="Rules enforced"
                  text="Spending limits live in the operating agreement."
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  >
                    <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
                    <circle cx="16" cy="7" r="2" />
                    <circle cx="10" cy="17" r="2" />
                  </svg>
                </Item>
                <Item
                  title="Anyone can check"
                  text="The link, the guardian and the standing are public."
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  >
                    <path d="M12 3l8 4v5c0 5-3.4 8-8 9-4.6-1-8-4-8-9V7z" />
                    <path d="M9 12l2 2 4-4" />
                  </svg>
                </Item>
              </div>
            </div>
          </Panel>

          <Panel id="money" tab={tab} accent="acc-blue">
            <MoneyViz />
            <div className="info">
              <h3>The live product holds no money.</h3>
              <p className="sub">
                A grant says what the agent may do. Novi Corpus holds no funds
                and stops no payment.
              </p>
              <div className="ilist">
                <Item
                  title="Wallet options"
                  text="Custody with us, with you, or with a guardian. Same rules either way."
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  >
                    <path d="M12 3l8 4v5c0 5-3.4 8-8 9-4.6-1-8-4-8-9V7z" />
                    <path d="M9 12l2 2 4-4" />
                  </svg>
                </Item>
                <Item
                  title="Paid per call"
                  text="Agents pay for APIs and services as they use them, over x402."
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  >
                    <path d="M13 2L4 14h7l-1 8 9-12h-7z" />
                  </svg>
                </Item>
                <Item
                  title="Settled for good"
                  text="Every payment stands, and the record shows it next to the job."
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                  >
                    <path d="M20 6L9 17l-5-5" />
                  </svg>
                </Item>
              </div>
            </div>
          </Panel>
        </div>
      </section>

      <section
        className="sec wrap"
        style={{ borderTop: "1px solid var(--line)" }}
      >
        <div className="sec-head center">
          <div className="eyebrow reveal" style={{ justifyContent: "center" }}>
            <span className="bar" />
            <span>What it can do</span>
            <span className="bar" />
          </div>
          <h2 className="reveal">
            {"Once it's a party, it can act like one."}
          </h2>
        </div>
        <div className="acts">
          <Act title="Send an invoice" text="In its own name">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              <path d="M6 3h8l4 4v14H6z" />
              <path d="M14 3v4h4M9 12h6M9 16h6" />
            </svg>
          </Act>
          <Act delay="d1" title="Sign a contract" text="Inside your limits">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              <path d="M4 19c2-3 3.4-6 4.8-6s.6 4 2.1 4 2.6-3 4-3 1 2 2.6 2H21" />
            </svg>
          </Act>
          <Act delay="d2" title="Hire another agent" text="And pay per job">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              <circle cx="9" cy="8" r="3" />
              <path d="M3 19c.8-3 3-4.6 6-4.6s5.2 1.6 6 4.6M17 8h4M19 6v4" />
            </svg>
          </Act>
          <Act title="Get paid" text="USDC, final">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              <rect x="3" y="6" width="18" height="13" rx="2" />
              <path d="M3 11h18M16 15h2" />
            </svg>
          </Act>
          <Act delay="d1" title="Name a grant" text="What the agent may do">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              <path d="M12 3v18M7 8h7a3 3 0 010 6H9a3 3 0 000 6h6" />
            </svg>
          </Act>
          <Act delay="d2" title="Prove its standing" text="Anyone can check">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              <path d="M12 3l8 4v5c0 5-3.4 8-8 9-4.6-1-8-4-8-9V7z" />
              <path d="M9 12l2 2 4-4" />
            </svg>
          </Act>
        </div>
        <div className="pills reveal">
          <Link className="pill-link" href="/start?path=form">
            Form a company
          </Link>
          <Link className="pill-link" href="/start?path=declare">
            Bring your own company
          </Link>
          <Link className="pill-link" href="/start">
            Bring your own agent
          </Link>
          <a className="pill-link" href="#how">
            Wallet options
          </a>
          <Link className="pill-link" href="/records">
            Public records
          </Link>
          <a className="pill-link" href="#how">
            Payments
          </a>
        </div>
      </section>

      <section
        className="sec wrap"
        style={{ borderTop: "1px solid var(--line)" }}
      >
        <div className="feat">
          <div>
            <div className="eyebrow reveal">
              <span className="bar" />
              <span>The proof</span>
            </div>
            <h2
              className="reveal"
              style={{ fontSize: "clamp(32px, 3.6vw, 46px)", marginTop: 16 }}
            >
              Anyone can check it.
            </h2>
            <p
              className="lead reveal d1"
              style={{ fontSize: 17, marginTop: 16 }}
            >
              Every company has a public page: who stands behind it, what the
              agent may do, and whether it is still in good standing. Anyone can
              read it.
            </p>
            <div className="list">
              <div className="it reveal">
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M20 6L9 17l-5-5" />
                </svg>
                <span>Signed at the moment it happens.</span>
              </div>
              <div className="it reveal d1">
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M20 6L9 17l-5-5" />
                </svg>
                <span>Documents are hashed, so an altered copy shows.</span>
              </div>
            </div>
          </div>
          <div className="art reveal d1">
            <div className="glow" />
            <div className="attest">
              <div className="hd">
                <span className="dot" />
                Record · agent 897830
                <span className="badge ok" style={{ marginLeft: "auto" }}>
                  Verified
                </span>
              </div>
              <div className="bd">
                <RecordLine label="Company formed" hash="0x4c…9a1" />
                <RecordLine label="Guardian named" hash="0x7d…02b" />
                <RecordLine label="Agent linked" hash="0x1f…e44" />
                <RecordLine label="Standing checked today" hash="0x2b…77c" />
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginTop: 18,
                  }}
                >
                  <span style={{ fontSize: 12, color: "var(--dim)" }}>
                    Open to anyone
                  </span>
                  <Link className="btn sm" href="/records">
                    Open record
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section
        className="sec wrap"
        id="pricing"
        style={{ borderTop: "1px solid var(--line)" }}
      >
        <div className="sec-head center">
          <div className="eyebrow reveal" style={{ justifyContent: "center" }}>
            <span className="bar" />
            <span>Pricing</span>
            <span className="bar" />
          </div>
          <h2 className="reveal">
            Pay for the company.
            <br />
            Not for the theatre.
          </h2>
          <p className="reveal d1">
            One price to form it, one yearly check to keep it standing, and a
            platform plan when you run many agents. We do not take a cut of what
            your agent earns.
          </p>
          <div className="sample reveal">
            <span className="dot" />
            Sample pricing for layout. Numbers to confirm.
          </div>
        </div>
        <div className="reveal" style={{ marginTop: 48 }}>
          <PricingPlans />
        </div>
        <div className="reveal" style={{ marginTop: 28, textAlign: "center" }}>
          <Link className="btn" href="/pricing">
            See pricing and packages
          </Link>
        </div>
      </section>

      <section className="cta2">
        <div className="glow" />
        <div className="wrap" style={{ position: "relative" }}>
          <div className="eyebrow" style={{ justifyContent: "center" }}>
            <span className="bar" />
            <span>Start</span>
            <span className="bar" />
          </div>
          <h2 style={{ marginTop: 22 }}>
            Give your agent a name it can be held to.
          </h2>
          <p>
            Formation takes minutes. The company, the guardian and the public
            record are handled for you.
          </p>
          <div
            className="cta"
            style={{ justifyContent: "center", marginTop: 34 }}
          >
            <Link className="btn primary" href="/start">
              Create a legal body
            </Link>
            <Link className="btn" href="/agents">
              Open the dashboard
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}

function Panel({
  id,
  tab,
  accent,
  children,
}: {
  id: TabId;
  tab: TabId;
  accent: string;
  children: ReactNode;
}) {
  const on = tab === id;
  return (
    <article
      className={on ? `tpanel on ${accent}` : `tpanel ${accent}`}
      id={`t-${id}`}
      role="tabpanel"
      hidden={!on}
    >
      {children}
    </article>
  );
}

function Item({
  title,
  text,
  children,
}: {
  title: string;
  text: string;
  children: ReactNode;
}) {
  return (
    <div className="iitem">
      <span className="ico">{children}</span>
      <div>
        <b>{title}</b>
        <p>{text}</p>
      </div>
      <span className="arw">→</span>
    </div>
  );
}

function Act({
  delay,
  title,
  text,
  children,
}: {
  delay?: string;
  title: string;
  text: string;
  children: ReactNode;
}) {
  return (
    <div className={delay ? `act reveal ${delay}` : "act reveal"}>
      <span className="ai">{children}</span>
      <b>{title}</b>
      <span>{text}</span>
    </div>
  );
}

function RecordLine({ label, hash }: { label: string; hash: string }) {
  return (
    <div className="line">
      <span>{label}</span>
      <span className="hashl">{hash}</span>
      <span className="sig">signed</span>
    </div>
  );
}

function GuardianViz() {
  return (
    <div className="viz">
      <svg viewBox="112 88 312 284" className="v-guardian" aria-hidden="true">
        <circle
          className="ring1"
          cx="260"
          cy="205"
          r="150"
          fill="none"
          stroke="var(--line-2)"
          strokeDasharray="3 7"
        />
        <circle
          className="ring2"
          cx="260"
          cy="205"
          r="112"
          fill="none"
          stroke="var(--line)"
        />
        <rect
          x="176"
          y="128"
          width="168"
          height="196"
          rx="18"
          fill="var(--panel)"
          stroke="var(--line-2)"
        />
        <circle
          cx="260"
          cy="186"
          r="30"
          fill="none"
          stroke="var(--blue-hi)"
          strokeWidth="1.4"
        />
        <path
          d="M248 186a12 12 0 1024 0 12 12 0 10-24 0"
          fill="none"
          stroke="var(--blue-hi)"
          strokeWidth="1.4"
        />
        <path
          d="M236 246c7-14 15-20 24-20s17 6 24 20"
          fill="none"
          stroke="var(--blue-hi)"
          strokeWidth="1.4"
        />
        <rect
          x="206"
          y="262"
          width="108"
          height="6"
          rx="3"
          fill="var(--line-2)"
        />
        <rect x="222" y="280" width="76" height="6" rx="3" fill="var(--line)" />
        <g className="stampg">
          <rect
            x="292"
            y="286"
            width="104"
            height="30"
            rx="8"
            fill="var(--panel)"
            stroke="var(--mint)"
          />
          <path
            d="M314 301l6 6 12-13"
            stroke="var(--mint)"
            strokeWidth="2"
            fill="none"
          />
          <text
            x="336"
            y="305"
            fill="var(--mint)"
            fontFamily="Archivo"
            fontSize="10"
            letterSpacing="1"
          >
            HUMAN
          </text>
        </g>
      </svg>
    </div>
  );
}

function CompanyViz() {
  return (
    <div className="viz">
      <svg viewBox="110 60 300 320" className="v-company" aria-hidden="true">
        <rect
          x="132"
          y="86"
          width="256"
          height="250"
          rx="8"
          fill="var(--panel)"
          stroke="var(--line-2)"
        />
        <rect
          x="132"
          y="86"
          width="256"
          height="34"
          rx="8"
          fill="var(--panel-3)"
        />
        <path
          d="M156 108h60M156 108h0"
          stroke="var(--line-2)"
          strokeWidth="2"
        />
        <path
          d="M156 150h120M156 172h150M156 194h96"
          stroke="var(--line-2)"
          strokeWidth="4"
          strokeLinecap="round"
        />
        <path
          d="M156 226h70"
          stroke="var(--line)"
          strokeWidth="4"
          strokeLinecap="round"
        />
        <circle
          cx="322"
          cy="272"
          r="34"
          fill="none"
          stroke="var(--gold)"
          strokeWidth="1.6"
        />
        <circle
          cx="322"
          cy="272"
          r="24"
          fill="none"
          stroke="var(--gold)"
          strokeWidth="1"
          strokeDasharray="3 4"
        />
        <path
          d="M310 272l8 8 16-17"
          stroke="var(--gold)"
          strokeWidth="2"
          fill="none"
        />
        <g className="stampg">
          <rect
            x="292"
            y="330"
            width="98"
            height="28"
            rx="7"
            fill="var(--panel)"
            stroke="var(--gold)"
          />
          <text
            x="308"
            y="349"
            fill="var(--gold)"
            fontFamily="Archivo"
            fontSize="11"
            letterSpacing="1.6"
          >
            FILED
          </text>
        </g>
      </svg>
    </div>
  );
}

function BodyViz() {
  return (
    <div className="viz">
      <svg viewBox="0 0 480 420" className="v-body" aria-hidden="true">
        <circle
          className="orbit"
          cx="240"
          cy="200"
          r="164"
          fill="none"
          stroke="var(--line-2)"
          strokeDasharray="2.5 8"
        />
        <circle cx="240" cy="200" r="122" fill="none" stroke="var(--line)" />
        <path d="M118 200 H362" stroke="url(#bodybond)" strokeWidth="1.5" />
        <circle
          cx="240"
          cy="200"
          r="56"
          fill="var(--panel)"
          stroke="var(--mint)"
          strokeWidth="1.4"
        />
        <circle cx="240" cy="200" r="46" fill="none" stroke="var(--line)" />
        <circle
          cx="226"
          cy="200"
          r="18"
          fill="none"
          stroke="var(--blue-hi)"
          strokeWidth="1.5"
        />
        <circle
          cx="254"
          cy="200"
          r="18"
          fill="none"
          stroke="var(--mint)"
          strokeWidth="1.5"
        />
        <circle cx="240" cy="78" r="3.5" fill="var(--gold)" />
        <circle
          cx="118"
          cy="200"
          r="30"
          fill="var(--panel)"
          stroke="var(--line-2)"
        />
        <path
          d="M106 208 V194 L118 185 L130 194 V208"
          fill="none"
          stroke="var(--ink)"
          strokeWidth="1.3"
        />
        <path
          d="M110 208 V200 H114 V208 M122 208 V200 H126 V208 M104 208 H132"
          fill="none"
          stroke="var(--ink)"
          strokeWidth="1.3"
        />
        <text
          x="118"
          y="250"
          textAnchor="middle"
          fill="var(--ink)"
          fontFamily="Archivo"
          fontSize="12"
          fontWeight="500"
        >
          Company
        </text>
        <circle
          cx="362"
          cy="200"
          r="30"
          fill="var(--panel)"
          stroke="var(--line-2)"
        />
        <circle
          cx="362"
          cy="198"
          r="9"
          fill="none"
          stroke="var(--ink)"
          strokeWidth="1.3"
        />
        <circle cx="362" cy="198" r="3" fill="var(--mint)" />
        <text
          x="362"
          y="250"
          textAnchor="middle"
          fill="var(--ink)"
          fontFamily="Archivo"
          fontSize="12"
          fontWeight="500"
        >
          Agent
        </text>
        <text
          fill="var(--dim)"
          fontFamily="Archivo"
          fontSize="9"
          letterSpacing="2.8"
        >
          <textPath href="#bodytop" startOffset="50%" textAnchor="middle">
            PUBLIC RECORD
          </textPath>
        </text>
        <text
          fill="var(--mint)"
          fontFamily="Archivo"
          fontSize="10"
          letterSpacing="2.2"
        >
          <textPath href="#bodybot" startOffset="50%" textAnchor="middle">
            IN GOOD STANDING
          </textPath>
        </text>
        <defs>
          <linearGradient
            id="bodybond"
            x1="118"
            y1="200"
            x2="362"
            y2="200"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0" stopColor="var(--blue-hi)" />
            <stop offset="1" stopColor="var(--mint)" />
          </linearGradient>
          <path id="bodytop" d="M108 186 A138 138 0 0 0 372 186" fill="none" />
          <path id="bodybot" d="M102 214 A150 150 0 0 1 378 214" fill="none" />
        </defs>
      </svg>
    </div>
  );
}

function MoneyViz() {
  return (
    <div className="viz">
      <svg viewBox="90 100 340 260" className="v-money" aria-hidden="true">
        <svg
          x="184"
          y="120"
          width="152"
          height="152"
          viewBox="0 0 32 32"
          aria-hidden="true"
        >
          <circle fill="#3E73C4" cx="16" cy="16" r="16" />
          <path
            fill="#FFF"
            d="M20.022 18.124c0-2.124-1.28-2.852-3.84-3.156-1.828-.243-2.193-.728-2.193-1.578 0-.85.61-1.396 1.828-1.396 1.097 0 1.707.364 2.011 1.275a.458.458 0 00.427.303h.975a.416.416 0 00.427-.425v-.06a3.04 3.04 0 00-2.743-2.489V9.142c0-.243-.183-.425-.487-.486h-.915c-.243 0-.426.182-.487.486v1.396c-1.829.242-2.986 1.456-2.986 2.974 0 2.002 1.218 2.791 3.778 3.095 1.707.303 2.255.668 2.255 1.639 0 .97-.853 1.638-2.011 1.638-1.585 0-2.133-.667-2.316-1.578-.06-.242-.244-.364-.427-.364h-1.036a.416.416 0 00-.426.425v.06c.243 1.518 1.219 2.61 3.23 2.914v1.457c0 .242.183.425.487.485h.915c.243 0 .426-.182.487-.485V21.34c1.829-.303 3.047-1.578 3.047-3.217z"
          />
          <path
            fill="#FFF"
            d="M12.892 24.497c-4.754-1.7-7.192-6.98-5.424-11.653.914-2.55 2.925-4.491 5.424-5.402.244-.121.365-.303.365-.607v-.85c0-.242-.121-.424-.365-.485-.061 0-.183 0-.244.06a10.895 10.895 0 00-7.13 13.717c1.096 3.4 3.717 6.01 7.13 7.102.244.121.488 0 .548-.243.061-.06.061-.122.061-.243v-.85c0-.182-.182-.424-.365-.546zm6.46-18.936c-.244-.122-.488 0-.548.242-.061.061-.061.122-.061.243v.85c0 .243.182.485.365.607 4.754 1.7 7.192 6.98 5.424 11.653-.914 2.55-2.925 4.491-5.424 5.402-.244.121-.365.303-.365.607v.85c0 .242.121.424.365.485.061 0 .183 0 .244-.06a10.895 10.895 0 007.13-13.717c-1.096-3.46-3.778-6.07-7.13-7.162z"
          />
        </svg>
        <path d="M120 300h280" stroke="var(--line-2)" />
        <path
          className="payfill"
          d="M120 300h180"
          stroke="url(#pg)"
          strokeWidth="2"
        />
        <circle className="paydot" cx="300" cy="300" r="5" fill="var(--mint)" />
        <text
          x="120"
          y="326"
          fill="var(--dim)"
          fontFamily="Archivo"
          fontSize="10"
        >
          REQUEST
        </text>
        <text
          x="400"
          y="326"
          fill="var(--dim)"
          fontFamily="Archivo"
          fontSize="10"
          textAnchor="end"
        >
          FINAL 0.4s
        </text>
        <defs>
          <linearGradient
            id="pg"
            x1="120"
            y1="300"
            x2="400"
            y2="300"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0" stopColor="#DCE9FB" />
            <stop offset="1" stopColor="#5E9BEF" />
          </linearGradient>
        </defs>
      </svg>
    </div>
  );
}
