import type {
  GrantNoticeReported,
  GrantNoticeView,
  GrantRequestCancelled,
} from "@/lib/api/types";
import { utcMinute } from "@/lib/legalBody/agreement";
import { LEGAL_BODY_COPY, fillCopy } from "@/lib/legalBody/copy";

/**
 * The page a notice to the Guardian's recorded email address links to, as pure functions: the
 * token read from the link, what each state says and offers, and the view after a cancel or a
 * report.
 *
 * The link is `<website>/legal-body/notice#t=<token>`. The token is read from the fragment only:
 * a browser never sends a fragment to a server, so it stays out of every address and log, and the
 * page posts it in a JSON body (`legalBodyClient.ts`).
 */

const W = LEGAL_BODY_COPY.grantNotice;

/** A token as the server makes it: 32 bytes in base64url, 43 characters. */
const TOKEN_FORM = /^[A-Za-z0-9_-]{43}$/;

/** The token of a notice's link in the address's fragment (`#t=<token>`), or null for a fragment
 *  that holds none of the token's form. */
export function noticeTokenOf(hash: string): string | null {
  const t = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash).get("t");
  return t !== null && TOKEN_FORM.test(t) ? t : null;
}

/** What a button of the page does: cancel the request, tell Novi Corpus (said two ways), or lead
 *  to the signed-in screens where the Guardian Wallet revokes the grant. */
export type NoticeAction = "cancel" | "tell" | "cannotSign" | "revoke";

/** The words of each button. */
export const NOTICE_ACTION_LABELS: Readonly<Record<NoticeAction, string>> = {
  cancel: W.cancel,
  tell: W.tell,
  cannotSign: W.cannotSign,
  revoke: W.revoke,
};

/** What the page shows for a notice as read: the state's words, then the report's once Novi Corpus
 *  was told; the grant's Schedule A below them, or null; the buttons, in order. */
export interface NoticeScreen {
  sentences: string[];
  grant: string | null;
  actions: NoticeAction[];
}

/** The words, the grant and the buttons of `view`'s state. A button is offered only while the
 *  server says the link can still do what it does (`can`). */
export function noticeScreen(view: GrantNoticeView): NoticeScreen {
  const tell: NoticeAction[] = view.can.report ? ["tell"] : [];
  let screen: NoticeScreen;
  switch (view.state) {
    case "waiting":
    case "adopted":
      screen = {
        sentences: [fillCopy(W.asked, { company: view.company })],
        grant: view.grant.scheduleA,
        actions: view.can.cancel ? ["cancel"] : [],
      };
      break;
    case "cancelled":
      screen = { sentences: [W.cancelled], grant: null, actions: tell };
      break;
    case "creating":
      screen = { sentences: [W.creating], grant: null, actions: [] };
      break;
    case "created": {
      // The grant revoked since: nothing is left to revoke, so only the way to tell Novi Corpus.
      const { revokedAt } = view.grant;
      if (revokedAt !== null) {
        const time = utcMinute(revokedAt * 1000);
        screen = {
          sentences: [fillCopy(W.createdRevoked, time === null ? {} : { time })],
          grant: view.grant.scheduleA,
          actions: tell,
        };
        break;
      }
      screen = {
        sentences: [W.created],
        grant: view.grant.scheduleA,
        actions: view.can.report ? ["revoke", "cannotSign"] : ["revoke"],
      };
      break;
    }
    case "closed":
      screen = { sentences: [W.closed], grant: null, actions: [] };
      break;
    case "narrowed":
    case "revoked": {
      const time = view.changedAt === null ? null : utcMinute(view.changedAt * 1000);
      screen = {
        sentences: [fillCopy(W[view.state], time === null ? {} : { time })],
        grant: view.grant.scheduleA,
        actions: tell,
      };
      break;
    }
  }
  if (view.reportedAt !== null) screen.sentences.push(W.reported);
  return screen;
}

/** The view after the request was cancelled: the server's answer, nothing more to cancel. */
export function afterCancel(view: GrantNoticeView, answer: GrantRequestCancelled): GrantNoticeView {
  return {
    ...view,
    state: answer.state,
    cancelledAt: answer.cancelledAt,
    can: { cancel: false, report: view.can.report },
  };
}

/** The view after Novi Corpus was told: the server's answer, nothing more to report. */
export function afterReport(view: GrantNoticeView, answer: GrantNoticeReported): GrantNoticeView {
  return {
    ...view,
    reportedAt: answer.reportedAt,
    can: { cancel: view.can.cancel, report: false },
  };
}
