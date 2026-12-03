import { describe, expect, it } from "vitest";
import { plural } from "./plural";

describe("plural", () => {
  it("one is singular; zero and many are plural", () => {
    expect(plural(1, "customer")).toBe("1 customer");
    expect(plural(0, "customer")).toBe("0 customers");
    expect(plural(14, "customer")).toBe("14 customers");
  });
  it("is the same function the call order screens already use", async () => {
    const m = await import("./call-order/model");
    expect(m.plural(1, "service")).toBe(plural(1, "service"));
  });
});
