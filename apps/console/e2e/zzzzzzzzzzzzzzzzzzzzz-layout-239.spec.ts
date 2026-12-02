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
        // the menu never clips or scrolls: every drawn menu item and the More button are on screen as a whole
        for (const a of h.querySelectorAll(".nav > a:not([hidden]), .nav .nav-more-b")) {
          const r = a.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) out.push({ name: `nav:${a.textContent}`, left: r.left, right: r.right, top: r.top, bottom: r.bottom });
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

// ---- the menu collapses into "More" (priority+): nothing is clipped, scrolled or covered ----
const FULL = ["Incidents", "Monitoring", "Call order", "People", "Maintenance", "Customers", "Settings"];
const WIDTHS = [1440, 1360, 1280, 1160, 1024, 900, 768];
const labelOf = (e: Element) => (e.childNodes[0]?.textContent ?? "").trim();

test.describe("Top menu collapses into More", () => {
  for (const width of WIDTHS) {
    test(`${width}px: all inside the menu box, clear of the right side, order kept`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await signIn(page, "/incidents");
      await expect(page.getByTestId("digest-badge")).toBeVisible();
      const nav = page.getByRole("navigation", { name: "Main", exact: true });
      const m = await nav.evaluate((n, lab) => {
        const L = eval(lab) as (e: Element) => string;
        const box = n.getBoundingClientRect();
        const right = [...document.querySelector(".top-r")!.children].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0);
        const items = [...n.querySelectorAll(":scope > a:not([hidden])")].map((a) => ({ t: L(a), r: a.getBoundingClientRect() }));
        const more = n.querySelector<HTMLElement>(".nav-more-b");
        const moreBox = more && more.offsetParent !== null ? more.getBoundingClientRect() : null;
        const drawn = [...items.map((i) => i.r), ...(moreBox ? [moreBox] : [])];
        const inside = drawn.every((r) => r.left >= box.left - 0.5 && r.right <= box.right + 0.5 && r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5);
        const clear = drawn.every((r) => right.every((x) => r.right <= x.left + 0.5 || r.left >= x.right - 0.5));
        const moved = [...n.querySelectorAll(".nav-more-m a")].map(L);
        return { inline: items.map((i) => i.t), moved, inside, clear, scrolls: n.scrollWidth - n.clientWidth, hasMore: !!moreBox, minH: Math.min(...drawn.map((r) => r.height)) };
      }, labelOf.toString());
      expect(m.inside, "a menu item sticks out of the menu box").toBe(true);
      expect(m.clear, "a menu item overlaps the right side").toBe(true);
      expect(m.scrolls, "the menu scrolls").toBeLessThanOrEqual(0);
      expect([...m.inline, ...m.moved], "visible + More items are the whole menu, in order").toEqual(FULL);
      expect(m.hasMore).toBe(m.moved.length > 0);
      expect(m.minH).toBeGreaterThanOrEqual(44);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
    });
  }

  test("1024px: More exists and starts closed", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    await signIn(page, "/incidents");
    const more = page.getByRole("button", { name: /^More/ });
    await expect(more).toBeVisible();
    await expect(more).toHaveAttribute("aria-expanded", "false");
  });

  for (const width of [1024, 900]) test(`${width}px on /settings: the active state is visible (Settings inline or More marked active)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await signIn(page, "/settings/msp-defaults");
    const nav = page.getByRole("navigation", { name: "Main", exact: true });
    const inline = nav.locator(":scope > a[aria-current=page]:not([hidden])");
    if (await inline.count()) { await expect(inline).toBeVisible(); return; }
    const more = nav.getByRole("button", { name: "More, current: Settings" });
    await expect(more).toBeVisible();
    await expect(more).toHaveClass(/\bon\b/);
    expect(await more.evaluate((e) => getComputedStyle(e).boxShadow)).not.toBe("none");
    await more.click();
    await expect(nav.getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
  });

  test("900px on /settings: Settings is in More, More says so and Settings is current in the list", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await signIn(page, "/settings/msp-defaults");
    const nav = page.getByRole("navigation", { name: "Main", exact: true });
    await expect(nav.getByRole("button", { name: "More, current: Settings" })).toBeVisible();
  });

  test("keyboard: Enter opens More, Esc closes it and focus returns to the button; outside click closes", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    await signIn(page, "/incidents");
    const nav = page.getByRole("navigation", { name: "Main", exact: true });
    const more = nav.getByRole("button", { name: /^More/ });
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(more).toHaveAttribute("aria-expanded", "true");
    const list = page.locator(`#${await more.getAttribute("aria-controls")}`);
    await expect(list).toBeVisible();
    await expect(list.getByRole("link").first()).toBeVisible();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.closest(".nav-more-m") !== null)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(list).toBeHidden();
    await expect(more).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await page.mouse.click(600, 600);
    await expect(more).toHaveAttribute("aria-expanded", "false");
  });

  test("a hidden inline copy is not in the accessibility tree twice", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    await signIn(page, "/incidents");
    const nav = page.getByRole("navigation", { name: "Main", exact: true });
    await nav.getByRole("button", { name: /^More/ }).click();
    for (const name of FULL) expect(await nav.getByRole("link", { name: new RegExp(`^${name}\\b`) }).count(), name).toBe(1);
  });

  for (const url of ["/incidents?customer=daon", "/settings/msp-defaults"]) test(`1440px ${url}: every item fits inline, no More`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, url);
    const nav = page.getByRole("navigation", { name: "Main", exact: true });
    await expect(nav.getByRole("link")).toHaveText([/^Incidents/, "Monitoring", "Call order", "People", "Maintenance", "Customers", "Settings"]);
    await expect(nav.getByRole("button", { name: /^More/ })).toBeHidden();
  });

  test("390px: the phone keeps its bottom menu and More is not drawn", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "/incidents");
    await expect(page.getByRole("navigation", { name: "Main (mobile)" })).toBeVisible();
    await expect(page.locator(".nav-more-b")).toBeHidden();
    expect(await sideways(page)).toBeLessThanOrEqual(0);
  });
});
