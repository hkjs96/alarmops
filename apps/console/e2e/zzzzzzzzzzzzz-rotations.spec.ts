// Call order › Rotations (API-CONTRACT §8.3 `/rotations`, docs/ui/screens/oncall-rotations.md), on the default mock server.
// Runs after the other specs (the name sorts last): it changes MSP night desk (rot_night) and creates and deletes "E2E desk".
// rot_night starts as Haeun Kim, Junho Park, Jiwoo Han (1 = on shift now). The order of the tests matters: the tests that save are
// kept together and leave the order as noted. Page parts it reads (data-testid): rot-segment (the shared rotations), rot-order, rot-member
// (a person of the order, with Move … up / Move … down buttons), rot-preview-row, rot-next-shift, rot-save, rot-save-why, rot-result,
// rot-error, rot-reload, rot-why, rot-used-row (data-status, data-selected), rot-cust-row, rot-new, rot-new-name, rot-add-select, rot-add,
// rot-create, rot-create-error, rot-delete, rot-in-use, rot-affected, and [data-badge] (one member badge in a Customer rotations row).
import { test, expect, type Browser, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const signIn = async (page: Page, next: string, as = "admin") => {
  await page.goto(`/auth/dev-login?as=${as}&next=${encodeURIComponent(next)}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const PATH = "/call-order/rotations";
const noHScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
const dialog = (page: Page) => page.getByTestId("confirm-dialog");
const confirmBtn = (page: Page) => dialog(page).locator('button[data-role="confirm"]');
const members = (page: Page) => page.getByTestId("rot-member");
const order = async (page: Page) => (await members(page).allInnerTexts()).map((t) => t.split("\n")[0]!.replace(/\s*(on shift|now).*$/i, "").trim());
const edit = (page: Page) => page.getByRole("button", { name: "Edit members & order" });
/** moves the person in 2nd place one down, i.e. swaps 2 and 3 */
const swap23 = async (page: Page) => { await members(page).nth(1).getByRole("button", { name: /^Move .* down$/ }).click(); };
const terminatedRows = async (page: Page) => page.locator('[data-testid="rot-used-row"][data-status="TERMINATED"]').count();
const terminatedFree = async (page: Page) => page.locator('[data-testid="rot-used-row"]:not([data-status="TERMINATED"])').count();

test.describe("read-only for staff who are not admins", () => {
  for (const [as, who] of [["viewer", "Viewer"], ["operator", "Operator"]] as const) {
    test(`${as}: no write buttons, the reason, and the read areas`, async ({ page }) => {
      await signIn(page, PATH, as);
      for (const name of ["New shared rotation", "Edit members & order", "Delete"]) await expect(page.getByRole("button", { name })).toHaveCount(0);
      await expect(page.getByTestId("rot-why")).toContainText(`Changing a rotation needs the Admin role. You are signed in as ${who}.`);
      for (const h of ["Order", "Next shifts", "Used by", "Customer rotations"]) await expect(page.getByRole("heading", { name: h })).toBeVisible();
    });
  }
});

test.describe("a portal user", () => {
  test("Rotations and Templates are Not found; the Call order menu has neither link", async ({ page }) => {
    for (const p of ["/call-order/rotations", "/call-order/templates"]) {
      await signIn(page, p, "portal");
      await expect(page.getByText("Not found", { exact: false }).first()).toBeVisible();
      await expect(page.getByTestId("rot-order")).toHaveCount(0);
    }
    await signIn(page, "/c/mirae/call-order", "portal");
    const menu = page.getByRole("navigation");
    await expect(menu.getByRole("link", { name: "Rotations" })).toHaveCount(0);
    await expect(menu.getByRole("link", { name: "Templates" })).toHaveCount(0);
  });
});

test.describe("reading", () => {
  test("the tree's customer narrows Customer rotations; with none, both customer rotations show", async ({ page }) => {
    await signIn(page, PATH);
    await expect(page.getByTestId("rot-cust-row").filter({ hasText: "Hanbit on-call" })).toBeVisible();
    await expect(page.getByTestId("rot-cust-row").filter({ hasText: "Lumen on-call" })).toBeVisible();
    await signIn(page, `${PATH}?customer=hanbit`);
    await expect(page.getByTestId("rot-cust-row")).toHaveCount(1);
    await expect(page.getByTestId("rot-cust-row")).toContainText("Hanbit on-call");
    await expect(page.getByText("Lumen on-call")).toHaveCount(0);
    // Hanbit does not use MSP night desk: nothing in Used by is marked (the spec marks the tree's customer only where it is)
    expect(await page.getByTestId("rot-used-row").count()).toBeGreaterThan(0);
    await expect(page.locator('[data-testid="rot-used-row"][data-selected="true"]')).toHaveCount(0);
  });

  test("the tree's customer that uses MSP night desk marks only its row in Used by", async ({ page }) => {
    await signIn(page, `${PATH}?customer=mirae`);
    const marked = page.locator('[data-testid="rot-used-row"][data-selected="true"]');
    await expect(marked).toHaveCount(1);
    await expect(marked).toContainText("Mirae");
    expect(await page.getByTestId("rot-used-row").count()).toBeGreaterThan(1);
  });

  test("a viewer: Cover or swap and Swap with me are off (aria-disabled, focusable, the reason linked), and pressing sends nothing", async ({ page }) => {
    const sent: string[] = [];
    page.on("request", (r) => { if (r.method() !== "GET") sent.push(`${r.method()} ${r.url()}`); });
    await signIn(page, PATH, "viewer");
    const buttons = await page.getByRole("button", { name: /^(Cover or swap|Swap with me)$/ }).all();
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) {
      // an off request button stays in the tab order: aria-disabled, never the disabled attribute
      await expect(b).not.toHaveAttribute("disabled");
      await expect(b).toHaveAttribute("aria-disabled", "true");
      await b.focus();
      await expect(b).toBeFocused();
      const id = await b.getAttribute("aria-describedby");
      expect(id).toBeTruthy();
      await expect(page.locator(`[id="${id}"]`)).toContainText("needs the Operator role");
      // Playwright counts aria-disabled as not enabled and would wait: force the real press, which must do nothing
      await b.click({ force: true });
    }
    await expect(page.getByTestId("rot-req-form")).toHaveCount(0);
    expect(sent).toEqual([]);
  });

  test("an admin: Cover or swap and Swap with me are on, with no reason", async ({ page }) => {
    await signIn(page, PATH, "admin");
    const buttons = await page.getByRole("button", { name: /^(Cover or swap|Swap with me)$/ }).all();
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) {
      await expect(b).not.toHaveAttribute("disabled");
      await expect(b).not.toHaveAttribute("aria-disabled", "true");
      await expect(b).not.toHaveAttribute("aria-describedby");
    }
    await expect(page.getByTestId("rot-row-why")).toHaveCount(0);
  });

  test("390px: Customer rotations are cards, member badges wrap inside the card, nothing scrolls sideways", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await signIn(page, PATH);
    await noHScroll(page);
    const cards = page.getByTestId("rot-cust-row");
    await expect(cards.first()).toBeVisible();
    expect(await cards.count()).toBeGreaterThanOrEqual(2);
    // cards, not a table: no table rows and no header row are shown
    await expect(page.locator('tr[data-testid="rot-cust-row"], [data-testid="rot-cust-row"][role="row"]')).toHaveCount(0);
    await expect(page.getByRole("columnheader")).toHaveCount(0);
    for (const c of await cards.all()) {
      expect(await c.locator("[data-badge]").count(), "every card has member badges").toBeGreaterThan(0);
      const box = await c.boundingBox();
      expect(box!.width).toBeLessThanOrEqual(390);
      // every badge ends inside the card
      for (const b of await c.locator("[data-badge]").all()) {
        const bb = await b.boundingBox();
        expect(bb!.x + bb!.width).toBeLessThanOrEqual(box!.x + box!.width + 1);
      }
      expect(await c.evaluate((n) => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(0);
    }
  });

  test("390px: edit, the preview and the confirmation work; Esc leaves nothing saved", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await signIn(page, PATH);
    const before = await order(page);
    await edit(page).click();
    await noHScroll(page);
    await swap23(page);
    await expect(page.getByTestId("rot-next-shift")).toBeVisible();
    await noHScroll(page);
    const save = page.getByTestId("rot-save");
    expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await save.click();
    await expect(dialog(page)).toBeVisible();
    await noHScroll(page);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await page.reload();
    await appReady(page);
    expect(await order(page)).toEqual(before);
  });

  test("dark colour scheme: text of the Rotations screen reaches 4.5:1, reading and editing", async ({ browser }) => {
    const ctx = await browser.newContext({ colorScheme: "dark", viewport: { width: 1440, height: 900 }, baseURL: test.info().project.use.baseURL });
    const page = await ctx.newPage();
    const measure = () => page.evaluate(() => {
      const parse = (c: string): [number, number, number, number] => { const m = c.match(/[\d.]+/g)!.map(Number); return [m[0]!, m[1]!, m[2]!, m[3] ?? 1]; };
      const lin = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
      const lum = (r: number, g: number, b: number) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
      const bgOf = (el: Element): [number, number, number] => {
        let n: Element | null = el; let acc: [number, number, number] = [255, 255, 255];
        const stack: [number, number, number, number][] = [];
        while (n) { const c = parse(getComputedStyle(n).backgroundColor); if (c[3] > 0) stack.push(c); if (c[3] === 1) break; n = n.parentElement; }
        for (const c of stack.reverse()) acc = [0, 1, 2].map((i) => c[i]! * c[3] + acc[i]! * (1 - c[3])) as [number, number, number];
        return acc;
      };
      let min = 21; let worst = ""; let seen = 0;
      for (const el of Array.from(document.querySelectorAll("main *, .shell-main *"))) {
        const own = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent!.trim());
        const cs = getComputedStyle(el);
        if (!own || cs.visibility === "hidden" || cs.display === "none" || (el as HTMLElement).offsetParent === null) continue;
        if ((el as HTMLButtonElement).disabled) continue; // disabled controls are exempt from WCAG 1.4.3
        seen++;
        const fg = parse(cs.color); const bg = bgOf(el);
        const f = [0, 1, 2].map((i) => fg[i]! * fg[3] + bg[i]! * (1 - fg[3])) as [number, number, number];
        const [a, b] = [lum(...f), lum(...bg)];
        const r = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        if (r < min) { min = r; worst = `${el.tagName}.${el.className} "${el.textContent!.trim().slice(0, 30)}"`; }
      }
      return { min, worst, seen };
    });
    await page.goto(`/auth/dev-login?next=${encodeURIComponent(PATH)}`, { waitUntil: "networkidle" });
    await appReady(page);
    expect(await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(true);
    let r = await measure();
    expect(r.seen).toBeGreaterThan(20);
    expect(r.min, `reading, worst: ${r.worst}`).toBeGreaterThanOrEqual(4.5);
    await edit(page).click();
    await swap23(page);
    await expect(page.getByTestId("rot-next-shift")).toBeVisible();
    r = await measure();
    expect(r.min, `editing with a preview, worst: ${r.worst}`).toBeGreaterThanOrEqual(4.5);
    await ctx.close();
  });
});

test.describe("delete", () => {
  test("a rotation that call orders use cannot be deleted: the customers and steps are listed, the rotation stays", async ({ page }) => {
    await signIn(page, PATH);
    const before = await order(page);
    await page.getByRole("button", { name: "Delete" }).click();
    if (await dialog(page).count()) await confirmBtn(page).click();
    const inUse = page.getByTestId("rot-in-use");
    await expect(inUse).toBeVisible();
    await expect(inUse).toContainText("Mirae Pay");
    await expect(inUse).toContainText(/step 1/i);
    await page.reload();
    await appReady(page);
    await expect(page.getByTestId("rot-segment")).toContainText("MSP night desk");
    expect(await order(page)).toEqual(before);
  });
});

test.describe("saving a change that reaches many customers", () => {
  test("setup: rot_night has a TERMINATED customer in Used by, so N below cannot be the whole usage", async ({ page }) => {
    await signIn(page, PATH);
    if ((await terminatedRows(page)) === 0) {
      // the default mock has no terminated customer on rot_night; terminate Ara Games (nothing else in the suite owns it)
      await signIn(page, "/customers/ara");
      await page.getByTestId("cs-change").click();
      await page.getByTestId("cs-terminate").click();
      await page.getByTestId("cs-reason").fill("Contract ended");
      await page.getByTestId("cs-confirm-name").fill("Ara Games");
      await confirmBtn(page).click();
      await expect(page.getByTestId("customer-status")).toHaveAttribute("data-status", "TERMINATED");
      await signIn(page, PATH);
    }
    expect(await terminatedRows(page)).toBeGreaterThan(0);
  });

  test("swap 2 and 3: the customers and Next before → after first, one confirmation, then the result and the new order", async ({ page }) => {
    await signIn(page, PATH);
    expect(await order(page)).toEqual(["Haeun Kim", "Junho Park", "Jiwoo Han"]);
    await edit(page).click();
    await expect(page.getByTestId("rot-save")).toBeDisabled();
    await expect(page.getByTestId("rot-save-why")).toHaveText("Nothing has changed yet.");
    await swap23(page);
    await expect(page.getByTestId("rot-next-shift")).toHaveText("Junho Park → Jiwoo Han");
    await expect(page.getByTestId("rot-preview-row").first()).toContainText("Kept");
    const n = await terminatedFree(page);
    expect(n).toBeGreaterThan(0);
    const total = await page.getByTestId("rot-used-row").count();
    expect(n, "a TERMINATED customer is in Used by but not in N").toBeLessThan(total);
    await expect(page.getByTestId("rot-affected")).toContainText("Mirae Pay");
    const save = page.getByTestId("rot-save");
    await expect(save).toBeEnabled();
    await expect(save).toHaveText(`Save rotation for ${n} customers`);
    await expect(save).not.toHaveText(`Save rotation for ${total} customers`);
    await save.click();
    await expect(dialog(page)).toHaveCount(1);
    await confirmBtn(page).click();
    await expect(page.getByTestId("rot-result")).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => order(page)).toEqual(["Haeun Kim", "Jiwoo Han", "Junho Park"]);
    await expect(page.getByTestId("rot-error")).toHaveCount(0);
  });

  test("the next change on the same page, with no Reload: preview and save succeed, no VERSION_CONFLICT", async ({ page }) => {
    await signIn(page, PATH);
    expect(await order(page)).toEqual(["Haeun Kim", "Jiwoo Han", "Junho Park"]);
    await edit(page).click();
    await swap23(page);
    await page.waitForTimeout(700); // the same-spot guard swallows a press within 600 ms of the one before at the same spot
    await page.getByTestId("rot-save").click();
    await page.waitForTimeout(700);
    await confirmBtn(page).click();
    await expect(page.getByTestId("rot-result")).toBeVisible();
    await expect.poll(() => order(page)).toEqual(["Haeun Kim", "Junho Park", "Jiwoo Han"]);
    // and once more without leaving the page
    await edit(page).click();
    await swap23(page);
    await expect(page.getByTestId("rot-save")).toBeEnabled();
    await expect(page.getByText(/Someone else changed this/)).toHaveCount(0);
    await page.waitForTimeout(700); // the same-spot guard swallows a press within 600 ms of the one before at the same spot
    await page.getByTestId("rot-save").click();
    await page.waitForTimeout(700);
    await confirmBtn(page).click();
    await expect(page.getByTestId("rot-result")).toBeVisible();
    await expect(page.getByText(/Someone else changed this/)).toHaveCount(0);
    await expect.poll(() => order(page)).toEqual(["Haeun Kim", "Jiwoo Han", "Junho Park"]);
    // back to the first order for the tests that follow: Haeun, Junho, Jiwoo
    await edit(page).click();
    await swap23(page);
    await expect(page.getByTestId("rot-save")).toBeEnabled();
    await page.waitForTimeout(700); // the same-spot guard swallows a press within 600 ms of the one before at the same spot
    await page.getByTestId("rot-save").click();
    await page.waitForTimeout(700);
    await confirmBtn(page).click();
    await expect(page.getByTestId("rot-result")).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => order(page)).toEqual(["Haeun Kim", "Junho Park", "Jiwoo Han"]);
  });

  test("two pages: A starts editing, B saves, A changes again and tries to save: it is refused with Reload, and Reload shows B's order", async ({ browser }) => {
    const open = async (b: Browser) => { const p = await (await b.newContext({ baseURL: test.info().project.use.baseURL })).newPage(); await signIn(p, PATH); return p; };
    const a = await open(browser);
    const b = await open(browser);
    await edit(a).click();
    await swap23(a);
    await expect(a.getByTestId("rot-next-shift")).toBeVisible();
    // B saves first
    await edit(b).click();
    await swap23(b);
    await b.getByTestId("rot-save").click();
    await confirmBtn(b).click();
    await expect(b.getByTestId("rot-result")).toBeVisible();
    // A changes again after that and looks at it again
    await a.getByTestId("rot-member").nth(1).getByRole("button", { name: /^Move .* down$/ }).click();
    await expect(a.getByTestId("rot-error")).toContainText(/Someone else changed this/);
    await expect(a.getByTestId("rot-save")).toBeDisabled();
    await expect(a.getByTestId("rot-reload")).toBeVisible();
    await a.getByTestId("rot-reload").click();
    await appReady(a);
    await expect.poll(() => order(a)).toEqual(["Haeun Kim", "Jiwoo Han", "Junho Park"]);
    await expect(a.getByTestId("rot-error")).toHaveCount(0);
    await a.context().close(); await b.context().close();
  });

  test("keyboard only: Edit, the move buttons, Save and the confirmation; Esc on the confirmation saves nothing", async ({ page }) => {
    await signIn(page, PATH);
    const before = await order(page);
    expect(before).toEqual(["Haeun Kim", "Jiwoo Han", "Junho Park"]);
    await edit(page).focus();
    await page.keyboard.press("Enter");
    // move the person in 3rd place up: the buttons are reached and pressed with the keyboard
    const up = members(page).nth(2).getByRole("button", { name: /^Move .* up$/ });
    await up.focus();
    await expect(up).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("rot-next-shift")).toBeVisible();
    const save = page.getByTestId("rot-save");
    await save.focus();
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeVisible();
    // focus is inside the dialog
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="confirm-dialog"]'))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await page.reload();
    await appReady(page);
    expect(await order(page)).toEqual(before);
    // again, and this time confirmed with the keyboard
    await edit(page).focus();
    await page.keyboard.press("Enter");
    await members(page).nth(2).getByRole("button", { name: /^Move .* up$/ }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("rot-save")).toBeEnabled();
    await page.getByTestId("rot-save").focus();
    await page.keyboard.press("Enter");
    await confirmBtn(page).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("rot-result")).toBeVisible();
    await expect.poll(() => order(page)).toEqual(["Haeun Kim", "Junho Park", "Jiwoo Han"]);
  });
});

test.describe("a new shared rotation", () => {
  test("E2E desk: created and shown; the same name again is refused; deleted and gone", async ({ page }) => {
    await signIn(page, PATH);
    const create = async () => {
      await page.getByRole("button", { name: "New shared rotation" }).click();
      await page.getByTestId("rot-new-name").fill("E2E desk");
      await page.getByTestId("rot-add-select").selectOption({ index: 1 });
      await page.getByTestId("rot-add").click();
      await page.getByTestId("rot-create").click();
    };
    await create();
    await expect(page.getByTestId("rot-segment")).toContainText("E2E desk");
    await create();
    await expect(page.getByTestId("rot-create-error")).toContainText("Choose a different name.");
    // leave the form, open E2E desk and delete it
    await page.keyboard.press("Escape");
    await page.getByTestId("rot-segment").getByText("E2E desk", { exact: true }).click();
    await page.getByRole("button", { name: "Delete" }).click();
    await expect(dialog(page)).toBeVisible();
    await confirmBtn(page).click();
    await expect(page.getByTestId("rot-segment")).not.toContainText("E2E desk");
  });
});

// Cover and swap requests (API-CONTRACT §8.3 `/rotations/{id}/overrides…`, D-41 exception). Runs last in this file: it leaves rot_night's order alone.
// Personas (mock, apps/console/src/lib/auth/session.ts + mock-api.ts MOCK_USERS): `admin` is Haeun Kim (ADMIN, ct_haeun), who holds rot_night shifts;
// `operator` is Minjae Lee (OPERATOR, ct_minjae): not a member of rot_night, but he holds Fri Nov 13 09:00 – Sat Nov 14 09:00 KST as an accepted
// cover (ov_fx_accepted), and Haeun's PENDING request asks him to cover her whole shift of Wed Nov 11 09:00 – Thu Nov 12 09:00 KST (ov_fx_pending);
// `admin2` is Junho Park (ADMIN, ct_junho); `viewer` is Sora Yoon (VIEWER). The mock clock is Sun Nov 8 18:16 UTC (Mon Nov 9 03:16 KST).
// Minjae's only shift on this server is the accepted cover, and a request over a range an ACCEPTED request already covers is 409 OVERRIDE_OVERLAP
// (contract), so the full OPERATOR ask → accept flow runs on the blocked-saves server (rotations-blocked-saves.spec.ts, rot_e2e_ov_main), where he
// holds shifts of his own. Page parts it reads (data-testid): rot-shift-row (a row, with its `.rt-tag` tags), rot-row-why, rot-banner (a PENDING
// request, with Accept and Decline buttons), rot-req-form, rot-req-submit, rot-req-error, rot-req-from, rot-notice. Labels: To, Reason.
// A confirmation dialog may follow Send, Accept and Decline.
test.describe("cover and swap requests", () => {
  const rows = (page: Page) => page.getByTestId("rot-shift-row");
  const banners = (page: Page) => page.getByTestId("rot-banner");
  /** the row of Minjae's accepted cover: Fri Nov 13 09:00 – Sat Nov 14 09:00 KST */
  const nov13 = (page: Page) => rows(page).filter({ hasText: "Fri Nov 13 09:00 – Sat Nov 14 09:00 KST" });
  /** what the rows say about who is on and the tags, without an open form */
  const rowFacts = async (page: Page) => page.locator('[data-testid="rot-shift-row"] .rt-sw').allInnerTexts();
  /** presses; if a confirmation comes up, waits out the same-spot guard (600 ms or 24 px) and confirms */
  const pressThrough = async (page: Page, button: ReturnType<Page["locator"]>) => {
    await button.click();
    if (await dialog(page).count()) {
      await page.waitForTimeout(700); // the same-spot guard swallows a press within 600 ms of the one before at the same spot
      await confirmBtn(page).click();
      await expect(dialog(page)).toHaveCount(0);
    }
  };

  test("operator (Minjae) holds Fri Nov 13 by an accepted cover: that row has Cover or swap, on, with him as the one giving it up", async ({ page }) => {
    await signIn(page, PATH, "operator");
    await expect(nov13(page)).toHaveCount(1);
    await expect(nov13(page).locator(".rt-tag", { hasText: "✓ Cover accepted: Minjae Lee" })).toHaveCount(1);
    const cover = nov13(page).getByRole("button", { name: "Cover or swap" });
    await expect(cover).toBeVisible();
    await expect(cover).not.toHaveAttribute("aria-disabled", "true");
    await cover.click();
    await expect(page.getByTestId("rot-req-from")).toHaveText("Minjae Lee (you)");
  });

  test("operator (Minjae) asks to pass on his accepted cover: the server answers OVERRIDE_OVERLAP, the form says so, nothing changes", async ({ page }) => {
    await signIn(page, PATH, "operator");
    const before = await rowFacts(page);
    await nov13(page).getByRole("button", { name: "Cover or swap" }).click();
    const form = page.getByTestId("rot-req-form");
    await form.getByLabel("To").selectOption({ label: "Junho Park" });
    await form.getByLabel("Reason").fill("E2E: dentist");
    await pressThrough(page, page.getByTestId("rot-req-submit"));
    await expect(page.getByTestId("rot-req-error")).toHaveText("Another accepted request already covers part of this time. Nothing was changed.");
    expect(await rowFacts(page)).toEqual(before);
    await page.reload();
    await appReady(page);
    expect(await rowFacts(page)).toEqual(before);
    await expect(page.locator('[data-testid="rot-shift-row"] .rt-tag', { hasText: "Cover requested: Junho Park" })).toHaveCount(0);
  });

  test("operator (Minjae), the person asked, declines Haeun's request for Wed Nov 11: its banner goes and the row says no more of it", async ({ page }) => {
    await signIn(page, PATH, "operator");
    // spoken to: the person asked who is not an admin
    const banner = banners(page).filter({ hasText: "Haeun Kim asks you to cover: Wed Nov 11 09:00 – Thu Nov 12 09:00 KST" });
    await expect(banner).toHaveCount(1);
    await expect(banner).toContainText("Expires");
    await expect(page.locator('[data-testid="rot-shift-row"] .rt-tag', { hasText: "Cover requested: Minjae Lee" })).toHaveCount(1);
    await pressThrough(page, banner.getByRole("button", { name: "Decline" }));
    await expect(page.getByTestId("rot-notice")).toContainText("Declined. Nothing changes on the shifts.");
    await expect(banners(page)).toHaveCount(0);
    await expect(page.locator('[data-testid="rot-shift-row"] .rt-tag', { hasText: "requested: Minjae Lee" })).toHaveCount(0);
    await page.reload();
    await appReady(page);
    await expect(banners(page)).toHaveCount(0);
    // the accepted cover of Fri Nov 13 is not touched by the decline
    await expect(nov13(page).locator(".rt-tag", { hasText: "✓ Cover accepted: Minjae Lee" })).toHaveCount(1);
  });

  test("a viewer: the request buttons are aria-disabled, take focus with Tab, and say why in their row", async ({ page }) => {
    await signIn(page, PATH, "viewer");
    const first = rows(page).first().getByRole("button", { name: /^(Cover or swap|Swap with me)$/ });
    await expect(first).toHaveAttribute("aria-disabled", "true");
    await expect(rows(page).first().getByTestId("rot-row-why")).toContainText("needs the Operator role. You are signed in as Viewer.");
    for (let i = 0; i < 80 && !(await first.evaluate((n) => n === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(first).toBeFocused();
    await expect(page.getByText("Cover and swap come in a later update.")).toHaveCount(0);
  });

  test("an operator: Cover or swap only on the row he holds (Fri Nov 13, the accepted cover), Swap with me on the others, one button a row", async ({ page }) => {
    // before ov_fx_accepted Minjae held no rot_night shift and this said "never Cover or swap"; the fixture now has him on shift ahead
    await signIn(page, PATH, "operator");
    await expect(page.getByRole("button", { name: "Swap with me" }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Cover or swap" })).toHaveCount(1);
    await expect(nov13(page).getByRole("button", { name: "Cover or swap" })).toHaveCount(1);
    for (const row of await rows(page).all()) await expect(row.getByRole("button", { name: /^(Cover or swap|Swap with me)$/ })).toHaveCount(1);
  });

  test("390px: nothing scrolls sideways with a form open, and the buttons are 44px tall", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await signIn(page, PATH, "admin");
    await noHScroll(page);
    const cover = page.getByRole("button", { name: "Cover or swap" }).first();
    expect((await cover.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await cover.click();
    await expect(page.getByTestId("rot-req-form")).toBeVisible();
    await noHScroll(page);
  });
});
