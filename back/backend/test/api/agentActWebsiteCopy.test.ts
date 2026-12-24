/**
 * DRIFT GUARD over the website's copy of the check of an agent's signed act.
 *
 * The page where the Guardian signs beside the agent runs this backend's reference check in the
 * browser, from `interface/src/lib/legalBody/actCheck/reference.gen.js`, which
 * `scripts/gen-act-check.mts` bundles from `src/legalBody/agentActWebsiteCopy.ts`. The file is
 * committed. This test builds it again in memory and compares the whole file, so a change to the
 * check, the form, the node reader or the statement's verifier fails here until the command is run
 * and the new file committed: the website never runs an older check than the backend's.
 *
 * The same file must run in a browser: it imports `viem` and nothing else, and names no Node API.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildWebsiteCopy } from "../../scripts/gen-act-check.mjs";

const WEBSITE_COPY = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  "interface",
  "src",
  "lib",
  "legalBody",
  "actCheck",
  "reference.gen.js",
);
const RUN_THE_COMMAND =
  "run `npm run gen:act-check` in back/backend and commit interface/src/lib/legalBody/actCheck/reference.gen.js";

/** The ten names the entry re-exports, sorted. */
const THE_TEN = [
  "ACT_CHECK_REASONS",
  "ACT_CHECK_REASON_VERDICTS",
  "ACT_CHECK_SENTENCES",
  "AGENT_ACT_FIELDS",
  "AGENT_ACT_FORM",
  "agentActDigest",
  "agentActNodeReader",
  "checkAgentActWithReasons",
  "readAgentAct",
  "verifyPublicStatement",
];

function committedCopy(): string {
  expect(existsSync(WEBSITE_COPY), `the website's copy is missing: ${RUN_THE_COMMAND}`).toBe(true);
  return readFileSync(WEBSITE_COPY, "utf8");
}

test("the committed copy equals a fresh build, character for character", async () => {
  const fresh = await buildWebsiteCopy();
  const stale = `the website's copy is not a fresh build: ${RUN_THE_COMMAND}`;
  expect(committedCopy(), stale).toBe(fresh);
});

test("every import of the copy is from viem", () => {
  const sources = [...committedCopy().matchAll(/\bfrom\s*"([^"]*)"/g)].map((m) => m[1]);
  expect(sources.length).toBeGreaterThan(0);
  expect(new Set(sources)).toEqual(new Set(["viem"]));
});

test("the copy names no Node API", () => {
  const copy = committedCopy();
  for (const word of ["node:", "process.", "Buffer", "require("])
    expect(copy.includes(word), `the website's copy holds ${word}`).toBe(false);
});

test("the copy's first line says it is generated, from where, and by which command", () => {
  expect(committedCopy().split("\n")[0]).toBe(
    "// GENERATED from back/backend/src/legalBody/agentActWebsiteCopy.ts by `npm run gen:act-check` in back/backend: never edit by hand.",
  );
});

test("the copy exports exactly the ten names of the entry, in one export list", () => {
  const copy = committedCopy();
  expect(copy.match(/^export\b/gm), "one export statement").toHaveLength(1);
  const list = /^export \{([^}]*)\};\s*$/m.exec(copy);
  expect(list, "the copy's export statement is a list of names").not.toBeNull();
  const entries = (list?.[1] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  // An entry is `name` or `local as name`: the name exported is its last word.
  const names = entries.map((entry) => entry.split(/\s+/).at(-1));
  expect(names.sort()).toEqual(THE_TEN);
});
