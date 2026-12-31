/**
 * Many things wrong at once, drawn at random and the same at each run: nodes that are behind,
 * requests that fail, answers that are lost, transactions that are forgotten or run out of gas,
 * several servers, restarts, and other sends of the platform's key. The sweeps
 * (`publisherSweep.ts`) do one at a time, at every place.
 */
import { beforeAll, expect, test, vi } from "vitest";
import type { publishText } from "../../src/record/publisher";
import {
  type FakePublisherChain,
  FakeWorld,
  drawing,
  fail,
  inShort,
  pass,
  sendsOf,
  textOfLength,
  watchLog,
} from "../helpers/fakePublisherChain";

const TEXT = textOfLength(16_400);
watchLog();

/** Three processes: each copy of the module has a lock per text of its own. */
const processes: (typeof publishText)[] = [];
beforeAll(async () => {
  for (let i = 0; i < 3; i++) {
    vi.resetModules();
    processes.push((await import("../../src/record/publisher")).publishText);
  }
});

/** One world, until every order of the text is published. `onServer` may change what a server asks.
 *  Whether each part and the seal were paid once, and the text is there word for word. */
async function paidOnce(seed: number, onServer: (chain: FakePublisherChain) => void = () => {}) {
  const draw = drawing(seed * 7_919);
  const lags = [0, ...Array.from({ length: draw(3) }, () => draw(5_000))];
  const world = new FakeWorld({
    requestMs: 1 + draw(120),
    blockMs: 1 + draw(900),
    lags,
    pick: () => draw(lags.length),
  });

  // Up to one request in four fails, 40 times at most: the text must end published after that.
  const often = draw(25);
  let left = 40;
  const strikes = (percent: number) => left > 0 && draw(100) < percent && left-- > 0;
  world.before = (asked) => {
    if (strikes(often)) fail();
    if (asked === "broadcast" && strikes(8)) world.next = draw(4) === 0 ? "out of gas" : "lost";
  };
  world.after = () => {
    if (strikes(often)) fail();
  };

  const servers: FakePublisherChain[] = [];
  const newServer = () => {
    const chain = world.server();
    onServer(chain);
    servers.push(chain);
    return chain;
  };
  const order = async () => {
    const publish = processes[draw(3)]!;
    let chain = newServer();
    const store = { beforeSend: () => draw(100) >= 2, onProgress: () => {} };
    for (let n = 1; n <= 500; n++) {
      const forMs = 1_000 + draw(40_000);
      const { status } = await pass(chain, TEXT, { store, forMs, publish });
      if (status === "published") return;
      if (draw(6) === 0) chain = newServer();
      await world.sleep(200 + draw(20_000));
    }
    throw new Error(`world ${seed}: 500 passes, and not published`);
  };
  const platform = async () => {
    for (let i = draw(12); i > 0; i--) {
      await world.sleep(draw(15_000));
      await servers[draw(servers.length)]!.otherSend().catch(() => {});
    }
  };
  const orders = Array.from({ length: 1 + draw(3) }, order);
  await world.run(Promise.all([...orders, platform()]));

  const paid = world.mined.filter(({ call, reverted }) => call && !reverted);
  const [text, ...others] = world.texts();
  return (
    inShort(paid, TEXT).join() === sendsOf(1, 3).join() &&
    Buffer.compare(text!, TEXT) === 0 &&
    others.length === 0
  );
}

test("each part and the seal are paid once, and the text is there word for word", async () => {
  for (let seed = 0; seed < 100; seed++) expect(await paidOnce(seed), `world ${seed}`).toBe(true);
});

test("a nonce read apart from the state breaks it: these worlds do find a broken rule", async () => {
  const broken = (chain: FakePublisherChain) => {
    const { stateOf } = chain;
    chain.stateOf = async (...asked) => ({
      ...(await stateOf.apply(chain, asked)),
      nonce: chain.world.pendingNonce(0),
    });
  };
  // A world that never ends proves nothing: only one that ends wrong counts.
  for (let seed = 0; seed < 20; seed++)
    if (!(await paidOnce(seed, broken).catch(() => true))) return;
  throw new Error("20 worlds, and the broken rule was not caught");
});
