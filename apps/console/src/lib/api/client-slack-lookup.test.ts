/**
 * #398: ConsoleApi.slackLookupStaff(id) = POST /staff/{id}/slack-lookup (API-CONTRACT "직원 Slack 자동 연결"): body `{}`, answer `{ result, reason }`.
 * A 503 BUSY after the DM stage means the DM may already have gone out, so the request is NOT sent again (no withBusyRetry / busy()): exactly one POST,
 * and the ApiError reaches the caller as it is.
 */
import { describe, expect, it, vi } from "vitest";
import { ApiError, createHttpApi } from "./client";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const api = (f: ReturnType<typeof vi.fn>, sleep = vi.fn(async () => {})) => createHttpApi({ baseUrl: "http://x", fetch: f as unknown as typeof fetch, sleep });
const sent = (f: ReturnType<typeof vi.fn>, n = 0) => {
  const [url, init] = f.mock.calls[n] as [string, RequestInit];
  return { url, method: init.method, body: init.body };
};

describe("slackLookupStaff", () => {
  it("POST /staff/{id}/slack-lookup with the body {} and the answer as it is", async () => {
    const f = vi.fn().mockResolvedValue(json(200, { result: "LINKED", reason: null }));
    expect(await api(f).slackLookupStaff("ct_eunji")).toEqual({ result: "LINKED", reason: null });
    expect(f).toHaveBeenCalledTimes(1);
    const r = sent(f);
    expect([r.method, r.url]).toEqual(["POST", "http://x/api/v1/staff/ct_eunji/slack-lookup"]);
    expect(JSON.parse(r.body as string)).toEqual({});
  });
  it("a NOT_LINKED answer carries its reason code", async () => {
    const f = vi.fn().mockResolvedValue(json(200, { result: "NOT_LINKED", reason: "users_not_found" }));
    expect(await api(f).slackLookupStaff("ct_eunji")).toEqual({ result: "NOT_LINKED", reason: "users_not_found" });
  });
  it("the id is encoded in the path", async () => {
    const f = vi.fn().mockResolvedValue(json(200, { result: "NOT_LINKED", reason: "not_eligible" }));
    await api(f).slackLookupStaff("a/b");
    expect(sent(f).url).toBe("http://x/api/v1/staff/a%2Fb/slack-lookup");
  });
  it("503 BUSY (Retry-After 1): exactly one POST goes out, no sleep, and ApiError(503, BUSY) reaches the caller", async () => {
    const f = vi.fn().mockResolvedValue(json(503, { error: { code: "BUSY", message: "busy", requestId: "r", details: {} } }, { "retry-after": "1" }));
    const sleep = vi.fn(async () => {});
    const err = await api(f, sleep).slackLookupStaff("ct_eunji").then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 503, code: "BUSY" });
    expect((err as ApiError).details.retryAfterSec).toBe(1);
    expect(f).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
  it("429 RATE_LIMITED and 503 NOT_CONFIGURED are thrown at once, one POST each", async () => {
    const f1 = vi.fn().mockResolvedValue(json(429, { error: { code: "RATE_LIMITED", message: "x", requestId: "r", details: { retryAfterSec: 42 } } }));
    await expect(api(f1).slackLookupStaff("ct_eunji")).rejects.toMatchObject({ status: 429, code: "RATE_LIMITED" });
    expect(f1).toHaveBeenCalledTimes(1);
    const f2 = vi.fn().mockResolvedValue(json(503, { error: { code: "NOT_CONFIGURED", message: "x", requestId: "r" } }));
    await expect(api(f2).slackLookupStaff("ct_eunji")).rejects.toMatchObject({ status: 503, code: "NOT_CONFIGURED" });
    expect(f2).toHaveBeenCalledTimes(1);
  });
});
