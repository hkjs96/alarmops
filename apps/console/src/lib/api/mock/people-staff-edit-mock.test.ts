/**
 * People › edit an MSP staff contact on the mock API (#306; API-CONTRACT §8.4 PATCH /contacts/{id} "구현 메모 #62", POST /contacts/{id}/verify, D-35, D-41).
 * Expected values come from the contract and the fixtures' own people, not from what the mock answers.
 *
 * Assumed names (ConsoleApi): updateContact(id, { name?, email?, phone?, slackUserId? }) (the mock's patchStaffContact answers it for staff ids; null clears a
 * channel), listContacts({ kind: "INTERNAL" }), verifyContact(id, { channel, method: "manual" }), listUsers(q), store.paging.staffSlack (Slack id -> contact id).
 * Fixtures the change seeds (contract data, the only place a full value exists): Sora Yoon (ct_sora) has Slack U0FXSORA00 (VERIFIED), e-mail sora@msp.example
 * and a phone 010-5555-xxxx; Dohyun Kang (ct_dohyun) has Slack U0FXDOHYUN (VERIFIED); Eunji Kwon (ct_eunji) has no Slack.
 */
import { describe, expect, it } from "vitest";
import { ApiError, type ConsoleApi } from "../client";
import { MOCK_USERS, createMockApi, createStore } from "./mock-api";

type Store = ReturnType<typeof createStore>;
const as = (store: Store, who: keyof typeof MOCK_USERS = "usr-haeun"): ConsoleApi => createMockApi(store, undefined, MOCK_USERS[who]!);
type Item = { id: string; name: string; hasSlack: boolean; emailMasked: string | null; phoneMasked: string | null; channels: Record<string, { status: string }>; needsAction: boolean };
const patch = (api: ConsoleApi, id: string, body: Record<string, unknown>) => (api as unknown as { updateContact(i: string, b: unknown): Promise<unknown> }).updateContact(id, body);
const list = async (api: ConsoleApi): Promise<{ items: Item[] }> => (await (api as unknown as { listContacts(q: unknown): Promise<{ items: Item[] }> }).listContacts({ kind: "INTERNAL" }));
const one = async (api: ConsoleApi, id: string) => (await list(api)).items.find((i) => i.id === id)!;
const verify = (api: ConsoleApi, id: string) => api.verifyContact(id, { channel: "SLACK", method: "manual" } as never);
const refused = async (p: Promise<unknown>): Promise<ApiError> => {
  try { await p; } catch (e) { if (e instanceof ApiError) return e; throw e; }
  throw new Error("expected a refusal");
};
const fieldsOf = (e: ApiError) => ((e.details?.fields ?? []) as { field: string; message: string }[]);
const snapshot = (s: Store) => JSON.stringify({ c: s.paging.contacts, s: s.paging.staffSlack });

describe("GET /contacts?kind=INTERNAL never carries a value", () => {
  it("the whole answer has none of the fixtures' own values, only emailMasked, phoneMasked and hasSlack", async () => {
    const answer = await list(as(createStore()));
    const text = JSON.stringify(answer);
    for (const secret of ["sora@msp.example", "U0FXSORA00", "U0FXDOHYUN"]) expect(text, secret).not.toContain(secret);
    expect(text).not.toMatch(/010-5555-\d{4}/);
    expect(text).not.toMatch(/\d{3}-\d{3,4}-\d{4}/);
    const sora = answer.items.find((i) => i.id === "ct_sora")!;
    expect(sora.hasSlack).toBe(true);
    expect(typeof sora.emailMasked).toBe("string");
    expect(typeof sora.phoneMasked).toBe("string");
    for (const i of answer.items) for (const k of ["email", "phone", "slackUserId"]) expect(Object.keys(i), `${i.id} ${k}`).not.toContain(k);
  });
});

describe("PATCH slackUserId: what happens to the verification", () => {
  it("the same id with spaces around it: Slack stays VERIFIED", async () => {
    const store = createStore();
    const api = as(store);
    expect(store.paging.staffSlack["U0FXSORA00"]).toBe("ct_sora");
    expect((await one(api, "ct_sora")).channels.SLACK!.status).toBe("VERIFIED");
    await patch(api, "ct_sora", { slackUserId: " U0FXSORA00 " });
    expect((await one(api, "ct_sora")).channels.SLACK!.status).toBe("VERIFIED");
    expect(store.paging.staffSlack["U0FXSORA00"]).toBe("ct_sora");
  });
  it("another id: Slack is UNVERIFIED, the old id is free, the new one points at the contact", async () => {
    const store = createStore();
    const api = as(store);
    await patch(api, "ct_sora", { slackUserId: "U0FXSORA01" });
    const sora = await one(api, "ct_sora");
    expect(sora.channels.SLACK!.status).toBe("UNVERIFIED");
    expect(sora.hasSlack).toBe(true);
    expect(store.paging.staffSlack["U0FXSORA00"]).toBeUndefined();
    expect(store.paging.staffSlack["U0FXSORA01"]).toBe("ct_sora");
  });
});

describe("PATCH slackUserId of another person", () => {
  it("409 ALREADY_EXISTS without details; the contact's channels and the Slack map are untouched", async () => {
    const store = createStore();
    const api = as(store);
    const before = snapshot(store);
    const beforeItem = await one(api, "ct_eunji");
    const e = await refused(patch(api, "ct_eunji", { slackUserId: "U0FXDOHYUN" }));
    expect([e.status, e.code]).toEqual([409, "ALREADY_EXISTS"]);
    expect(e.details).toBeUndefined();
    expect(await one(api, "ct_eunji")).toEqual(beforeItem);
    expect(snapshot(store)).toBe(before);
  });
});

describe("PATCH: the order of the checks is the API's", () => {
  const cases: [string, Record<string, unknown>, (e: ApiError) => void][] = [
    ["an unknown key is the 400 (before the e-mail '')", { seeAll: true, email: "" }, (e) => { expect(fieldsOf(e).map((f) => f.field)).toContain("seeAll"); expect(fieldsOf(e).map((f) => f.field)).not.toContain("email"); }],
    ["e-mail '' is a 400 on field email", { email: "" }, (e) => expect(fieldsOf(e)[0]!.field).toBe("email")],
    ["an empty body is a 400 on field body", {}, (e) => expect(fieldsOf(e)[0]!.field).toBe("body")],
    ["e-mail, phone and Slack all null leaves no channel: 400 on field email", { email: null, phone: null, slackUserId: null }, (e) => expect(fieldsOf(e)[0]!.field).toBe("email")],
  ];
  for (const [title, body, check] of cases) {
    it(`${title}; nothing changes`, async () => {
      const store = createStore();
      const before = snapshot(store);
      const e = await refused(patch(as(store), "ct_sora", body));
      expect([e.status, e.code]).toEqual([400, "VALIDATION_FAILED"]);
      check(e);
      expect(snapshot(store)).toBe(before);
    });
  }
});

describe("who may edit (a narrow ADMIN, OPERATOR, VIEWER)", () => {
  it("usr-narrow-admin: listUsers 403 FORBIDDEN; PATCH and the Slack verify are 404 NOT_FOUND; nothing changes", async () => {
    const store = createStore();
    const admin = as(store);
    await patch(admin, "ct_eunji", { slackUserId: "U0E2EEUNJI7" });
    const before = snapshot(store);
    const narrow = as(store, "usr-narrow-admin");
    const l = await refused(narrow.listUsers({ kind: "INTERNAL" } as never));
    expect([l.status, l.code]).toEqual([403, "FORBIDDEN"]);
    const p = await refused(patch(narrow, "ct_sora", { slackUserId: "U0FXSORA01" }));
    expect([p.status, p.code]).toEqual([404, "NOT_FOUND"]);
    const v = await refused(verify(narrow, "ct_eunji"));
    expect([v.status, v.code]).toEqual([404, "NOT_FOUND"]);
    expect(snapshot(store)).toBe(before);
    expect((await one(admin, "ct_eunji")).channels.SLACK!.status).toBe("UNVERIFIED");
  });
  it("OPERATOR and VIEWER: 403 ROLE_REQUIRED on both writes; nothing changes", async () => {
    for (const who of ["usr-minjae", "usr-sora"] as const) {
      const store = createStore();
      await patch(as(store), "ct_eunji", { slackUserId: "U0E2EEUNJI7" });
      const before = snapshot(store);
      for (const p of [patch(as(store, who), "ct_sora", { slackUserId: "U0FXSORA01" }), verify(as(store, who), "ct_eunji")]) {
        const e = await refused(p);
        expect([e.status, e.code], who).toEqual([403, "ROLE_REQUIRED"]);
      }
      expect(snapshot(store), who).toBe(before);
    }
  });
});
