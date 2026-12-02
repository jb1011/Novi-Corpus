import { defineWorkspace } from "vitest/config";

// Chain files bind a shared set of localhost ports (8545 and up). Two anvils on one
// port make the suite look green against a chain it did not start, so they stay serial.
// Everything else is in memory or its own temp directory and can run together.
const chain = ["test/**/*.int.test.ts", "test/**/*.e2e.test.ts", "test/**/*.live.test.ts"];

export default defineWorkspace([
  {
    extends: "./vitest.config.ts",
    test: {
      name: "unit",
      include: ["test/**/*.test.ts", "src/**/*.test.ts"],
      exclude: chain,
      fileParallelism: true,
      // On a two core runner Vitest would keep a single worker, which is the serial
      // suite again. Four forks overlaps the files and stays inside the memory limit.
      minWorkers: 4,
      maxWorkers: 4,
    },
  },
  {
    extends: "./vitest.config.ts",
    test: {
      name: "chain",
      include: chain,
      fileParallelism: false,
    },
  },
]);
