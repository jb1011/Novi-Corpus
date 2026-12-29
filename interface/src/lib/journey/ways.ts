/**
 * What a founder who has been here before starts from. Their checks and their recovery kit are done
 * once and hold for every company, so one more company begins at its agent, and one more agent needs
 * no company.
 */
import { newJourney, type JourneyState, type TaxNumber } from "./state";

/** A company the founder has, and the agents that have their legal body in it. */
export type FounderCompany = { name: string; number: string; agents: readonly string[] };

/** A company's tax number is asked for each company, in the way the founder's address decides. */
const askedAgain = (taxNumber: TaxNumber): TaxNumber => {
  if (taxNumber === "given" || taxNumber === "declined") return "asked";
  return taxNumber === "signed" ? "form" : taxNumber;
};

type FounderFacts = Pick<JourneyState, "account" | "taxNumber">;

/** One more company, from its agent on. */
export function oneMoreCompany({ account, taxNumber }: FounderFacts): JourneyState {
  return {
    ...newJourney(),
    screen: "name",
    known: true,
    account,
    checks: { person: "passed", residence: "passed", identity: "passed", reach: "passed" },
    kitKept: true,
    taxNumber: askedAgain(taxNumber),
  };
}

/** One more agent on a company that is filed. */
export function oneMoreAgent(founder: FounderFacts, company: FounderCompany): JourneyState {
  return {
    ...oneMoreCompany(founder),
    way: "agentOnly",
    filing: "filed",
    filedName: company.name,
    filingNumber: company.number,
    otherAgents: company.agents,
  };
}

/** The company of a journey as it stands, for the agent that comes next. */
export function companyOf(state: JourneyState): FounderCompany {
  return {
    name: state.filedName ?? "",
    number: state.filingNumber ?? "",
    agents: state.live ? [...state.otherAgents, state.agentName.trim()] : state.otherAgents,
  };
}
