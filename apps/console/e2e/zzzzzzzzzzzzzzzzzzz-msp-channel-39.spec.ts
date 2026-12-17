// Settings › Integrations › MSP Slack channel (#39): add → send test → enable, Enable blocked until verified (NOT_VERIFIED), the 429 wait text,
// a refused test in plain English, change ID resets, OPERATOR sees "not available", no sideways scroll, keyboard focus visible — at 1440 and 390.
// Mock API: two seeded channels (C0SEEDMAIN01 enabled and verified, C0SEEDSPARE1 off and not verified); IDs starting CFAIL are refused by Slack.
// The mock store is shared by the run: each viewport adds its own IDs (the cap is 10).
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const signIn = async (page: Page, as = "admin") => {
  await page.goto(`/auth/dev-login?as=${as}&next=${encodeURIComponent("/settings/integrations")}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const noHScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
const row = (page: Page, slackId: string) => page.getByTestId("mc-row").filter({ has: page.getByTestId("mc-id").filter({ hasText: new RegExp(`^${slackId}$`) }) });
const dialog = (page: Page) => page.getByTestId("confirm-dialog");
const target44 = async (loc: ReturnType<Page["locator"]>) => expect((await loc.boundingBox())!.height).toBeGreaterThanOrEqual(44);

async function add(page: Page, slackId: string) {
  await page.getByTestId("mc-add").click();
  await page.getByTestId("mc-id-in").fill(slackId);
  await page.getByTestId("mc-submit").click();
  await expect(row(page, slackId)).toBeVisible();
}

for (const [w, h] of [[1440, 900], [390, 844]] as const) {
  test.describe(`Settings › Integrations (MSP Slack channel) at ${w}`, () => {
    test.use({ viewport: { width: w, height: h } });

    test("the list: seeded channels with state and verification as text and shape, members note, hint; no sideways scroll", async ({ page }) => {
      await signIn(page);
      await expect(page.getByRole("heading", { name: "Integrations", level: 1 })).toBeVisible();
      await expect(row(page, "C0SEEDMAIN01").getByTestId("mc-state")).toHaveText("●Enabled");
      await expect(row(page, "C0SEEDMAIN01").getByTestId("mc-verified")).toContainText("Verified at 2026-11-10");
      await expect(row(page, "C0SEEDSPARE1").getByTestId("mc-state")).toHaveText("○Disabled");
      await expect(row(page, "C0SEEDSPARE1").getByTestId("mc-verified")).toHaveText("Not verified");
      await expect(page.getByTestId("mc-members-note")).toContainText("admins and operators only");
      await noHScroll(page);
      // phone: rows are blocks (cards) and the header is out of sight
      const display = await page.getByTestId("mc-row").first().evaluate((el) => getComputedStyle(el).display);
      expect(display).toBe(w <= 760 ? "block" : "table-row");
      for (const b of await page.getByTestId("mc-row").first().getByRole("button").all()) await target44(b);
      // label text is at least 13 px
      expect(await page.getByTestId("mc-verified").first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(13);
    });

    test("NOT_VERIFIED blocking: Enable is unavailable with its reason in text, and pressing it opens nothing", async ({ page }) => {
      await signIn(page);
      const r = row(page, "C0SEEDSPARE1");
      const enable = r.getByTestId("mc-enable");
      await expect(enable).toHaveAttribute("aria-disabled", "true");
      await expect(r.getByTestId("mc-why")).toContainText("Send a test message first");
      await enable.click({ force: true }); // aria-disabled: Playwright treats it as not enabled, a real press must still open nothing
      await expect(dialog(page)).toHaveCount(0);
      await noHScroll(page);
    });

    test("add → test → enable; a refused test; the 429 wait; change ID resets; no sideways scroll", async ({ page }) => {
      const id = `C0E2E${w}01`; // C0E2E144001 / C0E2E39001
      await signIn(page);
      // a bad ID is refused in words, nothing is sent
      await page.getByTestId("mc-add").click();
      await expect(page.getByTestId("mc-id-hint")).toContainText("C");
      await page.getByTestId("mc-id-in").fill("#general");
      await page.getByTestId("mc-submit").click();
      await expect(page.getByTestId("mc-id-bad")).toContainText("C or G");
      await page.getByTestId("mc-id-in").fill(id);
      await page.getByTestId("mc-submit").click();
      const r = row(page, id);
      await expect(r).toBeVisible();
      await expect(page.getByTestId("mc-result")).toContainText("not verified");
      await expect(r.getByTestId("mc-state")).toHaveText("○Disabled");
      await expect(r.getByTestId("mc-verified")).toHaveText("Not verified");
      await expect(r.getByTestId("mc-enable")).toHaveAttribute("aria-disabled", "true");
      await noHScroll(page);

      // send the test message: verified, and Enable opens up
      await r.getByTestId("mc-test").click();
      await expect(r.getByTestId("mc-test-result")).toContainText("test message was sent");
      await expect(r.getByTestId("mc-verified")).toContainText("Verified at");
      await expect(r.getByTestId("mc-enable")).not.toHaveAttribute("aria-disabled", "true");
      await expect(r.getByTestId("mc-state")).toHaveText("○Disabled"); // a test never switches it on

      // a second test inside the minute: the API's 429, with the seconds to wait
      await r.getByTestId("mc-test").click();
      await expect(r.getByTestId("mc-test-result")).toContainText(/Wait \d+ seconds? before/);
      await noHScroll(page);

      // enable: a confirmation that names the channel
      await r.getByTestId("mc-enable").click();
      await expect(dialog(page)).toContainText(id);
      for (const b of await dialog(page).getByRole("button").all()) await target44(b);
      await dialog(page).getByRole("button", { name: `Enable ${id}` }).click();
      await expect(dialog(page)).toHaveCount(0);
      await expect(row(page, id).getByTestId("mc-state")).toHaveText("●Enabled");
      await expect(page.getByTestId("mc-result")).toContainText("enabled");

      // change the ID: the warning, then off and not verified again
      await row(page, id).getByTestId("mc-edit").click();
      await expect(dialog(page)).toContainText("switches this channel off");
      const next = `C0E2E${w}02`;
      await dialog(page).getByTestId("mc-edit-in").fill(next);
      await dialog(page).getByRole("button", { name: "Change ID" }).click();
      await expect(dialog(page)).toHaveCount(0);
      await expect(row(page, next).getByTestId("mc-state")).toHaveText("○Disabled");
      await expect(row(page, next).getByTestId("mc-verified")).toHaveText("Not verified");
      await noHScroll(page);

      // disable of the seeded channel is not touched here; the channel just changed can be tested and refused in plain English
      await add(page, `CFAIL${w}01`.slice(0, 12));
      const f = row(page, `CFAIL${w}01`.slice(0, 12));
      await f.getByTestId("mc-test").click();
      await expect(f.getByTestId("mc-test-result")).toContainText("refused");
      await expect(f.getByTestId("mc-test-result")).not.toContainText("PROVIDER_REJECTED");
      await expect(f.getByTestId("mc-verified")).toHaveText("Not verified");
      await noHScroll(page);
    });

    test("keyboard: Tab reaches the add button and every row action with a visible focus ring", async ({ page }) => {
      await signIn(page);
      await page.getByTestId("mc-add").focus();
      const seen = new Set<string>();
      for (let i = 0; i < 12; i++) {
        const info = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          if (!el) return null;
          const cs = getComputedStyle(el);
          return { id: el.getAttribute("data-testid") ?? "", ring: cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 2, visible: el.matches(":focus-visible") };
        });
        if (info?.id.startsWith("mc-")) { expect(info.visible && info.ring, `${info.id} shows its focus`).toBe(true); seen.add(info.id); }
        await page.keyboard.press("Tab");
      }
      expect(seen.has("mc-add")).toBe(true);
      expect(seen.has("mc-test")).toBe(true);
    });

    test("an ADMIN with a narrowed range (#362) gets the 'not available' page with the narrowed-range reason", async ({ page }) => {
      await signIn(page, "admin-narrow");
      await expect(page.getByTestId("mc-unavailable")).toContainText("Accounts limited to some customers cannot change MSP-wide settings");
      await expect(page.getByTestId("mc-row")).toHaveCount(0);
      await noHScroll(page);
    });

    test("an OPERATOR gets the plain 'not available' page, not the channels", async ({ page }) => {
      await signIn(page, "operator");
      await expect(page.getByTestId("mc-unavailable")).toContainText("Only admins with access to all customers");
      await expect(page.getByTestId("mc-row")).toHaveCount(0);
      await expect(page.getByTestId("mc-unavailable")).toContainText("Ask an admin with access to all customers.");
      await noHScroll(page);
    });
  });
}

// qa-ux P1: at tablet widths a word of the ID or the state must never break in the middle; the page does not scroll sideways
// (a table that is too wide scrolls inside its own labelled region).
for (const [w, h] of [[768, 1024], [1024, 768]] as const) {
  test.describe(`Settings › Integrations (MSP Slack channel) at ${w}`, () => {
    test.use({ viewport: { width: w, height: h } });
    test("ID and state words are never broken in the middle; no sideways page scroll; the table region is keyboard reachable", async ({ page }) => {
      await signIn(page);
      await expect(page.getByTestId("mc-row").first()).toBeVisible();
      const broken = await page.locator('[data-testid="mc-id"], [data-testid="mc-state"]').evaluateAll((els) => els.filter((el) => {
        // only the text nodes (the shape mark is a separate flex item): a word is broken when one text node has lines at two heights
        return Array.from(el.childNodes).some((n) => {
          if (n.nodeType !== 3) return false;
          const r = document.createRange();
          r.selectNodeContents(n);
          return new Set(Array.from(r.getClientRects()).map((x) => Math.round(x.top))).size > 1;
        });
      }).map((el) => el.textContent));
      expect(broken, "ID or state text on more than one line").toEqual([]);
      await noHScroll(page);
      await expect(page.getByRole("region", { name: "MSP Slack channels list" })).toHaveAttribute("tabindex", "0");
    });
  });
}
