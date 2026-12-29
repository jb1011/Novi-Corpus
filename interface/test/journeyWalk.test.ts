/** The whole journey on sample data, through the server's door: what the preview's button does. */
import { describe, expect, test } from "vitest";
import { WAYS_THROUGH, journeyAt, startOf } from "@/lib/journey/samples";
import { createSampleServer } from "@/lib/journey/sampleServer";
import { sampleWalk } from "@/lib/journey/sampleWalk";
import { isFiled, newJourney, type JourneyState, type Screen } from "@/lib/journey/state";
import { advance, goNext, screensOf } from "@/lib/journey/steps";

const quick = { wait: async () => {}, now: () => 0 };

async function answer(
  state: JourneyState,
  { server, controls, approver }: ReturnType<typeof createSampleServer>,
): Promise<JourneyState> {
  for await (const event of sampleWalk(state, server, controls, approver))
    state = advance(state, event);
  return state;
}

describe("the sample walk", () => {
  test.each(WAYS_THROUGH)("goes to the end of the way %s, through every screen of it", async (way) => {
    let state = startOf(way);
    const sample = createSampleServer(state, quick);
    const [first, last] = [state.screen, way === "agentLater" ? "filed" : "live"];
    const seen: Screen[] = [first];
    for (let i = 0; i < 50 && state.screen !== last; i++) {
      const before = state.screen;
      state = await answer(state, sample);
      if (state.screen === before) state = goNext(state);
      expect(state.screen, `stuck on ${before}`).not.toBe(before);
      seen.push(state.screen);
    }
    const order = screensOf(state);
    expect(seen).toEqual(order.slice(order.indexOf(first)));
    expect(state.live).toBe(last === "live");
  });

  test("a check that fails stamps nothing and stays on its question, then can be passed", async () => {
    const start = journeyAt("person", newJourney());
    const sample = createSampleServer(start, quick);
    sample.controls.setNextCheck(false);
    const failed = await answer(start, sample);
    expect(failed.screen).toBe("person");
    expect(goNext(failed).screen).toBe("person");
    sample.controls.setNextCheck(true);
    const passed = await answer(failed, sample);
    expect(goNext(passed).screen).toBe("residence");
  });

  test("a payment that fails files nothing and stays on the payment", async () => {
    const start = journeyAt("checkout", newJourney());
    const sample = createSampleServer(start, quick);
    sample.controls.setNextPayment("refused");
    expect(await answer(start, sample)).toEqual(start);
    expect((await sample.server.readFiling()).stage).toBe(start.filing);
  });

  test("paying moves to the receipt by itself, and the filing starts", async () => {
    const start = journeyAt("checkout", newJourney());
    const sample = createSampleServer(start, quick);
    const state = await answer(start, sample);
    expect(state.screen).toBe("receipt");
    expect((await sample.server.readFiling()).stage).toBe("inProgress");
  });

  test("the agent and Wyoming can come in either order", async () => {
    const start = journeyAt("wait", newJourney());
    for (const first of ["agentAnswers", "wyomingFiles"] as const) {
      const sample = createSampleServer(start, quick);
      sample.controls[first]();
      const state = await answer(start, sample);
      expect(state.agentWallet).not.toBeNull();
      expect(isFiled(state)).toBe(true);
      expect(goNext(state).screen).toBe("sign");
    }
  });

  test("an approval that is closed leaves everything where it was", async () => {
    for (const screen of ["kit", "wait", "sign"] as const) {
      const start = journeyAt(screen, newJourney());
      const sample = createSampleServer(start, quick);
      sample.controls.setNextApproval(false);
      const closed = await answer(start, sample);
      expect([closed.kitKept, closed.walletWritten, closed.live], screen).toEqual([
        start.kitKept,
        start.walletWritten,
        false,
      ]);
      expect(goNext(closed).screen, screen).toBe(screen);
      sample.controls.setNextApproval(true);
      const given = await answer(closed, sample);
      expect(goNext(given).screen, screen).not.toBe(screen);
    }
  });
});
