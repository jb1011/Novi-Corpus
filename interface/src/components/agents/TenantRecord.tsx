"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { PersonhoodSeal } from "@/components/guardian/PersonhoodSeal";
import { shortAddress } from "@/components/onboarding/types";
import type { WorldIdMe } from "@/lib/api/types";
import {
  ADMITTED_SHORT,
  credentialKindLabel,
  isNoviException,
} from "@/lib/worldIdCredential";

/**
 * The tenant of record: the account's identity at the head, its standing, then what operates
 * under it. Presentation only; the page owns the data and passes the connection and passkey
 * panels in as slots.
 */
export function TenantRecord({
  address,
  ensName,
  me,
  entityCount,
  connections,
  passkeys,
}: {
  address?: string;
  /** ENS primary name for the wallet, when it has one. */
  ensName?: string | null;
  me: WorldIdMe | null;
  entityCount: number | null;
  connections: ReactNode;
  passkeys: ReactNode;
}) {
  const verified = me?.verified ?? false;
  /** A waiver grants access, not personhood. `/world-id/me` returns `verified: true` for one, so
   *  without this branch an admin waiver wears the same green as an Orb proof. */
  const waived = me?.credential === "waiver";
  const admitted = isNoviException(me?.credential);
  const formationReady = me?.formationReady ?? false;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p>
            Everything under this account acts in the name of this wallet, and
            answers to the human behind it.
          </p>
        </div>
      </div>

      <div className="panel">
        <div className="guard-card">
          <div className="seal">
            <PersonhoodSeal
              seed={me?.nullifier ?? address ?? "novi-corpus"}
              verified={verified}
            />
          </div>
          <div className="gc-name">
            <b>
              {address ? (
                <AddressTitle address={address} ensName={ensName} />
              ) : (
                "Your account"
              )}
            </b>
            <span>Tenant of record</span>
          </div>
          <span
            className={
              verified ? (waived ? "badge pending" : "badge ok") : "badge"
            }
          >
            {verified && !waived
              ? admitted
                ? ADMITTED_SHORT
                : "World ID verified"
              : waived
                ? "Admin waiver"
                : "No human on record"}
          </span>
        </div>

        <div className={formationReady ? "guard-facts four" : "guard-facts"}>
          <div>
            <span className="k">Guardian</span>
            <div className="v">
              <Link
                href="/guardian"
                className={verified ? (waived ? "warn" : "ok") : undefined}
              >
                {verified
                  ? waived
                    ? "Waiver on record"
                    : "Accountable human"
                  : "Verify on the guardian page"}
              </Link>
            </div>
          </div>
          <div>
            <span className="k">Credential</span>
            <div className="v">
              {verified ? credentialKindLabel(me?.credential, "verified") : "None"}
            </div>
            {verified && admitted && !waived ? null : (
              <span className="h">
                {verified
                  ? waived
                    ? "access granted, not verified"
                    : "proof of personhood"
                  : "none yet"}
              </span>
            )}
          </div>
          <div>
            <span className="k">Legal entities</span>
            <div className="v">{entityCount ?? "None"}</div>
            <span className="h">agents under this account</span>
          </div>
          {formationReady ? (
            <div>
              <span className="k">Formation ready</span>
              <div className="v">
                Age {me?.attestation?.minAge ?? 18}+ proven
              </div>
              <span className="h">adult, document backed</span>
            </div>
          ) : null}
        </div>
      </div>

      <div className="guard-split">
        <div className="panel">
          <div className="panel-head">
            <h2>Active connections</h2>
          </div>
          <div className="panel-body">
            <p className="quiet">
              Keys that let an agent or tool act across the whole tenant. Per
              agent connections live on each agent dashboard.
            </p>
            {connections}
          </div>
        </div>
        <div className="panel">
          <div className="panel-head">
            <h2>Guardian passkeys</h2>
          </div>
          <div className="panel-body">
            <p className="quiet">
              Device passkeys that may authorize creating new agents. Revoking
              one never touches existing agents.
            </p>
            {passkeys}
          </div>
        </div>
      </div>
    </>
  );
}

/** The account's name where ENS gives it one, the address where it does not. Either way the raw
 *  address stays one click from the clipboard. */
function AddressTitle({
  address,
  ensName,
}: {
  address: string;
  ensName?: string | null;
}) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard
      .writeText(address)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      })
      .catch(() => {});
  };

  if (ensName) {
    return (
      <span className="addr-title">
        <span>
          {ensName} <span className="badge">ens</span>
        </span>
        <button type="button" className="addr-copy" onClick={copy}>
          {shortAddress(address)} · {copied ? "copied" : "copy"}
        </button>
      </span>
    );
  }

  return (
    <button
      type="button"
      className="addr-copy"
      title="Copy address"
      onClick={copy}
    >
      <span className="addr-full">{address}</span>
      <span className="addr-short">{shortAddress(address)}</span>
      <span>{copied ? "copied" : "copy"}</span>
    </button>
  );
}
