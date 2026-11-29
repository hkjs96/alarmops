// Rotation saves the server refuses or cannot do now (API-CONTRACT §8.3: PREVIEW_STALE, 503 BUSY, DELETE), seen from Call order › Rotations.
// They cannot happen on the default fixture, so this spec runs on its own server with E2E_FIXTURE=blocked-saves (playwright.config.ts,
// project "blocked-saves"; its pattern matches this file). The variant adds three shared rotations (src/lib/api/mock/e2e-fixtures.ts):
//  - Stale desk: after its first preview a request for cover comes in, so the first save is refused PREVIEW_STALE. Its shift now is Junho Park's.
//  - Busy desk:  the first save is answered 503 BUSY twice (the console sends it again once, and the second answer reaches the screen).
//  - Spare desk: rot_e2e_spare, used by no call order, can be deleted.
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const signIn = async (page: Page, next: string) => {
  await page.goto(`/auth/dev-login?as=admin&next=${encodeURIComponent(next)}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const PATH = "/call-order/rotations";
const dialog = (page: Page) => page.getByTestId("confirm-dialog");
const confirmBtn = (page: Page) => dialog(page).locator('button[data-role="confirm"]');
const members = (page: Page) => page.getByTestId("rot-member");
const order = async (page: Page) => (await members(page).allInnerTexts()).map((t) => t.split("\n")[0]!.replace(/\s*(on shift|now).*$/i, "").trim());
const open = async (page: Page, name: string) => {
  await signIn(page, PATH);
  await page.getByTestId("rot-segment").getByText(name, { exact: true }).click();
  await expect(page.getByTestId("rot-order")).toContainText(name);
};
const swap23 = async (page: Page) => {
  await page.getByRole("button", { name: "Edit members & order" }).click();
  await members(page).nth(1).getByRole("button", { name: /^Move .* down$/ }).click();
  await expect(page.getByTestId("rot-next-shift")).toBeVisible();
};

test("Stale desk: a request for cover after the preview refuses the save, the screen looks again by itself, and the next save works", async ({ page }) => {
  await open(page, "Stale desk");
  await swap23(page);
  await page.getByTestId("rot-save").click();
  await confirmBtn(page).click();
  await expect(page.getByTestId("rot-error")).toContainText(/Nothing was changed/);
  await expect(page.getByTestId("rot-error")).toContainText(/preview/i);
  // looked at again, by itself: the shift with the request for cover is kept, and Next stays with the person who has it now.
  // (judged on the next shift's own row: the row of the shift now is Kept in every preview and proves nothing)
  await expect(page.getByTestId("rot-next-shift-row")).toContainText("Kept");
  await expect(page.getByTestId("rot-next-shift")).toHaveText("Junho Park → Junho Park");
  await expect(page.getByTestId("rot-save")).toBeEnabled();
  await page.getByTestId("rot-save").click();
  await confirmBtn(page).click();
  await expect(page.getByTestId("rot-result")).toBeVisible();
  await expect(page.getByTestId("rot-error")).toHaveCount(0);
});

test("Busy desk: the first save says BUSY and saves nothing; the second save works", async ({ page }) => {
  await open(page, "Busy desk");
  const before = await order(page);
  await swap23(page);
  await page.getByTestId("rot-save").click();
  await confirmBtn(page).click();
  await expect(page.getByTestId("rot-error")).toContainText(/busy/i);
  await expect(page.getByTestId("rot-error")).toContainText(/Nothing was changed/);
  await page.reload();
  await appReady(page);
  await page.getByTestId("rot-segment").getByText("Busy desk", { exact: true }).click();
  expect(await order(page)).toEqual(before);
  await expect(page.getByTestId("rot-order")).toHaveAttribute("data-version", "1");
  await swap23(page);
  await page.getByTestId("rot-save").click();
  await confirmBtn(page).click();
  await expect(page.getByTestId("rot-result")).toBeVisible();
  await expect(page.getByTestId("rot-error")).toHaveCount(0);
  await expect(page.getByTestId("rot-order")).toHaveAttribute("data-version", "2");
});

test("Spare desk is deleted: nothing uses it", async ({ page }) => {
  await open(page, "Spare desk");
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(dialog(page)).toBeVisible();
  await confirmBtn(page).click();
  await expect(page.getByTestId("rot-segment")).not.toContainText("Spare desk");
  await page.reload();
  await appReady(page);
  await expect(page.getByTestId("rot-segment")).not.toContainText("Spare desk");
});

// Cover and swap (issue #185): the refusals the default fixture cannot reach, on the desks of applyOverrideScenariosFixture
// (src/lib/api/mock/e2e-fixtures.ts). Every desk is DAILY with Haeun Kim, Minjae Lee, Sora Yoon in turn from Sun Nov 8 09:00 KST, so Minjae
// (dev login `operator`, OPERATOR) holds Mon Nov 9, Thu Nov 12, Sun Nov 15 …, and Haeun has asked him to cover her Wed Nov 11 (PENDING).
// The refusal is answered by the mock API itself, through the client's BUSY retry and the action's safeDetails, so the words on screen are
// the console's own sentence for the code. Each desk is used by one test (BUSY and NOT_PENDING are spent once used).
test.describe("cover and swap: what the server refuses", () => {
  const ROWS = '[data-testid="rot-shift-row"]';
  const signInAs = async (page: Page, as: string, rid: string) => {
    await page.goto(`/auth/dev-login?as=${as}&next=${encodeURIComponent(`${PATH}?r=${rid}`)}`);
    await page.waitForLoadState("networkidle");
    await appReady(page);
  };
  const banners = (page: Page) => page.getByTestId("rot-banner");
  /** Haeun's request of each desk, as the person asked (Minjae, not an admin) reads it */
  const haeunsBanner = (page: Page) => banners(page).filter({ hasText: "Haeun Kim asks you to cover: Wed Nov 11 09:00 – Thu Nov 12 09:00 KST" });
  /** who is on and the tags of every row (the open form, if any, is not part of it) */
  const rowFacts = async (page: Page) => page.locator(`${ROWS} .rt-sw`).allInnerTexts();
  const pressThrough = async (page: Page, button: ReturnType<Page["locator"]>) => {
    await button.click();
    if (await dialog(page).count()) {
      await page.waitForTimeout(700); // the same-spot guard swallows a press within 600 ms of the one before at the same spot
      await confirmBtn(page).click();
      await expect(dialog(page)).toHaveCount(0);
    }
  };
  /** Minjae accepts Haeun's request; the rows and the banner as they were before */
  const acceptAsMinjae = async (page: Page, rid: string) => {
    await signInAs(page, "operator", rid);
    await expect(haeunsBanner(page)).toHaveCount(1);
    const before = await rowFacts(page);
    expect(before.some((t) => t.includes("Cover requested: Minjae Lee"))).toBe(true);
    await pressThrough(page, haeunsBanner(page).getByRole("button", { name: "Accept" }));
    return before;
  };
  /** nothing changed: the banner is still there, the rows say what they said, on screen and read again */
  const unchanged = async (page: Page, before: string[]) => {
    await expect(haeunsBanner(page)).toHaveCount(1);
    expect(await rowFacts(page)).toEqual(before);
    await page.reload();
    await appReady(page);
    await expect(haeunsBanner(page)).toHaveCount(1);
    await expect(page.getByTestId("rot-banner-error")).toHaveCount(0);
    expect(await rowFacts(page)).toEqual(before);
  };

  test("SHIFT_CHANGED (PRIMARY) on accept: the banner says the person on shift changed; the banner and the rows stay", async ({ page }) => {
    const before = await acceptAsMinjae(page, "rot_e2e_ov_changed");
    await expect(haeunsBanner(page).getByTestId("rot-banner-error")).toHaveText("The person on shift changed since the request was made. Nothing was changed. Decline it and ask again.");
    await unchanged(page, before);
  });

  test("OVERRIDE_OVERLAP on accept: the banner says another accepted request covers the time; the banner and the rows stay", async ({ page }) => {
    const before = await acceptAsMinjae(page, "rot_e2e_ov_overlap");
    await expect(haeunsBanner(page).getByTestId("rot-banner-error")).toHaveText("Another accepted request already covers part of this time. Nothing was changed.");
    await unchanged(page, before);
  });

  test("BUSY twice (the one retry fails too): the banner says busy; nothing changes; the next press works", async ({ page }) => {
    const before = await acceptAsMinjae(page, "rot_e2e_ov_busy");
    await expect(haeunsBanner(page).getByTestId("rot-banner-error")).toHaveText("The rotation is busy. Nothing was changed. Try again.");
    await unchanged(page, before);
    // the hook is spent: pressing again is a retry on purpose and is accepted
    await pressThrough(page, haeunsBanner(page).getByRole("button", { name: "Accept" }));
    await expect(page.getByTestId("rot-notice")).toContainText("Accepted. Minjae Lee is on shift for Wed Nov 11 09:00 – Thu Nov 12 09:00 KST.");
    await expect(banners(page)).toHaveCount(0);
    await expect(page.locator(`${ROWS} .rt-tag`, { hasText: "✓ Cover accepted: Minjae Lee" })).toHaveCount(1);
  });

  test("OVERRIDE_NOT_PENDING (EXPIRED) on accept: the notice says it expired, and the banner leaves", async ({ page }) => {
    await acceptAsMinjae(page, "rot_e2e_ov_expired");
    await expect(page.getByTestId("rot-notice")).toContainText("This request expired before it was answered. Nothing was changed.");
    await expect(banners(page)).toHaveCount(0);
    // an expired request is not on the rows either, and nothing was accepted
    await expect(page.locator(`${ROWS} .rt-tag`, { hasText: "Minjae Lee" })).toHaveCount(0);
    await page.reload();
    await appReady(page);
    await expect(banners(page)).toHaveCount(0);
    await expect(page.locator(`${ROWS} .rt-tag`, { hasText: "Minjae Lee" })).toHaveCount(0);
  });

  test("operator (Minjae) asks Haeun to cover his own Thu Nov 12; Haeun signs in and accepts; the row's tag changes and the banner goes", async ({ page }) => {
    const rid = "rot_e2e_ov_main";
    const nov12 = () => page.getByTestId("rot-shift-row").filter({ hasText: "Thu Nov 12 09:00 – Fri Nov 13 09:00 KST" });
    await signInAs(page, "operator", rid);
    await expect(nov12()).toHaveCount(1);
    await nov12().getByRole("button", { name: "Cover or swap" }).click();
    const form = page.getByTestId("rot-req-form");
    await expect(form).toBeVisible();
    await expect(page.getByTestId("rot-req-from")).toHaveText("Minjae Lee (you)");
    await form.getByLabel("To").selectOption({ label: "Haeun Kim" });
    await form.getByLabel("Reason").fill("E2E: dentist");
    await pressThrough(page, page.getByTestId("rot-req-submit"));
    await expect(page.getByTestId("rot-notice")).toContainText("Cover requested: Haeun Kim.");
    await expect(nov12().locator(".rt-tag", { hasText: "Cover requested: Haeun Kim" })).toHaveCount(1);

    // the person asked signs in (same page, another dev login) and accepts
    await signInAs(page, "admin", rid);
    const banner = banners(page).filter({ hasText: "Minjae Lee asked Haeun Kim to cover: Thu Nov 12 09:00 – Fri Nov 13 09:00 KST" });
    await expect(banner).toHaveCount(1);
    await expect(banner).toContainText("Expires");
    await pressThrough(page, banner.getByRole("button", { name: "Accept" }));
    await expect(page.getByTestId("rot-notice")).toContainText("Accepted. Haeun Kim is on shift for Thu Nov 12 09:00 – Fri Nov 13 09:00 KST.");
    await expect(banners(page).filter({ hasText: "Minjae Lee asked Haeun Kim" })).toHaveCount(0);
    await expect(nov12().locator(".rt-tag", { hasText: "✓ Cover accepted: Haeun Kim" })).toHaveCount(1);
    await expect(nov12().locator(".rt-tag", { hasText: "Cover requested: Haeun Kim" })).toHaveCount(0);
  });

  test("operator (Minjae) declines Haeun's other request (Wed Nov 11) on the same desk: its banner goes", async ({ page }) => {
    await signInAs(page, "operator", "rot_e2e_ov_main");
    await expect(haeunsBanner(page)).toHaveCount(1);
    await pressThrough(page, haeunsBanner(page).getByRole("button", { name: "Decline" }));
    await expect(page.getByTestId("rot-notice")).toContainText("Declined. Nothing changes on the shifts.");
    await expect(haeunsBanner(page)).toHaveCount(0);
    await page.reload();
    await appReady(page);
    await expect(haeunsBanner(page)).toHaveCount(0);
  });
});
