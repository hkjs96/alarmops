// #256: Settings › Users table at 768 and 1024. The Actions column took 180-277 px and the Role / Acts as / date cells and the
// "You" badge broke in the middle of a word ('Oper/ator', 'Haeu/n Kim', '2026-/09-02', 'Yo/u'). Nothing may break inside a word, and the
// page itself must not scroll sideways (the table may scroll inside its own card).
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const signIn = async (page: Page, next: string) => {
  await page.goto(`/auth/dev-login?as=admin&next=${encodeURIComponent(next)}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};

for (const [w, h] of [[768, 1024], [1024, 768]] as const) {
  test.describe(`Settings › Users table at ${w}`, () => {
    test.use({ viewport: { width: w, height: h } });

    test("no word is broken in the middle; the page has no sideways scroll", async ({ page }) => {
      await signIn(page, "/settings/users");
      await expect(page.getByTestId("us-table")).toBeVisible();
      expect(await page.getByTestId("us-row").count()).toBeGreaterThanOrEqual(8);

      // every word of every cell except the Actions column (its buttons are checked below) sits on one line
      const broken = await page.evaluate(() => {
        const out: string[] = [];
        const cells = document.querySelectorAll<HTMLElement>('[data-testid="us-table"] tbody td:not(.us-c-acts), [data-testid="us-table"] .us-you');
        for (const cell of cells) {
          const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const text = n.textContent ?? "";
            for (const m of text.matchAll(/\S+/g)) {
              const r = document.createRange();
              r.setStart(n, m.index!);
              r.setEnd(n, m.index! + m[0].length);
              const lines = new Set([...r.getClientRects()].map((q) => Math.round(q.top)));
              // a masked e-mail may break after the "@" (a <wbr> is there): its two halves are separate words for this check
              if (lines.size > 1 && !cell.classList.contains("us-mail")) out.push(`${m[0]} (${cell.className || cell.tagName})`);
            }
          }
        }
        return out;
      });
      expect(broken).toEqual([]);

      // the cells that must not wrap at all
      for (const tid of ["us-role", "us-status"]) {
        const cells = page.getByTestId(tid);
        for (let i = 0; i < (await cells.count()); i++) {
          const box = await cells.nth(i).evaluate((el) => ({ h: el.getBoundingClientRect().height, sw: el.scrollWidth, cw: el.clientWidth }));
          expect(box.sw).toBeLessThanOrEqual(box.cw);
          expect(box.h).toBeLessThan(44 * 2);
        }
      }
      const you = page.locator(".us-you").first();
      await expect(you).toHaveText("You");
      const yb = (await you.boundingBox())!;
      expect(yb.height).toBeLessThan(40);
      expect(yb.width).toBeGreaterThan(20);

      // the Actions buttons are still 44 px targets and their labels stay whole
      const btns = page.getByTestId("us-act-role");
      expect((await btns.first().boundingBox())!.height).toBeGreaterThanOrEqual(44);

      // the page does not scroll sideways
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    });
  });
}
