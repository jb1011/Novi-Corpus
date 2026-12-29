/** Why the way forward is locked, as a sentence, or null when it is open. One reason at a time:
 *  the first thing the founder can do about it. */
import { nameProblems, ownCompanyProblem, purposeProblem } from "./company";
import { permissionsProblem } from "./permissions";
import { isFiled, ownsCompany, type JourneyState, type Screen } from "./state";
import { charterIsRead, declarationIsRead, isDone, mayWaitToSave } from "./steps";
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
      return mayWaitToSave(state) ? LOCKS.save : LOCKS.built;
    case "hasCompany":
      return ownsCompany(state) ? LOCKS.built : LOCKS.hasCompany;
    case "ownCompany": {
      const problem = ownCompanyProblem(state.ownCompany);
      return problem === null ? LOCKS.proof : LOCKS.ownCompany[problem];
    }
    case "companyName": {
      const problems = nameProblems(state.companyNames, state.refusedNames);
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
      if (state.checks.residence !== "failed") return LOCKS.check.residence;
      return ownsCompany(state) ? LOCKS.notServedOwn : LOCKS.notServed;
    case "person":
    case "identity":
    case "reach":
      return state.checks[screen] === "failed" ? LOCKS.checkFailed : LOCKS.check[screen];
    case "kit":
      return LOCKS.kit;
    case "review":
      if (state.charterReadOf === null) return LOCKS.charter;
      if (!charterIsRead(state)) return LOCKS.charterChanged;
      if (ownsCompany(state)) return declarationIsRead(state) ? LOCKS.toSign : LOCKS.declaration;
      return state.taxNumber === "asked" ? LOCKS.number.gives : LOCKS.payMethod;
    case "ourCheck":
      return LOCKS.ourCheck;
    case "checkout":
      return LOCKS.checkout;
    case "wait":
    case "connect":
      if (state.way !== "companyFirst") {
        if (state.agentWallet === null) return LOCKS.agent(state.agentName);
        if (!state.walletWritten) return LOCKS.walletApproval;
      }
      if (state.filing === "refused") return LOCKS.names;
      return isFiled(state) ? null : LOCKS.wyoming;
    case "sign":
      if (!state.finalCharterRead) return LOCKS.finalCharter;
      return state.presenceConfirmed ? LOCKS.approval : LOCKS.presence;
    default:
      return null;
  }
}
