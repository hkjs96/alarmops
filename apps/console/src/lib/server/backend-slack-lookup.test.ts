/**
 * #398 (API-CONTRACT "직원 Slack 자동 연결"): backend(env) gives createApi `slackLookup` (the Slack directory port) and `staffEmailDomains` (the sign-in fence's
 * domains). They are two fields of the ONE deps object createApi gets, and that object is what both POST /staff/{id}/slack-lookup and
 * POST /users/{id}/staff-contact read (packages/api router). `autoLinkStaffSlackAfterBind(userId)` is the console's call after a first Google sign-in
 * (`bound`): it finds the staff Contact of that user and calls the API's exported trySlackAutoLink(deps, contactId, 'sso_verify'). It never throws.
 * Assumed: `autoLinkStaffSlackAfterBind(userId: string): Promise<void>` exported from ./backend; `slackDirectoryFromEnv` and `staffEmailDomains` as in
 * senders.slack-directory.test.ts and auth/sso-config.staff-domains.test.ts; the user is found with the repo's `sessionPrincipal` (INTERNAL = no customerId).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  createApi: vi.fn(() => ({})),
  trySlackAutoLink: vi.fn<(...a: unknown[]) => Promise<void>>(async () => undefined),
  testSlackSender: vi.fn<(...a: unknown[]) => unknown>(() => undefined),
  slackDirectoryFromEnv: vi.fn<(...a: unknown[]) => unknown>(() => undefined),
  pgClient: vi.fn(() => ({ close: () => Promise.resolve() })),
  principal: vi.fn<(id: string) => Promise<unknown>>(async () => null),
}));
vi.mock("server-only", () => ({}));
vi.mock("@alarmops/store-sql", () => ({
  pgClient: m.pgClient,
  SqlApiStore: class {
    constructor(public sql: unknown) {}
    sessionPrincipal(id: string) { return m.principal(id); }
    async contactIdForUser(id: string) { const p = (await m.principal(id)) as { contactId?: string | null } | null; return p?.contactId ?? null; }
  },
}));
vi.mock("@alarmops/api", async (orig) => ({ ...(await orig<typeof import("@alarmops/api")>()), createApi: m.createApi, trySlackAutoLink: (...a: unknown[]) => m.trySlackAutoLink(...a) }));
vi.mock("./senders", () => ({ testSlackSender: (...a: unknown[]) => m.testSlackSender(...a), slackDirectoryFromEnv: (...a: unknown[]) => m.slackDirectoryFromEnv(...a) }));

import { autoLinkStaffSlackAfterBind, backend } from "./backend";

const ENV = { DATABASE_URL: "postgres://u:p@localhost:5432/d", SSO_ALLOWED_DOMAINS: " Example.TEST ,@other.test,*.x", GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" };
const passed = () => (m.createApi.mock.calls[0] as unknown as [Record<string, unknown>])[0];
const reset = () => {
  delete (globalThis as { __aoBackend?: unknown }).__aoBackend;
  m.createApi.mockClear(); m.trySlackAutoLink.mockReset().mockResolvedValue(undefined);
  m.testSlackSender.mockReset().mockReturnValue(undefined);
  m.slackDirectoryFromEnv.mockReset().mockReturnValue(undefined);
  m.principal.mockReset().mockResolvedValue(null);
};

describe("backend(env): the Slack directory and the company domains reach createApi", () => {
  beforeEach(reset);
  it("slackLookup is the directory built from env; staffEmailDomains is the sign-in fence's list, normalised", () => {
    const dir = { lookupByEmail: vi.fn(), sendDm: vi.fn() };
    m.slackDirectoryFromEnv.mockReturnValue(dir);
    backend(ENV);
    expect(m.slackDirectoryFromEnv.mock.calls[0]![0]).toBe(ENV);
    expect(passed().slackLookup).toBe(dir);
    expect(passed().staffEmailDomains).toEqual(["example.test"]);
  });
  it("both fields are on the one deps object (the one the lookup route and the staff-contact route are given)", () => {
    m.slackDirectoryFromEnv.mockReturnValue({ lookupByEmail: vi.fn(), sendDm: vi.fn() });
    backend(ENV);
    expect(m.createApi).toHaveBeenCalledTimes(1);
    expect(Object.keys(passed())).toEqual(expect.arrayContaining(["repo", "slackLookup", "staffEmailDomains"]));
  });
  it("no Slack configuration: no slackLookup, and the backend is built as before (the slackSender assertions of backend-slack.test.ts hold)", () => {
    const slack = { send: vi.fn() };
    m.testSlackSender.mockReturnValue(slack);
    backend(ENV);
    expect(passed().slackLookup).toBeUndefined();
    expect(passed().slackSender).toBe(slack);
  });
  it("a directory that cannot be built is logged without its detail and leaves the backend working without slackLookup", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.slackDirectoryFromEnv.mockImplementation(() => { throw new Error("arn:aws:secretsmanager:secret-detail"); });
    expect(() => backend(ENV)).not.toThrow();
    expect(passed().slackLookup).toBeUndefined();
    expect(warn.mock.calls.flat().join(" ")).not.toContain("secret-detail");
    warn.mockRestore();
  });
});

describe("autoLinkStaffSlackAfterBind(userId)", () => {
  const DIR = { lookupByEmail: vi.fn(), sendDm: vi.fn() };
  const staff = { userId: "usr_staff", email: "ops@example.test", name: "Ops", customerId: null, role: "OPERATOR", contactId: "ct_ops", subScopes: [] };
  beforeEach(() => {
    reset();
    m.slackDirectoryFromEnv.mockReturnValue(DIR);
    for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  });

  afterEach(() => { vi.unstubAllEnvs(); });

  it("an INTERNAL user with a linked staff Contact: trySlackAutoLink(deps, contactId, 'sso_verify') once, on the backend's own repo, directory and domains", async () => {
    m.principal.mockResolvedValue(staff);
    await autoLinkStaffSlackAfterBind("usr_staff");
    expect(m.trySlackAutoLink).toHaveBeenCalledTimes(1);
    const [deps, contactId, trigger] = m.trySlackAutoLink.mock.calls[0]!;
    expect(contactId).toBe("ct_ops");
    expect(trigger).toBe("sso_verify");
    expect(deps).toMatchObject({ slackLookup: DIR, staffEmailDomains: ["example.test"] });
    expect((deps as { repo: unknown }).repo).toBe(backend().repo);
    expect(m.principal).toHaveBeenCalledWith("usr_staff");
  });
  it("a portal (CUSTOMER) user: nothing is attempted", async () => {
    m.principal.mockResolvedValue({ ...staff, customerId: "cus_a", contactId: "ct_portal" });
    await autoLinkStaffSlackAfterBind("usr_staff");
    expect(m.trySlackAutoLink).not.toHaveBeenCalled();
  });
  it("an INTERNAL user without a linked Contact: nothing is attempted", async () => {
    m.principal.mockResolvedValue({ ...staff, contactId: null });
    await autoLinkStaffSlackAfterBind("usr_staff");
    expect(m.trySlackAutoLink).not.toHaveBeenCalled();
  });
  it("no such (active) user: nothing is attempted", async () => {
    m.principal.mockResolvedValue(null);
    await autoLinkStaffSlackAfterBind("usr_gone");
    expect(m.trySlackAutoLink).not.toHaveBeenCalled();
  });
  it("never throws: the store throwing, trySlackAutoLink rejecting, trySlackAutoLink throwing at once", async () => {
    m.principal.mockRejectedValue(new Error("db down ops@example.test"));
    await expect(autoLinkStaffSlackAfterBind("usr_staff")).resolves.toBeUndefined();
    m.principal.mockReset().mockResolvedValue(staff);
    m.trySlackAutoLink.mockRejectedValue(new Error("boom"));
    await expect(autoLinkStaffSlackAfterBind("usr_staff")).resolves.toBeUndefined();
    m.trySlackAutoLink.mockReset().mockImplementation(() => { throw new Error("boom sync"); });
    await expect(autoLinkStaffSlackAfterBind("usr_staff")).resolves.toBeUndefined();
  });
  it("what is logged on those failures has no e-mail address or error text", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    m.principal.mockRejectedValue(new Error("db down ops@example.test postgres://u:p@h/d"));
    await autoLinkStaffSlackAfterBind("usr_staff");
    const printed = [...warn.mock.calls, ...error.mock.calls].flat().map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ");
    expect(printed).not.toMatch(/ops@example|postgres:|db down/);
    warn.mockRestore(); error.mockRestore();
  });
  it("the logger given to trySlackAutoLink prints the reason code of contact.slack_autolink_failed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.principal.mockResolvedValue(staff);
    await autoLinkStaffSlackAfterBind("usr_staff");
    const [deps] = m.trySlackAutoLink.mock.calls[0]!;
    (deps as { log: (l: string, m: string, d?: unknown) => void }).log("warn", "contact.slack_autolink_failed", { reason: "users_not_found" });
    const printed = warn.mock.calls.flat().map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ");
    expect(printed).toContain("contact.slack_autolink_failed");
    expect(printed).toContain("users_not_found");
    warn.mockRestore();
  });
});
