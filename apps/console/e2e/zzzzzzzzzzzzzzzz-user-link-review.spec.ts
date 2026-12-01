// Settings › Audit log › "Login ↔ staff links" (?view=links; API-CONTRACT GET /user-contact-links #221, D-35 ⑤). Runs after the Users link spec (which leaves Robin unlinked).
// Assumed page parts (data-testid): ul-row (a row), ul-action (LINK / UNLINK with its shape), ul-actor, ul-time (KST text "YYYY-MM-DD HH:MM:SS KST"), ul-error (the message instead of the table),
// ul-older (the 'Older links' control). Filters by label: "Action" (select with an 'Unlink' option), "From", "To" (date inputs), a button named "Apply".
// The tab: a link or tab named "Login ↔ staff links" (the first tab is the existing reveal log, which is shown with no `view`).
// Mock people: Haeun Kim (admin), Robin Operator (`usr_nolink_op`, linked to nobody), staff without a login: Jiwoo Han, Eunji Kwon.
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
const rows = (page: Page) => page.getByTestId("ul-row");
const kind = (s: string) => s.replace(/[^a-z]/gi, "").toLowerCase();
const actions = async (page: Page) => (await page.getByTestId("ul-action").allInnerTexts()).map(kind);
const kstDay = (s: string) => /(\d{4}-\d{2}-\d{2}) \d{2}:\d{2}:\d{2} KST/.exec(s)![1]!;
const dialog = (page: Page) => page.getByTestId("confirm-dialog");
const user = (page: Page, name: string) => page.getByTestId("us-row").filter({ has: page.getByTestId("us-name").filter({ hasText: new RegExp(`^${name}$`) }) });
const pressConfirm = async (page: Page) => { await page.waitForTimeout(700); await dialog(page).locator('button[data-role="confirm"]').click(); await expect(dialog(page)).toHaveCount(0); };
async function linkRobin(page: Page, person: string) {
  await user(page, "Robin Operator").getByTestId("us-act-link").click();
  await expect(dialog(page)).toBeVisible();
  const value = await dialog(page).getByRole("combobox").locator("option", { hasText: person }).first().getAttribute("value");
  await dialog(page).getByRole("combobox").selectOption(value!);
  await pressConfirm(page);
}
async function unlinkRobin(page: Page) {
  await user(page, "Robin Operator").getByTestId("us-act-unlink").click();
  await expect(dialog(page)).toBeVisible();
  await pressConfirm(page);
}

test.describe("Audit log › Login ↔ staff links at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("no view: the reveal log as before; the tab opens the links table with LINK, UNLINK and a System actor", async ({ page }) => {
    await signIn(page, AUDIT);
    expect(new URL(page.url()).searchParams.has("view")).toBe(false);
    await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible();
    await expect(page.getByText("Emergency reveals").first()).toBeVisible();
    await expect(rows(page)).toHaveCount(0);

    await page.getByRole("link", { name: /staff links/i }).or(page.getByRole("tab", { name: /staff links/i })).first().click();
    await expect(page).toHaveURL(/view=links/);
    await expect(page.getByText("Login ↔ staff links").first()).toBeVisible();
    const kinds = await actions(page);
    expect(kinds).toContain("link");
    expect(kinds).toContain("unlink");
    expect((await page.getByTestId("ul-actor").allInnerTexts()).some((t) => /system/i.test(t))).toBe(true);
  });

  test("Action = Unlink: every shown row is an unlink", async ({ page }) => {
    await signIn(page, LINKS);
    await page.getByLabel("Action").selectOption({ label: "Unlink" });
    await page.getByRole("button", { name: /apply/i }).click();
    await expect(page).toHaveURL(/action=UNLINK/);
    await expect(rows(page).first()).toBeVisible();
    const kinds = await actions(page);
    expect(kinds.length).toBeGreaterThan(0);
    expect(kinds.every((k) => k === "unlink")).toBe(true);
  });

  test("From / To: every shown row is inside the days, and no 400 message", async ({ page }) => {
    await signIn(page, LINKS);
    await expect(rows(page).first()).toBeVisible();
    const day = kstDay(await rows(page).first().getByTestId("ul-time").innerText());
    await page.getByLabel("Period").selectOption("custom");
    await page.getByLabel("From", { exact: true }).fill(day);
    await page.getByLabel("To", { exact: true }).fill(day);
    await page.getByRole("button", { name: /apply/i }).click();
    await expect(page).toHaveURL(new RegExp(`from=${day}`));
    await expect(rows(page).first()).toBeVisible();
    for (const t of await page.getByTestId("ul-time").allInnerTexts()) expect(kstDay(t)).toBe(day);
    await expect(page.getByTestId("ul-error")).toHaveCount(0);
    await expect(page.getByText(/validation|invalid/i)).toHaveCount(0);
  });

  test("Older links: another page, and the filters stay in the address", async ({ page }) => {
    const olderOf = (p: Page) => p.getByTestId("ul-older").or(p.getByRole("link", { name: "Older links" })).or(p.getByRole("button", { name: "Older links" })).first();
    // The seed alone holds more than one default page (50 rows) of LINK rows, so no setup is needed and 'Older links' must be there.
    // "to" is tomorrow in KST, computed from the clock: the mock stamps new rows with the real time, so a fixed date would expire.
    const to = new Date(Date.now() + 33 * 3600_000).toISOString().slice(0, 10);
    const from = "2020-01-01";
    await signIn(page, `${LINKS}&from=${from}&to=${to}`);
    const older = olderOf(page);
    await expect(older).toBeVisible();
    const first = await rows(page).evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText));
    await older.click();
    await expect(page).toHaveURL(/cursor=/);
    const url = new URL(page.url());
    expect(url.searchParams.get("view")).toBe("links");
    expect(url.searchParams.get("from")).toBe(from);
    expect(url.searchParams.get("to")).toBe(to);
    await expect(rows(page).first()).toBeVisible();
    const second = await rows(page).evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText));
    expect(second.length).toBeGreaterThan(0);
    expect(second[0]).not.toBe(first[0]);
    expect(second.some((r) => !first.includes(r))).toBe(true);
    // the same filter with an Action kept in the address
    await signIn(page, `${LINKS}&action=LINK&from=${from}&to=${to}`);
    const olderL = olderOf(page);
    await expect(olderL).toBeVisible();
    await olderL.click();
    await expect(page).toHaveURL(/cursor=/);
    const url2 = new URL(page.url());
    expect(url2.searchParams.get("view")).toBe("links");
    expect(url2.searchParams.get("action")).toBe("LINK");
    expect(url2.searchParams.get("from")).toBe(from);
    expect(url2.searchParams.get("to")).toBe(to);
    await expect(rows(page).first()).toBeVisible();
    expect((await actions(page)).every((k) => k === "link")).toBe(true);
  });

  test("a change on the Users screen shows at the top of the record, and is put back", async ({ page }) => {
    await signIn(page, "/settings/users");
    await linkRobin(page, "Jiwoo Han");
    await page.goto(LINKS);
    await appReady(page);
    const top = rows(page).first();
    await expect(top).toContainText("Robin Operator");
    expect(kind(await top.getByTestId("ul-action").innerText())).toBe("link");
    // put back
    await page.goto("/settings/users");
    await appReady(page);
    await unlinkRobin(page);
    await page.goto(LINKS);
    await appReady(page);
    await expect(rows(page).first()).toContainText("Robin Operator");
    expect(kind(await rows(page).first().getByTestId("ul-action").innerText())).toBe("unlink");
  });

  test("no contact values, 'recorded' not 'sent'", async ({ page }) => {
    await signIn(page, LINKS);
    await expect(rows(page).first()).toBeVisible();
    const text = await page.locator("main").innerText();
    expect(text).not.toContain("@");
    expect(text).not.toMatch(/\b0\d{1,2}-\d{3,4}-\d{4}\b|•{2,}|\+\d{8,}/);
    expect(text).toMatch(/recorded/i);
    expect(text).not.toMatch(/\b(sent|notified|emailed)\b/i);
  });
});

test.describe("Audit log › Login ↔ staff links by role", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  for (const as of ["viewer", "operator"] as const) {
    test(`${as}: the links view says which role it needs and shows no table`, async ({ page }) => {
      await signIn(page, LINKS, as);
      await expect(page.getByTestId("ul-error")).toContainText(/admin/i);
      await expect(rows(page)).toHaveCount(0);
      const who = as === "viewer" ? "Viewer" : "Operator";
      const msg = await page.getByTestId("ul-error").innerText();
      expect(msg).toContain("The link log needs the Admin role.");
      expect(msg).toContain(`You are signed in as ${who}.`);
      expect(msg).toContain("Ask an Admin");
      expect(msg).not.toMatch(/\b(sent|notified|emailed)\b/i);
      // no way to filter what you cannot read
      await expect(page.getByTestId("ul-filters")).toHaveCount(0);
      await expect(page.getByLabel("Action")).toHaveCount(0);
      await expect(page.getByLabel("From", { exact: true })).toHaveCount(0);
      await expect(page.getByLabel("To", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /apply/i })).toHaveCount(0);
    });
  }
  test("the reveal tab of a viewer and of an operator is as it was", async ({ page }) => {
    await signIn(page, AUDIT, "viewer");
    await expect(page.getByTestId("rr-error")).toContainText("needs the Operator role");
    await signIn(page, AUDIT, "operator");
    await expect(page.getByTestId("rr-error")).toHaveCount(0);
    await expect(page.getByText("Emergency reveals").first()).toBeVisible();
  });
});

test.describe("Audit log › Login ↔ staff links at 360", () => {
  test.use({ viewport: { width: 360, height: 800 } });
  test("no sideways scroll", async ({ page }) => {
    await signIn(page, LINKS);
    await expect(rows(page).first()).toBeVisible();
    await noHScroll(page);
  });
});
