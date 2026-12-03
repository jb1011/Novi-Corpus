import { afterEach, expect, test, vi } from "vitest";
import { opsLog, setOpsLineTap } from "../../src/observability/opsLog";

afterEach(() => {
  setOpsLineTap(undefined);
  vi.restoreAllMocks();
});

test("emits exactly one grep-able JSON line with the event and fields", () => {
  const spy = vi.spyOn(console, "log").mockImplementation(() => {});
  opsLog("outflow_recorded", { path: "gas_seed", amount: "400000" });
  expect(spy).toHaveBeenCalledTimes(1);
  const parsed = JSON.parse(String(spy.mock.calls[0]?.[0]));
  expect(parsed.opslog).toBe("outflow_recorded");
  expect(parsed.path).toBe("gas_seed");
  expect(parsed.at).toBeTruthy();
  spy.mockRestore();
});

test("the tap gets the event and the fields as written (free text redacted), after the line", () => {
  const order: string[] = [];
  vi.spyOn(console, "log").mockImplementation(() => order.push("line"));
  const seen: [string, Readonly<Record<string, unknown>>][] = [];
  setOpsLineTap((event, fields) => {
    order.push("tap");
    seen.push([event, fields]);
  });
  opsLog("job_failed", { severity: "CRITICAL", error: "ssn 123-45-6789 refused" });
  expect(order).toEqual(["line", "tap"]);
  expect(seen).toHaveLength(1);
  expect(seen[0]?.[0]).toBe("job_failed");
  expect(seen[0]?.[1].severity).toBe("CRITICAL");
  expect(String(seen[0]?.[1].error)).not.toContain("123-45-6789");
});

test("a tap that throws changes nothing for the caller", () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  setOpsLineTap(() => {
    throw new Error("the tap broke");
  });
  expect(() => opsLog("a", {})).not.toThrow();
});

test("no tap, or the tap removed: the line alone", () => {
  const spy = vi.spyOn(console, "log").mockImplementation(() => {});
  const seen: string[] = [];
  setOpsLineTap((event) => seen.push(event));
  setOpsLineTap(undefined);
  opsLog("b", {});
  expect(spy).toHaveBeenCalledTimes(1);
  expect(seen).toEqual([]);
});
