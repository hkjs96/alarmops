/**
 * People › Staff and the User–Contact link on the mock API (API-CONTRACT §8.3 GET /staff, §8.4 POST/GET /contacts for kind INTERNAL,
 * PATCH /users/{id} { contactId } "직원-Contact 연결" #209, D-35, D-41, D-50, D-55). Expected values come from the contract and the
 * fixtures' own data (store.paging, MOCK_USERS), not from what the mock answers.
 *
 * Assumed names (ConsoleApi): createContact({ kind: "INTERNAL", name, email?, phone?, slackUserId? }), listContacts({ kind: "INTERNAL" }),
 * patchUser(id, { contactId: string | null }), UserItem.contactId / contactName, me().contactId read from the store's link.
 */
import { describe, expect, it } from "vitest";
import { ApiError, type ConsoleApi } from "../client";
import { MOCK_USERS, createMockApi, createStore } from "./mock-api";
import { orgOf } from "./scope-fixtures";

type Store = ReturnType<typeof createStore>;
const as = (store: Store, who: keyof typeof MOCK_USERS = "usr-haeun"): ConsoleApi => createMockApi(store, undefined, MOCK_USERS[who]!);
type Refusal = { status: number; code: string; message: string; details: Record<string, unknown>; fields: { field: string; message: string }[] };
const refusal = async (p: Promise<unknown>): Promise<Refusal> => {
  try { await p; } catch (e) {
    if (e instanceof ApiError) return { status: e.status, code: e.code, message: e.message, details: e.details ?? {}, fields: ((e.details?.fields ?? []) as Refusal["fields"]) };
    throw e;
  }
  throw new Error("expected a refusal");
};
// the client types take the contract's new shapes; the tests send them as the contract defines them
const create = (api: ConsoleApi, body: Record<string, unknown>) => (api as unknown as { createContact(b: unknown): Promise<{ id: string; name: string }> }).createContact({ kind: "INTERNAL", ...body });
const listInternal = (api: ConsoleApi) => (api as unknown as { listContacts(q: unknown): Promise<{ items: Record<string, unknown>[] }> }).listContacts({ kind: "INTERNAL" });
const patch = (api: ConsoleApi, userId: string, body: Record<string, unknown>) => (api as unknown as { patchUser(id: string, b: unknown): Promise<Record<string, unknown>> }).patchUser(userId, body);
const link = (api: ConsoleApi, userId: string, contactId: string | null) => patch(api, userId, { contactId });
const ROBIN = MOCK_USERS["usr-nolink-op"]!.id;
const SORA = MOCK_USERS["usr-sora"]!.id;
const HAEUN = MOCK_USERS["usr-haeun"]!.id;
const FULL_PHONE = "010-1234-5678";

describe("who sees the staff list", () => {
  it("a portal user: GET /staff is 404 NOT_FOUND", async () => {
    const r = await refusal(as(createStore(), "usr-portal").listStaff());
    expect([r.status, r.code]).toEqual([404, "NOT_FOUND"]);
  });
  it("OPERATOR and VIEWER read the staff list, names and channel states, no contact value", async () => {
    for (const who of ["usr-minjae", "usr-sora"] as const) {
      const list = await as(createStore(), who).listStaff();
      expect(list.length).toBeGreaterThan(0);
      expect(list.map((s) => s.name)).toContain("Jiwoo Han");
      expect(JSON.stringify(list)).not.toMatch(/@|\d{3}-\d{4}-\d{4}/);
    }
  });
});

describe("POST /contacts, kind INTERNAL: the order of the checks", () => {
  it("OPERATOR and VIEWER: 403 ROLE_REQUIRED before the body is looked at; a portal user: 404", async () => {
    for (const who of ["usr-minjae", "usr-sora"] as const) {
      const store = createStore();
      const r = await refusal(create(as(store, who), { name: "", seeAll: true, customerId: "cus_daon" }));
      expect([r.status, r.code], who).toEqual([403, "ROLE_REQUIRED"]);
    }
    expect((await refusal(create(as(createStore(), "usr-portal"), { name: "Nobody", phone: FULL_PHONE }))).status).toBe(404);
  });
  it("an unknown key together with a bad name: the key is the 400", async () => {
    const r = await refusal(create(as(createStore()), { name: "", seeAll: true, phone: FULL_PHONE }));
    expect([r.status, r.code]).toEqual([400, "VALIDATION_FAILED"]);
    expect(r.fields.map((f) => f.field)).toContain("seeAll");
    expect(r.fields.map((f) => f.field)).not.toContain("name");
  });
  it("a bad e-mail together with no channel: 400 field email, 'email is not valid.' first", async () => {
    const r = await refusal(create(as(createStore()), { name: "Taewoo Kang", email: "not-an-address" }));
    expect(r.status).toBe(400);
    expect(r.fields[0]).toEqual({ field: "email", message: "email is not valid." });
  });
  it("email '' alone: 400 field email 'email is not valid.'", async () => {
    const r = await refusal(create(as(createStore()), { name: "Taewoo Kang", email: "" }));
    expect(r.status).toBe(400);
    expect(r.fields[0]).toEqual({ field: "email", message: "email is not valid." });
  });
  it("no channel at all: 400 field email 'An e-mail, a phone number or a Slack id is required.'", async () => {
    const r = await refusal(create(as(createStore()), { name: "Taewoo Kang" }));
    expect(r.status).toBe(400);
    expect(r.fields[0]).toEqual({ field: "email", message: "An e-mail, a phone number or a Slack id is required." });
  });
  it("phone 'x' alone: 400 field phone (the format is checked before 'a channel is required')", async () => {
    const r = await refusal(create(as(createStore()), { name: "Taewoo Kang", phone: "x" }));
    expect(r.status).toBe(400);
    expect(r.fields[0]!.field).toBe("phone");
  });
  it("a customerId on INTERNAL: 400 field customerId", async () => {
    const r = await refusal(create(as(createStore()), { name: "Taewoo Kang", phone: FULL_PHONE, customerId: "cus_daon" }));
    expect(r.status).toBe(400);
    expect(r.fields[0]!.field).toBe("customerId");
  });
  it("a Slack id that another contact has: 409 ALREADY_EXISTS", async () => {
    const store = createStore();
    const api = as(store);
    await create(api, { name: "First Slacker", slackUserId: "U0TEST1234" });
    const r = await refusal(create(api, { name: "Second Slacker", slackUserId: "U0TEST1234" }));
    expect([r.status, r.code]).toEqual([409, "ALREADY_EXISTS"]);
    expect((await listInternal(api)).items.filter((i) => i.name === "Second Slacker")).toEqual([]);
  });
});

describe("a staff contact made through POST /contacts", () => {
  it("shows in GET /staff, GET /contacts?kind=INTERNAL and can be linked to a User", async () => {
    const store = createStore();
    const admin = as(store);
    const made = await create(admin, { name: "Taewoo Kang", phone: FULL_PHONE });
    expect((await admin.listStaff()).map((s) => s.contactId)).toContain(made.id);
    expect((await listInternal(admin)).items.map((i) => i.id)).toContain(made.id);
    // OPERATOR sees the same person in the staff list
    expect((await as(store, "usr-minjae").listStaff()).map((s) => s.name)).toContain("Taewoo Kang");
    // and the person is a contact the Users screen's choice offers: the link is accepted
    expect(await link(admin, ROBIN, made.id)).toMatchObject({ contactId: made.id, contactName: "Taewoo Kang" });
  });
  it("is not given a verified channel: the phone is UNVERIFIED (Needs action)", async () => {
    const store = createStore();
    const admin = as(store);
    const made = await create(admin, { name: "Taewoo Kang", phone: FULL_PHONE });
    const item = (await listInternal(admin)).items.find((i) => i.id === made.id)!;
    expect(item.needsAction).toBe(true);
    const staff = (await admin.listStaff()).find((s) => s.contactId === made.id)!;
    expect(Object.values(staff.channels ?? {})).toContain("UNVERIFIED");
    expect(Object.values(staff.channels ?? {})).not.toContain("VERIFIED");
  });
});

describe("GET /contacts?kind=INTERNAL", () => {
  it("OPERATOR and VIEWER: 403 ROLE_REQUIRED; a portal user: 404", async () => {
    for (const who of ["usr-minjae", "usr-sora"] as const) {
      const r = await refusal(listInternal(as(createStore(), who)));
      expect([r.status, r.code], who).toEqual([403, "ROLE_REQUIRED"]);
    }
    expect((await refusal(listInternal(as(createStore(), "usr-portal")))).status).toBe(404);
  });
  it("ADMIN: items carry no e-mail or phone value, only the masked ones", async () => {
    const store = createStore();
    const admin = as(store);
    await create(admin, { name: "Taewoo Kang", email: "Taewoo.Kang@msp.example", phone: FULL_PHONE });
    const { items } = await listInternal(admin);
    expect(items.length).toBeGreaterThan(5);
    for (const i of items) { expect(Object.keys(i)).not.toContain("email"); expect(Object.keys(i)).not.toContain("phone"); }
    // the whole payload, whatever key an implementation puts a raw value under: the address as typed and in lower case, the number as typed and bare digits
    const json = JSON.stringify(items);
    expect(json).not.toContain("Taewoo.Kang@msp.example");
    expect(json.toLowerCase()).not.toContain("taewoo.kang@msp.example");
    expect(json).not.toContain(FULL_PHONE);
    expect(json.replace(/\D/g, "")).not.toContain(FULL_PHONE.replace(/\D/g, ""));
    expect(items.every((i) => i.kind === "INTERNAL")).toBe(true);
  });
});

describe("PATCH /users/{id} { contactId }", () => {
  it("together with another key: 400 field contactId", async () => {
    const r = await refusal(patch(as(createStore()), SORA, { contactId: "ct_jiwoo", role: "OPERATOR" }));
    expect(r.status).toBe(400);
    expect(r.fields[0]!.field).toBe("contactId");
  });
  it("a portal user as the target: 400 field contactId", async () => {
    const r = await refusal(link(as(createStore()), "usr_portal", "ct_jiwoo"));
    expect(r.status).toBe(400);
    expect(r.fields[0]!.field).toBe("contactId");
  });
  it("the value the user already has: 200 and the store is unchanged", async () => {
    const store = createStore();
    const admin = as(store);
    await link(admin, SORA, "ct_jiwoo");
    const before = JSON.stringify(store.users);
    const again = await link(admin, SORA, "ct_jiwoo");
    expect(again).toMatchObject({ contactId: "ct_jiwoo" });
    expect(JSON.stringify(store.users)).toBe(before);
  });
  it("unlinking a user who has no link: 200 and the store is unchanged", async () => {
    const store = createStore();
    // Robin (usr_nolink_op) is the fixture's login with no link; Sora is linked to ct_sora (plan §6)
    expect((await as(store, "usr-nolink-op").me()).contactId).toBeNull();
    const before = JSON.stringify(store.users);
    await link(as(store), ROBIN, null);
    expect(JSON.stringify(store.users)).toBe(before);
  });
  it("your own link: 403 FORBIDDEN, link or unlink", async () => {
    const haeun = as(createStore());
    const r = await refusal(link(haeun, HAEUN, "ct_jiwoo"));
    expect([r.status, r.code]).toEqual([403, "FORBIDDEN"]);
    const u = await refusal(link(haeun, HAEUN, null));
    expect([u.status, u.code]).toEqual([403, "FORBIDDEN"]);
  });
  it("no such contact, a customer's contact, an inactive one: the same 400 field contactId with the same message", async () => {
    const store = createStore();
    store.paging.contacts["ct_taemin"]!.active = false;
    const admin = as(store);
    const refused = [await refusal(link(admin, SORA, "ct_nobody")), await refusal(link(admin, SORA, "ct_yuna")), await refusal(link(admin, SORA, "ct_taemin"))];
    for (const r of refused) { expect(r.status).toBe(400); expect(r.fields[0]!.field).toBe("contactId"); }
    expect(new Set(refused.map((r) => r.fields[0]!.message)).size).toBe(1);
    expect(refused[0]!.fields[0]!.message).toMatch(/contact/i); // not the "Not accepted here." of an unknown key
    expect(refused[0]!.fields[0]!.message).not.toMatch(/Not accepted/);
    expect(new Set(refused.map((r) => r.message)).size).toBe(1);
  });
  it("a contact another user has: 409 ALREADY_EXISTS, and the words do not name that user", async () => {
    const store = createStore();
    const admin = as(store);
    await link(admin, SORA, "ct_jiwoo");
    const r = await refusal(link(admin, ROBIN, "ct_jiwoo"));
    expect([r.status, r.code]).toEqual([409, "ALREADY_EXISTS"]);
    const text = JSON.stringify(r);
    for (const secret of ["Sora", "usr_sora"]) expect(text).not.toContain(secret);
  });
  it("OPERATOR: 403; a portal caller: 404", async () => {
    const store = createStore();
    expect((await refusal(link(as(store, "usr-minjae"), SORA, "ct_jiwoo"))).status).toBe(403);
    expect((await refusal(link(as(store, "usr-portal"), SORA, "ct_jiwoo"))).status).toBe(404);
  });
});

describe("the dev viewer's own link (plan §6: sora = ct_sora)", () => {
  it("Sora (VIEWER): me().contactId is ct_sora, and the Users list says the same", async () => {
    const store = createStore();
    expect((await as(store, "usr-sora").me()).contactId).toBe("ct_sora");
    const row = (await as(store).listUsers({ kind: "INTERNAL" })).items.find((u) => u.id === SORA) as unknown as { contactId: unknown };
    expect(row.contactId).toBe("ct_sora");
  });
});

describe("'mine' incidents and the unmapped accounts (API-CONTRACT: unmapped incidents go to INTERNAL users, with no scope filter and with mine=1)", () => {
  const unmappedIds = async (store: Store) => {
    const all = await as(store).listIncidents({});
    const ids = all.items.filter((i) => i.unmapped === true && i.org.customer === null).map((i) => i.id);
    expect(ids.length, "the fixtures have an unmapped incident").toBeGreaterThan(0);
    return ids;
  };
  it.each([
    ["usr-minjae", "OPERATOR, linked"],
    ["usr-nolink-op", "OPERATOR with no link (Robin)"],
    ["usr-sora", "VIEWER"],
  ] as const)("%s (%s): listIncidents({ mine: true }) holds every unmapped incident", async (who, _what) => {
    const store = createStore();
    const expected = await unmappedIds(store);
    const mine = (await as(store, who).listIncidents({ mine: true })).items.map((i) => i.id);
    for (const id of expected) expect(mine, id).toContain(id);
  });
  it("a portal user: listIncidents({ mine: true }) holds no unmapped incident", async () => {
    const store = createStore();
    await unmappedIds(store);
    const mine = (await as(store, "usr-portal").listIncidents({ mine: true })).items;
    expect(mine.filter((i) => i.unmapped === true || i.org.customer === null)).toEqual([]);
  });
});

describe("a portal user is never linked as staff", () => {
  it("users list: Yuna's contactId is null", async () => {
    const admin = as(createStore());
    const yuna = (await admin.listUsers({ kind: "CUSTOMER" })).items.find((u) => u.name === "Yuna Seo") as unknown as { contactId: unknown };
    expect(yuna).toBeDefined();
    expect(yuna.contactId).toBeNull();
  });
  it("single read (when the api has one): Yuna's contactId is null", async () => {
    const admin = as(createStore()) as unknown as { getUser?: (id: string) => Promise<{ contactId: unknown }> };
    if (!admin.getUser) return; // GET /users/{id} is in the contract; the console client reads the list
    expect((await admin.getUser("usr_portal")).contactId).toBeNull();
  });
  it("moving Yuna to another customer is still 409 CONTACT_LINKED", async () => {
    const r = await refusal(patch(as(createStore()), "usr_portal", { customerId: "cus_daon" }));
    expect([r.status, r.code]).toEqual([409, "CONTACT_LINKED"]);
  });
  it("a portal api: me().contactId is null and the portal's own reveal of a Mirae contact stays NORMAL", async () => {
    const portal = as(createStore(), "usr-portal");
    expect((await portal.me()).contactId).toBeNull();
    const shown = await portal.revealContact("ct_yuna", { channel: "EMAIL" });
    expect(shown.mode).toBe("NORMAL");
  });
});

describe("the link is a permission input (D-35, D-50)", () => {
  const lumenPeople = async (api: ConsoleApi) => (await api.getResponders("cus_lumen")).people;
  it("Robin (OPERATOR) linked to ct_jiwoo: me().contactId, canReveal false then true, unlink false again", async () => {
    const store = createStore();
    const admin = as(store);
    expect((await as(store, "usr-nolink-op").me()).contactId).toBeNull();
    const before = await lumenPeople(as(store, "usr-nolink-op"));
    expect(before.length).toBeGreaterThan(0);
    expect(before.every((p) => p.canReveal === false)).toBe(true);

    await link(admin, ROBIN, "ct_jiwoo");
    const robin = as(store, "usr-nolink-op"); // a new api over the same store: the next request of that user
    expect((await robin.me()).contactId).toBe("ct_jiwoo");
    const after = await lumenPeople(robin);
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((p) => p.canReveal === true)).toBe(true);

    await link(admin, ROBIN, null);
    const gone = await lumenPeople(as(store, "usr-nolink-op"));
    expect(gone.length).toBeGreaterThan(0);
    expect(gone.every((p) => p.canReveal === false)).toBe(true);
    expect((await as(store, "usr-nolink-op").me()).contactId).toBeNull();
  });
  it("Sora (VIEWER) linked to ct_jiwoo: still canReveal false and revealContact is 403 ROLE_REQUIRED", async () => {
    const store = createStore();
    await link(as(store), SORA, "ct_jiwoo");
    const sora = as(store, "usr-sora");
    const people = await lumenPeople(sora);
    expect(people.length).toBeGreaterThan(0);
    expect(people.every((p) => p.canReveal === false)).toBe(true);
    const r = await refusal(sora.revealContact(people[0]!.contactId, { channel: "EMAIL" }));
    expect([r.status, r.code]).toEqual([403, "ROLE_REQUIRED"]);
  });
  it("one contactId everywhere: incidents 'mine', rotations and cover requests read the same ct_jiwoo", async () => {
    // the shared fixtures have no active incident on Jiwoo's customers (and other tests count them), so this store gets one:
    // a copy of an open incident moved to Lumen Bank, a customer where Jiwoo is a staff Responder
    const withLumenIncident = (s: Store) => {
      const open = s.incidents.find((i) => i.status === "TRIGGERED")!;
      s.incidents.push({ ...structuredClone(open), id: "inc-test-lumen-jiwoo", number: 99001, key: "INC-TEST-LUMEN-JIWOO", org: orgOf("lumen", "Main", "Core banking") });
      return s;
    };
    const store = withLumenIncident(createStore());
    const admin = as(store);
    await link(admin, ROBIN, "ct_jiwoo");
    const robin = as(store, "usr-nolink-op");
    expect((await robin.me()).contactId).toBe("ct_jiwoo");

    // incidents of "my customers": only customers where Jiwoo is a staff Responder
    const jiwoosCustomers = new Set<string>();
    for (const c of (await admin.scopeTree()).customers) {
      if ((await admin.getResponders(c.id)).staff.some((s) => s.contactId === "ct_jiwoo")) jiwoosCustomers.add(c.id);
    }
    expect(jiwoosCustomers.has("cus_lumen")).toBe(true);
    const mine = await robin.listIncidents({ mine: true });
    expect(mine.items.length).toBeGreaterThan(0); // first: an empty list would pass the loop below
    // each item is one of Jiwoo's customers or an unmapped account's (customer null): API-CONTRACT shows unmapped incidents to INTERNAL users with mine=1
    for (const i of mine.items) {
      const id = i.org.customer?.id;
      expect(id === undefined ? i.org.customer === null && i.unmapped === true : jiwoosCustomers.has(id), i.id).toBe(true);
    }
    expect(mine.items.some((i) => i.org.customer?.id === "cus_lumen")).toBe(true);
    // before the link Robin has no contact, so 'mine' is a different (smaller) set than after it
    const unlinked = as(withLumenIncident(createStore()), "usr-nolink-op");
    expect((await unlinked.me()).contactId).toBeNull();
    const before = await unlinked.listIncidents({ mine: true });
    expect(before.items.length).toBeLessThan(mine.items.length);

    // rotations: a shift Jiwoo holds alone is Robin's to give away; without the link the same request is NOT_PARTY
    const shifts = await robin.getRotationShifts("rot_night");
    const held = shifts.rows.find((r) => r.contactId === "ct_jiwoo" && Date.parse(r.start) > Date.parse("2026-11-08T18:16:00Z"));
    expect(held, "a later shift of Jiwoo's in rot_night").toBeDefined();
    const body = { kind: "COVER" as const, startAt: held!.start, endAt: held!.end, toContactId: "ct_haeun", reason: "test" };
    const res = await robin.requestOverride("rot_night", body);
    expect(res.status).toBe("PENDING");
    expect(store.paging.rotationOverrides.find((o) => o.id === res.id)!.fromContactId).toBe("ct_jiwoo");

    const e = await refusal(as(createStore(), "usr-nolink-op").requestOverride("rot_night", body));
    expect([e.status, e.code]).toEqual([403, "NOT_PARTY"]);
  });
});
