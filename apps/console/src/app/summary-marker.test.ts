/** #355: the folded title keeps a visible open/closed letter (display:flex removes the browser's own marker), at 44px. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
const rule = (sel: string) => new RegExp(`${sel.replace(/[.[\]()]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";

describe("summary.ob-sum marker", () => {
  it("is 44px high", () => { expect(rule(".ob-sum")).toMatch(/min-height:\s*44px/); });
  it("closed shows ▸ and open shows ▾ as text", () => {
    expect(rule(".ob-sum::before")).toMatch(/content:\s*"\\25B8"/);
    expect(rule("details[open] > .ob-sum::before")).toMatch(/content:\s*"\\25BE"/);
  });
});
