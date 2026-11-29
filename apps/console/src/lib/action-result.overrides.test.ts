/**
 * What a failed action hands to the page (lib/action-result.ts) for the cover and swap requests: the 409s carry `details.status`
 * (OVERRIDE_NOT_PENDING: ACCEPTED, DECLINED, CANCELLED, EXPIRED) and `details.range` (SHIFT_CHANGED: PRIMARY, SWAP). Only those values cross
 * to the browser, under those names; any other value is dropped.
 */
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { ApiError } from "./api/client";
import { fail } from "./action-result";

const out = (code: string, details: Record<string, unknown>) => fail(new ApiError(409, code, "m", "req_1", details)).details;

describe("safeDetails of the override refusals", () => {
  it.each(["ACCEPTED", "DECLINED", "CANCELLED", "EXPIRED"])("details.status %s is kept", (status) => {
    expect(out("OVERRIDE_NOT_PENDING", { status })).toEqual({ status });
  });
  it.each(["PRIMARY", "SWAP"])("details.range %s is kept", (range) => {
    expect(out("SHIFT_CHANGED", { range })).toEqual({ range });
  });
  it.each([["PENDING"], ["accepted"], ["DONE"], [""], ["ACCEPTED; DROP TABLE"], [42], [{ x: 1 }], [null]])("details.status %j is dropped", (status) => {
    expect(out("OVERRIDE_NOT_PENDING", { status })).toBeUndefined();
  });
  it.each([["MAIN"], ["primary"], ["BOTH"], [""], [1], [["PRIMARY"]]])("details.range %j is dropped", (range) => {
    expect(out("SHIFT_CHANGED", { range })).toBeUndefined();
  });
  it("a good value next to a bad one: only the good one stays", () => {
    expect(out("SHIFT_CHANGED", { range: "SWAP", status: "NOPE" })).toEqual({ range: "SWAP" });
  });
});
