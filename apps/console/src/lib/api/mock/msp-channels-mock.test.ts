/** The mock of GET/POST/PATCH /notification-channels and POST /{id}/test follows the contract's rules (#39), so the console and its e2e can rely on it. */
import { describe, expect, it } from "vitest";
import { ApiError } from "../client";
import { createMspChannelsApi, createMspChannelsStore } from "./msp-channels-mock";

type Me = { id: string; role: "ADMIN" | "OPERATOR" | "VIEWER"; kind?: "INTERNAL" | "CUSTOMER" };
function make(me: Me = { id: "u", role: "ADMIN" }, opts: { configured?: boolean } = {}) {
  let t = 1_000_000;
  const store = createMspChannelsStore();
  store.rows.length = 0; // these tests start from an empty list
  let n = 0;
  const api = createMspChannelsApi({ store, me, now: () => "2026-11-18T01:00:00Z", nowMs: () => t, configured: opts.configured ?? true, err: (s, c, m, d) => new ApiError(s, c, m, `req_${++n}`, d) });
  return { api, store, tick: (ms: number) => { t += ms; } };
}
const code = async (p: Promise<unknown>) => p.then(() => "ok", (e: ApiError) => `${e.status} ${e.code}`);

describe("who", () => {
  it("OPERATOR and VIEWER 403 ROLE_REQUIRED, a portal user 404", async () => {
    expect(await code(make({ id: "u", role: "OPERATOR" }).api.listMspChannels())).toBe("403 ROLE_REQUIRED");
    expect(await code(make({ id: "u", role: "VIEWER" }).api.createMspChannel("C0123ABCDEF"))).toBe("403 ROLE_REQUIRED");
    expect(await code(make({ id: "u", role: "VIEWER", kind: "CUSTOMER" }).api.listMspChannels())).toBe("404 NOT_FOUND");
  });
});

describe("create", () => {
  it("is always off and not verified; the same ID twice is 409; the 11th is 409 LIMIT_EXCEEDED", async () => {
    const { api } = make();
    const c = await api.createMspChannel("C0000000001");
    expect(c).toMatchObject({ scope: "MSP", kind: "SLACK_BOT", slackChannelId: "C0000000001", enabled: false, verifiedAt: null });
    expect(await code(api.createMspChannel("C0000000001"))).toBe("409 ALREADY_EXISTS");
    for (let i = 2; i <= 10; i++) await api.createMspChannel(`C00000000${String(i).padStart(2, "0")}`);
    expect(await code(api.createMspChannel("C0000000011"))).toBe("409 LIMIT_EXCEEDED");
  });
  it("a bad ID is 400 VALIDATION_FAILED", async () => expect(await code(make().api.createMspChannel("general"))).toBe("400 VALIDATION_FAILED"));
});

describe("test and enable", () => {
  it("enable before a test is 409 NOT_VERIFIED; after a successful test it works and the response carries verifiedAt", async () => {
    const { api } = make();
    const c = await api.createMspChannel("C0123ABCDEF");
    expect(await code(api.patchMspChannel(c.id, { enabled: true }))).toBe("409 NOT_VERIFIED");
    expect(await api.testMspChannel(c.id)).toEqual({ ok: true, verifiedAt: "2026-11-18T01:00:00Z" });
    expect((await api.patchMspChannel(c.id, { enabled: true })).enabled).toBe(true);
  });
  it("a second test inside a minute is 429 RATE_LIMITED with retryAfterSec; after a minute it goes again", async () => {
    const { api, tick } = make();
    const c = await api.createMspChannel("C0123ABCDEF");
    await api.testMspChannel(c.id);
    tick(20_000);
    const e = await api.testMspChannel(c.id).then(() => null, (x: ApiError) => x);
    expect(e).toMatchObject({ status: 429, code: "RATE_LIMITED", details: { retryAfterSec: 40 } });
    tick(40_000);
    expect(await code(api.testMspChannel(c.id))).toBe("ok");
  });
  it("IDs starting CFAIL are refused by Slack (ok:false PROVIDER_REJECTED), CTIME times out, and verifiedAt stays", async () => {
    const { api } = make();
    const a = await api.createMspChannel("CFAIL0000001");
    expect(await api.testMspChannel(a.id)).toEqual({ ok: false, reason: "PROVIDER_REJECTED" });
    const b = await api.createMspChannel("CTIME0000001");
    expect(await api.testMspChannel(b.id)).toEqual({ ok: false, reason: "TIMEOUT" });
    expect((await api.listMspChannels()).items.find((x) => x.id === a.id)!.verifiedAt).toBeNull();
  });
  it("not configured: 503 NOT_CONFIGURED and no attempt is counted", async () => {
    const { api } = make(undefined, { configured: false });
    const c = await api.createMspChannel("C0123ABCDEF");
    expect(await code(api.testMspChannel(c.id))).toBe("503 NOT_CONFIGURED");
    expect(await code(api.testMspChannel(c.id))).toBe("503 NOT_CONFIGURED");
  });
});

describe("change the ID", () => {
  it("resets verification and switches the channel off; the same value changes nothing; a taken value is 409", async () => {
    const { api } = make();
    const c = await api.createMspChannel("C0123ABCDEF");
    await api.testMspChannel(c.id);
    await api.patchMspChannel(c.id, { enabled: true });
    expect((await api.patchMspChannel(c.id, { slackChannelId: "C0123ABCDEF" })).enabled).toBe(true);
    const d = await api.patchMspChannel(c.id, { slackChannelId: "C9999ABCDEF" });
    expect(d).toMatchObject({ slackChannelId: "C9999ABCDEF", enabled: false, verifiedAt: null });
    const other = await api.createMspChannel("C1111ABCDEF");
    expect(await code(api.patchMspChannel(other.id, { slackChannelId: "C9999ABCDEF" }))).toBe("409 ALREADY_EXISTS");
    expect(await code(api.patchMspChannel(c.id, { slackChannelId: "C8888ABCDEF", enabled: true }))).toBe("409 NOT_VERIFIED");
  });
  it("disable always works; an empty or unknown patch is 400; an unknown id is 404", async () => {
    const { api } = make();
    const c = await api.createMspChannel("C0123ABCDEF");
    expect((await api.patchMspChannel(c.id, { enabled: false })).enabled).toBe(false);
    expect(await code(api.patchMspChannel(c.id, {}))).toBe("400 VALIDATION_FAILED");
    expect(await code(api.patchMspChannel(c.id, { kind: "x" } as never))).toBe("400 VALIDATION_FAILED");
    expect(await code(api.patchMspChannel("nope", { enabled: false }))).toBe("404 NOT_FOUND");
  });
});
