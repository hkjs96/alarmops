// #39 PR D: Settings › Users has a Scope column (GO-LIVE 5-2 step 4 reads it). Staff: "All customers"; a portal user: "1 customer".
// 1440: a table column. 390: part of the card ("Scope: …"), no sideways scroll, header out of sight.
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const signIn = async (page: Page) => {
  await page.goto(`/auth/dev-login?as=admin&next=${encodeURIComponent("/settings/users")}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const row = (page: Page, name: string) => page.getByTestId("us-row").filter({ has: page.getByTestId("us-name").filter({ hasText: new RegExp(`^${name}$`) }) });

for (const [w, h] of [[1440, 900], [390, 844]] as const) {
  test.describe(`Settings › Users scope column at ${w}`, () => {
    test.use({ viewport: { width: w, height: h } });

    test("staff read All customers, a portal user reads 1 customer; no sideways scroll", async ({ page }) => {
      await signIn(page);
      await expect(row(page, "Haeun Kim").getByTestId("us-scope")).toContainText("All customers"); // ADMIN
      await expect(row(page, "Minjae Lee").getByTestId("us-scope")).toContainText("All customers"); // OPERATOR
      await expect(row(page, "Yuna Seo").getByTestId("us-scope")).toContainText("1 customer");
      await expect(row(page, "Yuna Seo").getByTestId("us-scope")).not.toContainText("All customers");
      // every row has a scope: nothing is blank
      for (const t of await page.getByTestId("us-scope").allInnerTexts()) expect(t.trim().length).toBeGreaterThan(0);
      expect(await page.getByTestId("us-scope").count()).toBe(await page.getByTestId("us-row").count());
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    });

    test(w > 760 ? "a Scope column header over the table" : "a card line labelled Scope, the table header stays out of sight", async ({ page }) => {
      await signIn(page);
      const cell = row(page, "Haeun Kim").getByTestId("us-scope");
      if (w > 760) {
        await expect(page.getByRole("columnheader", { name: "Scope" })).toBeVisible();
      } else {
        const label = await cell.evaluate((el) => getComputedStyle(el, "::before").content);
        expect(label).toContain("Scope");
        const box = await page.locator("thead").boundingBox();
        expect(box === null || box.width <= 1).toBe(true);
        const r = await cell.boundingBox();
        expect(r!.x + r!.width).toBeLessThanOrEqual(390);
      }
      // the label text is at least 13px
      expect(await cell.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(13);
    });
  });
}
