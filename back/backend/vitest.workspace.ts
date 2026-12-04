import { defineWorkspace } from "vitest/config";

// Chain files bind a shared set of localhost ports (8545 and up). Two anvils on one
// port make the suite look green against a chain it did not start.
// Vitest 2.1 sizes the worker pool from the root command only, so a setting in this
// file does not keep those files serial. `npm test` and CI pass `--no-file-parallelism`
// on the chain project.
const chain = ["test/**/*.int.test.ts", "test/**/*.e2e.test.ts", "test/**/*.live.test.ts"];

export default defineWorkspace([
  {
    extends: "./vitest.config.ts",
    test: {
      name: "unit",
      include: ["test/**/*.test.ts", "src/**/*.test.ts"],
      exclude: chain,
    },
  },
  {
    extends: "./vitest.config.ts",
    test: {
      name: "chain",
      include: chain,
    },
  },
]);
