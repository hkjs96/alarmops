/**
 * GET /contact-reveals `from` / `to` in the mock must be as strict as the backend (packages/api isIsoInstant:
 * `YYYY-MM-DDTHH:MM:SS.mmmZ` that round-trips through toISOString), so a Period the backend refuses with 400 is refused
 * in mock mode too, and the instants Settings › Audit log sends (parseAuditRange) are accepted by both.
 */
import { describe, expect, it } from "vitest";
import { ApiError } from "../client";
import type { ContactRevealQuery } from "../types";
import { parseAuditRange } from "../../audit-range";
import { MOCK_USERS, createMockApi, createStore } from "./mock-api";

const haeun = () => createMockApi(createStore(), undefined, MOCK_USERS["usr-haeun"]!);
const fail = (q: ContactRevealQuery) => haeun().listContactReveals(q).then(() => null, (x: unknown) => x);

const BAD = [
  "2026-11-30T00:00:00+09:00", // the old screen's KST offset: no milliseconds, not Z
  "2026-11-30T23:59:59+09:00",
  "2026-11-30T00:00:00.000+09:00",
  "2026-11-29T15:00:00Z", // no milliseconds
  "2026-11-30", // a bare day
  "2026-02-30T00:00:00.000Z", // not a real day (does not round-trip)
  "0000-01-01T00:00:00.000Z",
  "yesterday",
];

describe("contact-reveals from / to (mock = backend isIsoInstant)", () => {
  it.each(BAD)("from %j is 400 VALIDATION_FAILED on field from", async (v) => {
    const e = await fail({ from: v });
    expect(e).toBeInstanceOf(ApiError);
    expect([(e as ApiError).status, (e as ApiError).code]).toEqual([400, "VALIDATION_FAILED"]);
    expect(JSON.stringify((e as ApiError).details)).toContain('"from"');
  });

  it.each(BAD)("to %j is 400 VALIDATION_FAILED on field to", async (v) => {
    const e = await fail({ to: v });
    expect(e).toBeInstanceOf(ApiError);
    expect([(e as ApiError).status, (e as ApiError).code]).toEqual([400, "VALIDATION_FAILED"]);
    expect(JSON.stringify((e as ApiError).details)).toContain('"to"');
  });

  it("the KST custom days the screen sends are accepted (2026-11-30 → 2026-11-29T15:00:00.000Z … 2026-11-30T14:59:59.999Z)", async () => {
    const p = parseAuditRange({ range: "custom", from: "2026-11-30", to: "2026-11-30" });
    expect([p.apiFrom, p.apiTo]).toEqual(["2026-11-29T15:00:00.000Z", "2026-11-30T14:59:59.999Z"]);
    await expect(haeun().listContactReveals({ from: p.apiFrom, to: p.apiTo })).resolves.toHaveProperty("items");
  });

  it("an empty from / to is no filter, as the backend reads it", async () => {
    await expect(haeun().listContactReveals({ from: "", to: "" })).resolves.toHaveProperty("items");
  });

  it.each(["24h", "7d", "30d"])("a %s preset window is accepted", async (range) => {
    const p = parseAuditRange({ range });
    await expect(haeun().listContactReveals({ from: p.apiFrom, to: p.apiTo })).resolves.toHaveProperty("items");
  });
});
