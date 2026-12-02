// Settings › Audit log: the people boxes follow the address after a soft navigation (name link, Clear filters). Mock API, ADMIN.
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const signIn = async (page: Page, next: string) => {
  await page.goto(`/auth/dev-login?as=admin&next=${encodeURIComponent(next)}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const AUDIT = "/settings/audit-log";
const params = (page: Page) => new URL(page.url()).searchParams;

test.describe("Audit log › people boxes follow the address at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a name link fills the Who box, and Apply with another filter keeps actorUserId", async ({ page }) => {
    await signIn(page, `${AUDIT}?mode=ALL&range=30d`);
    const link = page.getByTestId("reveal-row").first().locator('td[data-label="Who"] a');
    const name = (await link.innerText()).split("\n")[0]!.replace(/\s*\(show only.*$/, "").trim();
    await link.click();
    await expect(page).toHaveURL(/actorUserId=/);
    const id = params(page).get("actorUserId")!;
    await expect(page.getByRole("combobox", { name: "Who", exact: true })).toHaveValue(name);
    const contact = page.getByRole("combobox", { name: "Contact", exact: true });
    await contact.click();
    await contact.fill("junho");
    await page.getByRole("listbox").getByRole("option", { name: /Junho Park/ }).click();
    await page.getByTestId("rr-apply").click();
    await expect(page).toHaveURL(/contactId=/);
    expect(params(page).get("actorUserId")).toBe(id);
  });

  test("Clear filters empties the Who box, and the next Apply has no people key", async ({ page }) => {
    await signIn(page, `${AUDIT}?mode=ALL&range=30d`);
    const who = page.getByRole("combobox", { name: "Who", exact: true });
    await who.click();
    await who.fill("haeun");
    await who.press("ArrowDown");
    await who.press("Enter");
    await page.getByTestId("rr-apply").click();
    await expect(page).toHaveURL(/actorUserId=/);
    await page.getByRole("link", { name: "Clear filters" }).click();
    await expect(page).not.toHaveURL(/actorUserId=/);
    await expect(who).toHaveValue("");
    await page.getByTestId("rr-apply").click();
    await page.waitForLoadState("networkidle");
    for (const k of ["actorUserId", "contactId"]) expect(params(page).has(k), k).toBe(false);
  });
});
