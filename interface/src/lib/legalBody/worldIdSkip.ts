"use client";

import { useSyncExternalStore } from "react";

/**
 * A temporary way past the World ID step, kept for this browser tab only.
 *
 * It does not write a person on record. The server still refuses a company or an order that
 * needs a real human. The skip only lets the screens ahead be opened.
 */
const KEY = "novi-world-id-skip";
const EVENT = "novi-world-id-skip";

function walletKey(address: string): string {
  return address.toLowerCase();
}

export function worldIdSkipped(address: string | null | undefined): boolean {
  if (!address || typeof sessionStorage === "undefined") return false;
  try {
    return sessionStorage.getItem(KEY) === walletKey(address);
  } catch {
    return false;
  }
}

export function skipWorldIdForNow(address: string): void {
  try {
    sessionStorage.setItem(KEY, walletKey(address));
  } catch {
    return;
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onStore: () => void): () => void {
  window.addEventListener(EVENT, onStore);
  return () => window.removeEventListener(EVENT, onStore);
}

export function useWorldIdSkipped(address: string | null | undefined): boolean {
  return useSyncExternalStore(
    subscribe,
    () => worldIdSkipped(address),
    () => false,
  );
}
