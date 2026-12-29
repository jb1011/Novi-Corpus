/**
 * A company's guardian account: the table of its pieces and their code hashes, its creation data
 * and predicted address, pinned to a creation Arc testnet ran, the refusals before anything is
 * encoded, and how a reading differs from the account that was planned. No chain.
 */
import { type Address, type Hex, keccak256, pad, toHex, zeroAddress } from "viem";
import { describe, expect, test } from "vitest";
import {
  ACCOUNT_CODE_HASHES,
  type AccountAddresses,
  AccountBuildError,
  type GuardianAccountReading,
  type PlanDifference,
  RECOVERY_WAIT_SECONDS,
  accountAddresses,
  createAccountCall,
  differencesFromPlan,
  guardianAccountInitializer,
  newSaltNonce,
  predictGuardianAccount,
} from "../../src/guardianAccount/safeAccount";
import {
  POT_CODE_HASHES,
  PotBuildError,
  SAFE_PROXY_RUNTIME_CODE_HASH,
  potAddresses,
} from "../../src/legalBody/safePot";
import { SAFE_STACK_CODES, SAFE_STACK_PIECES, safeStackAddresses } from "../helpers/safeStack";

const T = safeStackAddresses();

/** A creation Arc testnet ran, read from its transaction in block 78,498,686: the owner, the kit,
 *  the salt nonce, the initializer sent to the factory, and the account the factory made. */
const OWNER = "0x30a1B9Bbc114E4A94AE7963aA303663A4d6c4389" as const;
const KIT = "0x616c5874f7BDaF12adDAC27413b12f6c2Fc25Bb8" as const;
const SALT = 1_797_857_252_587n;
const ACCOUNT = "0x2B50CEbEF5c97CC8EAC40C3f042ec661c490A090" as const;
const INITIALIZER: Hex =
  "0xb63e800d0000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000000100000000000000000000000038869bf66a61cf6bdb996a6ae40d5853fd43b5260000000000000000000000000000000000000000000000000000000000000140000000000000000000000000fd0732dc9e303f09fcef3a7388ad10a83459ec99000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000030a1b9bbc114e4a94ae7963aa303663a4d6c438900000000000000000000000000000000000000000000000000000000000001a48d80ff0a00000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000152012dd68b007b46fbe91b9a7c3eda5a7a1063cb5b47000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000648d0dc49f00000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000001000000000000000000000000eac444e2f28469e641215f129874aff8294cafe000eac444e2f28469e641215f129874aff8294cafe000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000044be0e54d7000000000000000000000000616c5874f7bdaf12addac27413b12f6c2fc25bb80000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000000000000000000000000";
/** Inventions: another wallet, another contract. */
const X = "0x00000000000000000000000000000000000000aa" as const;
const OTHER = "0x00000000000000000000000000000000000c0de2" as const;

const lower = <T extends string>(x: T): T => x.toLowerCase() as T;

describe("the pieces", () => {
  test("Arc testnet's table: the seven addresses", () => {
    expect(accountAddresses(5_042_002)).toEqual({
      safeSingleton: "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762",
      proxyFactory: "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67",
      fallbackHandler: "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99",
      multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
      multiSend141: "0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526",
      safeModuleSetup: "0x2dd68b007B46fBe91B9A7c3EDa5A7a1063cB5b47",
      recoveryModule: "0xEaC444E2F28469E641215F129874Aff8294cAfE0",
    });
  });

  test("no other chain has a table, Arc mainnet included: the recovery add-on is not placed there", () => {
    for (const chainId of [5042, 31337, 1, 0]) expect(accountAddresses(chainId)).toBeNull();
  });

  test("a caller that changes its copy changes nothing else", () => {
    const mine = accountAddresses(5_042_002) as AccountAddresses;
    mine.proxyFactory = OTHER;
    expect(accountAddresses(5_042_002)?.proxyFactory).toBe(T.proxyFactory);
  });

  test("the singleton, the factory, the fallback handler and Multicall3 are the pot's, with the same code", () => {
    const pot = potAddresses(5_042_002);
    for (const piece of [
      "safeSingleton",
      "proxyFactory",
      "fallbackHandler",
      "multicall3",
    ] as const) {
      expect(T[piece]).toBe(pot?.[piece]);
      expect(ACCOUNT_CODE_HASHES[piece]).toBe(POT_CODE_HASHES[piece]);
    }
  });

  test("the seven code hashes, each the hash of the code read from Arc testnet", () => {
    expect(ACCOUNT_CODE_HASHES).toEqual({
      safeSingleton: "0xb1f926978a0f44a2c0ec8fe822418ae969bd8c3f18d61e5103100339894f81ff",
      proxyFactory: "0x50c3cdc4074750a7a974204a716c999edd37482f907608d960b2b025ee0b3317",
      fallbackHandler: "0x7c6007a5d711cea8dfd5d91f5940ec29c7f200fe511eb1fc1397b367af3c42f9",
      multicall3: "0xd5c15df687b16f2ff992fc8d767b4216323184a2bbc6ee2f9c398c318e770891",
      multiSend141: "0x0e4f7fc66550a322d1e7688e181b75e217e662a4f3f4d6a29b22bc61217c4b77",
      safeModuleSetup: "0xaf2d170bb766d2773c3fa88717f5b3599827478074d3767d1dee55e5c2f3fbcb",
      recoveryModule: "0xd46c0c47dc9e3be052f61865745dfc3fac1e99abf4ad73565c6948331478c6d6",
    });
    expect(Object.isFrozen(ACCOUNT_CODE_HASHES)).toBe(true);
    for (const piece of SAFE_STACK_PIECES)
      expect(keccak256(SAFE_STACK_CODES[piece])).toBe(ACCOUNT_CODE_HASHES[piece]);
  });

  test("a recovery waits seven days: the wait written in the add-on's own code", () => {
    expect(RECOVERY_WAIT_SECONDS).toBe(BigInt(7 * 24 * 60 * 60));
    const word = pad(toHex(RECOVERY_WAIT_SECONDS), { size: 32 }).slice(2);
    expect(SAFE_STACK_CODES.recoveryModule.split(word)).toHaveLength(2);
  });
});

describe("the creation data", () => {
  test("the initializer is the one Arc testnet ran, byte for byte", () => {
    expect(guardianAccountInitializer(T, { owner: OWNER, kit: KIT })).toBe(INITIALIZER);
  });

  test("the predicted address is the account the factory made there", () => {
    expect(predictGuardianAccount(T, INITIALIZER, SALT)).toBe(ACCOUNT);
  });

  test("the call is createProxyWithNonce(singleton, initializer, salt), sent to the factory", () => {
    const call = createAccountCall(T, INITIALIZER, SALT);
    expect(call.to).toBe(T.proxyFactory);
    // The transaction's own input: the selector, three words, the initializer's length and bytes.
    const word = (x: Hex) => pad(x, { size: 32 }).slice(2);
    const bytes = INITIALIZER.slice(2);
    expect(call.data).toBe(
      `0x1688f0b9${word(lower(T.safeSingleton))}${word("0x60")}${word(toHex(SALT))}${word(toHex(bytes.length / 2))}${bytes.padEnd(Math.ceil(bytes.length / 64) * 64, "0")}`,
    );
  });

  test("the letter case of an address changes nothing", () => {
    expect(guardianAccountInitializer(T, { owner: lower(OWNER), kit: lower(KIT) })).toBe(
      INITIALIZER,
    );
  });

  test("the same owner, kit and salt give the same address; another salt, kit or owner another one", () => {
    const at = (owner: Address, kit: Address, salt: bigint) =>
      predictGuardianAccount(T, guardianAccountInitializer(T, { owner, kit }), salt);
    expect(at(OWNER, KIT, SALT)).toBe(at(OWNER, KIT, SALT));
    const all = [
      at(OWNER, KIT, SALT),
      at(OWNER, KIT, SALT + 1n),
      at(OWNER, X, SALT),
      at(X, KIT, SALT),
    ];
    expect(new Set(all).size).toBe(4);
  });

  test("no address is predicted for another singleton or another factory", () => {
    for (const other of [
      { ...T, safeSingleton: OTHER },
      { ...T, proxyFactory: OTHER },
    ])
      expect(() => predictGuardianAccount(other, INITIALIZER, SALT)).toThrow(PotBuildError);
  });

  test("a new salt nonce is 128 random bits", () => {
    const salts = Array.from({ length: 50 }, () => newSaltNonce());
    expect(new Set(salts).size).toBe(50);
    for (const salt of salts) {
      expect(salt).toBeGreaterThanOrEqual(0n);
      expect(salt).toBeLessThan(2n ** 128n);
    }
    // The upper half is random too: fifty draws under 64 bits do not happen.
    expect(salts.some((salt) => salt >= 2n ** 64n)).toBe(true);
  });
});

describe("the refusals, before anything is encoded", () => {
  const problemOf = (owner: Address, kit: Address): string => {
    try {
      guardianAccountInitializer(T, { owner, kit });
    } catch (err) {
      expect(err).toBeInstanceOf(AccountBuildError);
      expect((err as AccountBuildError).name).toBe("AccountBuildError");
      return (err as AccountBuildError).problem;
    }
    return "none";
  };

  test("a kit that is the owner's own wallet, in any letter case", () => {
    expect(problemOf(OWNER, OWNER)).toBe("owner_is_kit");
    expect(problemOf(OWNER, lower(OWNER))).toBe("owner_is_kit");
  });

  test("the zero address, as the owner or as the kit", () => {
    expect(problemOf(zeroAddress, KIT)).toBe("zero_address");
    expect(problemOf(OWNER, zeroAddress)).toBe("zero_address");
  });

  test("any of the seven pieces, as the owner or as the kit, in any letter case", () => {
    expect(SAFE_STACK_PIECES).toHaveLength(7);
    for (const piece of SAFE_STACK_PIECES) {
      expect(problemOf(T[piece], KIT)).toBe("pinned_address");
      expect(problemOf(OWNER, T[piece])).toBe("pinned_address");
      expect(problemOf(OWNER, lower(T[piece]))).toBe("pinned_address");
    }
  });

  test("the error's text holds neither address", () => {
    expect(new AccountBuildError("owner_is_kit").message).not.toMatch(/0x/i);
  });
});

describe("how a reading differs from the plan", () => {
  const PLAN = { owner: OWNER, kit: KIT };
  const AS_PLANNED: GuardianAccountReading = {
    chainId: 5_042_002,
    block: 78_498_686n,
    account: ACCOUNT,
    codeHash: SAFE_PROXY_RUNTIME_CODE_HASH,
    masterCopy: T.safeSingleton,
    owners: [OWNER],
    threshold: 1n,
    modules: [T.recoveryModule],
    modulesComplete: true,
    guard: zeroAddress,
    fallbackHandler: T.fallbackHandler,
    nonce: 0n,
    kits: [KIT],
    kitThreshold: 1n,
  };
  const differences = (over: Partial<GuardianAccountReading>) =>
    differencesFromPlan(T, PLAN, { ...AS_PLANNED, ...over });

  test("none, for the account as it was planned, in any letter case", () => {
    expect(differences({})).toEqual([]);
    expect(
      differences({
        masterCopy: lower(T.safeSingleton),
        owners: [lower(OWNER)],
        modules: [lower(T.recoveryModule)],
        kits: [lower(KIT)],
        fallbackHandler: lower(T.fallbackHandler),
      }),
    ).toEqual([]);
  });

  test("the counter is recorded, not compared", () => {
    expect(differences({ nonce: 7n })).toEqual([]);
  });

  const alone: [string, Partial<GuardianAccountReading>, PlanDifference][] = [
    ["another master copy", { masterCopy: OTHER }, "master_copy"],
    ["another owner", { owners: [X] }, "owners"],
    ["a second owner", { owners: [OWNER, X] }, "owners"],
    ["no owner", { owners: [] }, "owners"],
    ["a threshold of two", { threshold: 2n }, "threshold"],
    ["no add-on", { modules: [] }, "modules"],
    ["another add-on", { modules: [OTHER] }, "modules"],
    ["a second add-on", { modules: [T.recoveryModule, OTHER] }, "modules"],
    ["a list of add-ons that was not read to its end", { modulesComplete: false }, "modules"],
    ["another kit", { kits: [X] }, "kits"],
    ["a second kit", { kits: [KIT, X] }, "kits"],
    ["no kit", { kits: [] }, "kits"],
    ["a kit threshold of two", { kitThreshold: 2n }, "kit_threshold"],
    ["a kit threshold of zero", { kitThreshold: 0n }, "kit_threshold"],
    ["a guard", { guard: OTHER }, "guard"],
    ["another fallback handler", { fallbackHandler: OTHER }, "fallback_handler"],
    ["no fallback handler", { fallbackHandler: zeroAddress }, "fallback_handler"],
  ];
  test.each(alone)("%s is that difference alone", (_what, over, difference) => {
    expect(differences(over)).toEqual([difference]);
  });

  /** What the reader answers beside a code hash that is not the proxy's: nothing was read. */
  const NOTHING_READ: Partial<GuardianAccountReading> = {
    masterCopy: null,
    owners: [],
    threshold: 0n,
    modules: [],
    modulesComplete: false,
    guard: zeroAddress,
    fallbackHandler: zeroAddress,
    kits: [],
    kitThreshold: 0n,
  };

  test("no code, and code that is not the proxy's, are the only difference said: nothing else was read", () => {
    expect(differences({ ...NOTHING_READ, codeHash: null })).toEqual(["no_code"]);
    expect(differences({ ...NOTHING_READ, codeHash: keccak256("0x1234") })).toEqual(["other_code"]);
  });

  test("several differences are all said", () => {
    expect(
      differences({
        masterCopy: OTHER,
        owners: [X],
        threshold: 2n,
        modules: [],
        kits: [],
        kitThreshold: 0n,
        guard: OTHER,
        fallbackHandler: OTHER,
      }),
    ).toEqual([
      "master_copy",
      "owners",
      "threshold",
      "modules",
      "kits",
      "kit_threshold",
      "guard",
      "fallback_handler",
    ]);
  });
});
