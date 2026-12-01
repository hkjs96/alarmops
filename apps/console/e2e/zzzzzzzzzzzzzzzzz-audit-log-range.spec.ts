// Settings › Audit log, the Period of both tabs (reveals and "Login ↔ staff links"). Runs after the link review spec.
// Assumed page parts: a select labelled "Period" (values 24h / 7d / 30d / custom; the 24h option reads "Last 24 hours", 7d "Last 7 days"), From and To day inputs (only for Custom),
// the rule sentence "To must be on or after From." as plain text; existing testids: reveal-row / rr-older / rr-count / rr-error, ul-row / ul-time / ul-older / ul-count / ul-error / ul-filters.
// Row times read "YYYY-MM-DD HH:MM:SS KST". No fixed row counts: the mock's rows move with the clock.
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const signIn = async (page: Page, next: string, as = "admin") => {
  await page.goto(`/auth/dev-login?as=${as}&next=${encodeURIComponent(next)}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const noHScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
const AUDIT = "/settings/audit-log";
const LINKS = `${AUDIT}?view=links`;
const RULE = "To must be on or after From.";
const reveals = (p: Page) => p.getByTestId("reveal-row");
const links = (p: Page) => p.getByTestId("ul-row");
const kstMs = (s: string) => {
  const m = /(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) KST/.exec(s)!;
  return Date.parse(`${m[1]}T${m[2]}+09:00`);
};
const texts = (loc: ReturnType<Page["locator"]>) => loc.evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText));
const selectedLabel = (page: Page) => page.getByLabel("Period").evaluate((s) => (s as HTMLSelectElement).selectedOptions[0]!.textContent!.trim());
const params = (page: Page) => new URL(page.url()).searchParams;

test.describe("Audit log › Period at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("both tabs open on Last 24 hours, and every shown row is inside it", async ({ page }) => {
    for (const url of [AUDIT, LINKS]) {
      const before = Date.now();
      await signIn(page, url);
      expect(await selectedLabel(page)).toBe("Last 24 hours");
      const when = url === AUDIT ? await texts(page.locator('[data-testid="reveal-row"] td[data-label="When"]')) : await texts(page.getByTestId("ul-time"));
      // the cutoff the page used is later than `before - 24 h`; a shown time is cut to the second, so one second of slack
      for (const t of when) expect(kstMs(t)).toBeGreaterThanOrEqual(before - 86_400_000 - 1000);
    }
  });

  test("an empty 24 hours says it is the window, and how to widen it (reveals, a login that is nobody's Responder)", async ({ page }) => {
    await signIn(page, AUDIT, "operator-nolink");
    await expect(reveals(page)).toHaveCount(0);
    const main = page.locator("main");
    await expect(main).toContainText("in the last 24 hours");
    await expect(main).toContainText("Choose a longer Period");
    const text = await main.innerText();
    expect(text).not.toMatch(/Nobody has/);
    expect(text).not.toMatch(/recorded yet/i);
  });

  test("a filtered empty list still names the Period and the way out (reveals and links)", async ({ page }) => {
    // a Customer filter over days long before any seeded reveal; the default Show is Emergency only
    await signIn(page, `${AUDIT}?customer=hanbit&range=custom&from=2020-01-01&to=2020-01-02`);
    await expect(reveals(page)).toHaveCount(0);
    const main = page.locator("main");
    await expect(main).toContainText("from 2020-01-01 to 2020-01-02 (KST)");
    await expect(main).toContainText("Showing emergency reveals only.");
    await expect(main).toContainText("Choose a longer Period");
    await signIn(page, `${LINKS}&action=LINK&range=custom&from=2020-01-01&to=2020-01-02`);
    await expect(links(page)).toHaveCount(0);
    await expect(main).toContainText("from 2020-01-01 to 2020-01-02 (KST)");
    await expect(main).toContainText("Choose a longer Period");
    await expect(main).toContainText(/change or clear the filters/i);
  });

  test("Custom with a reversed pair, then Last 7 days and Apply: range=7d, no from or to", async ({ page }) => {
    await signIn(page, LINKS);
    await page.getByLabel("Period").selectOption("custom");
    await page.getByLabel("From", { exact: true }).fill("2026-12-02");
    await page.getByLabel("To", { exact: true }).fill("2026-12-01");
    await page.getByLabel("Period").selectOption("7d");
    await page.getByRole("button", { name: /apply/i }).click();
    await expect(page).toHaveURL(/range=7d/);
    expect(params(page).has("from")).toBe(false);
    expect(params(page).has("to")).toBe(false);
  });

  test("From after To in the address: the rule sentence and nothing else, on both tabs", async ({ page }) => {
    await signIn(page, `${LINKS}&from=2026-12-02&to=2026-12-01`);
    await expect(page.getByText(RULE)).toBeVisible();
    await expect(links(page)).toHaveCount(0);
    await expect(page.getByTestId("ul-count")).toHaveCount(0);
    await expect(page.getByText(/^No link changes/)).toHaveCount(0);
    await signIn(page, `${AUDIT}?view=reveals&from=2026-12-02&to=2026-12-01`);
    await expect(page.getByText(RULE)).toBeVisible();
    await expect(reveals(page)).toHaveCount(0);
    await expect(page.getByTestId("rr-count")).toHaveCount(0);
    await expect(page.getByText(/^No (reveals|emergency reveals)/)).toHaveCount(0);
  });

  test("Older links on Last 7 days: another page, range and asof stay in the address", async ({ page }) => {
    await signIn(page, `${LINKS}&range=7d`);
    const older = page.getByTestId("ul-older");
    await expect(older).toBeVisible();
    const first = (await texts(links(page)))[0];
    await older.click();
    await expect(page).toHaveURL(/cursor=/);
    expect(params(page).get("range")).toBe("7d");
    expect(params(page).get("asof")).toBeTruthy();
    await expect(links(page).first()).toBeVisible();
    expect((await texts(links(page)))[0]).not.toBe(first);
  });

  test("Older reveals on Last 7 days (All reveals): another page, range and asof stay in the address", async ({ page }) => {
    await signIn(page, `${AUDIT}?mode=ALL&range=7d`);
    const older = page.getByTestId("rr-older");
    await expect(older).toBeVisible();
    const first = (await texts(reveals(page)))[0];
    await older.click();
    await expect(page).toHaveURL(/cursor=/);
    expect(params(page).get("range")).toBe("7d");
    expect(params(page).get("asof")).toBeTruthy();
    await expect(reveals(page).first()).toBeVisible();
    expect((await texts(reveals(page)))[0]).not.toBe(first);
  });

  test("a portal user gets Not found on both tabs", async ({ page }) => {
    await signIn(page, "/", "portal");
    for (const url of [AUDIT, LINKS]) {
      const res = await page.goto(url);
      expect(res!.status()).toBe(404);
      await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
    }
  });

  for (const as of ["viewer", "operator"] as const) {
    test(`${as}: the links tab keeps its role message and has no Period or other filter`, async ({ page }) => {
      await signIn(page, LINKS, as);
      await expect(page.getByTestId("ul-error")).toContainText("The link log needs the Admin role.");
      await expect(page.getByTestId("ul-filters")).toHaveCount(0);
      await expect(page.getByLabel("Period")).toHaveCount(0);
      await expect(page.getByLabel("Action")).toHaveCount(0);
      await expect(page.getByRole("button", { name: /apply/i })).toHaveCount(0);
    });
  }

  test("moving between tabs keeps the Period and drops the rest", async ({ page }) => {
    // reveals (7d, All reveals, one customer, second page) → links: range stays; mode, customer, cursor and asof go
    await signIn(page, `${AUDIT}?mode=ALL&range=7d`);
    await page.getByTestId("rr-older").click();
    await expect(page).toHaveURL(/cursor=/);
    await page.getByRole("link", { name: /staff links/i }).click();
    await expect(page).toHaveURL(/view=links/);
    let p = params(page);
    expect(p.get("range")).toBe("7d");
    for (const k of ["mode", "customer", "action", "cursor", "asof"]) expect(p.has(k), k).toBe(false);
    // links (custom days, an Action) → reveals: from and to stay; view and action go
    await signIn(page, `${LINKS}&action=LINK&from=2026-11-01&to=2026-11-30`);
    await page.getByRole("link", { name: "Contact reveals" }).click();
    await expect(page).not.toHaveURL(/view=links/);
    p = params(page);
    expect(p.get("from")).toBe("2026-11-01");
    expect(p.get("to")).toBe("2026-11-30");
    for (const k of ["view", "action", "mode", "customer", "cursor", "asof"]) expect(p.has(k), k).toBe(false);
  });
});

test.describe("Audit log › Period at 360", () => {
  test.use({ viewport: { width: 360, height: 800 } });
  for (const [name, url] of [["Contact reveals", AUDIT], ["Login ↔ staff links", LINKS]] as const) {
    test(`${name}: no sideways scroll, and every select, input and button is 43.5px or taller`, async ({ page }) => {
      await signIn(page, url);
      await expect(page.getByLabel("Period")).toBeVisible();
      await noHScroll(page);
      // open Custom so From and To are measured too
      await page.getByLabel("Period").selectOption("custom");
      await noHScroll(page);
      const small = await page.locator("main").locator("select, input:not([type=hidden]), .btn").evaluateAll((els) =>
        els.flatMap((e) => {
          const r = (e as HTMLElement).getBoundingClientRect();
          const cs = getComputedStyle(e as HTMLElement);
          const shown = r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none";
          return shown && r.height < 43.5 ? [`${e.tagName}.${(e as HTMLElement).className} ${r.height}`] : [];
        }),
      );
      expect(small).toEqual([]);
    });
  }
});
