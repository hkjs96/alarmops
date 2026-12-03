/** Settings › Users scope column (#39 PR D, GO-LIVE 5-2 step 4): staff see every customer (D-34, API-CONTRACT "사람과 범위"); a portal user sees one. */
import { describe, expect, it } from "vitest";
import type { UserItem } from "@/lib/api/types";
import { userScope } from "@/lib/users";

const u = (over: Partial<UserItem>): UserItem => ({ id: "u", name: "N", kind: "INTERNAL", customerId: null, role: "OPERATOR", status: "ACTIVE", emailMasked: "n•••@msp.example", googleBound: false, lastLoginAt: null, createdAt: "2026-10-01T00:00:00Z", ...over });

describe("userScope", () => {
  it("every staff login, whatever its role or status, is All customers", () => {
    for (const role of ["ADMIN", "OPERATOR", "VIEWER"] as const) {
      expect(userScope(u({ role }))).toEqual({ all: true, text: "All customers" });
    }
    expect(userScope(u({ status: "DISABLED" })).text).toBe("All customers");
    expect(userScope(u({ status: "PENDING" })).text).toBe("All customers");
  });

  it("a portal user has the scoped count: 1 customer (singular)", () => {
    expect(userScope(u({ kind: "CUSTOMER", customerId: "cus_a", role: "VIEWER" }))).toEqual({ all: false, text: "1 customer" });
  });

  it("a staff row that carries a customerId is not widened to All customers (scope follows the customer link)", () => {
    expect(userScope(u({ kind: "INTERNAL", customerId: "cus_a" })).all).toBe(false);
  });
});
