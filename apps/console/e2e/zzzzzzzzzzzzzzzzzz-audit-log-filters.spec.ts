// Settings › Audit log, people filters and "Show 50 older" on both tabs, in a browser against the mock API. Runs after the Period spec.
// Assumed page parts: comboboxes labelled Who / Contact (reveals) and Login / Staff / By (links) with role=option choices; the Apply buttons (rr-apply / ul-apply);
// "Show 50 older" with testid rr-more / ul-more; the count lines rr-count / ul-count ("Showing {n} reveals|changes …"); the cap note rr-cap / ul-cap ("narrow the Period or the filters").
// No fixed row counts: the mock's rows move with the clock. The seeded mock holds more than 50 rows in the last 7 days on both tabs (the Period spec relies on it).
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
const reveals = (p: Page) => p.getByTestId("reveal-row");
const links = (p: Page) => p.getByTestId("ul-row");
const params = (page: Page) => new URL(page.url()).searchParams;
const texts = (loc: ReturnType<Page["locator"]>) => loc.evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText));
const choose = async (page: Page, label: string, typed: string) => {
  const box = page.getByRole("combobox", { name: label, exact: true });
  await box.click();
  await box.fill(typed);
  await expect(page.getByRole("listbox").getByRole("option").first()).toBeVisible();
  await box.press("ArrowDown");
  await box.press("Enter");
  return box;
};

test.describe("Audit log › people filters at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("reveals: Who by typing, ↓ and Enter, Apply: the address has actorUserId and every row is that person", async ({ page }) => {
    await signIn(page, `${AUDIT}?mode=ALL&range=30d`);
    await expect(page.getByRole("combobox", { name: "Who", exact: true })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Contact", exact: true })).toBeVisible();
    await choose(page, "Who", "haeun");
    await page.getByTestId("rr-apply").click();
    await expect(page).toHaveURL(/actorUserId=[^&]+/);
    expect(params(page).get("actorUserId")).toMatch(/^[A-Za-z0-9._:-]{1,128}$/);
    const who = await texts(page.locator('[data-testid="reveal-row"] td[data-label="Who"]'));
    expect(who.length).toBeGreaterThan(0);
    for (const w of who) expect(w).toBe("Haeun Kim");
    expect(await page.locator("main").innerText()).not.toContain("•••");
  });

  test("reveals: Contact, then every row is that contact", async ({ page }) => {
    await signIn(page, `${AUDIT}?mode=ALL&range=30d`);
    // Before a Customer is picked only staff contacts are options; Customer + Apply adds that customer's people.
    await page.getByTestId("rr-customer").selectOption("hanbit");
    await page.getByTestId("rr-apply").click();
    await expect(page).toHaveURL(/customer=hanbit/);
    await choose(page, "Contact", "eunbi");
    await page.getByTestId("rr-apply").click();
    await expect(page).toHaveURL(/contactId=[^&]+/);
    const c = await texts(page.locator('[data-testid="reveal-row"] td[data-label="Contact"]'));
    expect(c.length).toBeGreaterThan(0);
    for (const t of c) expect(t.startsWith("Eunbi Song")).toBe(true);
  });

  test("a name in the table filters by that id and keeps the Period; no pages or asof", async ({ page }) => {
    await signIn(page, `${AUDIT}?mode=ALL&range=7d`);
    await reveals(page).first().locator('td[data-label="Who"] a').click();
    await expect(page).toHaveURL(/actorUserId=/);
    const p = params(page);
    expect(p.get("range")).toBe("7d");
    expect(p.get("mode")).toBe("ALL");
    for (const k of ["pages", "asof", "cursor"]) expect(p.has(k), k).toBe(false);
  });

  test("links: Login, Staff and By are comboboxes; a pick and Apply keep the key in the address", async ({ page }) => {
    await signIn(page, `${LINKS}&range=30d`);
    for (const n of ["Login", "Staff", "By"]) await expect(page.getByRole("combobox", { name: n, exact: true })).toBeVisible();
    await choose(page, "By", "haeun");
    await page.getByTestId("ul-apply").click();
    await expect(page).toHaveURL(/actorUserId=[^&]+/);
    expect(params(page).get("view")).toBe("links");
    expect(await page.locator("main").innerText()).not.toContain("•••");
  });

  test("an OPERATOR sees no Who or Contact box and still has the name links", async ({ page }) => {
    await signIn(page, `${AUDIT}?mode=ALL&range=30d`, "operator");
    await expect(page.getByRole("combobox", { name: "Who", exact: true })).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Contact", exact: true })).toHaveCount(0);
    await expect(reveals(page).first().locator('td[data-label="Who"] a')).toBeVisible();
  });

  test("an id that is not an id in the address: the page still opens, with a 400 or no filter, never a crash", async ({ page }) => {
    for (const url of [`${AUDIT}?actorUserId=a%20b&contactId=..%2Fx`, `${LINKS}&userId=a%20b&contactId=..%2Fx&actorUserId=${"x".repeat(129)}`]) {
      const res = await page.goto(`/auth/dev-login?as=admin&next=${encodeURIComponent(url)}`);
      expect(res!.status()).toBeLessThan(500);
      await appReady(page);
      await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible();
    }
  });
});

test.describe("Audit log › Show 50 older at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  for (const t of [
    { name: "reveals", url: `${AUDIT}?mode=ALL&range=7d`, row: reveals, more: "rr-more", count: "rr-count", noun: "reveals", old: ["rr-older"], oldText: "Older reveals" },
    { name: "links", url: `${LINKS}&range=7d`, row: links, more: "ul-more", count: "ul-count", noun: "changes", old: ["ul-older", "ul-newest"], oldText: "Older links" },
  ]) {
    test(`${t.name}: Show 50 older appends under the first 50, the address says pages=2 and asof, and a reload gives the same rows`, async ({ page }) => {
      await signIn(page, t.url);
      const first = await texts(t.row(page));
      expect(first).toHaveLength(50);
      for (const id of t.old) await expect(page.getByTestId(id)).toHaveCount(0);
      await expect(page.getByText(t.oldText)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Newest" })).toHaveCount(0);
      const line = await page.getByTestId(t.count).innerText();
      expect(line.startsWith(`Showing 50 ${t.noun}`)).toBe(true);
      expect(line).not.toContain("on this page");
      expect(line.match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} KST/g)).toHaveLength(2);
      await page.getByTestId(t.more).click();
      await expect(page).toHaveURL(/pages=2/);
      expect(params(page).get("asof")).toBeTruthy();
      expect(params(page).has("cursor")).toBe(false);
      await expect.poll(async () => await t.row(page).count()).toBeGreaterThan(50);
      const both = await texts(t.row(page));
      expect(both.slice(0, 50)).toEqual(first);
      expect(new Set(both).size).toBe(both.length);
      await page.reload();
      await appReady(page);
      expect(await texts(t.row(page))).toEqual(both);
    });
  }

  test("pages=4 with more on the server: at most 200 rows, no Show 50 older, a cap note (or the list simply ended)", async ({ page }) => {
    await signIn(page, `${AUDIT}?mode=ALL&range=30d&pages=4&asof=${encodeURIComponent(new Date(Date.now() - 1000).toISOString())}`);
    const n = await reveals(page).count();
    expect(n).toBeLessThanOrEqual(200);
    expect(n).toBeGreaterThan(50);
    await expect(page.getByTestId("rr-more")).toHaveCount(0);
    if (n === 200) await expect(page.getByTestId("rr-cap")).toContainText("narrow the Period or the filters");
  });

  test("a Custom range does not add asof", async ({ page }) => {
    await signIn(page, `${AUDIT}?mode=ALL&range=custom&from=2020-01-01&to=2099-12-31`);
    const more = page.getByTestId("rr-more");
    if (await more.count()) {
      await more.click();
      await expect(page).toHaveURL(/pages=2/);
      expect(params(page).has("asof")).toBe(false);
    }
  });

  test("moving between the tabs keeps only the Period", async ({ page }) => {
    await signIn(page, `${AUDIT}?mode=ALL&range=7d`);
    await page.getByTestId("rr-more").click();
    await expect(page).toHaveURL(/pages=2/);
    await page.getByRole("link", { name: /staff links/i }).click();
    await expect(page).toHaveURL(/view=links/);
    let p = params(page);
    expect(p.get("range")).toBe("7d");
    for (const k of ["actorUserId", "contactId", "userId", "pages", "asof", "cursor", "mode", "customer", "action"]) expect(p.has(k), k).toBe(false);
    await signIn(page, `${LINKS}&action=LINK&actorUserId=usr_haeun&from=2026-11-01&to=2026-11-30`);
    await page.getByRole("link", { name: "Contact reveals" }).click();
    await expect(page).not.toHaveURL(/view=links/);
    p = params(page);
    expect(p.get("from")).toBe("2026-11-01");
    expect(p.get("to")).toBe("2026-11-30");
    for (const k of ["view", "action", "actorUserId", "contactId", "userId", "pages", "asof", "cursor"]) expect(p.has(k), k).toBe(false);
  });

  test("From after To with a person and pages in the address: the rule sentence only", async ({ page }) => {
    await signIn(page, `${AUDIT}?actorUserId=usr_haeun&pages=3&from=2026-12-02&to=2026-12-01`);
    await expect(page.getByText("To must be on or after From.")).toBeVisible();
    await expect(reveals(page)).toHaveCount(0);
    await expect(page.getByTestId("rr-count")).toHaveCount(0);
    await expect(page.getByTestId("rr-more")).toHaveCount(0);
  });

  test("an old cursor in the address alone shows the newest page", async ({ page }) => {
    await signIn(page, `${AUDIT}?mode=ALL&range=7d&cursor=eyJ0IjoiMjAyMC0wMS0wMVQwMDowMDowMC4wMDBaIiwiaWQiOiJ4In0`);
    await expect(reveals(page).first()).toBeVisible();
    expect(await reveals(page).count()).toBe(50);
  });
});

test.describe("Audit log › people filters at 390", () => {
  test.use({ viewport: { width: 390, height: 800 } });
  for (const [name, url, boxes] of [["Contact reveals", `${AUDIT}?mode=ALL&range=7d`, ["Who", "Contact"]], ["Login ↔ staff links", `${LINKS}&range=7d`, ["Login", "Staff", "By"]]] as const) {
    test(`${name}: no sideways scroll with the list open, each box is 44px tall, and Show 50 older is 44px tall`, async ({ page }) => {
      await signIn(page, url);
      await noHScroll(page);
      for (const b of boxes) {
        const box = page.getByRole("combobox", { name: b, exact: true });
        await expect(box).toBeVisible();
        expect((await box.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
        await box.click();
        await box.fill("a");
        await noHScroll(page);
        await box.press("Escape");
      }
      const more = page.getByTestId(name === "Contact reveals" ? "rr-more" : "ul-more");
      await more.scrollIntoViewIfNeeded();
      expect((await more.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
      await noHScroll(page);
    });
  }
});

test.describe("Audit log › Customer changes the Contact choices at once, and applied people are chips at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("picking a Customer puts it in the address and its people in the Contact options, without Apply", async ({ page }) => {
    await signIn(page, `${AUDIT}?mode=ALL&range=30d`);
    await expect(page.getByText("Staff only. Pick a Customer to search its people.")).toBeVisible();
    await page.getByTestId("rr-customer").selectOption("hanbit");
    await expect(page).toHaveURL(/customer=hanbit/);
    const contact = page.getByRole("combobox", { name: "Contact", exact: true });
    await contact.click();
    await contact.fill("eunbi");
    await expect(page.getByRole("listbox").getByRole("option", { name: /Eunbi Song/ })).toBeVisible();
    await expect(page.getByText(/^Staff and .+ people\.$/)).toBeVisible();
  });

  test("the keyboard walking the Customer options does not submit until the box is left", async ({ page }) => {
    await signIn(page, `${AUDIT}?mode=ALL&range=30d`);
    const sel = page.getByTestId("rr-customer");
    await sel.focus();
    await sel.press("ArrowDown");
    await sel.press("ArrowDown");
    await page.waitForTimeout(500);
    expect(params(page).has("customer")).toBe(false);
    await sel.press("Tab");
    await expect(page).toHaveURL(/customer=/);
  });

  test("an OPERATOR: a name link shows a chip, and its x removes only that key", async ({ page }) => {
    await signIn(page, `${AUDIT}?mode=ALL&range=30d`, "operator");
    await expect(page.getByTestId("filter-chip")).toHaveCount(0);
    await reveals(page).first().locator('td[data-label="Who"] a').click();
    await expect(page).toHaveURL(/actorUserId=/);
    const chip = page.getByTestId("filter-chip");
    await expect(chip).toHaveCount(1);
    await expect(chip).toContainText(/^Who: \S/);
    await chip.getByRole("link", { name: /^Remove filter Who:/ }).click();
    await expect(page).not.toHaveURL(/actorUserId=/);
    await expect(page.getByTestId("filter-chip")).toHaveCount(0);
    expect(params(page).get("mode")).toBe("ALL");
  });

  test("an ADMIN gets the same chip beside the Who box", async ({ page }) => {
    await signIn(page, `${AUDIT}?mode=ALL&range=30d`);
    await reveals(page).first().locator('td[data-label="Who"] a').click();
    await expect(page).toHaveURL(/actorUserId=/);
    await expect(page.getByTestId("filter-chip")).toHaveCount(1);
    await page.getByTestId("filter-chip").getByRole("link").click();
    await expect(page).not.toHaveURL(/actorUserId=/);
  });
});
