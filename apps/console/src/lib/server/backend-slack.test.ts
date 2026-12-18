/**
 * #39: the API's `/notification-channels/{id}/test` needs the Slack sender (ApiDeps.slackSender). The console gives it the same one the tick uses
 * (senders.ts). Not configured → the API gets none and answers 503 NOT_CONFIGURED; a sender that cannot be built never stops the backend.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  createApi: vi.fn(() => ({})),
  testSlackSender: vi.fn<(...a: unknown[]) => unknown>(() => ({})),
  pgClient: vi.fn(() => ({ close: () => Promise.resolve() })),
  slackDirectoryFromEnv: vi.fn<(...a: unknown[]) => unknown>(() => undefined),
}));
vi.mock("server-only", () => ({}));
vi.mock("@alarmops/store-sql", () => ({ pgClient: m.pgClient, SqlApiStore: class { constructor(public sql: unknown) {} } }));
vi.mock("@alarmops/api", async (orig) => ({ ...(await orig<typeof import("@alarmops/api")>()), createApi: m.createApi }));
vi.mock("./senders", () => ({ testSlackSender: (...a: unknown[]) => m.testSlackSender(...a), slackDirectoryFromEnv: (...a: unknown[]) => m.slackDirectoryFromEnv(...a) })); // #398: the directory is a second export of ./senders; the assertions below are unchanged

import { backend } from "./backend";

const ENV = { DATABASE_URL: "postgres://u:p@localhost:5432/d" };
const passed = () => (m.createApi.mock.calls[0] as unknown as [Record<string, unknown>])[0];

describe("backend() gives the API the tick's Slack sender", () => {
  beforeEach(() => { m.createApi.mockClear(); m.testSlackSender.mockReset().mockReturnValue({}); delete (globalThis as { __aoBackend?: unknown }).__aoBackend; });

  it("a configured Slack sender is passed as slackSender, built on the store's own SQL client", () => {
    const slack = { send: vi.fn() };
    m.testSlackSender.mockReturnValue(slack);
    backend(ENV);
    expect(passed().slackSender).toBe(slack);
    expect(m.testSlackSender).toHaveBeenCalledWith(ENV);
  });
  it("no Slack configuration → no slackSender (the API answers 503 NOT_CONFIGURED); the e-mail sender is not handed over", () => {
    m.testSlackSender.mockReturnValue(undefined);
    backend(ENV);
    expect(passed().slackSender).toBeUndefined();
  });
  it("a sender that cannot be built is logged without its detail and leaves the backend working without one", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.testSlackSender.mockImplementation(() => { throw new Error("arn:aws:secretsmanager:secret-detail"); });
    expect(() => backend(ENV)).not.toThrow();
    expect(passed().slackSender).toBeUndefined();
    expect(warn.mock.calls.flat().join(" ")).not.toContain("secret-detail");
    warn.mockRestore();
  });
});
