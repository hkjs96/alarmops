// @vitest-environment node
/** POST /api/internal/tick wires the senders into runTick (#39 PR D). runTick itself is replaced by a spy; senders are fakes. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));
const runTick = vi.fn();
vi.mock("@alarmops/core", async (orig) => ({ ...(await orig<typeof import("@alarmops/core")>()), runTick: (...a: unknown[]) => runTick(...a) }));
const sql = { query: vi.fn(), transaction: vi.fn(), now: () => "now()" };
vi.mock("@/lib/server/backend", () => ({ backend: () => ({ repo: { tag: "repo" }, sql }) }));
vi.mock("@/lib/server/wiring", () => ({ retention: () => ({ tag: "retention" }) }));
const fakeSenders = { SLACK: { send: vi.fn() }, EMAIL: { send: vi.fn() } };
const tickSenders = vi.fn<(...a: unknown[]) => unknown>(() => fakeSenders);
vi.mock("@/lib/server/senders", () => ({ tickSenders: (...a: unknown[]) => tickSenders(...a) }));

import { POST } from "./route";

const SECRET = "t".repeat(40);
const call = (headers: Record<string, string> = { authorization: `Bearer ${SECRET}` }, body = "") =>
  POST(new NextRequest("https://console.example.com/api/internal/tick", { method: "POST", headers, body: body || undefined }));

beforeEach(() => {
  vi.stubEnv("TICK_SECRET", SECRET);
  runTick.mockReset().mockResolvedValue({ ok: true });
  tickSenders.mockClear();
});

describe("tick route: senders", () => {
  it("passes the Slack and e-mail senders (built from the store's SQL client and env) to runTick", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(tickSenders).toHaveBeenCalledWith(sql, expect.anything());
    expect(runTick).toHaveBeenCalledTimes(1);
    const deps = runTick.mock.calls[0]![1] as { senders: typeof fakeSenders; repo: unknown };
    expect(deps.senders).toBe(fakeSenders);
    expect(Object.keys(deps.senders).sort()).toEqual(["EMAIL", "SLACK"]);
  });

  it("builds nothing and runs nothing without the tick secret (401 / 503), so no provider is ever touched", async () => {
    expect((await call({})).status).toBe(401);
    vi.stubEnv("TICK_SECRET", "");
    expect((await call()).status).toBe(503);
    expect(tickSenders).not.toHaveBeenCalled();
    expect(runTick).not.toHaveBeenCalled();
  });

  it("a sender that cannot be built (bad config) fails the call as INTERNAL without leaking the reason", async () => {
    tickSenders.mockImplementationOnce(() => { throw new Error("arn:aws:secretsmanager:secret-detail"); });
    const res = await call();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret-detail");
    expect(runTick).not.toHaveBeenCalled();
  });
});
