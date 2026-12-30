/**
 * The sample answer to a screen, given the way the product gets it: through the server's door, one
 * event at a time. The preview's "Give a sample answer" button runs it; a screen that is drawn does
 * the same with what the founder really typed.
 */
import { promptsOf, runApproval, type Approver } from "./approval";
import { sampleAnswer, SAMPLE } from "./samples";
import type { SampleControls } from "./sampleServer";
import { agentSays, draftOf, type JourneyServer } from "./server";
import { isFiled, ownsCompany, type JourneyEvent, type JourneyState } from "./state";

export async function* sampleWalk(
  state: JourneyState,
  server: JourneyServer,
  controls: SampleControls,
  approver: Approver,
): AsyncGenerator<JourneyEvent> {
  const screen = state.screen;
  /** The agent answers, and its wallet is written on its identity. False where the founder closed
   *  the approval. */
  async function* connect(): AsyncGenerator<JourneyEvent, boolean> {
    if (state.agentWallet === null) {
      controls.agentAnswers();
      const answer = await server.readAgentAnswer();
      if (answer) yield { type: "agentAnswered", ...agentSays(answer) };
    }
    if (state.walletWritten) return true;
    const approval = await approver.approve({ of: "agentWallet", by: "you" });
    if (approval === null) return false;
    await server.writeAgentWallet(approval);
    yield { type: "walletWritten" };
    return true;
  }
  switch (screen) {
    case "save":
    case "built": {
      const result = await server.signIn({ way: "faceId", invitation: SAMPLE.invitation });
      if (result.kind === "signedIn")
        yield { type: "signedIn", account: result.account, known: result.known };
      return;
    }
    case "ownCompany":
      for (const answer of sampleAnswer(screen, state)) {
        if (answer.type === "proof") await server.keepProof(new Blob());
        yield answer;
      }
      return;
    case "ourCheck": {
      controls.weAnswer();
      const { kind } = await server.readOurCheck();
      if (kind === "accepted") yield { type: "ourCheck", result: "accepted" };
      return;
    }
    case "person":
    case "identity": {
      if (screen === "person") await server.askPerson();
      else await server.openIdentityCheck();
      controls.checkAnswers(screen);
      const reading = await server.readCheck(screen);
      if (reading !== "running") yield { type: "check", check: screen, result: reading };
      return;
    }
    case "residence": {
      const answer = await server.declareResidence(SAMPLE.founder.place);
      yield { type: "check", check: screen, result: answer === "served" ? "passed" : "failed" };
      return;
    }
    case "reach": {
      for (const [way, to] of [["email", SAMPLE.founder.email], ["phone", "+13075550100"]] as const) {
        await server.sendCode(way, to);
        if (!(await server.checkCode(way, SAMPLE.code))) return;
      }
      const { place } = await server.readFounder();
      await server.keepContact({
        street: "1 Sample Street",
        more: "",
        city: "Sampletown",
        area: "",
        postalCode: "00000",
        place,
      });
      yield { type: "check", check: screen, result: "passed" };
      yield { type: "taxNumber", value: place?.country === "USA" ? "asked" : "form" };
      return;
    }
    case "kit": {
      const approval = await approver.approve({ of: "kit", by: "you" });
      if (approval === null) return;
      await server.keepKitAddresses(SAMPLE.kit.addresses, approval);
      yield { type: "kitKept" };
      return;
    }
    case "review":
      if (ownsCompany(state)) {
        yield { type: "charterRead" };
        yield { type: "declarationRead" };
        const signature = await approver.approve({ of: "declaration", by: "you" });
        if (signature === null) return;
        await server.sendDeclaration(signature);
        yield { type: "declared" };
        return;
      }
      // The sample founder prefers not to give a number.
      if (state.taxNumber === "asked") yield { type: "taxNumber", value: "declined" };
      for (const answer of sampleAnswer(screen, state)) yield answer;
      return;
    case "checkout": {
      const { checkout } = await server.openCheckout("card");
      controls.cardPays(true);
      const reading = await server.readPayment(checkout);
      if (reading.kind === "paid") yield { type: "paid", reference: reading.reference };
      return;
    }
    case "connect":
      yield* connect();
      return;
    case "wait": {
      if (state.way !== "companyFirst" && !(yield* connect())) return;
      if (!isFiled(state)) {
        controls.wyomingFiles();
        yield { type: "filing", ...(await server.readFiling()) };
      }
      return;
    }
    case "sign": {
      await server.freezeCharter(draftOf(state));
      yield { type: "finalCharterRead" };
      await server.askPresence();
      controls.checkAnswers("presence");
      if ((await server.readCheck("presence")) !== "passed") return;
      yield { type: "presenceConfirmed" };
      for await (const move of runApproval(promptsOf(state), server, approver))
        if (move.kind === "stage" && move.stage === "live") yield { type: "live" };
      return;
    }
    default:
      for (const answer of sampleAnswer(screen, state)) yield answer;
  }
}
