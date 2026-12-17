import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { IncidentCounts, IncidentListResponse } from "@/lib/api/types";

vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("notFound"); }, useRouter: () => ({ push() {}, refresh() {} }), usePathname: () => "/incidents" }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("@/components/ShellContext", () => ({ OutsideSlot: () => null }));
vi.mock("./IncidentsTable", () => ({ IncidentsTable: () => null }));
vi.mock("./FilterBar", () => ({ FilterBar: () => null }));
vi.mock("./IncidentPanel", () => ({ IncidentPanel: () => null }));
vi.mock("./IncidentDetailBody", () => ({ IncidentDetailBody: () => null }));

const state = vi.hoisted(() => ({ counts: null as unknown }));
vi.mock("@/lib/api", () => ({
  nowMs: () => Date.parse("2026-11-08T18:16:16Z"),
  getApi: async () => ({
    listIncidents: async () => ({ items: [], nextCursor: null, unmapped: [], outside: { open: 0, acknowledged: 0 }, counts: state.counts }) as unknown as IncidentListResponse,
    me: async () => ({ kind: "INTERNAL" }),
  }),
}));

import { IncidentsScreen } from "./IncidentsScreen";

const base: IncidentCounts = { triggered: 1, escalated: 0, acknowledged: 0, resolved24h: 1, muted: 2, open: 1 };
async function tiles(counts: IncidentCounts) {
  state.counts = counts;
  return renderToStaticMarkup(await IncidentsScreen({ sp: {} }));
}
const textOf = (html: string, label: string) => {
  const m = new RegExp(`<span class="ov">${label}</span></div><div class="v">[^<]*</div><div class="d"[^>]*>(.*?)</div>`).exec(html);
  return m ? m[1]!.replace(/<!-- -->/g, "") : null;
};

describe("Incidents tiles: a missing counts.meta is not shown as 0 (#388)", () => {
  it("without meta, Resolved and Muted show a dash, not 0 auto · 0 manual or 0 maintenance windows", async () => {
    const html = await tiles(base);
    expect(textOf(html, "Resolved · 24h")).toBe("—");
    expect(textOf(html, "Muted")).toBe("—");
    expect(html).not.toContain("0 auto");
    expect(html).not.toContain("0 maintenance windows");
  });
  it("with meta, the values are shown as they are (including a real 0)", async () => {
    const html = await tiles({ ...base, meta: { triggeredSev1: 0, oldestTriggeredAt: null, medianAckSec: null, resolvedAuto: 0, resolvedManual: 1, maintenanceWindows: 3 } });
    expect(textOf(html, "Resolved · 24h")).toBe("0 auto · 1 manual");
    expect(textOf(html, "Muted")).toBe("3 maintenance windows");
  });
});
