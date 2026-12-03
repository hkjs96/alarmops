/** The four MSP channel calls (API-CONTRACT "구현 메모 #39 MSP 공용 채널"): HTTP method, path, query and body, exactly as the contract says. */
import { describe, expect, it, vi } from "vitest";
import { createHttpApi } from "./client";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const mk = (f: ReturnType<typeof vi.fn>) => createHttpApi({ baseUrl: "http://x", fetch: f as unknown as typeof fetch, sleep: async () => {} });
const sent = (f: ReturnType<typeof vi.fn>) => { const [url, init] = f.mock.calls[0] as [string, RequestInit]; const u = new URL(url); return { path: u.pathname, search: u.search, method: init.method, body: init.body }; };
const CH = { id: "chn_1", scope: "MSP", kind: "SLACK_BOT", slackChannelId: "C0123ABCDEF", enabled: false, verifiedAt: null };

describe("MSP channel calls", () => {
  it("listMspChannels: GET /notification-channels?scope=MSP, no body", async () => {
    const f = vi.fn().mockResolvedValue(json(200, { items: [CH] }));
    expect(await mk(f).listMspChannels()).toEqual({ items: [CH] });
    expect(sent(f)).toEqual({ path: "/api/v1/notification-channels", search: "?scope=MSP", method: "GET", body: undefined });
  });
  it("createMspChannel: POST /notification-channels with exactly {scope, kind, slackChannelId} (no enabled)", async () => {
    const f = vi.fn().mockResolvedValue(json(201, CH));
    await mk(f).createMspChannel("C0123ABCDEF");
    const s = sent(f);
    expect([s.method, s.path, s.search]).toEqual(["POST", "/api/v1/notification-channels", ""]);
    expect(JSON.parse(s.body as string)).toEqual({ scope: "MSP", kind: "SLACK_BOT", slackChannelId: "C0123ABCDEF" });
  });
  it("patchMspChannel: PATCH /notification-channels/{id} with only the keys given; the id is path-encoded", async () => {
    const f = vi.fn().mockResolvedValue(json(200, CH));
    await mk(f).patchMspChannel("chn/1", { enabled: true });
    const s = sent(f);
    expect([s.method, s.path]).toEqual(["PATCH", "/api/v1/notification-channels/chn%2F1"]);
    expect(JSON.parse(s.body as string)).toEqual({ enabled: true });
  });
  it("patchMspChannel with a new ID sends only slackChannelId", async () => {
    const f = vi.fn().mockResolvedValue(json(200, CH));
    await mk(f).patchMspChannel("chn_1", { slackChannelId: "C9999ABCDEF" });
    expect(JSON.parse(sent(f).body as string)).toEqual({ slackChannelId: "C9999ABCDEF" });
  });
  it("testMspChannel: POST /notification-channels/{id}/test with no body; returns {ok:false, reason} as answered", async () => {
    const f = vi.fn().mockResolvedValue(json(200, { ok: false, reason: "TIMEOUT" }));
    expect(await mk(f).testMspChannel("chn_1")).toEqual({ ok: false, reason: "TIMEOUT" });
    const s = sent(f);
    expect([s.method, s.path, s.search]).toEqual(["POST", "/api/v1/notification-channels/chn_1/test", ""]);
    expect(s.body).toBeUndefined();
  });
  it("429 carries retryAfterSec from the Retry-After header", async () => {
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: "RATE_LIMITED", message: "x" } }), { status: 429, headers: { "content-type": "application/json", "retry-after": "42" } }));
    await expect(mk(f).testMspChannel("chn_1")).rejects.toMatchObject({ status: 429, code: "RATE_LIMITED", details: { retryAfterSec: 42 } });
  });
});
