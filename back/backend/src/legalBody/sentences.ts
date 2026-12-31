import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ApiError } from "../errors";
import type { BindingState } from "../persistence/legalBodyRepository";
import type { FieldProblem } from "./textRules";

/**
 * One fixed sentence for every code the legal-body flow answers.
 *
 * A refusal of this flow carries a code and a sentence written here, never text that came from
 * somewhere else: not a node's error, not a contract's revert string, not a value the caller sent.
 * So nothing a chain or a client says can reach a response by way of an error message, and the
 * same code always reads the same.
 *
 * Each sentence is under 200 characters, with no 0x, no URL and no brace. A sentence that says
 * nothing was changed belongs only to a code that is never answered once something changed. A
 * refusal of the link can follow the reserve, with the order lapsed and `order_lapsed` appended:
 * its sentence sends nobody back to that order.
 */
export const LEGAL_BODY_SENTENCES: Readonly<Record<string, string>> = Object.freeze({
  not_found: "Nothing with this id belongs to you.",
  legal_text_not_approved:
    "This deployment does not take this request yet: the legal text it relies on is still a draft, not approved for use with a real company.",
  company_not_eligible:
    "This company cannot stand behind a legal body: it must be a company you declared, not abandoned, whose latest check by the operator passed.",
  // A formed company whose filed name or filing number the agreement cannot print as the row holds
  // it: refused, never cleaned.
  company_name_unusable:
    "The filed company name or filing number cannot be printed in the agreement as it stands: an operator must set it.",
  // A production company whose filing number is in the sandbox stand-in space (TEST-STANDIN-).
  filing_number_reserved:
    "This company's filing number is in the range kept for sandbox test numbers, and no agreement of a production company prints one: the State's number must be recorded first.",
  legal_body_cap:
    "You already hold as many open legal-body orders as you may at once: finish or abandon one before you order another.",
  legal_body_orders:
    "You have placed as many legal-body orders in the last 24 hours as you may: try again later.",
  order_closed: "This order's state does not allow this action, and nothing was changed.",
  other_deployment:
    "This order was made under another legal-body factory or chain: it can be read here, and nothing else.",
  // Every door that reads the chain, for each cause that answers it: a node that could not be
  // read, a head outside the times the door takes, or a head still before the order's second (the
  // adoption message door's stage `head_time`). The order routes send it with `Retry-After: 2`.
  chain_unavailable:
    "The chain could not give a usable answer just now, and nothing was changed: try again in a moment.",
  rate_limited: "Too many requests: wait a few seconds and try again.",
  payload_too_large: "The request body is too large: a legal-body door reads at most 8 KiB.",
  agreement_unreadable:
    "This order's stored agreement no longer reads back as the agreement it was frozen with, so it is neither served nor acted on.",
  internal_error: "Something went wrong on our side: try again in a moment.",
  order_expired:
    "This order can no longer be linked: a draft can be linked for 24 hours after it was placed. Place a new order.",
  order_revoked: "This order was revoked by the operator, and can no longer be linked.",
  agreement_outdated:
    "This order's agreement was written on a version of the agreement text this deployment no longer serves: place a new order.",
  // Both link doors and both link tools, until the guardian has signed the adoption: the guardian
  // signs it in the web app, never through a tool.
  agreement_not_adopted:
    "This order's agreement has not been adopted yet: the guardian reads it and signs the adoption in the web app first.",
  adoption_stale:
    "This adoption message was issued too long ago, or ahead of the server's clock: ask for a new adoption message and sign that.",
  adoption_not_valid:
    "The adoption is not valid: the signature must be your own wallet's signature of the adoption message served for this order, as it was served.",
  // Both adoption doors, for a version of the legal body's code the factory lists as withdrawn, or
  // that is not the first and was published less than seven days before the head; and the link
  // check and the create, for the factory's refusal of the version the adoption names.
  start_version_not_offered:
    "The factory refuses the version of the legal body's code this order would start on. Try again later, with a new order if this one is adopted. If it stays refused, the operator must offer another.",
  // The adoption message door, for an order adopted for another agent, and both link doors and
  // both link tools, for a link for another agent than the one the Guardian adopted for.
  agent_differs_from_adoption:
    "The Guardian adopted this order's agreement for another agent: link that agent, or start a new order.",
  // Both link doors and both link tools, and the create after the reserve: the wallet the registry
  // names for the agent is not the key the Guardian adopted with.
  agent_key_changed: "The agent's wallet changed since the Guardian adopted. Start a new order.",
  // Both link doors and both link tools: the factory would find the adoption too old by the
  // link's deadline; and the link check and the create, for the factory's refusal of the
  // adoption's time (`BadAdoptionTime`).
  adoption_expired:
    "The Guardian's adoption of this order is dated ahead of the chain's clock, or is older than the factory accepts by this link's deadline: start a new order.",
  // The link check and the create: the factory does not take the Guardian's signature of the
  // adoption it carries (`BadAdoptionSignature`).
  adoption_not_accepted:
    "The factory does not accept the Guardian's signed adoption that this legal body would be created with, and nothing was sent. Start a new order: the Guardian signs a new adoption there.",
  // The link check and the create: the factory already created a legal body from this adoption
  // (`AdoptionAlreadyUsed`).
  adoption_already_used:
    "The Guardian's adoption was already used to create a legal body, and one adoption creates one legal body: nothing was sent. Start a new order: the Guardian signs a new adoption there.",
  // The two doors that take the Guardian's signed narrowing or revocation of a grant, for a
  // message issued outside the adoption's window.
  grant_change_expired:
    "This message to change the grant was issued too long ago, or ahead of the server's clock: ask for a new message and sign that.",
  // …and for a signature that is not the Guardian's of the message the server builds for the
  // change.
  grant_change_not_valid:
    "The change of the grant is not valid: the signature must be your own wallet's signature of the message served for this change, as it was served.",
  invalid_agent_id:
    "The agentId must be the identity's ERC-8004 id as a decimal string: digits only, no leading zero, below 2^256.",
  invalid_link_ttl:
    "The ttlSeconds, when given, must be a whole number of seconds from 600 to 85800.",
  identity_not_found: "No ERC-8004 identity with this agentId exists on this chain.",
  // Both link doors, both link tools, and the link check: the wallet the identity names in the
  // registry is none, or the guardian's own.
  agent_wallet_required:
    "This agent has no wallet of its own yet: its identity must name a wallet that is not the guardian's wallet before a legal body is created.",
  malformed_link:
    "The link message is not the one served: it must have exactly its five fields, each in the form it was served in.",
  malformed_signature:
    "The signature must be a prefixed hex string of whole bytes, at most 2,048 bytes long.",
  guardian_mismatch:
    "The link names another guardian: the guardian must be your own signed-in wallet.",
  agreement_mismatch: "The link carries another agreement hash than this order's frozen agreement.",
  delay_mismatch: "The link carries another amendment delay than this order's.",
  deadline_out_of_window:
    "The link's deadline has passed, is too close to use, or is further ahead than the factory accepts: a link message with a new deadline is needed.",
  unsupported_signer:
    "There is no usable signature of the identity owner: sign with its key or smart account. If the account has no code, this wallet is not deployed yet: send any transaction from it, then sign again.",
  bad_signature: "The signature is not the identity owner's signature of this link message.",
  already_created:
    "A legal body was already created from this exact link: a new link message is needed.",
  gas_too_high:
    "Creating this legal body would take more gas than the platform allows, and nothing was sent.",
  create_would_revert:
    "The factory would refuse to create a legal body from this link, and nothing was sent.",
  agent_in_flight:
    "Another order for this identity, signed by its current owner, is on its way: it settles within seconds, or lapses at its deadline.",
  legal_body_attempts:
    "You have started as many legal-body creations in the last 24 hours as you may: try again later.",
  // Answered for two limits of the whole deployment: its creates in the last 24 hours, and the
  // platform's outflow ceiling, which a gas seed is counted against.
  busy: "This deployment has reached one of its limits for now: try again later.",
  link_already_used:
    "Another order already holds the legal body this link would create: ask for a new link message.",
  order_lapsed:
    "This order has lapsed: it was closed without a legal body, and it can no longer be linked. Place a new order to start again.",
  gas_seed_disabled:
    "This deployment does not send gas to an identity's owner: the owner pays for its own pointer transaction.",
  gas_seed_used:
    "You have already had your one gas seed, and there is no second: the identity's owner pays for its own pointer transaction.",
  // Answered for an owner with code that is not a delegation, for a transfer estimated above the
  // seed's gas cap, and for an estimate the node refuses for the recipient's own code.
  owner_pays_own_gas:
    "A gas seed goes only to an owner a key controls directly, by a transfer within the seed's gas cap: this identity's owner pays for its own pointer transaction.",
  not_needed:
    "The identity's owner already holds at least the amount of a gas seed, so none is sent: it can pay for its own pointer transaction.",
  gas_seed_unconfirmed:
    "Your gas seed request was recorded, but its transfer could not be confirmed, and it counts as your one seed: check the owner's balance before you write the pointer.",
  // `POST /companies` with `for: "legal_body"` on a production deployment where the access list
  // is not required: the formed door's last gate, after every other.
  formed_door_not_offered: "This deployment does not create a company for a legal body yet.",
  // `POST /companies` with `for: "legal_body"` on production once the formed door has taken every
  // company it takes (FORMATION_MAX_TOTAL): answered before anything is written, or by the re-check
  // inside the mint, which rolls back. A re-quote of a formed draft answers it too, before its
  // quote is written.
  formation_cap_reached:
    "The early-access formations are all taken: join the waitlist and we will write to you when a place opens.",
  // The two party doors on production (`POST /formation-party`, `PATCH /companies/:id/party` and
  // their MCP tools), for a body that carries `legalFirstName` or `legalLastName`, whatever its
  // value: the names of the responsible person are written from the guardian's identity record.
  party_name_is_written_by_novi:
    "The responsible party's names are written from the verified identity record: leave out legalFirstName and legalLastName.",
  // MCP `create_formation_party` or `update_company_party` with a `marketingConsent` argument,
  // whatever its value: the consent is the person's own act, given in the web app, never an agent's.
  marketing_consent_is_given_in_the_web_app:
    "The marketing consent is given by the person in the web app: leave out marketingConsent.",
  // MCP `create_company` with a `for` argument: the tool creates companies for agents only.
  create_company_agents_only:
    "This tool creates companies for agents only: a company to stand behind a legal body is created from the legal-body page of the web app.",
  // `POST /legal-body-orders/:id/treasury`: a declaration of the treasury of record the door
  // cannot take as it was sent.
  treasury_invalid:
    "A treasury declaration takes a wallet address and a provider, a name only for another provider, and optionally an https link of at most 300 characters and a 32-byte transaction hash.",
  // …and an address the registry does not show as the agent's wallet when the door reads it.
  treasury_wallet_mismatch:
    "The registry does not show this address as the agent's wallet: finish the attach first.",
  // …and a linked body the operator revoked: its own sentence, which speaks of the body, where
  // `order_revoked` speaks of linking an order.
  legal_body_revoked:
    "This legal body was revoked by the operator: nothing more can be declared on it.",
  // The four doors that narrow or revoke a grant, the treasury's and the pot's note doors, for a
  // legal body whose order holds the note of a completed change of its Guardian Wallet
  // (`guardianChangeNoted`), changed back or not: the Charter's rule, once the Guardian Wallet
  // has been changed on chain. Each door's earlier refusals come first.
  guardian_wallet_changed:
    "The Guardian Wallet of this legal body was changed on chain, so this service takes no further change or declaration for it.",
  // `POST /legal-body-orders` and its grant preview, on a deployment whose agreement takes a grant,
  // and the two narrowing doors, for a grant the form's rules or the product's offer refuse (and,
  // at the narrowing doors, a changed end before today): its details list each field and the rule
  // it breaks. Answered before anything is written.
  grant_not_valid:
    "The grant is not valid: each field named in the details breaks the rule given beside it. Nothing was written.",
  // `POST /legal-body-orders` with a `grant` key, whatever its value, and the grant preview,
  // whatever grant its body holds, on a deployment whose agreement takes none.
  grant_not_taken: "This deployment's agreement takes no grant: an order is placed without one.",
  // The two adoption doors, for an order whose grant's last day has begun by now, the moment of the
  // adoption.
  grant_ends_too_soon:
    "The grant in this order's agreement ends too soon for a legal body to be created under it: place a new order with a later end, or with none.",
  // Both link doors and both link tools, for a link whose deadline is from the first second of the
  // grant's last day on.
  link_outlasts_grant:
    "This link's deadline falls on or after the first second of the grant's last day: ask for a link with an earlier deadline, or place a new order with a later end, or with none.",
  // The doors that read an order's stored grant, when it no longer reads back as the grant its
  // frozen agreement states.
  grant_unreadable:
    "This order's stored grant no longer reads back as the grant its agreement was frozen with, so it is neither served nor acted on.",
  // A legal body whose grant the Guardian revoked (section 5.8 of the Charter): the pot's note door,
  // for a NEW pot, an address the body has not declared or one it declared that is not on the
  // chain yet (a pot on the chain is answered as before); and the four doors that narrow or revoke
  // a grant. Answered before anything is written.
  grant_revoked:
    "The Guardian revoked this legal body's grant: a revoked grant takes no further change, and no new pot is noted under it. Nothing was written.",
  // The four doors that narrow or revoke a grant (section 5.8 of the Charter), in the order they
  // are checked, each answered before anything is written: an order whose agreement sets out no
  // grant;
  grant_none: "This order's agreement sets out no grant, so there is none to narrow or revoke.",
  // …an order whose legal body was not created, a draft or an order reserved for its link: a
  // draft's grant is changed by placing another order;
  legal_body_not_created:
    "This order's legal body has not been created, so there is no grant in force to narrow or revoke. A draft's grant is changed by abandoning it and placing a new order.",
  // …the two narrowing doors, for a grant whose last day is over;
  grant_ended:
    "The last day of this grant has passed, so it can no longer be narrowed. It can still be revoked.",
  // …the two narrowing doors, for a grant at the most versions the record keeps for one grant
  // (`GRANT_VERSIONS_MAX`, grantChangeDoors.ts, whose figure the sentence states);
  grant_versions_exhausted:
    "This grant has reached the 50 versions this record keeps for one grant, so it can no longer be narrowed. It can still be revoked.",
  // …new choices that allow nothing;
  grant_change_allows_nothing:
    "A narrowed grant must still allow at least one act. To allow nothing, revoke the grant.",
  // …new choices that are the grant as it stands;
  grant_change_same:
    "These choices are the grant as it stands: a narrowing changes at least one line of it.",
  // …new choices that widen any line, named in the details, whatever else they narrow;
  grant_change_not_narrower:
    "This change is not a narrowing: each line named in the details would allow more than the grant as it stands, and a change that widens any line is not taken.",
  // …the two acting doors, for a message signed for a version of the grant that another change
  // replaced, before the door read the grant or between that read and its write.
  grant_changed_meanwhile:
    "The grant changed after this message was served: ask for a new message and sign that.",
  // `POST /legal-body-orders`, for a company the guardian declared under another version of the
  // wording than the declaration of the pair this deployment serves.
  declaration_outdated:
    "This company was declared under another wording than the one this deployment serves, and a declaration is never rewritten: declare the company as a new one, then place the order on it.",
  // The pot's note door and the agent's two pot tools, while this process has not verified the
  // code of the pot's seven contracts (at start-up, or since a node could not be read): the reason
  // stays in the boot log. The read of the body's notes and the off-record door take no flag.
  pot_not_offered: "The pot is not offered on this deployment just now.",
  // `POST /legal-body-orders/:id/pot`: details the door cannot take as they were sent.
  pot_invalid:
    "The pot's details are not ones the record takes: its address, its salt number, its first ceiling, its first key and the declaration's version, as the page sends them.",
  // …a declaration of another version than the one the server stores, or none.
  pot_declaration_required:
    "A pot is noted only with the guardian's declaration, in the version the page shows. Nothing was noted.",
  // …a deployment on a chain with no pot table.
  pot_chain_unsupported: "The pot is not offered on this deployment's chain.",
  // …a ceiling above the sum of the grant's thirty-day amounts for buying, paying and engaging
  // contractors, where the order has a grant (Ruling R12).
  ceiling_above_grant:
    "The pot's ceiling in each thirty-day period cannot be above the total your agent's grant allows for buying, paying and engaging contractors. Nothing was noted.",
  // …a grant that allows none of the three, for a NEW pot as `grant_revoked` says it.
  grant_allows_no_spending:
    "Your agent's grant allows no buying, no paying and no engaging of contractors, so a pot would have nothing to release in each thirty-day period. Nothing was noted.",
  // …a grant whose last day has passed (`grantEndedAt`), for a NEW pot as `grant_revoked` says it.
  // Not `grant_ended`, which speaks of narrowing.
  pot_grant_ended:
    "The last day of your agent's grant has passed, so no pot is set up under it. Nothing was noted.",
  // …an address that is not the one the server recomputes from the birth details, or a first key
  // that is not the wallet the registry names as the agent's.
  pot_address_mismatch:
    "This address is not the one a pot with your wallet as only owner, this agent's wallet as only key and this ceiling would have. Nothing was noted.",
  // …a body one of whose noted pots holds code, for any other address (one pot for life).
  pot_exists:
    "This legal body already has its pot, and a legal body keeps one pot for its whole life. Nothing was noted.",
  // …an address another legal body has noted, of any guardian (Ruling R13).
  pot_taken:
    "This pot is already noted for another legal body, and a pot belongs to one legal body only. Nothing was noted.",
  // …a new address while the body's latest declared note is of another address that holds no
  // code yet (Ruling R22).
  pot_pending:
    "This legal body already has a pot being set up. Finish that one: it is created at the address already noted.",
  // `POST /legal-body-orders/:id/pot/off-record`, for a body with no note, or whose latest note
  // already took the pot off the record.
  pot_not_on_record: "This legal body's pot is not on the public record, so nothing was taken off.",
  // The agent's two pot tools (`get_pot`, `prepare_pot_take`), for a body with no note.
  pot_not_declared: "No pot is noted for this legal body: its guardian creates one in the web app.",
  // `prepare_pot_take`, for a pot whose reading is not `ceiling_read`.
  pot_not_readable:
    "The pot's ceiling cannot be read from the chain as it stands, so no take was prepared: the guardian checks the pot in the web app.",
  // …a payee or an amount the tool cannot take as they were sent.
  pot_take_invalid:
    "A take names who is paid, as an address that is not zero, and an amount above zero in millionths of a USDC, as a decimal string.",
  // …an amount above the ceiling less what was taken in the current period.
  pot_take_over_ceiling:
    "This take is above what is left of the ceiling in the current thirty-day period. Nothing was prepared.",
  // …an amount above what the pot holds.
  pot_take_over_balance: "This take is above what the pot holds. Nothing was prepared.",
  // …a body that is not linked, that the operator revoked (Ruling R17), or whose order holds the
  // note of a completed change of its Guardian Wallet.
  pot_take_body_not_in_force:
    "This legal body is not in force, so no take is prepared for its agent.",
  // …a body whose grant, as it stands, the Guardian revoked or whose last day has passed
  // (`grantStanding`, pot.ts). The tool's refusal only: the chain is untouched, and the pot's
  // allowance stays the Guardian's to change or stop.
  pot_take_grant_not_in_force:
    "The Guardian revoked this legal body's grant, or the grant's last day has passed, so no take is prepared for its agent.",
  // …a body whose grant, as it stands, allows none of buying, paying and engaging contractors.
  pot_take_grant_allows_no_spending:
    "This legal body's grant allows no buying, no paying and no engaging of contractors, so no take is prepared for its agent.",
  // …a payee that is the pot itself, the token's contract or the AllowanceModule.
  pot_take_bad_payee:
    "A take cannot pay the pot itself, the token's own contract or the allowance feature's contract. Nothing was prepared.",
  // The checks of names and wallets at the doors (src/screening/screen.ts), each answered before
  // anything of its door is written: an account with a match an operator has not decided yet;
  request_under_review:
    "We are checking this request by hand, which can take up to two working days. Nothing was changed, and there is nothing you need to do for now.",
  // …an account with a match an operator confirmed;
  request_not_served:
    "We cannot offer this service for this request. If you think this is a mistake, write to us.",
  // …the two party doors, for an address in a country the deployment does not serve;
  country_not_served: "We cannot offer this service for an address in this country.",
  // …a subject with no verdict young enough, the provider not having answered;
  request_check_pending:
    "A check on this request could not be finished just now, and nothing was changed: try again in a few minutes.",
  // …and an account whose new subjects at the doors in the last 24 hours would go past the day's
  // count (`DOOR_ASKS_PER_ACCOUNT_PER_DAY`), before anything is asked. The kit door answers it too,
  // for a fourth recovery kit in 24 hours (`founder/recoveryKit.ts`).
  request_too_many:
    "You have sent as many new names and wallet addresses in the last 24 hours as you may, and nothing was changed: try again later.",
  // The gate on where the Guardian lives (`identity/residence.ts`), at the identity check's start
  // and at the doors that create a company or an order, and at the payment of a formed company,
  // which writes nothing: a current declaration of a place the beta does not serve, or a served
  // one an operator refused. The same at every door; it names no place.
  residence_not_served: "During the beta, we do not offer this service where you live.",
  // …a served declaration that follows one that was not, before an operator's decision;
  residence_under_review:
    "We are checking by hand what you told us about where you live, which can take up to two working days. Nothing was changed.",
  // …and no current declaration.
  residence_not_declared:
    "Tell us where you live before this step. It is asked with the identity check.",
  // The identity check's start, at a renewal: the current declaration is no newer than the
  // tenant's pass, and each identity check starts with the place confirmed for it.
  residence_to_confirm: "Confirm where you live before you start the identity check again.",
  // The residence door (`identity/residenceDoors.ts`), `POST /guardian-residence`, each before its
  // row is written: a deployment that does not ask where the Guardian lives…
  residence_not_asked: "This deployment does not ask where you live.",
  // …an account that declared five times in the last 24 hours…
  residence_declared_too_often:
    "You have told us where you live as often as you may in 24 hours, and nothing was changed: try again tomorrow.",
  // …a version of the declaration's words that is not the one served…
  residence_wording_outdated:
    "The words of this declaration changed: read them again, then confirm.",
  // …and a country, or a state, that is not one the declaration takes. Never echoes what was sent.
  residence_not_valid: "Choose a country and, if it is the United States, a state.",
  // The Guardian's notice, where a deployment shows it: no version of it sent back…
  guardian_notice_required: "Read the notice about what we hold about you before this step.",
  // …a version that is not the one served…
  guardian_notice_outdated:
    "The notice about what we hold about you changed: read it again before this step.",
  // …and its public door, `GET /legal-bodies/texts/guardian-notice`, where none is shown.
  guardian_notice_not_shown:
    "This deployment does not show the Guardian's notice: the notice is for the production service.",
  // Every door that starts something, first, where the access list is required
  // (`src/access/access.ts`): an account whose sign-in wallet is not on the list.
  access_by_invitation:
    "This beta is by invitation, and this account's wallet is not on the list. To ask for access, write to support@novicorpus.com.",
  // `PUT /guardian-email`, for anything but one email address of at most 254 characters, by the
  // rule the formation party's email passes. Never echoes what was sent.
  guardian_email_not_valid: "This is not an email address.",
  // `PUT /guardian-email`, for a change of the address (not a first recording, not the same address
  // again) once the Guardian's own budget of changes is spent: three in a burst, one more every
  // hour. Nothing is written.
  guardian_email_too_many_changes:
    "The address for your notices was changed several times in a short while: try again in an hour.",
  // The two adoption doors, where the notice to the Guardian's recorded email address is required
  // before a grant is served for signature (`grantSafetyDoors.ts`): no address is recorded…
  guardian_email_missing: "Record the email address for your notices before this step.",
  // …the notice is queued and the provider has not taken it yet (sent with `Retry-After: 5`)…
  grant_notice_pending:
    "The notice to your recorded email address is being sent: try again in a few seconds.",
  // …or the email to the recorded address failed for good.
  grant_notice_failed:
    "The notice could not be sent to your recorded email address: check the address, then try again.",
  // The presence check, in World App, before a grant is served for signature
  // (`grantPresenceDoors.ts`). The request door: an order with no grant to sign, or adopted…
  presence_not_needed:
    "This order sets out no grant to sign, or its agreement is already adopted: no presence check is made for it.",
  // …a Guardian whose World ID check holds no session…
  presence_not_enrolled:
    "Your World ID check holds no session to check your presence against. Write to Novi Corpus.",
  // …and World not reachable, at the request door or at the status door's settling. No check is
  // written or moved; the one write before it is the notice, once per version of the address.
  presence_unavailable:
    "World ID could not be reached just now, and nothing was changed: try again in a moment.",
  // The status door's `message` for a failed check: a request the process no longer held…
  presence_request_lost: "The request was lost when the service restarted. Start again.",
  // …and a proof whose session nullifier passed a check before.
  presence_replayed: "This proof was already used. Start again.",
  // The two adoption doors, where the presence check is required (`grantSafetyDoors.ts`): no
  // passed check of the order's grant that is not used yet…
  presence_required:
    "Confirm in World App that you are present before the grant is served for your signature.",
  // …or the one found passed more than 900 seconds ago.
  presence_expired: "Your presence check is more than 15 minutes old: make it again.",
  // The three doors of the link in that notice (`grantNoticeLink.ts`): a token no link holds, one
  // not of a link's form, or one whose link is 30 days old or more, all one answer;
  notice_not_found: "This link is not valid, or it is more than 30 days old.",
  // and a cancel once the request is no longer a draft, or from a change notice's link (sent with
  // the state).
  notice_cannot_cancel: "This request can no longer be cancelled from this link.",
  // A founder's Face ID sign-up (`founder/faceIdDoors.ts`): a deployment without it…
  face_id_not_offered: "Face ID sign-in is not offered here.",
  // …where the access list is required, no invitation, or a code of none…
  invite_required: "This beta is by invitation. Enter the invitation code you received.",
  // …one that was used, or that a sign-in left waiting cannot have back…
  invite_used:
    "This invitation code was already used. Sign in with the Face ID you made with it, or write to support@novicorpus.com.",
  // …a passkey that has its account already, at Turnkey or with us…
  sign_in_exists:
    "This Face ID sign-in already exists. Sign in with it. If you no longer have it, write to support@novicorpus.com.",
  // …a passkey made for another challenge or site, or refused by Turnkey…
  passkey_not_accepted: "Your Face ID could not be registered. Start again and make a new one.",
  // …and an invitation another passkey was started with less than ten minutes ago.
  sign_in_not_finished:
    "A Face ID sign-in was started with this invitation and not finished. Wait ten minutes, then open the invitation again.",
  // Every sign-in of a founder (`founder/signInCheck.ts`): an account at Turnkey that does not match
  // this sign-in, or that something else than its passkey opens…
  sign_in_provider_changed:
    "We could not confirm that only your Face ID opens your account, so we did not sign you in. Write to support@novicorpus.com.",
  // …Turnkey that could not be asked, there or at the sign-up, or a write of ours that failed…
  sign_in_check_unavailable: "We could not check your sign-in just now. Try again in a minute.",
  // …and a wallet kept to own what one of their companies is given.
  owner_wallet_does_not_sign_in:
    "This wallet is kept for one of your companies and does not sign in. Sign in with Face ID.",
  // An address of a recovery kit that signs in, there too…
  kit_address_does_not_sign_in:
    "This address belongs to a recovery kit. A recovery kit is not a wallet and does not sign in.",
  // …and the kit and the guardian accounts (`founder/recoveryKit.ts`, `founder/guardianAccounts.ts`):
  // the contracts an account is built from are not verified by this process yet, or any more…
  guardian_accounts_closed: "Your account cannot be prepared just now. Try again in a few minutes.",
  // …no kit to protect the account with…
  recovery_kit_required: "Save your recovery kit before you pay.",
  // …one the sign-in wallet or one of its own addresses did not approve, or not just now…
  kit_approval_not_valid:
    "The approval of your recovery kit is not valid. Approve it again with the wallet you signed in with.",
  // …a list that is not a hundred new addresses…
  kit_not_accepted: "This recovery kit cannot be used. Make a new one and try again.",
  // …another one while an account of the first is on chain or may still get there…
  kit_in_use:
    "Your recovery kit already protects a company. It is replaced from your security page.",
  // …and every wallet kept with a Face ID sign-in owns an account.
  owner_wallet_needed:
    "This sign-in has no wallet left for one more company. Write to support@novicorpus.com.",
  // An order, while the Guardian of a company is to be its own account and no order names it yet.
  orders_not_open: "Your agent's agreement cannot be prepared here yet.",
  // Not refusals: the two sentences a prepared take carries, how to send it and, when the agent's
  // key holds under the low fee-money mark, the warning.
  pot_take_how:
    "Send this transaction from the agent's own key, exactly as given, with no signature added. The key pays the network fee in USDC.",
  pot_take_low_fee_money:
    "The agent's key holds very little USDC for fees, so the network may refuse this transaction: send the key a little USDC first.",
});

/** The fixed sentence of `code`. A code with no sentence is a bug in the caller, and throws. */
export function sentenceFor(code: string): string {
  const sentence = Object.hasOwn(LEGAL_BODY_SENTENCES, code)
    ? LEGAL_BODY_SENTENCES[code]
    : undefined;
  if (sentence === undefined)
    throw new Error(`no fixed sentence for the legal-body code "${code}"`);
  return sentence;
}

/**
 * The refusal for `code`: an `ApiError` with the code's fixed sentence. A code with no sentence is
 * a bug in the caller and throws, so a refusal never goes out without its sentence.
 */
export function refusal(
  code: string,
  status: ContentfulStatusCode,
  details?: Record<string, string | readonly string[]> | readonly FieldProblem[],
): ApiError {
  return new ApiError(code, status, sentenceFor(code), details);
}

/**
 * The sentence of a refused link, as the link door and the agent's tool both answer it: the
 * refusal's own sentence and, for an order the refusal left `lapsed`, followed by the sentence
 * that says so.
 */
export function refusedLinkSentence(code: string, order: { state: BindingState }): string {
  const sentence = sentenceFor(code);
  return order.state === "lapsed" && code !== "order_lapsed"
    ? `${sentence} ${sentenceFor("order_lapsed")}`
    : sentence;
}
