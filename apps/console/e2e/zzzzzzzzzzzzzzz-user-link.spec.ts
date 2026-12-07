// Settings › Users › Link a login to a person (#209 PR-B; API-CONTRACT 직원-Contact 연결 PATCH /users/{id} { contactId }, D-35, D-50, D-55).
// Runs last: it links and unlinks staff in the shared mock store and puts back what it changes. Mock people: Haeun Kim (you, ADMIN, linked to
// Haeun Kim), Junho Park (second admin, linked to Junho Park), Minjae Lee, Sora Yoon (VIEWER, linked to Sora Yoon: me().contactId ct_sora, plan §6), Dana Choi (disabled),
// Robin Operator (`operator-nolink`, linked to nobody), Jiwoo Han and Eunji Kwon (staff people with no login).
// Page parts it reads (data-testid): us-row, us-name, us-act-link (Link… / Change…), us-act-unlink (Unlink…), us-g-<user id> (the reason a
// button is off), confirm-dialog with a select (combobox) of the people to link and the confirm button [data-role="confirm"],
// and, for the rotations, rot-shift-row.
import { test, expect, type Browser, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const signIn = async (page: Page, next: string, as = "admin") => {
  await page.goto(`/auth/dev-login?as=${as}&next=${encodeURIComponent(next)}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const noHScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
const row = (page: Page, name: string) => page.getByTestId("us-row").filter({ has: page.getByTestId("us-name").filter({ hasText: new RegExp(`^${name}$`) }) });
const dialog = (page: Page) => page.getByTestId("confirm-dialog");
const confirmBtn = (page: Page) => dialog(page).locator('button[data-role="confirm"]');
const USERS = "/settings/users";
const ROTATIONS = "/call-order/rotations";

/** opens Link… / Change… on a user's row */
const openLink = async (page: Page, user: string) => { await row(page, user).getByTestId("us-act-link").click(); await expect(dialog(page)).toBeVisible(); };
/** presses Confirm: the same-spot guard swallows a press within 600 ms of the one before at the same spot */
const pressConfirm = async (page: Page) => { await page.waitForTimeout(700); await confirmBtn(page).click(); };
/** chooses a person in the open dialog (an option's text holds the name; selectOption takes no pattern for a label) */
async function pick(page: Page, person: string) {
  const value = await dialog(page).getByRole("combobox").locator("option", { hasText: person }).first().getAttribute("value");
  expect(value, person).toBeTruthy();
  await dialog(page).getByRole("combobox").selectOption(value!);
}
async function linkTo(page: Page, user: string, person: string) {
  await openLink(page, user);
  await pick(page, person);
  await pressConfirm(page);
  await expect(dialog(page)).toHaveCount(0);
}
async function unlink(page: Page, user: string) {
  await row(page, user).getByTestId("us-act-unlink").click();
  await expect(dialog(page)).toBeVisible();
  await pressConfirm(page);
  await expect(dialog(page)).toHaveCount(0);
}
/** a second signed-in window, for another admin */
async function otherWindow(browser: Browser, as: string): Promise<Page> {
  const baseURL = test.info().project.use.baseURL;
  const ctx = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await signIn(page, USERS, as);
  return page;
}
/** option text of the people in the open dialog */
const optionTexts = (page: Page) => dialog(page).getByRole("combobox").locator("option").allInnerTexts();

test.describe("Settings › Users › Link at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("your own row: Link is aria-disabled and the reason is in the same place", async ({ page }) => {
    await signIn(page, USERS);
    const mine = row(page, "Haeun Kim");
    const btn = mine.getByTestId("us-act-link");
    await expect(btn).toHaveAttribute("aria-disabled", "true");
    await expect(mine).toContainText(/You can.t link or unlink your own sign-in\. Ask another admin\./);
    // Playwright counts aria-disabled as not enabled and would wait: force the real press, which must do nothing
    await btn.click({ force: true });
    await expect(dialog(page)).toHaveCount(0);
  });

  test("the choice: a person who is already linked is disabled with 'linked to <user>'; a customer's person is not there", async ({ page }) => {
    await signIn(page, USERS);
    await openLink(page, "Robin Operator");
    const texts = await optionTexts(page);
    const junho = dialog(page).getByRole("combobox").locator("option", { hasText: "Junho Park" });
    await expect(junho).toBeDisabled();
    await expect(junho).toContainText("already linked to sign-in Junho Park");
    const jiwoo = dialog(page).getByRole("combobox").locator("option", { hasText: "Jiwoo Han" });
    await expect(jiwoo).toBeEnabled();
    expect(texts.join("\n")).not.toMatch(/Yuna Seo|Kyungmin Oh|Paul Seong/);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toHaveCount(0);
  });

  test("Change… on Sora (VIEWER): the dialog says a viewer still cannot open contact numbers; Cancel changes nothing", async ({ page }) => {
    await signIn(page, USERS);
    const before = await row(page, "Sora Yoon").innerText();
    await openLink(page, "Sora Yoon");
    await expect(dialog(page)).toContainText("still cannot open contact numbers");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(await row(page, "Sora Yoon").innerText()).toBe(before);
    await page.reload();
    await appReady(page);
    expect(await row(page, "Sora Yoon").innerText()).toBe(before);
  });

  test("two windows link the same person to different users: the later one is told 'Nothing was changed', with focus, and a reload shows the server's value", async ({ page, browser }) => {
    await signIn(page, USERS);
    const other = await otherWindow(browser, "admin2");
    // both open Eunji Kwon for different users
    await openLink(page, "Robin Operator");
    await pick(page, "Eunji Kwon");
    await openLink(other, "Dana Choi");
    await pick(other, "Eunji Kwon");
    // the other window is first
    await pressConfirm(other);
    await expect(dialog(other)).toHaveCount(0);
    await expect(row(other, "Dana Choi")).toContainText("Eunji Kwon");
    // this window is late
    await pressConfirm(page);
    await expect(dialog(page)).toContainText("Nothing was changed");
    // the words are read: the focus is inside the dialog (on the notice)
    expect(await page.evaluate(() => !!document.activeElement && !!document.activeElement.closest('[data-testid="confirm-dialog"]'))).toBe(true);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await page.reload();
    await appReady(page);
    await expect(row(page, "Dana Choi")).toContainText("Eunji Kwon");
    await expect(row(page, "Robin Operator")).not.toContainText("Eunji Kwon");
    // put back
    await unlink(page, "Dana Choi");
    await expect(row(page, "Dana Choi")).not.toContainText("Eunji Kwon");
    await other.context().close();
  });

  test("Haeun links Robin to Jiwoo: Robin then sees Jiwoo's shifts as his own in Rotations; after Unlink he has none", async ({ page }) => {
    await signIn(page, USERS);
    await linkTo(page, "Robin Operator", "Jiwoo Han");
    await expect(row(page, "Robin Operator")).toContainText("Jiwoo Han");

    // Robin signs in: the link takes effect on his next request, no new sign-in is asked for beyond this one
    await signIn(page, ROTATIONS, "operator-nolink");
    const mineRows = async () => page.getByRole("button", { name: "Cover or swap" }).evaluateAll((els) => els.filter((e) => e.getAttribute("aria-disabled") !== "true").length);
    const jiwoo = page.getByTestId("rot-shift-row").filter({ hasText: "Jiwoo Han" });
    expect(await jiwoo.count()).toBeGreaterThan(0);
    await expect.poll(mineRows).toBeGreaterThan(0);
    await expect(page.getByText("Your sign-in is not linked to a person in People")).toHaveCount(0);

    // Haeun unlinks at the end of the spec's story
    await signIn(page, USERS);
    await unlink(page, "Robin Operator");
    await expect(row(page, "Robin Operator")).not.toContainText("Jiwoo Han");
    await signIn(page, ROTATIONS, "operator-nolink");
    await expect.poll(mineRows).toBe(0);
    await expect(page.getByText("Your sign-in is not linked to a person in People").first()).toBeVisible();
  });
});

test.describe("Settings › Users and People at 390", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("no sideways scroll and no console errors, Users with its Link buttons and People", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(String(e)));
    await signIn(page, USERS);
    await expect(row(page, "Sora Yoon")).toBeVisible();
    expect((await row(page, "Sora Yoon").getByTestId("us-act-link").boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await noHScroll(page);
    await signIn(page, "/people");
    await expect(page.getByTestId("people-row").first()).toBeVisible();
    await noHScroll(page);
    expect(errors).toEqual([]);
  });
});
