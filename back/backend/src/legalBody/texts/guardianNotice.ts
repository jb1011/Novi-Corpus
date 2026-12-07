import { type LegalText, defineLegalText } from "./index";

/**
 * The Guardian's privacy notice: what Novi Corpus holds about the Guardian in person. A screen
 * shows it before the identity check starts, and again before the adoption message is signed.
 *
 * It has no placeholder. The postal address, the privacy address and the addresses of the two
 * pages it points to are written into the text, so its version names every word a Guardian saw: a
 * new address is a new version, as a changed sentence is, and `render({})` is the template.
 *
 * The template is the notice in markdown, from its title to its last line. It carries no status
 * line: the status is the text's `status` field. An approved wording is added as a new version
 * with the status `approved`. Draft 1 was never served and no row names it, so it is not here.
 */
export const GUARDIAN_PRIVACY_NOTICE_2026_12_DRAFT_2: LegalText<Record<string, never>> =
  defineLegalText<Record<string, never>>({
    id: "guardian-privacy-notice",
    version: "2026-12-draft-2",
    status: "draft",
    template: [
      "# Before you sign: what we hold about you",
      "",
      "This notice is for you in person, as the Guardian. It is not addressed to your company. Read it before you start the identity check. We show it to you again before you sign the adoption message. The full privacy notice is at https://docs.novicorpus.com/policies/privacy/.",
      "",
      '**Who we are.** NoviCorpus, Inc., a Delaware corporation ("Novi Corpus"), 56 Broad St, Ste 63141, Boston, MA 02109, United States. Write to privacy@novicorpus.com about anything in this notice.',
      "",
      "## What becomes public, for good",
      "",
      "When the legal body is created, the address of your Guardian Wallet is written on the Arc blockchain and shown in our public record, next to your company's legal name and filing number. Anyone can read it.",
      "",
      "The record also shows the full text of your company's Legal Body Charter, every grant in it and every later change, and the key your agent signs with.",
      "",
      "**Nobody can erase an entry on a blockchain, and that includes us.** If you do not want a wallet to be publicly tied to this company, use another wallet before you sign.",
      "",
      "We never publish your name, your identity document, your face or your email address. The record says only that the Guardian is one unique person whose identity was verified.",
      "",
      "## What we keep, in private",
      "",
      "- Your name, as your identity document shows it. We store it encrypted.",
      "- The result of the identity check, its date, the type of document and the country that issued it, and the provider's reference for the check.",
      "- The country where you live and, in the United States, the state, as you told us, with the date. If you tell us of a change, we keep the earlier answers too.",
      "- Your email address, to send you notices about the legal body. For seven days after you change it, we keep the earlier address and send notices to both.",
      "- A proof from World ID that you are one unique person, and a session reference from World ID with which we ask you, before a grant is signed, to confirm in World App that you are present. We keep the result and the time of each confirmation. None of this tells us who you are.",
      "- The result of a search of your name in sanctions lists and lists of politically exposed persons, made at the identity check and again each time the check is renewed, and of a sanctions screening of your Guardian Wallet's address, repeated while you use the service.",
      "- A log of what you sign and of the checks we run, with their times, and of which version of this notice you were shown.",
      "- If you ask us to form the company for you: your postal address, your phone number and, where the filing needs it, your tax identification number. We store the tax identification number encrypted, and we erase it once the formation provider has given us its reference for your company, when the filing is abandoned, or seven days after you gave it to us if we have not begun to send the filing to the formation provider.",
      "- Your agreement that we may email you news about Novi Corpus, with its date, if you gave it when you asked us to form the company.",
      "",
      "## What we never receive or keep",
      "",
      "- The picture of your identity document.",
      "- Your selfie or any measurement of your face.",
      "",
      "Your date of birth is read from the provider at each identity check and handed to the screening service with your name. We do not store it.",
      "",
      "## Who else is involved",
      "",
      "- **Stripe** runs the identity check. It receives your document and your selfie and compares your face with the photo on the document. Stripe asks for your consent to that comparison on its own screen, and holds that data under its own privacy notice. If you do not want the comparison, write to us before you start and we will tell you whether another way of checking is open to you.",
      "- **World** provides the proof that you are one unique person, and confirms that you are present when we ask.",
      "- **A screening service** receives your name and your date of birth, and the address of your Guardian Wallet.",
      "- **A company formation provider**, if we form the company for you, receives what the filing needs: your name, your email address, your phone number, your postal address and, where needed, your tax identification number.",
      "- **An email service and our hosting providers** carry and store the data for us.",
      "",
      "We sell nothing and share nothing for advertising.",
      "",
      "## How long",
      "",
      "For as long as the legal body exists, and for six years after it is dissolved, so that the record can still be defended if a claim is made. Your name is erased from a check that failed or that you abandoned after 30 days, and from a check that passed but was never used for a company after 12 months.",
      "",
      "## When we tell someone who you are",
      "",
      "Only when a court order, a subpoena or another valid legal process requires it, under our lawful-request policy at https://docs.novicorpus.com/policies/lawful-requests/. We tell you first, unless the law forbids it. A letter from a company or from a lawyer is not enough.",
      "",
      "## Why we may hold this",
      "",
      "To provide the service you asked for: a record whose value is that a verified person answers for the agent. To keep that record accurate for the people who rely on it. The comparison of your face rests on the consent you give the provider.",
      "",
      "## Your rights",
      "",
      "You can ask us for a copy of what we hold about you, ask us to correct it, object to a use, and complain to your data protection authority. You can ask us to erase it. While the legal body exists, and during the six years after, we keep what the record depends on and will tell you why. The address on the blockchain cannot be erased by anyone.",
      "",
    ].join("\n"),
  });

/**
 * Every version of the notice, oldest first. A changed text is a NEW entry at the end. An entry is
 * never edited or removed: a stored row names the version of the notice the Guardian was shown.
 */
export const GUARDIAN_PRIVACY_NOTICE_VERSIONS: readonly LegalText<Record<string, never>>[] =
  Object.freeze([GUARDIAN_PRIVACY_NOTICE_2026_12_DRAFT_2]);

/** The notice a deployment shows, where it shows one. */
export const GUARDIAN_PRIVACY_NOTICE: LegalText<Record<string, never>> =
  GUARDIAN_PRIVACY_NOTICE_2026_12_DRAFT_2;
