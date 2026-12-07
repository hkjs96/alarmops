// Settings › Users › Add user with "Also add them as a staff member on People" (#281; POST /users { staffContact }) and the "Not linked" warning, on the mock API.
// Runs last: it adds two users to the shared mock store (there is no delete). Mock people: Robin Operator is an active staff login with no staff member (warned);
// Jiwoo Han is a staff member without a login (the same masked address stands for the same e-mail in the mock).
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

test("Not linked warning at 390px: an active staff login without a staff member; none on linked, disabled or portal rows", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await expect(row(page, "Robin Operator").getByTestId("us-notlinked")).toContainText("No staff member linked: no summary e-mail. Use Link… to fix this.");
  for (const n of ["Haeun Kim", "Sora Yoon", "Dana Choi", "Yuna Seo"]) await expect(row(page, n).getByTestId("us-notlinked")).toHaveCount(0);
  await noHScroll(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/notlinked-390.png` });
});

test("Add user (staff) at 390px: the box is on, the reason shows, a same-e-mail staff member is refused with a People link, then it adds both", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.getByTestId("us-add").click();
  await expect(page.getByTestId("us-staffcontact")).toBeChecked();
  await expect(page.getByTestId("us-staffcontact-why")).toContainText("Without it they get no summary e-mail, and they are not on People at all");
  await page.getByTestId("us-kind-portal").click();
  await expect(page.getByTestId("us-staffcontact")).toHaveCount(0);
  await page.getByTestId("us-kind-staff").click();
  await page.getByTestId("us-name-in").fill("Jiwoo Han");
  await page.getByTestId("us-email-in").fill("jiwoo.han@msp.example");
  await page.getByTestId("us-newrole-OPERATOR").click();
  await noHScroll(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/add-staff-390.png`, fullPage: true });
  await page.getByTestId("us-submit").click();
  const e = page.getByTestId("us-add-error");
  await expect(e).toContainText("A staff member with this e-mail already exists. Nobody was added.");
  await expect(e.getByRole("link", { name: "Open People" })).toHaveAttribute("href", "/people");
  await expect(row(page, "Jiwoo Han")).toHaveCount(0);

  await page.getByTestId("us-name-in").fill("Zoe Newhire");
  await page.getByTestId("us-email-in").fill("zoe.newhire@msp.example");
  await page.getByTestId("us-staffcontact-slack").fill("U01E2EZOE9");
  await page.getByTestId("us-submit").click();
  await expect(page.getByTestId("us-result")).toContainText("Also added to People as a staff member");
  await expect(row(page, "Zoe Newhire").getByTestId("us-person")).toContainText("Zoe Newhire");
  await expect(row(page, "Zoe Newhire").getByTestId("us-notlinked")).toHaveCount(0);
  await noHScroll(page);
});

test("Add user with the box off: nothing is linked and the row warns", async ({ page }) => {
  await signIn(page);
  await page.getByTestId("us-add").click();
  await page.getByTestId("us-staffcontact").uncheck();
  await expect(page.getByTestId("us-staffcontact-slack")).toHaveCount(0);
  await page.getByTestId("us-name-in").fill("Yan Nolink");
  await page.getByTestId("us-email-in").fill("yan.nolink@msp.example");
  await page.getByTestId("us-newrole-VIEWER").click();
  await page.getByTestId("us-submit").click();
  await expect(row(page, "Yan Nolink").getByTestId("us-notlinked")).toContainText("No staff member linked");
});
