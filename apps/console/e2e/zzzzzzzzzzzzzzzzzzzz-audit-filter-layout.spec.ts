// Settings › Audit log, filter row layout (issue #237): every field's input starts on one line even when the Contact box has its hint,
// the Apply / Clear buttons are as tall as the inputs, and nothing scrolls sideways at 390px.
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const signIn = async (page: Page, next: string) => {
  await page.goto(`/auth/dev-login?as=admin&next=${encodeURIComponent(next)}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const AUDIT = "/settings/audit-log";
const TABS = [
  { name: "reveals, hint shown", url: `${AUDIT}?mode=EMERGENCY&range=30d`, form: "reveal-filters", apply: "rr-apply", clear: "rr-clear", hint: true },
  { name: "reveals, Customer picked", url: `${AUDIT}?mode=ALL&range=30d&customer=hanbit`, form: "reveal-filters", apply: "rr-apply", clear: "rr-clear", hint: false },
  { name: "links", url: `${AUDIT}?view=links&action=LINK`, form: "ul-filters", apply: "ul-apply", clear: "ul-clear", hint: false },
];

for (const tab of TABS) {
  test.describe(`Audit log filter row, ${tab.name}`, () => {
    test("1280px: inputs share one top, buttons are as tall as inputs", async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await signIn(page, tab.url);
      const form = page.getByTestId(tab.form);
      await expect(page.getByTestId(tab.apply)).toBeVisible();
      await expect(page.getByTestId(tab.clear)).toBeVisible();
      if (tab.hint) await expect(page.getByTestId("cb-hint")).toBeVisible();
      const m = await form.evaluate((f, ids) => {
        const box = (e: Element) => { const r = e.getBoundingClientRect(); return { top: r.top, h: r.height }; };
        const visible = (e: Element) => (e as HTMLElement).offsetParent !== null;
        const inputs = [...f.querySelectorAll("input:not([type=hidden]), select")].filter(visible).map(box);
        const labels = [...f.querySelectorAll("label")].filter(visible).map((l) => box(l).top);
        const btn = (id: string) => { const e = f.querySelector(`[data-testid="${id}"]`); return e ? box(e) : null; };
        return { inputs, labels, apply: btn(ids[0]!)!, clear: btn(ids[1]!)! };
      }, [tab.apply, tab.clear]);
      expect(m.inputs.length).toBeGreaterThan(3);
      const t0 = m.inputs[0]!.top;
      for (const i of m.inputs) { expect(Math.abs(i.top - t0)).toBeLessThanOrEqual(1); expect(Math.abs(i.h - m.inputs[0]!.h)).toBeLessThanOrEqual(1); }
      for (const l of m.labels) expect(Math.abs(l - m.labels[0]!)).toBeLessThanOrEqual(1);
      for (const b of [m.apply, m.clear]) { expect(Math.abs(b.h - m.inputs[0]!.h)).toBeLessThanOrEqual(1); expect(Math.abs(b.top - t0)).toBeLessThanOrEqual(1); }
    });

    test("390px: no sideways scroll, buttons at least 44px", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await signIn(page, tab.url);
      await expect(page.getByTestId(tab.apply)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      for (const id of [tab.apply, tab.clear]) expect(await page.getByTestId(id).evaluate((e) => e.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    });
  });
}

// The two buttons wrap together: Apply and Clear share one top at every width (no lone Clear on its own line).
const SAME_ROW = [
  { name: "links at 1024px", width: 1024, url: `${AUDIT}?view=links&action=LINK`, apply: "ul-apply", clear: "ul-clear" },
  { name: "reveals at 390px", width: 390, url: `${AUDIT}?mode=ALL&range=30d&customer=hanbit`, apply: "rr-apply", clear: "rr-clear" },
];
for (const c of SAME_ROW) {
  test(`Audit log filter buttons share one row, ${c.name}`, async ({ page }) => {
    await page.setViewportSize({ width: c.width, height: 900 });
    await signIn(page, c.url);
    await expect(page.getByTestId(c.clear)).toBeVisible();
    const tops = await Promise.all([c.apply, c.clear].map((id) => page.getByTestId(id).evaluate((e) => e.getBoundingClientRect().top)));
    expect(Math.abs(tops[0]! - tops[1]!)).toBeLessThanOrEqual(1);
  });
}
