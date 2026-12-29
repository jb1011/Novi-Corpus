/**
 * THE PINS OF THE 2.0 CONTRACTS' CODE, MADE FROM THE BUILD: reads the artifacts in `back/out` and
 * writes `src/record/codePins.ts`, which the start check compares the deployed contracts with
 * (`src/record/startChecks.ts`).
 *
 *   ./node_modules/.bin/tsx scripts/gen-code-pins.mts        after `forge build`
 *
 * A pin is the length and the keccak256 of a contract's runtime code with its immutable places set
 * to zero and its final metadata cut. AgentReceiverFactory also holds the creation code of the
 * contract it creates, AgentReceiver, and so that contract's own metadata. The source hash in
 * there changes with the build's settings, the library folders of the machine among them, so its
 * 32 bytes are set to zero too. They are data after the end of a code: nothing runs them.
 *
 * The contracts are frozen: a value that moves means the build is not the frozen one.
 *
 * The pin is computed here and not with `matchesPin`: that module imports the file written here,
 * so a missing or broken file could then not be made again.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Hex, keccak256, size } from "viem";
import { withoutMetadataTrailer } from "../src/adapters/arc/legalBodyProxyCode";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, "..", "..", "out");
const DEST = resolve(HERE, "..", "src", "record", "codePins.ts");

/** The pinned contracts, each with the contract whose creation code it holds, if any. */
const CONTRACTS: readonly { contract: string; creates?: string }[] = [
  { contract: "TreasuryRecord" },
  { contract: "CompanyRecord" },
  { contract: "AgentReceiverFactory", creates: "AgentReceiver" },
];

/** A run of bytes in a runtime code. */
interface CodePlace {
  start: number;
  length: number;
}

function runtimeOf(contract: string) {
  const { deployedBytecode } = JSON.parse(
    readFileSync(resolve(OUT, `${contract}.sol`, `${contract}.json`), "utf8"),
  ) as {
    deployedBytecode: { object: Hex; immutableReferences: Record<string, CodePlace[]> };
  };
  return {
    code: Buffer.from(deployedBytecode.object.slice(2), "hex"),
    immutableReferences: deployedBytecode.immutableReferences,
  };
}

/** `code` with its final metadata cut, or stop: a runtime code of this build has one. */
function cutMetadata(code: Buffer, contract: string): Hex {
  const cut = withoutMetadataTrailer(`0x${code.toString("hex")}`);
  if (cut === undefined) throw new Error(`no runtime code with metadata in ${contract}.json`);
  return cut;
}

/** solc's metadata: `ipfs`, the source hash as a sha2-256 of 32 bytes, `solc`, the version, and
 *  the length of it all. */
const METADATA = /^a2646970667358221220[0-9a-f]{64}64736f6c6343[0-9a-f]{6}0033$/;
const SOURCE_HASH_AT = 10;

/** The 32 bytes of `created`'s source hash inside `code`, found by `created`'s whole metadata.
 *  Stops unless they are there exactly once. */
function sourceHashPlace(code: Buffer, contract: string, created: string): CodePlace {
  const runtime = runtimeOf(created).code;
  const metadata = runtime.subarray(size(cutMetadata(runtime, created)));
  if (!METADATA.test(metadata.toString("hex")))
    throw new Error(`the metadata of ${created} is not of the form this script knows`);
  const first = code.indexOf(metadata);
  if (first === -1 || code.indexOf(metadata, first + 1) !== -1)
    throw new Error(
      `the metadata of ${created} is not in the code of ${contract} exactly once: build both together`,
    );
  return { start: first + SOURCE_HASH_AT, length: 32 };
}

function pinOf({ contract, creates }: (typeof CONTRACTS)[number]) {
  const { code, immutableReferences } = runtimeOf(contract);
  // One list per immutable, in the order of the code: the artifact's own keys move between builds.
  const immutables = Object.values(immutableReferences)
    .map((places) =>
      places.map(({ start, length }) => ({ start, length })).sort((a, b) => a.start - b.start),
    )
    .sort(([a], [b]) => (a?.start ?? 0) - (b?.start ?? 0));
  const embeddedMetadata = creates === undefined ? [] : [sourceHashPlace(code, contract, creates)];
  for (const { start, length } of [...immutables.flat(), ...embeddedMetadata])
    code.fill(0, start, start + length);
  const pinned = cutMetadata(code, contract);
  return { bytes: size(pinned), hash: keccak256(pinned), immutables, embeddedMetadata };
}

/** A list of places as the formatter writes it: more than one, each on its own line. */
function placesSource(places: readonly CodePlace[], indent: string): string {
  const items = places.map(({ start, length }) => `{ start: ${start}, length: ${length} }`);
  if (items.length < 2) return `[${items.join("")}]`;
  return `[\n${items.map((item) => `${indent}  ${item},\n`).join("")}${indent}]`;
}

const pins = CONTRACTS.map((entry) => {
  const { bytes, hash, immutables, embeddedMetadata } = pinOf(entry);
  console.log(`${entry.contract}: ${bytes} bytes, ${hash}, ${immutables.length} immutables`);
  return `  ${entry.contract}: {
    bytes: ${bytes},
    hash: "${hash}",
    immutables: [
${immutables.map((places) => `      ${placesSource(places, "      ")},`).join("\n")}
    ],
    embeddedMetadata: ${placesSource(embeddedMetadata, "    ")},
  },`;
});

writeFileSync(
  DEST,
  `// GENERATED by scripts/gen-code-pins.mts: do not edit by hand.
import type { Hex } from "viem";

/** A run of bytes in a contract's runtime code. */
export interface CodePlace {
  start: number;
  length: number;
}

/** A contract's runtime code as the build gives it: its length and keccak256 once the places below
 *  are set to zero and the final metadata is cut. */
export interface CodePin {
  bytes: number;
  hash: Hex;
  /** One list per immutable, which the constructor fills: every place of one list holds the same
   *  value. */
  immutables: readonly (readonly CodePlace[])[];
  /** The 32-byte source hash inside the creation code of a contract this one creates: data that
   *  never runs, and that changes with the machine that built it. */
  embeddedMetadata: readonly CodePlace[];
}

/** The three 2.0 contracts of the frozen build. */
export const RECORD_CODE_PINS: Readonly<
  Record<"TreasuryRecord" | "CompanyRecord" | "AgentReceiverFactory", CodePin>
> = {
${pins.join("\n")}
};
`,
);
console.log(`wrote ${DEST}`);
