// People › MSP staff › "Mark e-mail verified…" (#282; POST /contacts/{id}/verify, EMAIL, manual) on the mock API.
// Mock people: Dohyun Kang has an e-mail that is not verified (the one it verifies); Haeun Kim's e-mail is verified; Eunji Kwon has no Slack but a verified e-mail.
// Runs last: it marks Dohyun's e-mail verified in the shared mock store.
// Page parts (data-testid): people-row, pp-verify-btn, pp-verify-note, pp-verify-error, pp-email-verified, confirm-dialog.
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const SHOTS = process.env.SHOT_DIR;
const signIn = async (page: Page, as: string) => {
  await page.goto(`/auth/dev-login?as=${as}&next=${encodeURIComponent("/people")}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const noHScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
const row = (page: Page, name: string) => page.getByTestId("people-row").filter({ hasText: name });

test("operator and viewer: no button anywhere", async ({ page }) => {
  for (const as of ["operator", "viewer"]) {
    await signIn(page, as);
    await expect(page.getByTestId("people-row").first()).toBeVisible();
    await expect(page.getByTestId("pp-verify-btn")).toHaveCount(0);
  }
});

test("admin: a staff person whose sign-in is not linked says so; operator does not see it", async ({ page }) => {
  await signIn(page, "admin");
  await expect(row(page, "Dohyun Kang").getByTestId("pp-no-login")).toContainText("No sign-in linked");
  await expect(row(page, "Haeun Kim").getByTestId("pp-no-login")).toHaveCount(0);
  await signIn(page, "operator");
  await expect(page.getByTestId("pp-no-login")).toHaveCount(0);
});

test("admin at 390px: only on unverified e-mail; dialog; success shows Verified; no sideways scroll", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "admin");
  await expect(row(page, "Haeun Kim").getByTestId("pp-verify-btn")).toHaveCount(0);
  await expect(row(page, "Haeun Kim").getByTestId("pp-email-verified")).toBeVisible();
  const btn = row(page, "Dohyun Kang").getByTestId("pp-verify-btn");
  await expect(btn).toHaveText("Mark e-mail verified…");
  expect((await btn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await noHScroll(page);

  await btn.click();
  const d = page.getByTestId("confirm-dialog");
  await expect(d).toContainText("Dohyun Kang");
  await expect(d).toContainText("d•••@msp.example");
  await expect(d).toContainText("Only do this if you know this address belongs to this person.");
  await expect(d).toContainText("This sends nothing.");
  await expect(d).toContainText("Settings › Users › Link…");
  await noHScroll(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/verify-dialog-390.png` });
  await page.getByTestId("pp-verify-note").fill("Confirmed in person");
  await page.waitForTimeout(700);
  await d.locator('button[data-role="confirm"]').click();
  await expect(d).toHaveCount(0);
  await expect(row(page, "Dohyun Kang").getByTestId("pp-verify-btn")).toHaveCount(0);
  await expect(row(page, "Dohyun Kang").getByTestId("pp-email-verified")).toBeVisible();
  await noHScroll(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/verified-390.png` });
});
