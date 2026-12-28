/** The whole journey on sample data, through the server's door: what the preview's button does. */
import { describe, expect, test } from "vitest";
import { journeyAt } from "@/lib/journey/samples";
import { createSampleServer } from "@/lib/journey/sampleServer";
import { sampleWalk } from "@/lib/journey/sampleWalk";
import { SCREENS, isFiled, newJourney, type JourneyState, type Screen } from "@/lib/journey/state";
import { advance, goNext } from "@/lib/journey/steps";

const quick = { wait: async () => {}, now: () => 0 };

async function answer(
  state: JourneyState,
  { server, controls }: ReturnType<typeof createSampleServer>,
): Promise<{ state: JourneyState; paymentFailed: boolean }> {
  let paymentFailed = false;
  for await (const step of sampleWalk(state, server, controls)) {
    if (step.kind === "event") state = advance(state, step.event);
    else paymentFailed = true;
  }
  return { state, paymentFailed };
}

describe("the sample walk", () => {
  test("goes from the arrival to a live legal body, through every screen", async () => {
    let state = newJourney();
    const sample = createSampleServer(state, quick);
    const seen: Screen[] = [state.screen];
    for (let i = 0; i < SCREENS.length * 2 && state.screen !== "live"; i++) {
      const before = state.screen;
      state = (await answer(state, sample)).state;
      if (state.screen === before) state = goNext(state);
      expect(state.screen, `stuck on ${before}`).not.toBe(before);
      seen.push(state.screen);
    }
    expect(seen).toEqual(SCREENS);
    expect(state.live).toBe(true);
  });

  test("a check that fails stamps nothing and stays on its question, then can be passed", async () => {
    const start = journeyAt("person", newJourney());
    const sample = createSampleServer(start, quick);
    sample.controls.setNextCheck(false);
    const failed = (await answer(start, sample)).state;
    expect(failed.screen).toBe("person");
    expect(goNext(failed).screen).toBe("person");
    sample.controls.setNextCheck(true);
    const passed = (await answer(failed, sample)).state;
    expect(goNext(passed).screen).toBe("residence");
  });

  test("a payment that fails files nothing and stays on the payment", async () => {
    const start = journeyAt("checkout", newJourney());
    const sample = createSampleServer(start, quick);
    sample.controls.setNextPayment(false);
    const { state, paymentFailed } = await answer(start, sample);
    expect(paymentFailed).toBe(true);
    expect(state).toEqual(start);
    expect((await sample.server.readFiling()).stage).toBe(start.filing);
  });

  test("paying moves to the receipt by itself, and the filing starts", async () => {
    const start = journeyAt("checkout", newJourney());
    const sample = createSampleServer(start, quick);
    const { state } = await answer(start, sample);
    expect(state.screen).toBe("receipt");
    expect((await sample.server.readFiling()).stage).toBe("inProgress");
  });

  test("the agent and Wyoming can come in either order", async () => {
    const start = journeyAt("wait", newJourney());
    for (const first of ["agentAnswers", "wyomingFiles"] as const) {
      const sample = createSampleServer(start, quick);
      sample.controls[first]();
      const { state } = await answer(start, sample);
      expect(state.agentWallet).not.toBeNull();
      expect(isFiled(state)).toBe(true);
      expect(goNext(state).screen).toBe("sign");
    }
  });
});
