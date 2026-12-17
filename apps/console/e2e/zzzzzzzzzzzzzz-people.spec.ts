// People › Staff (#209 PR-B; API-CONTRACT §8.3 GET /staff, §8.4 POST /contacts kind INTERNAL, D-35, D-41, D-55). Runs after the other specs that read
// the staff list (the name sorts after zzzzzzzzzzzzz-rotations): it adds one staff member to the shared mock store.
// Mock people: Haeun Kim (ADMIN), Minjae Lee (OPERATOR), Sora Yoon (VIEWER), Yuna Seo (portal user). Staff on the page: Haeun, Junho, Minjae, Jiwoo,
// Sora, Dohyun, Taemin, Eunji. Page parts it reads (data-testid): people-row (one staff member: name, Kind, Contact, Customers, channel chips).
// Labels: the button "Add staff member"; the form fields Name, E-mail, Phone, Slack id; the submit button "Add <name> to MSP staff".
import { test, expect, type Page } from "@playwright/test";
import { appReady } from "./helpers/ready";

const signIn = async (page: Page, next: string, as = "admin") => {
  await page.goto(`/auth/dev-login?as=${as}&next=${encodeURIComponent(next)}`);
  await page.waitForLoadState("networkidle");
  await appReady(page);
};
const noHScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}
const rows = (page: Page) => page.getByTestId("people-row");
const rowOf = (page: Page, name: string) => rows(page).filter({ hasText: name });
const STAFF = ["Haeun Kim", "Junho Park", "Minjae Lee", "Jiwoo Han", "Sora Yoon", "Dohyun Kang", "Taemin Jung", "Eunji Kwon"];
const ADD_BUTTON = "Add staff member";
const WHY = "Adding staff needs the Admin role.";
// Who is a Responder of at least one customer in the paging fixtures (paging-fixtures.ts SETUP direct staff + the responder templates' active
// members): everyone but Eunji Kwon. The exact count is not fixed here: the whole e2e run shares one mock store, and earlier specs
// (Call order, Responders) add or remove Responders, so the count is read from the run itself. Page part: people-customers (the Customers
// cell of a row: its text is the count alone, its title "Responder for N customer(s)" says the same N, singular for 1 (#241)).
const RESPONDER: Record<string, boolean> = { "Haeun Kim": true, "Junho Park": true, "Minjae Lee": true, "Jiwoo Han": true, "Sora Yoon": true, "Dohyun Kang": true, "Taemin Jung": true, "Eunji Kwon": false };

test.describe("People at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("ADMIN (Haeun): every staff row says Staff, a masked contact and a customer count; no full e-mail or phone is in the page", async ({ page }) => {
    const errors = watchErrors(page);
    await signIn(page, "/people");
    await expect(page.getByRole("heading", { name: "People", level: 1 })).toBeVisible();
    for (const name of STAFF) {
      const r = rowOf(page, name);
      await expect(r, name).toHaveCount(1);
      await expect(r).toContainText("Staff");
      await expect(r).toContainText(/•••|-••••-/);
      // the Customers cell alone: a whole number (a masked phone's digits cannot satisfy this), the same number as its title, and at least 1
      // for a person who is a Responder in the fixtures
      const cell = r.getByTestId("people-customers");
      await expect(cell, `${name} Customers`).toHaveText(/^\s*\d+\s*$/);
      const n = Number((await cell.innerText()).trim());
      expect(Number.isInteger(n), `${name} Customers is a whole number`).toBe(true);
      await expect(cell, `${name} Customers title`).toHaveAttribute("title", `Responder for ${n} ${n === 1 ? "customer" : "customers"}`);
      expect(n, `${name} Customers`).toBeGreaterThanOrEqual(RESPONDER[name] ? 1 : 0);
    }
    // the masked Contact: an e-mail with •••, a phone with -••••-
    expect(await rows(page).filter({ hasText: /-••••-/ }).count()).toBeGreaterThan(0);
    expect(await rows(page).filter({ hasText: /•••@/ }).count()).toBeGreaterThan(0);
    await expect(page.getByRole("columnheader", { name: "Contact" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Customers" })).toBeVisible();
    // the page's HTML, not only its text: no whole address and no whole number of a mock person
    const html = await page.content();
    expect(html).not.toMatch(/[A-Za-z0-9._%+-]+@(?:msp|mirae|daon|hanbit|lumen|example)[A-Za-z0-9.-]*\.[A-Za-z]{2,}/);
    expect(html).not.toMatch(/\b01\d-\d{3,4}-\d{4}\b/);
    expect(errors).toEqual([]);
  });

  test("an ADMIN with a narrowed range (#362): 'Add staff member' is aria-disabled with the narrowed-range reason beside it", async ({ page }) => {
    await signIn(page, "/people", "admin-narrow");
    const add = page.getByRole("button", { name: ADD_BUTTON });
    await expect(add).toHaveAttribute("aria-disabled", "true");
    const why = await add.getAttribute("aria-describedby");
    expect(why).toBeTruthy();
    await expect(page.locator(`[id="${why}"]`)).toContainText("Accounts limited to some customers cannot change MSP-wide settings");
  });

  for (const [who, name] of [["operator", "Minjae"], ["viewer", "Sora"]] as const) {
    test(`${who} (${name}): the staff list from GET /staff, no Contact or Customers column, no 'admins only'`, async ({ page }) => {
      await signIn(page, "/people", who);
      for (const n of STAFF) await expect(rowOf(page, n), n).toHaveCount(1);
      // channel state of a person is shown as text next to a shape
      await expect(rowOf(page, "Dohyun Kang")).toContainText(/Needs action|Unverified|Not verified/i);
      await expect(page.getByRole("columnheader", { name: "Contact" })).toHaveCount(0);
      await expect(page.getByRole("columnheader", { name: "Customers" })).toHaveCount(0);
      await expect(rows(page).filter({ hasText: /•••|-••••-/ })).toHaveCount(0);
      await expect(page.locator("body")).not.toContainText(/admins? only/i);
      await expect(page.getByTestId("not-found")).toHaveCount(0);
    });

    test(`${who} (${name}): 'Add staff member' is aria-disabled with the reason beside it, and pressing it opens nothing`, async ({ page }) => {
      await signIn(page, "/people", who);
      const add = page.getByRole("button", { name: ADD_BUTTON });
      await expect(add).toBeVisible();
      await expect(add).toHaveAttribute("aria-disabled", "true");
      const why = await add.getAttribute("aria-describedby");
      expect(why).toBeTruthy();
      await expect(page.locator(`[id="${why}"]`)).toHaveText(WHY);
      await expect(page.locator(`[id="${why}"]`)).toBeVisible();
      expect((await add.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      // Playwright counts aria-disabled as not enabled and would wait: force the real press, which must do nothing
      await add.click({ force: true });
      await expect(page.getByLabel("Name", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Add .+ to MSP staff$/ })).toHaveCount(0);
    });
  }

  test("a portal user: /people is the 404 screen and the menu has no People", async ({ page }) => {
    await signIn(page, "/people", "portal");
    await expect(page.getByTestId("not-found")).toBeVisible();
    await expect(page.getByRole("link", { name: "People", exact: true })).toHaveCount(0);
  });

  test("ADMIN adds a person with a name and a phone: the list is read again, the new row has the focus and its channel is Needs action", async ({ page }) => {
    await signIn(page, "/people");
    const before = await rows(page).count();
    await page.getByRole("button", { name: ADD_BUTTON }).click();
    await page.getByLabel("Name", { exact: true }).fill("Taewoo Kang");
    await page.getByLabel("Phone").fill("010-1234-5678");
    const submit = page.getByRole("button", { name: "Add Taewoo Kang to MSP staff" });
    await expect(submit).toBeVisible();
    expect((await submit.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await submit.click();
    const made = rowOf(page, "Taewoo Kang");
    await expect(made).toHaveCount(1);
    await expect(rows(page)).toHaveCount(before + 1);
    await expect(made).toContainText("Staff");
    await expect(made).toContainText("Needs action");
    await expect(page.locator(":focus")).toContainText("Taewoo Kang");
    // the whole number is not on the page after the save either
    expect(await page.content()).not.toContain("010-1234-5678");
    // another person asking for the list sees the new row (the server's list, not the page's memory)
    await page.reload();
    await appReady(page);
    await expect(rowOf(page, "Taewoo Kang")).toHaveCount(1);
  });

  test("a list address that filters nothing yet says so above the table, in the same place every time", async ({ page }) => {
    const spot = async (path: string) => {
      await signIn(page, path);
      const note = page.getByText("This list is not filtered yet");
      await expect(note).toBeVisible();
      const n = (await note.boundingBox())!;
      const firstRow = (await rows(page).first().boundingBox())!;
      expect(n.y + n.height, path).toBeLessThanOrEqual(firstRow.y);
      return Math.round(n.y);
    };
    const a = await spot("/people?customer=hanbit&project=fulfilment&service=orders-api");
    const b = await spot("/people?mine=1");
    expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
    await signIn(page, "/people");
    await expect(page.getByText("This list is not filtered yet")).toHaveCount(0);
  });
});

test.describe("People at 390", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("no sideways scroll and no console errors, for ADMIN and for an operator", async ({ page }) => {
    const errors = watchErrors(page);
    for (const who of ["admin", "operator"]) {
      await signIn(page, "/people", who);
      await expect(rows(page).first()).toBeVisible();
      await noHScroll(page);
    }
    expect(errors).toEqual([]);
  });
});
