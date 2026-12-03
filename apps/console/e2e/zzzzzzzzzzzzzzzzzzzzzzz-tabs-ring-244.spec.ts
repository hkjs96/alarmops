// PR #244 (qa-ux P1): the focus ring of a tab in the scrolling TabStrip must be fully visible: all four edges of the ring lie inside
// the strip's clip box (overflow-x: auto clips the other axis too).
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const STRIP = 'nav[aria-label="Settings sections"]';

const ringInside = (page: Page) =>
  page.evaluate((sel) => {
    const nav = document.querySelector(sel)!;
    const el = document.activeElement as HTMLElement;
    const cs = getComputedStyle(el);
    const w = parseFloat(cs.outlineWidth) || 0, off = parseFloat(cs.outlineOffset) || 0;
    const grow = cs.outlineStyle === "none" ? 0 : w + off; // negative offset: the ring is drawn inside the tab
    const r = el.getBoundingClientRect(), c = nav.getBoundingClientRect();
    // the clip box is the padding box of the scroller
    const cl = c.left + nav.clientLeft, ct = c.top + nav.clientTop, cr = cl + nav.clientWidth, cb = ct + nav.clientHeight;
    return {
      style: cs.outlineStyle, w, off, tab: nav.contains(el),
      left: r.left - grow - cl, top: r.top - grow - ct, right: cr - (r.right + grow), bottom: cb - (r.bottom + grow),
    };
  }, STRIP);

for (const width of [390, 1440]) {
  test(`keyboard focus ring of a settings tab is not clipped at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/auth/dev-login?as=admin&next=${encodeURIComponent("/settings/msp-defaults")}`);
    await page.waitForLoadState("networkidle");
    await appReady(page);
    const tabs = page.locator(`${STRIP} a`);
    expect(await tabs.count()).toBeGreaterThan(2);
    // reach the strip with the keyboard so :focus-visible applies, then step through the first tabs
    await tabs.first().focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    for (let i = 0; i < 3; i++) {
      const m = await ringInside(page);
      expect(m.tab).toBe(true);
      expect(m.style).not.toBe("none");
      expect(m.w).toBeGreaterThanOrEqual(2);
      for (const side of ["left", "top", "right", "bottom"] as const) expect(m[side], `${side} edge of the ring at tab ${i}`).toBeGreaterThanOrEqual(-0.5);
      await page.keyboard.press("Tab");
    }
  });
}
