import { defineConfig } from "vitest/config";

// Shared timeouts only. Include lists live in vitest.workspace.ts.
// Extending this file merges arrays, so an include here would be appended
// to every project and the chain project would run the unit files too.
export default defineConfig({
  test: {
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
