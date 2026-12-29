/** Why the way forward is locked, as a sentence, or null when it is open. One reason at a time:
 *  the first thing the founder can do about it. */
import { nameProblems, purposeProblem } from "./company";
import { permissionsProblem } from "./permissions";
import { isFiled, type JourneyState, type Screen } from "./state";
import { charterIsRead, isDone } from "./steps";
import { LOCKS, MAY } from "./words";

export function lockOf(state: JourneyState, screen: Screen = state.screen): string | null {
  if (isDone(state, screen)) return null;
  switch (screen) {
    case "name":
      return LOCKS.name;
    case "does":
      return state.agentDoes.trim() === "" ? LOCKS.does : LOCKS.doesTooLong;
    case "may": {
      const found = permissionsProblem(state.permissions);
      if (found === null) return null;
      const says = LOCKS.may[found.problem];
      return found.line === null ? says : LOCKS.onLine(MAY.names[found.line], says);
    }
    case "save":
      return LOCKS.save;
    case "hasCompany":
      return state.companyKind === "existing" ? LOCKS.existing : LOCKS.hasCompany;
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
    case "residence":
      return state.checks.residence === "failed" ? LOCKS.notServed : LOCKS.check.residence;
    case "person":
    case "identity":
    case "reach":
      return state.checks[screen] === "failed" ? LOCKS.checkFailed : LOCKS.check[screen];
    case "kit":
      return LOCKS.kit;
    case "review":
      if (state.charterReadOf === null) return LOCKS.charter;
      if (!charterIsRead(state)) return LOCKS.charterChanged;
      return state.taxNumber === "asked" ? LOCKS.number.gives : LOCKS.payMethod;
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
