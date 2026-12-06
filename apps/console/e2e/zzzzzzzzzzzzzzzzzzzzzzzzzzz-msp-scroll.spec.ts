// Settings › Integrations › MSP channel table: the same scroll area as the Users table (#258) — edge fades only when it overflows, on the
// overflowing side, never taking a click; the channel ID stays while the rest scrolls (opaque, so nothing shows through); focus shows a button whole.
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const signIn = async (page: Page) => {
  await page.goto(`/auth/dev-login?as=admin&next=${encodeURIComponent("/settings/integrations")}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const noPageScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const [w, h] of [[390, 844], [761, 1024], [1440, 900]] as const) {
  test.describe(`Settings › Integrations MSP scroll area at ${w}`, () => {
    test.use({ viewport: { width: w, height: h } });

    test("region semantics, fades only when it overflows, the ID stays, focus shows the button whole", async ({ page }) => {
      await signIn(page);
      // the two seeded channels fit at every desktop width: the narrow case forces the overflow (a longer table, as with more columns or longer text)
      if (w === 761) await page.addStyleTag({ content: ".mc-table { min-width: 1000px; }" });
      const region = page.locator(".mc-scroll");
      await expect(region).toHaveAttribute("role", "region");
      await expect(region).toHaveAttribute("aria-label", "MSP Slack channels list");
      await expect(region).toHaveAttribute("tabindex", "0");
      const m = await region.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
      expect(await noPageScroll(page)).toBeLessThanOrEqual(0);
      const fadeEnd = page.getByTestId("mc-fade-end");
      const fadeStart = page.getByTestId("mc-fade-start");

      if (w === 390) {
        // cards: nothing scrolls sideways and no fade
        expect(m.sw).toBeLessThanOrEqual(m.cw);
        await expect(fadeEnd).toHaveAttribute("data-on", "0");
        await expect(fadeStart).toHaveAttribute("data-on", "0");
        return;
      }
      const overflows = m.sw > m.cw;
      if (w === 761) expect(overflows).toBe(true);
      if (w === 1440) expect(overflows).toBe(false);
      await expect(fadeEnd).toHaveAttribute("data-on", overflows ? "1" : "0");
      await expect(fadeStart).toHaveAttribute("data-on", "0");
      if (!overflows) return;

      // the fades are drawn over the area but never take a click
      for (const f of [fadeStart, fadeEnd]) expect(await f.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");

      // the first button is focused by Tab: it is shown whole, inside the area (the end fade does not cover it)
      await region.focus();
      await page.keyboard.press("Tab");
      const fit = await page.evaluate(() => {
        const a = document.activeElement as HTMLElement;
        const r = a.getBoundingClientRect();
        const s = document.querySelector(".mc-scroll")!.getBoundingClientRect();
        return { tid: a.getAttribute("data-testid"), left: r.left - s.left, right: s.right - r.right };
      });
      expect(fit.tid).toBe("mc-test");
      expect(fit.left).toBeGreaterThanOrEqual(0);
      expect(fit.right).toBeGreaterThanOrEqual(24);

      // scrolled to the end: the start fade shows, the end fade goes, and the channel ID is still in view on an opaque cell
      await region.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
      await expect(fadeStart).toHaveAttribute("data-on", "1");
      await expect(fadeEnd).toHaveAttribute("data-on", "0");
      const nb = (await page.getByTestId("mc-id").first().boundingBox())!;
      const sb = (await region.boundingBox())!;
      expect(nb.x).toBeGreaterThanOrEqual(sb.x - 1);
      expect(nb.x + nb.width).toBeLessThanOrEqual(sb.x + sb.width);
      const bg = await page.locator("td.mc-c-id").first().evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, pos: getComputedStyle(el).position }));
      expect(bg.pos).toBe("sticky");
      expect(bg.bg).not.toMatch(/rgba\(.*, 0\)|transparent/);
      expect(await noPageScroll(page)).toBeLessThanOrEqual(0);
    });
  });
}
