import { beforeEach, expect, test, vi } from "vitest";
import { publishText } from "../../src/record/publisher";
import {
  type FakePublisherChain,
  FakeWorld,
  drawing,
  expectPublished,
  fail,
  inShort,
  pass,
  sendsOf,
  textOfLength,
  watchLog,
} from "./fakePublisherChain";

/** Three parts and a seal. */
const TEXT = textOfLength(16_400);

type Orders = (
  world: FakeWorld,
) => { chain: () => FakePublisherChain; publish: typeof publishText }[];

/** A second process has a lock per text of its own, as a second copy of the module has. */
let otherProcess: typeof publishText;

const oneServer =
  (orders: number): Orders =>
  (world) => {
    const chain = world.server();
    return Array(orders).fill({ chain: () => chain, publish: publishText });
  };
const ORDERS: [string, Orders][] = [
  ["one order", oneServer(1)],
  // Each pass on a server that has just started: its send lock knows nothing.
  [
    "one order, a restart after each pass",
    (world) => [{ chain: () => world.server(), publish: publishText }],
  ],
  ["two orders at once", oneServer(2)],
  [
    "two servers at once",
    (world) => [...oneServer(1)(world), { ...oneServer(1)(world)[0]!, publish: otherProcess }],
  ],
];

/** Every order makes pass after pass, one second apart, until its text is published. */
async function toTheEnd(world: FakeWorld, orders: Orders): Promise<void> {
  const passes = orders(world).map(async ({ chain, publish }) => {
    for (let n = 1; n <= 200; n++) {
      const { status } = await pass(chain(), TEXT, { forMs: 30_000, publish });
      if (status === "published") return;
      await world.sleep(1_000);
    }
    throw new Error("200 passes, and not published");
  });
  await world.run(Promise.all(passes));
}

/**
 * THE SWEEPS. One thing goes wrong at each request in turn, and whatever it is and wherever, each
 * part and the seal are paid once, and the text is published word for word.
 *
 * One node per entry of `lags`, that many milliseconds behind; any of them answers each request. A
 * request takes 50 ms and a block 500, so a pass over the text lasts about 4 seconds. Each set of
 * nodes is swept in a file of its own, so that they run side by side.
 */
export function sweep(lags: readonly number[]): void {
  watchLog();
  beforeEach(async () => {
    vi.resetModules();
    ({ publishText: otherProcess } = await import("../../src/record/publisher"));
    expect(otherProcess).not.toBe(publishText);
  });

  const newWorld = (seed: number) => {
    const draw = drawing(seed);
    return new FakeWorld({ requestMs: 50, blockMs: 500, lags, pick: () => draw(lags.length) });
  };

  test.each(ORDERS)("%s", async (_, orders) => {
    const counting = newWorld(0);
    await toTheEnd(counting, orders);
    const requests = counting.asked.length;
    const sends = counting.asked.filter((asked) => asked === "broadcast").length;
    expect(sends).toBeGreaterThanOrEqual(4);

    const nth = (n: number, act: () => void) => {
      let seen = 0;
      return () => (seen++ === n ? act() : undefined);
    };
    const faults: [string, (world: FakeWorld) => void][] = [["nothing", () => {}]];
    for (let i = 0; i < requests; i++)
      faults.push([
        `request ${i + 1} fails`,
        (world) => {
          world.before = nth(i, fail);
        },
      ]);
    for (let i = 0; i < sends; i++)
      faults.push([
        `the answer to send ${i + 1} is lost`,
        (world) => {
          const lose = nth(i, fail);
          world.after = (asked) => (asked === "broadcast" ? lose() : undefined);
        },
      ]);
    faults.push([
      "the answer to every send is lost",
      (world) => {
        world.after = (asked) => (asked === "broadcast" ? fail() : undefined);
      },
    ]);

    for (const [seed, [name, setFault]] of faults.entries()) {
      const world = newWorld(seed);
      setFault(world);
      await toTheEnd(world, orders);
      expect(inShort(world.mined, TEXT), name).toEqual(sendsOf(1, 3));
      expectPublished(world, TEXT);
    }
  });
}
