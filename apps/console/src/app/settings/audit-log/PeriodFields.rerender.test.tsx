/** Regression: the Period control follows the address. A new range / from / to (Clear filters, Back) must replace what the user picked locally. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PeriodFields } from "./PeriodFields";

afterEach(cleanup);
const period = () => screen.getByLabelText(/^Period/) as HTMLSelectElement;

describe("PeriodFields re-rendered with new props", () => {
  it("goes back to 24h when the address no longer has a range", () => {
    const { rerender } = render(<PeriodFields range="24h" />);
    fireEvent.change(period(), { target: { value: "7d" } });
    rerender(<PeriodFields range="7d" />);
    expect(period().value).toBe("7d");
    rerender(<PeriodFields range="24h" />);
    expect(period().value).toBe("24h");
  });
  it("takes new custom days from the address", () => {
    const { rerender } = render(<PeriodFields range="custom" fromDay="2026-11-01" toDay="2026-11-30" />);
    rerender(<PeriodFields range="custom" fromDay="2026-10-01" toDay="2026-10-15" />);
    expect((screen.getByLabelText(/^From/) as HTMLInputElement).value).toBe("2026-10-01");
    expect((screen.getByLabelText(/^To/) as HTMLInputElement).value).toBe("2026-10-15");
  });
});
