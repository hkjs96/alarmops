/**
 * #398: `staffEmailDomains(env)` is the list of company e-mail domains the Slack lookup may use (ApiDeps.staffEmailDomains). It must be the SAME set as the
 * sign-in fence: what `parseSsoConfig` keeps in `domains` (trim, lower-case, an entry that is not a plain domain is dropped, no duplicates). It does not need
 * the Google client settings, so the lookup works wherever the fence is set.
 * Assumed: `staffEmailDomains(env): string[]` exported from ./sso-config.
 */
import { describe, expect, it } from "vitest";
import { parseSsoConfig, staffEmailDomains } from "./sso-config";

const RAW = " Example.TEST ,@other.test,*.x, ,bad domain";

describe("staffEmailDomains", () => {
  it("keeps only the valid, normalised entries of SSO_ALLOWED_DOMAINS", () => {
    expect(staffEmailDomains({ SSO_ALLOWED_DOMAINS: RAW })).toEqual(["example.test"]);
  });
  it("is the same without GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET", () => {
    expect(staffEmailDomains({ SSO_ALLOWED_DOMAINS: RAW, GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" })).toEqual(["example.test"]);
    expect(staffEmailDomains({ SSO_ALLOWED_DOMAINS: RAW, GOOGLE_CLIENT_ID: "id" })).toEqual(["example.test"]);
  });
  it("is the sign-in fence: the same input gives parseSsoConfig's config.domains", () => {
    const env = { SSO_ALLOWED_DOMAINS: RAW, GOOGLE_CLIENT_ID: "client-1", GOOGLE_CLIENT_SECRET: "s3cret" };
    const parsed = parseSsoConfig(env);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect([...staffEmailDomains(env)]).toEqual([...parsed.config.domains]);
  });
  it("several domains, duplicates once, order as written", () => {
    expect(staffEmailDomains({ SSO_ALLOWED_DOMAINS: "b.example, A.example ,b.example" })).toEqual(["b.example", "a.example"]);
  });
  it("nothing set or nothing valid: an empty list (the API then answers not_configured, fail-closed)", () => {
    expect(staffEmailDomains({})).toEqual([]);
    expect(staffEmailDomains({ SSO_ALLOWED_DOMAINS: "" })).toEqual([]);
    expect(staffEmailDomains({ SSO_ALLOWED_DOMAINS: "*.x, bad domain,@a.test" })).toEqual([]);
  });
  it("the exception addresses (SSO_ALLOWED_EMAILS) are not domains", () => {
    expect(staffEmailDomains({ SSO_ALLOWED_DOMAINS: "a.example", SSO_ALLOWED_EMAILS: "x@b.example" })).toEqual(["a.example"]);
  });
});
