// Issue #241: the sub-tab strip at phone widths. The current tab is in view on load, an edge fade says which side has more tabs
// (only when the strip really overflows), and a focused tab is scrolled fully into view. No fade covers a click or the page overflows.
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const signIn = async (page: Page, next: string, width = 390) => {
  await page.setViewportSize({ width, height: 800 });
  await page.goto(`/auth/dev-login?as=admin&next=${encodeURIComponent(next)}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const STRIP = 'nav[aria-label="Settings sections"]';
const strip = (page: Page) => page.locator(STRIP);
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const fade = (page: Page, side: "start" | "end") => page.getByTestId(`tabs-fade-${side}`).first();
const opacity = (page: Page, side: "start" | "end") => fade(page, side).evaluate((e) => Number(getComputedStyle(e).opacity));
/** how far (px) the element sticks out of the strip's box; <= 0.5 means fully inside */
const outside = (page: Page, sel: string) =>
  page.evaluate(([nav, s]) => {
    const n = document.querySelector(nav!)!.getBoundingClientRect();
    const r = document.querySelector(s!)!.getBoundingClientRect();
    return Math.max(n.left - r.left, r.right - n.right);
  }, [STRIP, sel]);

test.describe("Settings sub-tabs at 390px", () => {
  test("the active Audit log tab is fully inside the strip on load", async ({ page }) => {
    await signIn(page, "/settings/audit-log");
    await expect(strip(page).locator('[aria-current="page"]')).toHaveText("Audit log");
    expect(await outside(page, `${STRIP} [aria-current="page"]`)).toBeLessThanOrEqual(0.5);
  });

  test("a fade shows on the right while tabs are hidden there, on the left after scrolling to the end", async ({ page }) => {
    await signIn(page, "/settings/msp-defaults");
    const overflow = await strip(page).evaluate((n) => n.scrollWidth - n.clientWidth);
    expect(overflow).toBeGreaterThan(0);
    await expect.poll(() => opacity(page, "end")).toBe(1);
    expect(await opacity(page, "start")).toBe(0);
    await strip(page).evaluate((n) => { n.scrollLeft = n.scrollWidth; });
    await expect.poll(() => opacity(page, "start")).toBe(1);
    expect(await opacity(page, "end")).toBe(0);
  });

  test("the fades let clicks through", async ({ page }) => {
    await signIn(page, "/settings/msp-defaults");
    for (const side of ["start", "end"] as const) expect(await fade(page, side).evaluate((e) => getComputedStyle(e).pointerEvents)).toBe("none");
  });

  test("the fade works in dark mode too", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await signIn(page, "/settings/msp-defaults");
    await expect.poll(() => opacity(page, "end")).toBe(1);
    expect(await fade(page, "end").evaluate((e) => getComputedStyle(e).backgroundImage)).toContain("gradient");
  });

  test("Tab onto a partly hidden tab scrolls it fully into view", async ({ page }) => {
    await signIn(page, "/settings/msp-defaults");
    await strip(page).evaluate((n) => { n.scrollLeft = 0; });
    await strip(page).getByRole("link", { name: "MSP defaults" }).focus();
    let reached = false;
    for (let i = 0; i < 6 && !reached; i++) {
      await page.keyboard.press("Tab");
      reached = await page.evaluate(() => document.activeElement?.textContent === "Audit log");
      expect(await outside(page, `${STRIP} a:focus`)).toBeLessThanOrEqual(0.5);
    }
    expect(reached).toBe(true);
  });

  test("no sideways scroll of the page", async ({ page }) => {
    for (const p of ["/settings/audit-log", "/settings/audit-log?view=links", "/settings/msp-defaults", "/monitoring"]) {
      await signIn(page, p);
      expect(await sideways(page), p).toBe(0);
    }
  });
});

test("no fade where the strip does not overflow (1024px)", async ({ page }) => {
  await signIn(page, "/settings/msp-defaults", 1024);
  expect(await strip(page).evaluate((n) => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(0);
  for (const side of ["start", "end"] as const) expect(await opacity(page, side)).toBe(0);
});
