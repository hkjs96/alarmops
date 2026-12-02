// Console layout defects (issue #239): top bar items never overlap from 390 to 1440px; the Type cell of the reveals table keeps
// "Emergency" on one line; the filter buttons that wrap to their own line sit one row gap (8px) under the fields, no 20px hole.
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const signIn = async (page: Page, next: string) => {
  await page.goto(`/auth/dev-login?as=admin&next=${encodeURIComponent(next)}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const AUDIT = "/settings/audit-log";
const LINKS = `${AUDIT}?view=links`;
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe("Top bar items do not overlap", () => {
  for (const width of [390, 768, 900, 1024, 1100, 1280, 1440]) {
    test(`${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await signIn(page, LINKS);
      await expect(page.getByTestId("digest-badge")).toBeVisible();
      const boxes = await page.locator("header.top").evaluate((h) => {
        const out: { name: string; left: number; right: number; top: number; bottom: number }[] = [];
        const add = (e: Element, name: string) => {
          const r = e.getBoundingClientRect();
          if (r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden") out.push({ name, left: r.left, right: r.right, top: r.top, bottom: r.bottom });
        };
        // a menu link scrolled out of the (scrollable) menu is not on screen: only its visible part counts
        const navEl = h.querySelector(".nav")!;
        const nav = navEl.getBoundingClientRect();
        const clips = ["auto", "scroll", "hidden"].includes(getComputedStyle(navEl).overflowX);
        for (const a of h.querySelectorAll(".nav a")) {
          const r = a.getBoundingClientRect();
          const l = clips ? Math.max(r.left, nav.left) : r.left, rt = clips ? Math.min(r.right, nav.right) : r.right;
          if (rt - l > 0) out.push({ name: `nav:${a.textContent}`, left: l, right: rt, top: r.top, bottom: r.bottom });
        }
        const right = h.querySelector(".top-r");
        for (const c of right ? [...right.children] : []) add(c, `right:${(c as HTMLElement).dataset.testid ?? c.className ?? c.tagName}`);
        const logo = h.querySelector(".logo");
        if (logo) add(logo, "logo");
        return out;
      });
      expect(boxes.length).toBeGreaterThan(3);
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!, b = boxes[j]!;
        const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
        expect(overlap, `${a.name} [${a.left}-${a.right}] overlaps ${b.name} [${b.left}-${b.right}] at ${width}px`).toBe(false);
      }
      // the badge keeps its accessible name and a 44px target
      const badge = page.getByTestId("digest-badge");
      await expect(badge).toHaveAttribute("aria-label", /^Business-hours summary: \d+$/);
      expect((await badge.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
    });
  }
});

test("Audit log reveals: the Type cell keeps Emergency on one line at 1280px", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, `${AUDIT}?mode=EMERGENCY&range=30d`);
  const modes = page.getByTestId("rr-row-mode");
  await expect(modes.first()).toBeVisible();
  const n = await modes.count();
  expect(n).toBeGreaterThan(0);
  for (let i = 0; i < n; i++) {
    const m = await modes.nth(i).evaluate((e) => {
      const range = document.createRange();
      range.selectNodeContents(e.lastChild!); // the word itself, not the shape mark before it
      const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
      return { lines: lines.size, text: e.textContent };
    });
    expect(m.lines, `"${m.text}" breaks inside the word`).toBe(1);
  }
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

test("Audit log reveals: no sideways scroll at 390px with rows", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, `${AUDIT}?mode=EMERGENCY&range=30d`);
  await expect(page.getByTestId("rr-row-mode").first()).toBeVisible();
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

// When the Apply / Clear group wraps to its own line, it sits one row gap (8px) under the tallest box above it.
const WRAP = [
  { name: "links at 1024px", width: 1024, url: `${LINKS}&action=LINK`, form: "ul-filters", apply: "ul-apply" },
  { name: "reveals, Custom period at 1280px", width: 1280, url: `${AUDIT}?mode=ALL&range=custom&from=2020-01-01&to=2020-01-02`, form: "reveal-filters", apply: "rr-apply" },
];
for (const c of WRAP) {
  test(`Audit log filter buttons wrapped: no empty gap, ${c.name}`, async ({ page }) => {
    await page.setViewportSize({ width: c.width, height: 900 });
    await signIn(page, c.url);
    await expect(page.getByTestId(c.apply)).toBeVisible();
    const m = await page.getByTestId(c.form).evaluate((f, id) => {
      const actions = f.querySelector(".rr-actions")!.getBoundingClientRect();
      const first = f.querySelector("label")!.getBoundingClientRect();
      let above = -Infinity;
      for (const ch of f.children) {
        if (ch.classList.contains("rr-actions") || (ch as HTMLElement).offsetParent === null) continue;
        const r = ch.getBoundingClientRect();
        if (r.height > 0 && r.bottom <= actions.top + 1) above = Math.max(above, r.bottom);
      }
      const btn = f.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
      return { wrapped: btn.top > first.top + 30, gap: btn.top - above };
    }, c.apply);
    expect(m.wrapped, "the buttons are expected on their own line here").toBe(true);
    expect(Math.abs(m.gap - 8), `gap ${m.gap}px`).toBeLessThanOrEqual(1);
  });
}

for (const u of [{ n: "links", url: `${LINKS}&action=LINK` }, { n: "reveals, Custom", url: `${AUDIT}?mode=ALL&range=custom&from=2020-01-01&to=2020-01-02` }]) {
  test(`No sideways scroll at 390px, ${u.n}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, u.url);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
  });
}
