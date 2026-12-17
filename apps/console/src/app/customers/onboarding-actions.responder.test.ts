import { beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_USERS, createMockApi, createStore } from "@/lib/api/mock/mock-api";
import { ApiError } from "@/lib/api/client";
import type { ConsoleApi } from "@/lib/api/client";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireSession: async () => ({ sub: "usr-haeun" }) }));
const hook = vi.hoisted(() => ({ wrap: (a: unknown) => a }));
let store = createStore();
vi.mock("@/lib/api", () => ({ isMock: () => true, getApi: async () => hook.wrap(createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!)) }));

import { createContactAction } from "./onboarding-actions";

let id = "";
beforeEach(async () => {
  store = createStore();
  hook.wrap = (a) => a;
  id = (await createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!).createCustomer({ name: "Oak Labs" })).id;
});
const person = { name: "Yuna Seo", email: "yuna.seo@oak.example", role: "PAGEABLE" as const };

describe("createContactAction with a role (#388)", () => {
  it("a 409 VERSION_CONFLICT is retried once with the version the API names", async () => {
    const versions: number[] = [];
    let first = true;
    hook.wrap = (a) => {
      const api = a as ConsoleApi;
      return { ...api, addResponder: (c: string, i: never, o: { version: number }) => {
        versions.push(o.version);
        if (first) { first = false; throw new ApiError(409, "VERSION_CONFLICT", "changed", "r1", { currentVersion: 7 }); }
        return api.addResponder(c, i, { version: o.version === 7 ? 0 : o.version });
      } };
    };
    const r = await createContactAction(id, person);
    expect(r.ok).toBe(true);
    expect(versions).toEqual([0, 7]);
  });

  it("a second conflict is shown, not retried again", async () => {
    hook.wrap = (a) => ({ ...(a as ConsoleApi), addResponder: () => { throw new ApiError(409, "VERSION_CONFLICT", "changed", "r1", { currentVersion: 9 }); } });
    expect(await createContactAction(id, person)).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
  });

  it("once the write succeeded, a re-read that throws or misses the person is not an error", async () => {
    for (const listContacts of [async () => { throw new Error("boom"); }, async () => ({ items: [], nextCursor: "next" })]) {
      hook.wrap = (a) => ({ ...(a as ConsoleApi), listContacts });
      const r = await createContactAction(id, { ...person, name: `Yuna ${Math.random().toString(36).slice(2, 6)}` });
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.data).toMatchObject({ kind: "CUSTOMER", active: true, emailMasked: "y•••@oak.example", phoneMasked: null, needsAction: true });
        expect(r.data.channels.EMAIL.status).toBe("UNVERIFIED");
        expect(JSON.stringify(r.data)).not.toContain("yuna.seo@oak.example");
      }
    }
  });
});
