/**
 * The sentence of adoption: the words a guardian signs, inside the adoption's typed data, to adopt
 * a Legal Body Charter. It is a draft, like the text it adopts. A changed sentence is a new
 * constant under a new name, and a stored adoption keeps the words it was signed with.
 */

/** The words by which a guardian adopts a Legal Body Charter: one sentence set, with no field. */
export const CHARTER_ADOPTION_STATEMENT_2026_11_DRAFT_1: string =
  "I control the wallet this message names as guardian, and I am the only member of the Company named in the Legal Body Charter that the manifest hash in this message commits to. For the Company, I adopt that Charter, with the grants set out in its Schedule A, as a supplement to the Company's operating agreement. I intend this signature as a signature, made by electronic means, and as the Company's written and signed adoption of that Charter. I confirm each point of its section 13.";

/** The words by which a guardian adopts the Legal Body Charter of the later contract, whose
 *  factory writes them on chain: the first sentence with the agent and its key at adoption, and
 *  that the words and the signature are written on the Arc blockchain. One sentence set, with no
 *  field. */
export const CHARTER_ADOPTION_STATEMENT_2026_12_DRAFT_2: string =
  "I control the wallet this message names as guardian, and I am the only member of the Company named in the Legal Body Charter that the manifest hash in this message commits to. For the Company, I adopt that Charter, with the grants set out in its Schedule A, as a supplement to the Company's operating agreement, for the agent this message names, whose key at adoption is the agent key this message names. I intend this signature as a signature, made by electronic means, and as the Company's written and signed adoption of that Charter. I confirm each point of its section 13. I understand that these words and this signature are written on the Arc blockchain, where anyone can read them and no one can take them out.";

/** What each of the two sentences of adoption above asks of a company, in plain words: said before
 *  the company's declaration is signed. Both ask the same of it. */
export const CHARTER_ADOPTION_RULE_2026_11_DRAFT_1: string =
  "The Legal Body Charter is adopted by a Guardian who signs that they are the only member of the company. A company with several members, or whose only member is not its Guardian, cannot adopt it yet.";
