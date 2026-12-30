// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { get } from "node:http";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { request, type APIRequestContext } from "@playwright/test";
import { apiGet, apiPost } from "../e2e-live/api-request";

/**
 * Issue #471: the live e2e's API calls must not reuse an idle connection. Playwright's request contexts share one
 * keep-alive agent per process, and `next dev` (Node's default server) drops an idle connection about 6 s after its
 * last answer. A request written to that connection while the server's event loop is busy past that moment is never
 * read: the idle timer runs first and the client gets ECONNRESET.
 *
 * The server below is that server in a worker thread (so that blocking it does not block the client). GET /render
 * keeps its event loop busy until after the idle limit of the last answered connection, like a first page render.
 */
const SERVER = `
const http = require("node:http");
const { parentPort } = require("node:worker_threads");
let answeredAt = 0;
const server = http.createServer((req, res) => {
  if (req.url === "/render") {
    parentPort.postMessage("busy");
    // the idle limit is keepAliveTimeout plus Node's 1 s margin; stay busy 500 ms past it
    const until = answeredAt + server.keepAliveTimeout + (server.keepAliveTimeoutBuffer ?? 1000) + 500;
    while (Date.now() < until);
  } else res.on("finish", () => { answeredAt = Date.now(); });
  res.end(JSON.stringify(req.headers));
});
server.listen(0, "127.0.0.1", () => parentPort.postMessage(server.address().port));
`;

async function withServer(run: (url: string, worker: Worker, context: APIRequestContext) => Promise<void>) {
  const worker = new Worker(SERVER, { eval: true });
  const context = await request.newContext();
  try {
    const port = await new Promise<number>((resolve, reject) => { worker.once("message", resolve); worker.once("error", reject); });
    await run(`http://127.0.0.1:${port}`, worker, context);
  } finally {
    await context.dispose();
    await worker.terminate();
  }
}

/** First call, then a second one sent while the server is busy (from another connection) past the first one's idle limit. */
const callAcrossABusyServer = (call: (context: APIRequestContext, url: string) => Promise<{ status(): number }>) =>
  new Promise<number>((done, fail) => {
    withServer(async (url, worker, context) => {
      expect((await call(context, `${url}/first`)).status()).toBe(200);
      const busy = new Promise((resolve) => worker.once("message", resolve));
      get(`${url}/render`, { agent: false }, (res) => res.resume()).on("error", fail);
      await busy;
      done((await call(context, `${url}/second`)).status());
    }).catch(fail);
  });

describe("live e2e API calls (#471)", () => {
  it("control: a plain request.get on the reused connection fails with ECONNRESET", async () => {
    // the message is read by hand: rejects.toThrow sees an empty one on Playwright's error object
    const outcome = await callAcrossABusyServer((context, url) => context.get(url)).then(String, (e: Error) => e.message);
    expect(outcome).toMatch(/read ECONNRESET/);
  }, 30_000);

  it("apiGet in the same conditions gets 200", async () => {
    await expect(callAcrossABusyServer(apiGet)).resolves.toBe(200);
  }, 30_000);

  it.each([["apiGet", apiGet], ["apiPost", apiPost]] as const)("%s asks to close the connection and keeps the caller's headers", async (_name, call) => {
    await withServer(async (url, _worker, context) => {
      const r = await call(context, `${url}/tick`, { headers: { authorization: "Bearer test-value" } });
      expect(await r.json()).toMatchObject({ connection: "close", authorization: "Bearer test-value" });
    });
  });

  it("no file in e2e-live calls request.get/post/... directly", () => {
    const dir = join(__dirname, "../e2e-live");
    const direct = readdirSync(dir)
      .filter((file) => file.endsWith(".ts") && file !== "api-request.ts")
      .flatMap((file) => readFileSync(join(dir, file), "utf8").split("\n")
        .map((line, i) => `${file}:${i + 1}: ${line.trim()}`)
        .filter((line) => /\brequest\s*\.\s*(get|post|put|patch|delete|head|fetch)\b/.test(line)));
    expect(direct).toEqual([]);
  });
});
