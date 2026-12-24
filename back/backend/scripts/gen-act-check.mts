/**
 * THE WEBSITE'S COPY OF THE CHECK OF AN AGENT'S SIGNED ACT, MADE BY A TOOL: bundles
 * `src/legalBody/agentActWebsiteCopy.ts` with esbuild into one module, `viem` left as an import,
 * for the page where the Guardian signs beside the agent.
 *
 *   npm run gen:act-check               writes interface/src/lib/legalBody/actCheck/reference.gen.js
 *   npm run gen:act-check -- --check    compares that file with a fresh build; exits 1 on a difference
 *
 * The file is committed and never edited by hand. `test/api/agentActWebsiteCopy.test.ts` builds
 * it again in memory and compares, so a change to the check, the form, the node reader or the
 * statement's verifier fails CI until this command is run and the new file committed. esbuild
 * names each module by its path from the backend folder, so the bytes do not depend on where the
 * repository is checked out.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const BACKEND = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = "src/legalBody/agentActWebsiteCopy.ts";
const WEBSITE_COPY = join(
  BACKEND,
  "..",
  "..",
  "interface",
  "src",
  "lib",
  "legalBody",
  "actCheck",
  "reference.gen.js",
);
const BANNER = `// GENERATED from back/backend/${ENTRY} by \`npm run gen:act-check\` in back/backend: never edit by hand.`;
const USAGE = "usage: npm run gen:act-check [-- --check]";

/** The website's copy as a fresh build gives it, banner first. Writes nothing. */
export async function buildWebsiteCopy(): Promise<string> {
  const { outputFiles } = await build({
    absWorkingDir: BACKEND,
    entryPoints: [ENTRY],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2020",
    external: ["viem"],
    charset: "utf8",
    legalComments: "none",
    write: false,
    banner: { js: BANNER },
  });
  const [file, ...more] = outputFiles;
  if (file === undefined || more.length > 0)
    throw new Error(`esbuild gave ${outputFiles.length} files for one entry`);
  return file.text;
}

async function main(argv: string[]): Promise<number> {
  const check = argv.length === 1 && argv[0] === "--check";
  if (argv.length > 0 && !check) {
    process.stderr.write(`gen-act-check: ${USAGE}\n`);
    return 1;
  }
  const fresh = await buildWebsiteCopy();
  if (check) {
    if (existsSync(WEBSITE_COPY) && readFileSync(WEBSITE_COPY, "utf8") === fresh) {
      process.stdout.write(`gen-act-check: ${WEBSITE_COPY} is a fresh build\n`);
      return 0;
    }
    process.stderr.write(
      `gen-act-check: ${WEBSITE_COPY} is not a fresh build: run \`npm run gen:act-check\` in back/backend and commit it\n`,
    );
    return 1;
  }
  mkdirSync(dirname(WEBSITE_COPY), { recursive: true });
  writeFileSync(WEBSITE_COPY, fresh);
  process.stdout.write(`gen-act-check: wrote ${WEBSITE_COPY} (${fresh.length} characters)\n`);
  return 0;
}

// Run as a command only: the drift test imports `buildWebsiteCopy` without writing anything.
const isEntryPoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint)
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      process.stderr.write(
        `gen-act-check: failed: ${e instanceof Error ? e.message : String(e)}\n`,
      );
      process.exit(1);
    },
  );
