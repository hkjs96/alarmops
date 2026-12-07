/**
 * POST /users/{id}/staff-contact on the mock API (the contract the backend implements): 201 { contactId, emailVerified }, the new INTERNAL
 * Contact is linked at once. Errors: 400 VALIDATION_FAILED (slackUserId), 403 FORBIDDEN (own login), 404, 409 USER_INACTIVE / ALREADY_LINKED / ALREADY_EXISTS.
 * Assumed name (ConsoleApi): createUserStaffContact(id, { slackUserId? }).
 */
import { describe, expect, it } from "vitest";
import { ApiError, type ConsoleApi } from "../client";
import { MOCK_USERS, createMockApi, createStore } from "./mock-api";

const as = (store: ReturnType<typeof createStore>): ConsoleApi => createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!);
const make = (api: ConsoleApi, id: string, body: Record<string, unknown> = {}) => (api as unknown as { createUserStaffContact(i: string, b: unknown): Promise<{ contactId: string; emailVerified: boolean }> }).createUserStaffContact(id, body);
const refusal = async (p: Promise<unknown>) => { try { await p; } catch (e) { if (e instanceof ApiError) return { status: e.status, code: e.code, fields: (e.details?.fields ?? []) as { field: string }[] }; throw e; } throw new Error("expected a refusal"); };

describe("createUserStaffContact (mock)", () => {
  it("creates a Contact from the login and links it; a login without Google is not verified", async () => {
    const api = as(createStore());
    const r = await make(api, "usr_nolink_op", { slackUserId: "U01ABCDEF" });
    expect(r.emailVerified).toBe(false);
    const robin = (await api.listUsers({ kind: "INTERNAL" })).items.find((u) => u.id === "usr_nolink_op")!;
    expect(robin.contactId).toBe(r.contactId);
    expect(robin.contactName).toBe("Robin Operator");
    const list = (await (api as unknown as { listContacts(q: unknown): Promise<{ items: { id: string }[] }> }).listContacts({ kind: "INTERNAL" })).items;
    expect(list.some((c) => c.id === r.contactId)).toBe(true);
  });
  it("a second press is 409 ALREADY_LINKED; a disabled login 409 USER_INACTIVE; an unknown one 404", async () => {
    const api = as(createStore());
    await make(api, "usr_nolink_op");
    expect((await refusal(make(api, "usr_nolink_op"))).code).toBe("ALREADY_LINKED");
    expect((await refusal(make(api, "usr_dana"))).code).toBe("USER_INACTIVE");
    expect((await refusal(make(api, "usr_nobody"))).status).toBe(404);
  });
  it("your own login is 403; a bad Slack id is 400 on slackUserId; a taken Slack id is 409 ALREADY_EXISTS", async () => {
    const api = as(createStore());
    expect((await refusal(make(api, "usr_haeun"))).status).toBe(403);
    const bad = await refusal(make(api, "usr_nolink_op", { slackUserId: "bob" }));
    expect(bad.status).toBe(400);
    expect(bad.fields.map((f) => f.field)).toEqual(["slackUserId"]);
    await (api as unknown as { createContact(b: unknown): Promise<unknown> }).createContact({ kind: "INTERNAL", name: "Taken", slackUserId: "U0TAKEN123" });
    expect((await refusal(make(api, "usr_nolink_op", { slackUserId: "U0TAKEN123" }))).code).toBe("ALREADY_EXISTS");
  });
});
