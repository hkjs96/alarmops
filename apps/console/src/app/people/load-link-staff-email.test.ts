/**
 * loadLinkStaff marks which staff have an e-mail that is not verified yet (`emailUnverified`), so the Link result can say what to do next.
 * Mock fixtures: Dohyun Kang has an unverified e-mail, Haeun Kim a verified one.
 */
import { describe, expect, it } from "vitest";
import { MOCK_USERS, createMockApi, createStore } from "@/lib/api/mock/mock-api";
import { loadLinkStaff } from "../settings/users/load-staff";

describe("loadLinkStaff: emailUnverified", () => {
  it("true for an e-mail that is there and not verified, false for a verified one", async () => {
    const r = await loadLinkStaff(createMockApi(createStore(), undefined, MOCK_USERS["usr-haeun"]!));
    const by = (n: string) => r.staff.find((s) => s.name === n) as unknown as { emailUnverified?: boolean };
    expect(by("Dohyun Kang").emailUnverified).toBe(true);
    expect(by("Haeun Kim").emailUnverified).toBe(false);
  });
});
