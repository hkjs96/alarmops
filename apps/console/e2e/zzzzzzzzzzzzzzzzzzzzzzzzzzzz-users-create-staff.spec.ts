// Settings › Users › Link… › "Create a staff member from this sign-in" (#281; API-CONTRACT POST /users/{id}/staff-contact) on the mock API.
// Runs last: it links Robin Operator (`usr_nolink_op`, linked to nobody) and unlinks him again (the created staff member stays in the mock store).
// Page parts (data-testid): us-row, us-name, us-act-link, us-act-unlink, us-create-area, us-create-slack, us-create-btn, us-create-error, us-result, confirm-dialog.
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const SHOTS = process.env.SHOT_DIR;
const signIn = async (page: Page) => {
  await page.goto(`/auth/dev-login?as=admin&next=${encodeURIComponent("/settings/users")}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const noHScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
const row = (page: Page, name: string) => page.getByTestId("us-row").filter({ has: page.getByTestId("us-name").filter({ hasText: new RegExp(`^${name}$`) }) });
const dialog = (page: Page) => page.getByTestId("confirm-dialog");

test("create a staff member from a login: area, bad id, success, own row unchanged", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);

  // your own row: Link… stays off with its note, no dialog
  const own = row(page, "Haeun Kim");
  await expect(own.getByTestId("us-act-link")).toHaveAttribute("aria-disabled", "true");
  await own.getByTestId("us-act-link").click({ force: true });
  await expect(dialog(page)).toHaveCount(0);
  await expect(own.getByTestId("us-link-note")).toContainText("You can't link or unlink your own sign-in. Ask another admin.");

  await row(page, "Robin Operator").getByTestId("us-act-link").click();
  await expect(dialog(page)).toBeVisible();
  const area = page.getByTestId("us-create-area");
  await expect(area).toContainText("Create a staff member from this sign-in");
  await expect(area).toContainText("Robin Operator");
  await expect(area).toContainText("r•••@msp.example");
  await expect(area).toContainText("Copy member ID");
  await expect(dialog(page).getByRole("combobox")).toBeVisible();
  await noHScroll(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/create-dialog-390.png` });

  // a bad Slack id is refused in the dialog
  await page.getByTestId("us-create-slack").fill("bob");
  await page.getByTestId("us-create-btn").click();
  await expect(page.getByTestId("us-create-error")).toContainText("starts with U");

  await page.getByTestId("us-create-slack").fill("U01E2ESLK9");
  await page.getByTestId("us-create-btn").click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByTestId("us-result")).toContainText("E-mail not verified yet");
  await expect(row(page, "Robin Operator")).toContainText("Robin Operator");
  await expect(row(page, "Robin Operator").getByTestId("us-act-unlink")).toBeVisible();
  await noHScroll(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/created-390.png` });

  // put Robin back (unlinked) for the specs that read him
  await row(page, "Robin Operator").getByTestId("us-act-unlink").click();
  await expect(dialog(page)).toBeVisible();
  await page.waitForTimeout(700);
  await dialog(page).locator('button[data-role="confirm"]').click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(row(page, "Robin Operator").getByTestId("us-act-link")).toHaveText("Link…");
});
