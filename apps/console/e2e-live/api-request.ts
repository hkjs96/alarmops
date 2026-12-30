import type { APIRequestContext } from "@playwright/test";

/**
 * Every API call of the live e2e goes through these: `connection: close`, so no idle connection is left to be reused.
 * Playwright's request contexts share one keep-alive agent per process; `next dev` drops an idle connection after about
 * 6 s, and a request sent on it while the server is busy rendering past that moment fails with ECONNRESET (#471).
 * Per call, not `use.extraHTTPHeaders`: that would also change the browser's page requests.
 */
type Options = NonNullable<Parameters<APIRequestContext["get"]>[1]>;

const closing = (options: Options = {}): Options => ({ ...options, headers: { ...options.headers, connection: "close" } });

export const apiGet = (request: APIRequestContext, url: string, options?: Options) => request.get(url, closing(options));
export const apiPost = (request: APIRequestContext, url: string, options?: Options) => request.post(url, closing(options));
