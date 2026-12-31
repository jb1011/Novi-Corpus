import { type LegalText, defineLegalText } from "./index";
import type { StatementFields } from "./statementOfAuthority";

/**
 * The short texts that go with the 2.0 Legal Body Charter (`recordCharter.ts`): the declaration a
 * founder makes before the order, the words of adoption, and the words by which a Guardian gives,
 * pauses and resumes a grant.
 *
 * Each is the approved file byte for byte: approved as this draft, like the Charter it goes with,
 * not yet for a real company. The four sentences are written on chain for good with the approval
 * they belong to, and a contract takes 2,048 bytes of words at most (`MAX_STATEMENT_BYTES`). A
 * changed word is a new constant under a new name, and what was signed keeps the words it was
 * signed with.
 */

/** The declaration of authority that goes with the 2.0 Charter. It has the fields of the earlier
 *  declarations and their id, and is not in their list of versions (`statementOfAuthority.ts`). */
export const DECLARATION_OF_AUTHORITY_2026_12_DRAFT_5: LegalText<StatementFields> =
  defineLegalText<StatementFields>({
    id: "statement-of-authority",
    version: "2026-12-draft-5",
    status: "draft",
    template:
      'I, "{declarantName}", "{declarantTitle}" of "{companyName}" (the "Company"), a Wyoming limited liability company with filing number "{filingNumber}", declare to NoviCorpus, Inc. ("Novi Corpus") that: (1) I am the Company\'s only member, or every member of the Company has consented to what I declare here or has appointed me, in a signed record, to adopt on its behalf a supplement to its operating agreement; (2) I personally control the wallet {guardian}, and the Company designates it as its Guardian Wallet, authorised, for each legal body recorded for the Company, to adopt and amend a Legal Body Charter for the Company; to give the agent grants under that charter and to change, pause, resume, end or remove them; to name and replace the key the agent signs with; to name the Company\'s treasury for that legal body, to set the rules under which the agent pays from it, and to create the address at which the agent is paid; to approve or cancel an upgrade of that legal body\'s code; to change the Guardian Wallet and to name a recovery wallet, as that charter provides; to approve a re-link of the agent\'s identity; to write and confirm the Company\'s line in the public record; to start, cancel or complete the dissolution of that legal body and to move what is at its address; to make the declarations that charter provides for; and to sign beside the agent where a grant in force under that charter calls for it. As Guardian Wallet it is authorised for nothing else. This declaration does not limit what the Company otherwise allows me or that wallet to do, the control of the Company\'s treasury included; (3) the Company consents to its legal name, its state and its filing number, that wallet\'s address, the text of each charter it adopts, the text of every grant under it, and the words of each approval that wallet gives, with its signature or its own transaction, being written on the Arc blockchain, where anyone can read them and no one can take them out, and to Novi Corpus publishing them, with what section 11 of that charter lists, in signed statements anyone may read; (4) I understand that Novi Corpus relies on this declaration and may check it against the public record and the evidence I provide; (5) this declaration is made privately to Novi Corpus: it is not a statement of authority under Wyoming Statute 17-29-302 and is not filed with the Secretary of State; and (6) I make this declaration by electronic means, by accepting it on Novi Corpus\'s service while signed in, and I intend that acceptance as my signature.',
  });

/** The words by which a guardian adopts the 2.0 Charter: one sentence set, with no field. The
 *  message names the manifest's hash, the agent and the key meant to be its first. */
export const CHARTER_ADOPTION_STATEMENT_2026_12_DRAFT_4: string =
  "I control the wallet this message names as guardian, and I am the only member of the Company named in the Legal Body Charter that the manifest hash in this message commits to, or every member of that Company has consented to this adoption or has appointed me, in a signed record, to make it. For the Company, I adopt that Charter as a supplement to the Company's operating agreement, for the agent this message names, and I name the key in this message as the key that is meant to be that agent's first Agent Key. This adoption alone gives the agent no authority and does not make that key the Agent Key: the agent has only what a grant in force in the Treasury Record gives it, and its key is the one the Treasury Record shows. I intend this signature as a signature, made by electronic means, and as the Company's written and signed adoption of that Charter. I confirm each point of its section 13.2. I understand that these words and this signature are written on the Arc blockchain, where anyone can read them and no one can take them out.";

/** The words by which a Guardian gives a grant: one sentence set, with no field. The message names
 *  the grant's number, the hash of its text, its start and its end. */
export const GRANT_APPROVAL_STATEMENT_2026_12_DRAFT_2: string =
  "As the Guardian, for the Company, I give the agent of the Legal Body named in this message a grant under section 5 of its Legal Body Charter. The grant has the number in this message, and its full text is the one published in the Treasury Record under the hash in this message. I have read that text. It applies from the start this message names, or from the moment the Treasury Record holds this message if it names none, to the end this message names. I understand that an act the agent makes within this grant while it is in force binds the Company; that a limit its text calls enforced is enforced on chain only where the rules I set in the Treasury carry it, and that every other limit is declared; that its text, with its amounts and counterparties, the dates in this message, these words and my approval of them are public and can never be taken out; and that I can remove, pause or narrow it at any time, with no wait.";

/** The words by which a Guardian pauses a grant: one sentence set, with no field. The message
 *  carries the hash of the text the grant already has. */
export const GRANT_PAUSE_STATEMENT_2026_12_DRAFT_2: string =
  "As the Guardian, for the Company, I pause the grant that has the number in this message, for the Legal Body named in this message, under section 5.8 of its Legal Body Charter. This message names no start and no end, and the hash in it is the hash of the text this grant already has: the pause changes no word of it. From the moment the Treasury Record holds this message, the grant is not in force and no new act under it binds the Company. A text of this grant that was still waiting to start is replaced by this pause and does not start. Where the rules of the Treasury carry the tie to this grant, the agent can pay nothing from the Treasury under it. I understand that the pause does not undo an act that was within the grant when it was made, that money already in the agent's Pocket stays under the Agent Key, that these words and my approval of them are public and can never be taken out, and that the grant is in force again only by a new approval of the Guardian Wallet.";

/** The words by which a Guardian puts a paused or ended grant back in force with the text it
 *  already had: one sentence set, with no field. */
export const GRANT_RESUME_STATEMENT_2026_12_DRAFT_1: string =
  "As the Guardian, for the Company, I put back in force the grant that has the number in this message, for the Legal Body named in this message, under section 5.8 of its Legal Body Charter. Its text is the one published in the Treasury Record under the hash in this message, which this grant already had: no word of it changes. I have read that text again. It applies from the start this message names, or from the moment the Treasury Record holds this message if it names none, to the end this message names. I understand that from that start an act the agent makes within this grant binds the Company again; that where the rules of the Treasury carry the tie to this grant, the agent can pay from the Treasury under it again, within those rules; that a signature the Agent Key gave under this same text, at any time, checks out again in the Treasury Record while this grant is in force with that text, the Legal Body is linked and the same Agent Key is recorded; that the dates in this message, these words and my approval of them are public and can never be taken out; and that I can remove, pause or narrow the grant at any time, with no wait.";
