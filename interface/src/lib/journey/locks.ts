/** Why the way forward is locked, as a sentence, or null when it is open. One reason at a time:
 *  the first thing the founder can do about it. */
import { nameProblems, purposeProblem } from "./company";
import { permissionsProblem } from "./permissions";
import { isFiled, type JourneyState, type Screen } from "./state";
import { isDone } from "./steps";
import { LOCKS } from "./words";

export function lockOf(state: JourneyState, screen: Screen = state.screen): string | null {
  if (isDone(state, screen)) return null;
  switch (screen) {
    case "name":
      return LOCKS.name;
    case "does":
      return LOCKS.does;
    case "may": {
      const problem = permissionsProblem(state.permissions);
      return problem === null ? null : LOCKS.may[problem];
    }
    case "save":
      return LOCKS.save;
    case "hasCompany":
      return LOCKS.hasCompany;
    case "companyName": {
      const problems = nameProblems(state.companyNames);
      const at = problems.findIndex((problem) => problem !== null);
      const problem = problems[at];
      return problem ? LOCKS.companyName[problem](at) : null;
    }
    case "companyDoes": {
      const problem = purposeProblem(state.companyPurpose);
      return problem === null ? LOCKS.industry : LOCKS.purpose[problem];
    }
    case "built":
      return LOCKS.built;
    case "person":
    case "residence":
    case "identity":
    case "reach":
      return state.checks[screen] === "failed" ? LOCKS.checkFailed : LOCKS.check[screen];
    case "kit":
      return LOCKS.kit;
    case "review":
      return state.charterReadOf === null ? LOCKS.charter : LOCKS.charterChanged;
    case "checkout":
      return LOCKS.checkout;
    case "wait":
      if (state.agentWallet === null) return LOCKS.agent(state.agentName);
      if (!state.walletWritten) return LOCKS.walletApproval;
      return isFiled(state) ? null : LOCKS.wyoming;
    case "sign":
      if (!state.finalCharterRead) return LOCKS.finalCharter;
      return state.presenceConfirmed ? LOCKS.approval : LOCKS.presence;
    default:
      return null;
  }
}
