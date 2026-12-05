"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Wordmark } from "@/components/landing/Wordmark";
import {
  type GrantNoticePageState,
  GrantNoticePanel,
} from "@/components/legalBody/GrantNoticePanel";
import { cancelGrantRequest, readGrantNotice, reportGrantNotice } from "@/lib/api/legalBodyClient";
import { ApiError } from "@/lib/api/types";
import { afterCancel, afterReport, noticeTokenOf } from "@/lib/legalBody/grantNotice";

/**
 * `/legal-body/notice#t=<token>`: the page a notice to the Guardian's recorded email address links
 * to. The token is read from the address's fragment only, which a browser never sends to a server,
 * and posted in a JSON body to the link's three doors (read, cancel, report). No session is needed
 * or read: the token is the one credential.
 */

/** The fragment, as the browser holds it; null on the server, which never sees it. */
function subscribeToHash(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}
const hashNow = () => window.location.hash;
const noHash = () => null;

/** A refusal as the page shows it: a link that names no working notice is the page's own words;
 *  any other refusal or failure, the sentence as served. */
function failedState(err: unknown): GrantNoticePageState {
  if (err instanceof ApiError && err.code === "notice_not_found") return { kind: "not_found" };
  return { kind: "failed", message: err instanceof Error ? err.message : String(err) };
}

export function GrantNoticePage() {
  const hash = useSyncExternalStore(subscribeToHash, hashNow, noHash);
  // Undefined until the browser's fragment is read; null for one that holds no token.
  const token = hash === null ? undefined : noticeTokenOf(hash);
  // What was read for a token: a fragment changed to another link is read anew.
  const [read, setRead] = useState<{ token: string; page: GrantNoticePageState } | null>(null);

  useEffect(() => {
    if (typeof token !== "string") return;
    let live = true;
    readGrantNotice(token).then(
      (view) => {
        if (live) setRead({ token, page: { kind: "read", view, busy: null, error: null } });
      },
      (err: unknown) => {
        if (live) setRead({ token, page: failedState(err) });
      },
    );
    return () => {
      live = false;
    };
  }, [token]);

  const page: GrantNoticePageState =
    token === undefined
      ? { kind: "reading" }
      : token === null
        ? { kind: "not_found" }
        : read !== null && read.token === token
          ? read.page
          : { kind: "reading" };

  /** One click on a door: the button busy, then the view the server's answer leaves, or the
   *  server's sentence beside the view as it was. */
  async function act(action: "cancel" | "report") {
    if (typeof token !== "string" || page.kind !== "read" || page.busy !== null) return;
    const before = page;
    setRead({ token, page: { ...before, busy: action === "cancel" ? "cancel" : "tell", error: null } });
    try {
      const view =
        action === "cancel"
          ? afterCancel(before.view, await cancelGrantRequest(token))
          : afterReport(before.view, await reportGrantNotice(token));
      setRead({ token, page: { kind: "read", view, busy: null, error: null } });
    } catch (err) {
      const failed = failedState(err);
      setRead({
        token,
        page:
          failed.kind === "failed"
            ? { ...before, busy: null, error: failed.message }
            : failed,
      });
    }
  }

  return (
    <div className="flex flex-1 flex-col bg-paper font-sans text-ink">
      <header className="mx-auto flex h-16 w-full max-w-[720px] items-center px-6">
        <Wordmark />
      </header>
      <main className="mx-auto w-full max-w-[720px] flex-1 px-6 py-10">
        <GrantNoticePanel
          page={page}
          onCancel={() => void act("cancel")}
          onReport={() => void act("report")}
        />
      </main>
    </div>
  );
}
