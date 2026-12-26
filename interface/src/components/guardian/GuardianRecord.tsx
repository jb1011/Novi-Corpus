"use client";

import { useState, type ReactNode } from "react";
import type { WorldIdMe } from "@/lib/api/types";
import { GetWorldIdHelp } from "@/components/guardian/GetWorldIdHelp";
import { PersonhoodSeal } from "@/components/guardian/PersonhoodSeal";
import { WorldErrorNote } from "@/components/guardian/WorldErrorNote";
import { formatDate } from "@/lib/format";
import { shortAddress } from "@/components/onboarding/types";
import {
  ADMITTED_KIND,
  credentialKindLabel,
  isNoviException,
} from "@/lib/worldIdCredential";

/**
 * The guardian record, presentation only. The page owns session state and World's widget.
 * Kept separate so the instrument can be rendered against fixed data for design review.
 */
export function GuardianRecord({
  me,
  address,
  busy,
  loading,
  struck,
  error,
  onVerify,
  onAttest,
  attestBusy = false,
}: {
  me: WorldIdMe | null;
  address?: string;
  busy: boolean;
  loading: boolean;
  struck: boolean;
  error: string | null;
  onVerify: () => void;
  /** Absent = the step-up isn't wired on this surface. */
  onAttest?: () => void;
  attestBusy?: boolean;
}) {
  const verified = me?.verified ?? false;
  const waived = me?.credential === "waiver";
  const admitted = isNoviException(me?.credential);
  const formationReady = me?.formationReady ?? false;
  const seed = me?.nullifier ?? address ?? "novi-corpus";

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Guardian</h1>
          <p>
            The human on record for this wallet. Wyoming asks for a natural
            person behind every DAO LLC.
          </p>
        </div>
      </div>

      <div className="panel">
        <div className="guard-card">
          <div className="seal">
            <PersonhoodSeal seed={seed} verified={verified} struck={struck} />
          </div>
          <div className="gc-name">
            <b>
              {loading
                ? "Reading your record"
                : verified
                  ? "A human is on record"
                  : "No human is on record"}
            </b>
            <span>
              World ID proves one unique human is here, and tells us nothing
              else about them.
            </span>
          </div>
          <span
            className={
              verified ? (waived ? "badge pending" : "badge ok") : "badge"
            }
          >
            {loading
              ? "Reading"
              : verified
                ? waived
                  ? "Waiver"
                  : "In force"
                : "Not on record"}
          </span>
        </div>

        <div className="guard-actions">
          <button
            type="button"
            className={verified ? "btn sm" : "btn sm primary"}
            onClick={onVerify}
            disabled={busy || loading}
          >
            {busy
              ? "Starting…"
              : verified
                ? "Verify again"
                : "Verify with World ID"}
          </button>
          <dl className="guard-meta">
            {address ? (
              <div>
                <dt>Wallet</dt>
                <dd>{shortAddress(address)}</dd>
              </div>
            ) : null}
            {verified && me?.verifiedAt ? (
              <div>
                <dt>Struck</dt>
                <dd>{formatDate(me.verifiedAt)}</dd>
              </div>
            ) : null}
          </dl>
        </div>

        {!verified && !loading ? (
          <div className="guard-help">
            <GetWorldIdHelp look="dash" />
          </div>
        ) : null}

        <div className={formationReady ? "guard-facts four" : "guard-facts"}>
          <Fact label="Standing">
            <span className={verified ? (waived ? "warn" : "ok") : undefined}>
              {verified
                ? waived
                  ? "Waiver on record"
                  : "Accountable human"
                : "Not on record"}
            </span>
          </Fact>
          <Fact
            label="Credential"
            hint={admitted ? undefined : "Orb or document grade"}
          >
            {verified ? credentialKindLabel(me?.credential, "verified") : "None"}
          </Fact>
          <Fact
            label="Legal entities"
            hint={
              me?.maxEntities != null
                ? `this account is capped at ${me.maxEntities}`
                : "no ceiling. One human may form as many as they like"
            }
          >
            {verified || me?.entitiesUsed != null
              ? me?.maxEntities != null
                ? `${me.entitiesUsed ?? 0} / ${me.maxEntities}`
                : `${me?.entitiesUsed ?? 0}`
              : "None"}
          </Fact>
          {formationReady ? (
            <Fact label="Formation ready" hint="adult, document backed">
              Age {me?.attestation?.minAge ?? 18}+ proven
            </Fact>
          ) : null}
        </div>
      </div>

      {verified && !formationReady && me?.attestAvailable && onAttest ? (
        <div className="panel" style={{ marginTop: 16 }}>
          <div className="panel-head">
            <h2>Formation ready</h2>
          </div>
          <div className="panel-body">
            <p>
              Your record proves a unique human. Filing a real Wyoming LLC also
              takes an adult. Prove age with a document and we learn exactly one
              thing more about you: that you are over 18.
            </p>
            <p className="quiet">
              Needs an NFC passport in World App, available in about a dozen
              countries. An Orb alone cannot do this.
            </p>
            <button
              type="button"
              className="btn sm"
              onClick={onAttest}
              disabled={attestBusy}
            >
              {attestBusy ? "Starting…" : "Prove age"}
            </button>
          </div>
        </div>
      ) : null}

      <div className="guard-split">
        <div className="panel">
          <div className="panel-head">
            <h2>What we hold on you</h2>
            {verified && me?.nullifier ? (
              <CopyLine value={me.nullifier} />
            ) : null}
          </div>
          <div className="panel-body">
            {verified && me?.nullifier ? (
              <code className="nullifier">{me.nullifier}</code>
            ) : (
              <p className="quiet">Nothing on file</p>
            )}
            <p>
              A nullifier: one value, unique to you inside Novi Corpus and
              meaningless anywhere else. It is the whole of your identity here.
              No name, no document, no wallet linkage.
            </p>
            <div className="guard-mark">
              <div className="seal sm">
                <PersonhoodSeal seed={seed} verified={verified} compact />
              </div>
              <p className="quiet">
                {verified
                  ? "Your mark is drawn from this value. The same human always strikes the same figure."
                  : "Your mark is struck from that value the moment you verify."}
              </p>
            </div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <h2>What the record binds</h2>
          </div>
          <div className="panel-body clauses">
            <div>
              <b>Control</b>
              <p>
                Every agent under this account inherits a named controller who
                can pause it, claw back its funds, and dissolve the company.
              </p>
            </div>
            <div>
              <b>Uniqueness</b>
              <p>
                One person cannot quietly run many accounts. The same human is
                refused a second guardianship.
              </p>
            </div>
            <div>
              <b>Privacy</b>
              <p>
                The proof travels without you. We learn that a unique human
                verified, never which one.
              </p>
            </div>
          </div>
        </div>
      </div>

      <p className="guard-world">
        {admitted ? (
          ADMITTED_KIND.charAt(0).toUpperCase() + ADMITTED_KIND.slice(1)
        ) : (
          <a href="https://world.org/world-id" target="_blank" rel="noreferrer">
            Personhood verified by World ID
          </a>
        )}
      </p>

      {error ? (
        <div style={{ marginTop: 16 }}>
          <WorldErrorNote error={error} look="dash" />
        </div>
      ) : null}
    </>
  );
}

function Fact({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div>
      <span className="k">{label}</span>
      <div className="v">{children}</div>
      {hint ? <span className="h">{hint}</span> : null}
    </div>
  );
}

function CopyLine({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn sm"
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1600);
        });
      }}
    >
      {copied ? "Copied" : "Copy nullifier"}
    </button>
  );
}
