/**
 * The sample answer to a screen, given the way the product gets it: through the server's door, one
 * event at a time. The preview's "Give a sample answer" button runs it; a screen that is drawn does
 * the same with what the founder really typed.
 */
import { sampleAnswer, SAMPLE } from "./samples";
import type { SampleControls } from "./sampleServer";
import type { JourneyServer } from "./server";
import { isFiled, type JourneyEvent, type JourneyState } from "./state";

export type SampleStep =
  | { kind: "event"; event: JourneyEvent }
  | { kind: "paymentFailed" };

const event = (e: JourneyEvent): SampleStep => ({ kind: "event", event: e });

export async function* sampleWalk(
  state: JourneyState,
  server: JourneyServer,
  controls: SampleControls,
): AsyncGenerator<SampleStep> {
  const screen = state.screen;
  switch (screen) {
    case "save":
    case "built": {
      const result = await server.signIn({ way: "faceId", invitation: SAMPLE.invitation });
      if (result.kind === "signedIn") yield event({ type: "signedIn", account: result.account });
      return;
    }
    case "person":
    case "residence":
    case "identity":
    case "reach": {
      await server.startCheck(screen);
      const reading = await server.readCheck(screen);
      if (reading !== "running") yield event({ type: "check", check: screen, result: reading });
      return;
    }
    case "kit":
      await server.keepKitAddress(SAMPLE.kitAddress);
      yield event({ type: "kitKept" });
      return;
    case "checkout": {
      const { checkout } = await server.openCheckout("card");
      const reading = await server.readPayment(checkout);
      if (reading.kind === "paid") yield event({ type: "paid", reference: reading.reference });
      if (reading.kind === "failed") yield { kind: "paymentFailed" };
      return;
    }
    case "wait": {
      if (state.agentWallet === null) {
        controls.agentAnswers();
        const answer = await server.readAgentAnswer();
        if (answer) yield event({ type: "agentAnswered", wallet: answer.wallet });
      }
      if (!state.walletWritten) {
        await server.writeAgentWallet();
        yield event({ type: "walletWritten" });
      }
      if (!isFiled(state)) {
        controls.wyomingFiles();
        yield event({ type: "filing", ...(await server.readFiling()) });
      }
      return;
    }
    case "sign": {
      await server.freezeCharter();
      yield event({ type: "finalCharterRead" });
      await server.confirmPresence();
      yield event({ type: "presenceConfirmed" });
      await server.startApproval();
      while ((await server.readApproval()) !== "live");
      yield event({ type: "live" });
      return;
    }
    default:
      for (const answer of sampleAnswer(screen)) yield event(answer);
  }
}
