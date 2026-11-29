/**
 * pendingFor (lib/overrides.ts): a request waiting for an answer is listed once per id, however many shifts rows carry it.
 * A cover that crosses the handover is in two rows with side MAIN both times (API-CONTRACT §8.3 shifts `overrides`); a swap has a MAIN row
 * and a SWAP row with the same id. Expected values come from the fixture below.
 */
import { describe, expect, it } from "vitest";
import type { RotationShiftOverride, RotationShiftRow } from "./api/types";
import { pendingFor } from "./overrides";

const t = (day: number, hour = 0) => `2026-11-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00Z`;
const NAME: Record<string, string> = { ct_haeun: "Haeun Kim", ct_junho: "Junho Park", ct_jiwoo: "Jiwoo Han" };
const person = (contactId: string) => ({ contactId, name: NAME[contactId]! });

function row(day: number, base: string, overrides: RotationShiftOverride[]): RotationShiftRow {
  return {
    start: t(day), end: t(day + 1), contactId: base, name: NAME[base]!, scheduled: person(base), pinned: false, overrides,
    holders: [{ ...person(base), start: t(day), end: t(day + 1) }],
  };
}
function ov(o: { id: string; kind: "COVER" | "SWAP"; side: "MAIN" | "SWAP"; requester: string; to: string; startAt: string; endAt: string }): RotationShiftOverride {
  const holder = o.side === "MAIN" ? o.to : o.requester;
  return {
    id: o.id, contactId: holder, name: NAME[holder]!, fromContactId: o.requester, startAt: o.startAt, endAt: o.endAt, kind: o.kind, status: "PENDING",
    expiresAt: t(11, 9), side: o.side, toContactId: o.to, requester: person(o.requester),
  };
}

const ADMIN = { role: "ADMIN" as const, contactId: null };
const HAEUN_OP = { role: "OPERATOR" as const, contactId: "ct_haeun" };

describe("pendingFor: one entry per request id", () => {
  it("the same MAIN cover in two rows (it crosses the handover): one entry, for an admin and for the person asked", () => {
    const cross = ov({ id: "ov_cross", kind: "COVER", side: "MAIN", requester: "ct_junho", to: "ct_haeun", startAt: t(12, 12), endAt: t(13, 6) });
    const rows = [row(12, "ct_junho", [cross]), row(13, "ct_junho", [{ ...cross }])];
    for (const me of [ADMIN, HAEUN_OP]) {
      const out = pendingFor(rows, me);
      expect(out, me.role).toHaveLength(1);
      expect(out[0]!.id).toBe("ov_cross");
      expect(out[0]!.kind).toBe("COVER");
      expect(out[0]!.swap).toBeNull();
      expect(out[0]!.toMe).toBe(me.contactId === "ct_haeun");
    }
  });

  it("a swap with its MAIN row and its SWAP row: one entry, and swap is the SWAP row's range", () => {
    const main = ov({ id: "ov_sw", kind: "SWAP", side: "MAIN", requester: "ct_jiwoo", to: "ct_junho", startAt: t(13), endAt: t(14) });
    const side = ov({ id: "ov_sw", kind: "SWAP", side: "SWAP", requester: "ct_jiwoo", to: "ct_junho", startAt: t(12), endAt: t(13) });
    const out = pendingFor([row(12, "ct_jiwoo", [side]), row(13, "ct_junho", [main])], ADMIN);
    expect(out).toHaveLength(1);
    expect(out[0]!.kind).toBe("SWAP");
    expect(out[0]!.main.startAt).toBe(t(13));
    expect(out[0]!.swap).not.toBeNull();
    expect(out[0]!.swap!.side).toBe("SWAP");
    expect([out[0]!.swap!.startAt, out[0]!.swap!.endAt]).toEqual([t(12), t(13)]);
  });
});
