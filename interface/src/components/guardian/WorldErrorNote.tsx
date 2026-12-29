"use client";

import { Callout } from "@/components/onboarding/primitives";

/**
 * Turns World/API failures into something a person can act on.
 *
 * Shared by the guardian record and the onboarding step — it lived in both and drifted, which is
 * how `nullifier_replayed` reached a user as a raw code.
 */
export function WorldErrorNote({ error, look = "app" }: { error: string; look?: "app" | "dash" }) {
  const code = error.startsWith("world:") ? error.slice(6) : "";
  const note = (title: string, body: string) =>
    look === "dash" ? (
      <div className="note warn">
        <b>{title}</b> {body}
      </div>
    ) : (
      <Callout tone="warn" title={title}>
        {body}
      </Callout>
    );

  // World refuses a second proof from the same human for the same action. Not a failure — it is
  // the uniqueness rule, seen from the outside.
  if (code === "nullifier_replayed" || code === "max_verifications_reached")
    return note(
      "This human is already on record",
      look === "dash"
        ? "World will not issue a second proof for the same person here, so this account cannot be verified by a human who already backs another one. That is the guarantee working: one person, one account."
        : "World won't issue a second proof for the same person here, so this account can't be verified by a human who already backs another one. That's the guarantee working: one person, one account.",
    );

  if (code === "user_rejected" || code === "verification_rejected")
    return note(
      "Verification cancelled",
      look === "dash"
        ? "You dismissed the request in World App. Nothing was recorded. Start again whenever you are ready."
        : "You dismissed the request in World App. Nothing was recorded — start again whenever you're ready.",
    );

  // Step-up specific: the requested attribute couldn't be satisfied by this person's credential.
  if (code === "identity_attributes_not_matched")
    return note(
      look === "dash" ? "Your credential cannot prove that" : "Your credential can't prove that",
      look === "dash"
        ? "The age check needs a document credential, an NFC passport added in World App. An Orb verification alone does not carry it, and document support currently covers about a dozen countries."
        : "The age check needs a document credential — an NFC passport added in World App. An Orb verification alone doesn't carry it, and document support currently covers about a dozen countries.",
    );

  if (code === "credential_unavailable")
    return note(
      "Stronger credential required",
      look === "dash"
        ? "This needs an Orb or document grade credential. A device only World ID is not enough to be legally accountable for an agent."
        : "This needs an Orb or document-grade credential. A device-only World ID isn't enough to be legally accountable for an agent.",
    );

  if (code === "invalid_network" || code === "invalid_merkle_root")
    return note(
      look === "dash" ? "World ID could not be checked right now" : "World ID couldn't be checked right now",
      "World rejected the proof as out of date. Reopen World App so it can refresh, then try again.",
    );

  if (error.toLowerCase().includes("already the guardian"))
    return note(
      "This human already backs another account",
      "The uniqueness rule, working as intended: one person cannot quietly hold two separate guardianships.",
    );

  return note("Not verified", code || error);
}
