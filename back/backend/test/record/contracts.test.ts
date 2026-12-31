import type { Address } from "viem";
import { describe, expect, test } from "vitest";
import { gatewayOf, recordContractsOf } from "../../src/record/contracts";

const TREASURY_RECORD_ADDRESS: Address = "0x00000000000000000000000000000000000000A1";
const COMPANY_RECORD_ADDRESS: Address = "0x00000000000000000000000000000000000000b2";
const AGENT_RECEIVER_FACTORY_ADDRESS: Address = "0x00000000000000000000000000000000000000C3";
const ALL = { TREASURY_RECORD_ADDRESS, COMPANY_RECORD_ADDRESS, AGENT_RECEIVER_FACTORY_ADDRESS };
type Setting = keyof typeof ALL;

describe("the three addresses", () => {
  test("none set: this deployment has no 2.0 contracts", () => {
    expect(recordContractsOf({})).toBeUndefined();
    expect(
      recordContractsOf({
        TREASURY_RECORD_ADDRESS: undefined,
        COMPANY_RECORD_ADDRESS: undefined,
        AGENT_RECEIVER_FACTORY_ADDRESS: undefined,
      }),
    ).toBeUndefined();
  });

  test("all set: each address goes to its own contract", () => {
    expect(recordContractsOf(ALL)).toEqual({
      treasuryRecord: TREASURY_RECORD_ADDRESS,
      companyRecord: COMPANY_RECORD_ADDRESS,
      receiverFactory: AGENT_RECEIVER_FACTORY_ADDRESS,
    });
  });

  const partial: { set: Setting[]; missing: Setting[] }[] = [
    {
      set: ["TREASURY_RECORD_ADDRESS"],
      missing: ["COMPANY_RECORD_ADDRESS", "AGENT_RECEIVER_FACTORY_ADDRESS"],
    },
    {
      set: ["COMPANY_RECORD_ADDRESS"],
      missing: ["TREASURY_RECORD_ADDRESS", "AGENT_RECEIVER_FACTORY_ADDRESS"],
    },
    {
      set: ["AGENT_RECEIVER_FACTORY_ADDRESS"],
      missing: ["TREASURY_RECORD_ADDRESS", "COMPANY_RECORD_ADDRESS"],
    },
    {
      set: ["TREASURY_RECORD_ADDRESS", "COMPANY_RECORD_ADDRESS"],
      missing: ["AGENT_RECEIVER_FACTORY_ADDRESS"],
    },
    {
      set: ["TREASURY_RECORD_ADDRESS", "AGENT_RECEIVER_FACTORY_ADDRESS"],
      missing: ["COMPANY_RECORD_ADDRESS"],
    },
    {
      set: ["COMPANY_RECORD_ADDRESS", "AGENT_RECEIVER_FACTORY_ADDRESS"],
      missing: ["TREASURY_RECORD_ADDRESS"],
    },
  ];
  for (const { set, missing } of partial)
    test(`${set.join(" and ")} set alone: refused, naming what is missing`, () => {
      const env = Object.fromEntries(set.map((name) => [name, ALL[name]]));
      expect(() => recordContractsOf(env)).toThrow(
        `Invalid config: ${set.join(" and ")} set without ${missing.join(" and ")}: `,
      );
    });
});

describe("the Gateway of each chain", () => {
  // The values of script/DeployTreasury.s.sol, written out: the contracts are deployed with them.
  test("Arc mainnet", () => {
    expect(gatewayOf(5042)).toEqual({
      wallet: "0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE",
      minter: "0x2222222d7164433c4C09B0b0D809a9b52C04C205",
      domain: 26,
    });
  });

  test("Arc testnet", () => {
    expect(gatewayOf(5042002)).toEqual({
      wallet: "0x0077777d7EBA4688BDeF3E311b846F25870A19B9",
      minter: "0x0022222ABE238Cc2C7Bb1f21003F0a260052475B",
      domain: 26,
    });
  });

  test("any other chain has none", () => {
    expect(gatewayOf(31337)).toBeUndefined();
    expect(gatewayOf(1)).toBeUndefined();
  });
});
