import { type Abi, getAbiItem, toFunctionSelector } from "viem";
import { expect, test } from "vitest";
import { legalBodyFactoryAbi } from "../../src/abis/generated";

test("the generated LegalBodyFactory ABI carries every function the backend will call", () => {
  const sig = (name: string) => {
    // Widened to Abi so the helper accepts any name; a missing function must fail at run time.
    const item = getAbiItem({ abi: legalBodyFactoryAbi as Abi, name });
    if (!item || item.type !== "function") throw new Error(`missing ${name}`);
    return toFunctionSelector(item);
  };
  // The link as one tuple of its five fields, its signature, then the guardian's adoption as one
  // tuple of its five fields.
  expect(sig("createLegalBody")).toBe(
    toFunctionSelector(
      "createLegalBody((uint256,address,uint256,bytes32,uint256),bytes,(string,address,uint256,uint256,bytes))",
    ),
  );
  expect(sig("scheduleOperatingAgreementUpdate")).toBe(
    toFunctionSelector("scheduleOperatingAgreementUpdate(address,bytes32,uint256,bytes)"),
  );
  for (const name of [
    "linkDigest",
    "amendmentDigest",
    "adoptionDigest",
    "predictLegalBody",
    "identityOwnerOf",
    "linkRecord",
    "bodyRecord",
    "isLegalBody",
    "linkedLegalBody",
    "encodePointer",
    "pendingAmendment",
    "executeOperatingAgreementUpdate",
    "EXECUTION_WINDOW",
    "owner",
    "pendingOwner",
    "identityRegistry",
    "implementation",
  ])
    expect(() => sig(name), name).not.toThrow();
  // The read of a body's creator by its earlier name is gone: identityOwnerOf replaces it.
  expect(() => sig("identityOwnerAtCreation")).toThrow("missing identityOwnerAtCreation");
});
