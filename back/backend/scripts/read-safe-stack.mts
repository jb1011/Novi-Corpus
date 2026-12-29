/**
 * The runtime code of the seven contracts a guardian account is built from, read from Arc testnet
 * and written to `test/fixtures/safeStack/runtime.json`, by the names of `accountAddresses`. Run
 * from `back/backend`:
 *
 *   ./node_modules/.bin/tsx scripts/read-safe-stack.mts
 *
 * `test/helpers/safeStack.ts` places those codes on a local chain, so the tests run the very code
 * the public chain runs. Reads only (`eth_getCode`): nothing is signed or sent. A contract whose
 * code does not hash to `ACCOUNT_CODE_HASHES` stops the script before anything is written. The
 * code at these addresses does not change, so a second run writes the same file. No test runs it.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { http, type Hex, createPublicClient, keccak256 } from "viem";
import { arcTestnet } from "../src/chains";
import {
  ACCOUNT_CODE_HASHES,
  type AccountAddresses,
  accountAddresses,
} from "../src/guardianAccount/safeAccount";

const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  "../test/fixtures/safeStack/runtime.json",
);

const table = accountAddresses(arcTestnet.id);
if (table === null) throw new Error("read-safe-stack: Arc testnet has no table of pieces");
const client = createPublicClient({ chain: arcTestnet, transport: http() });

const codes: Record<string, Hex> = {};
for (const piece of Object.keys(ACCOUNT_CODE_HASHES) as (keyof AccountAddresses)[]) {
  const code = await client.getCode({ address: table[piece] });
  const hash = code === undefined ? "no code" : keccak256(code);
  if (code === undefined || hash !== ACCOUNT_CODE_HASHES[piece])
    throw new Error(
      `read-safe-stack: ${piece} at ${table[piece]} holds ${hash}, not the pinned ${ACCOUNT_CODE_HASHES[piece]}: nothing was written`,
    );
  codes[piece] = code;
  process.stdout.write(`${piece} ${table[piece]} ${hash}\n`);
}

mkdirSync(dirname(FIXTURE), { recursive: true });
writeFileSync(FIXTURE, `${JSON.stringify(codes, null, 2)}\n`);
process.stdout.write(`read-safe-stack: wrote ${FIXTURE}\n`);
