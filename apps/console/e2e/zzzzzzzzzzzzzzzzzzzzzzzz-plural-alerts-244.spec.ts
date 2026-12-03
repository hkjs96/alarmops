// PR #244: an incident with one alert says "1 alert", never "1 alerts".
import { test, expect } from "@playwright/test";
import { appReady } from "./helpers/ready";

test("incident detail: one alert is singular", async ({ page }) => {
  await page.goto(`/auth/dev-login?as=admin&next=${encodeURIComponent("/incidents/inc-0d9c71f4e8a2-20261108181401")}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
  await expect(page.getByText(/opened .* KST · 1 alert\b/).first()).toBeVisible();
  await expect(page.getByText(/1 alerts/)).toHaveCount(0);
});
