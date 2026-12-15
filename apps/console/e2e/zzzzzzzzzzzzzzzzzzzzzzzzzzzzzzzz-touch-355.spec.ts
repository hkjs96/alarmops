// #355: touch targets of the onboarding and offboarding screens are 44 px or more (desktop and 390 px), and the optional-role
// rows are pressed by their whole row. Uses mirae (account, kit) and iruda (terminated, Mark done) of the default mock.
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const signIn = async (page: Page, next: string) => {
  await page.goto(`/auth/dev-login?as=admin&next=${encodeURIComponent(next)}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const h = async (page: Page, testid: string, nth = 0) => (await page.getByTestId(testid).nth(nth).boundingBox())!.height;

for (const [name, viewport] of [["1440", { width: 1440, height: 900 }], ["390", { width: 390, height: 844 }]] as const) {
  test.describe(`touch targets #355, ${name}`, () => {
    test.use({ viewport });

    test(`Copy and Check connection are 44 px, the Emergency summary is 44 px, and a role row presses as a whole (${name})`, async ({ page }) => {
      await signIn(page, "/customers/mirae/onboarding?step=connection");
      expect(await h(page, "check-btn"), "Check connection").toBeGreaterThanOrEqual(44);
      expect(await h(page, "kit-ExternalId-copy"), "Copy").toBeGreaterThanOrEqual(44);
      const sum = page.getByTestId("manual-allowlist").locator("summary");
      expect((await sum.boundingBox())!.height, "Emergency summary").toBeGreaterThanOrEqual(44);
      // the open/closed letter is visible (the folded title says it opens)
      const mark = () => sum.evaluate((el) => getComputedStyle(el, "::before").content);
      expect(await mark(), "closed marker").toContain("\u25B8");
      await sum.click();
      expect(await mark(), "open marker").toContain("\u25BE");
      await sum.click();
      const row = page.getByTestId("cap-tagWriter");
      expect((await row.boundingBox())!.height, "role row").toBeGreaterThanOrEqual(44);
      const box = page.getByTestId("cap-tagWriter").locator("input");
      const was = await box.isChecked();
      // press the words of the row, not the 22 px box
      await row.locator("b").click();
      await expect(box).toBeChecked({ checked: !was });
      await expect(page.getByTestId("cap-status")).toContainText(/\S/);
      await row.locator("b").click();
      await expect(box).toBeChecked({ checked: was });
    });

    test(`Mark done… is 44 px (${name})`, async ({ page }) => {
      await signIn(page, "/customers/iruda");
      expect(await h(page, "ob-mark-BUS_ALLOWLIST_REMOVED"), "Mark done…").toBeGreaterThanOrEqual(44);
    });
  });
}
