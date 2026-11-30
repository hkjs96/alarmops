/** HTTP client: GET /contacts for staff carries limit and cursor on the wire, the cursor untouched (API-CONTRACT 8.4 #62, base64url cursor). */
import { describe, expect, it, vi } from "vitest";
import { createHttpApi } from "./client";

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const api = (f: ReturnType<typeof vi.fn>) => createHttpApi({ baseUrl: "http://x", fetch: f as unknown as typeof fetch, sleep: async () => {} });

describe("listContacts({ kind: INTERNAL, limit, cursor })", () => {
  it("sends GET /contacts?kind=INTERNAL&limit=50&cursor=abc_- and does not change the cursor", async () => {
    const f = vi.fn().mockResolvedValue(json({ items: [], nextCursor: null }));
    await (api(f) as unknown as { listContacts(q: unknown): Promise<unknown> }).listContacts({ kind: "INTERNAL", limit: 50, cursor: "abc_-" });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe("GET");
    expect(url).toBe("http://x/api/v1/contacts?kind=INTERNAL&limit=50&cursor=abc_-");
  });
});
