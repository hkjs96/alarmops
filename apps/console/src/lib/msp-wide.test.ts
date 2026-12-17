import { describe, expect, it } from "vitest";
import { canManageMspWide, mspWideReason, MSP_WIDE_NARROWED } from "./msp-wide";

describe("canManageMspWide (API-CONTRACT GET /me mspWide)", () => {
  it("is true only for an ADMIN whose mspWide is true", () => {
    expect(canManageMspWide({ role: "ADMIN", mspWide: true })).toBe(true);
    expect(canManageMspWide({ role: "ADMIN", kind: "INTERNAL", mspWide: true })).toBe(true);
  });
  it("is false when mspWide is false or absent (an older server closes it)", () => {
    expect(canManageMspWide({ role: "ADMIN", mspWide: false })).toBe(false);
    expect(canManageMspWide({ role: "ADMIN" })).toBe(false);
  });
  it("is false for OPERATOR and VIEWER even when mspWide is true", () => {
    expect(canManageMspWide({ role: "OPERATOR", mspWide: true })).toBe(false);
    expect(canManageMspWide({ role: "VIEWER", mspWide: true })).toBe(false);
  });
  it("is false for a portal user", () => {
    expect(canManageMspWide({ role: "ADMIN", kind: "CUSTOMER", mspWide: true })).toBe(false);
  });
  it("says why: the role first, then the narrowed range", () => {
    expect(mspWideReason({ role: "ADMIN", mspWide: true }, "Editing templates")).toBeNull();
    expect(mspWideReason({ role: "ADMIN", mspWide: false }, "Editing templates")).toBe(MSP_WIDE_NARROWED);
    expect(mspWideReason({ role: "ADMIN" }, "Editing templates")).toBe(MSP_WIDE_NARROWED);
    expect(mspWideReason({ role: "VIEWER", mspWide: true }, "Editing templates")).toMatch(/needs the Admin role/);
  });
});
