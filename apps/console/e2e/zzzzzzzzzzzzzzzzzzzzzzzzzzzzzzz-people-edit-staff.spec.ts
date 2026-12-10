// People › MSP staff › "Edit…" and "Mark Slack verified…" (#306; PATCH /contacts/{id}, POST /contacts/{id}/verify, SLACK, manual) on the mock API.
// Mock people: Eunji Kwon has no Slack and a verified e-mail. Runs last: it puts a Slack id on Eunji and verifies it in the shared mock store.
// Page parts (data-testid): people-row, pp-edit-btn, pp-edit-slack, pp-slack-verify-btn, pp-slack-verify-note, confirm-dialog.
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const signIn = async (page: Page, as: string) => {
  await page.goto(`/auth/dev-login?as=${as}&next=${encodeURIComponent("/people")}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const noHScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
const row = (page: Page, name: string) => page.getByTestId("people-row").filter({ hasText: name });
const CHIP = "Slack: Needs action: not verified";

test("operator and viewer: no Edit… and no Mark Slack verified…", async ({ page }) => {
  for (const as of ["operator", "viewer"]) {
    await signIn(page, as);
    await expect(page.getByTestId("people-row").first()).toBeVisible();
    await expect(page.getByTestId("pp-edit-btn")).toHaveCount(0);
    await expect(page.getByTestId("pp-slack-verify-btn")).toHaveCount(0);
  }
});

test("admin at 390px: set Eunji's Slack id, the row says it is not verified, mark it verified, the chip is gone; buttons 44px, no sideways scroll", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "admin");
  const eunji = row(page, "Eunji Kwon");
  await expect(eunji.getByText(CHIP)).toHaveCount(0);
  await expect(eunji.getByTestId("pp-slack-verify-btn")).toHaveCount(0);
  const edit = eunji.getByTestId("pp-edit-btn");
  await expect(edit).toHaveText("Edit…");
  expect((await edit.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await noHScroll(page);

  await edit.click();
  const d = page.getByTestId("confirm-dialog");
  await expect(d).toContainText("Eunji Kwon");
  await noHScroll(page);
  await page.getByTestId("pp-edit-slack").fill("U0E2EEUNJI7");
  await page.waitForTimeout(700);
  await d.locator('button[data-role="confirm"]').click();
  await expect(d).toHaveCount(0);
  await expect(eunji.getByText(CHIP)).toBeVisible();
  await noHScroll(page);

  const verify = eunji.getByTestId("pp-slack-verify-btn");
  await expect(verify).toHaveText("Mark Slack verified…");
  expect((await verify.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await verify.click();
  await expect(d).toContainText("Eunji Kwon");
  await noHScroll(page);
  await page.waitForTimeout(700);
  await d.locator('button[data-role="confirm"]').click();
  await expect(d).toHaveCount(0);
  await expect(eunji.getByText(CHIP)).toHaveCount(0);
  await expect(eunji.getByTestId("pp-slack-verify-btn")).toHaveCount(0);
  await noHScroll(page);
});
