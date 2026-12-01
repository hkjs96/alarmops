/**
 * The Period control shared by both Audit log tabs: a select (Last 24 hours / Last 7 days / Last 30 days / Custom) and the From / To day inputs.
 * From and To only count for Custom, so otherwise they are disabled (not sent with the form) and hidden; for Custom they are enabled, and To cannot be set before From.
 *
 * Assumed: audit-log/PeriodFields.tsx exports PeriodFields({ range, fromDay?, toDay? }) (range "24h" | "7d" | "30d" | "custom"),
 * a client component: select labelled "Period" with option values 24h / 7d / 30d / custom; inputs labelled "From…" and "To…".
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PeriodFields } from "./PeriodFields";

afterEach(cleanup);
const hidden = (el: HTMLElement) => el.hidden || el.closest("[hidden]") !== null;
const parts = () => ({
  period: screen.getByLabelText(/^Period/) as HTMLSelectElement,
  from: screen.getByLabelText(/^From/) as HTMLInputElement,
  to: screen.getByLabelText(/^To/) as HTMLInputElement,
});

describe("PeriodFields", () => {
  it.each(["24h", "7d", "30d"] as const)("Period %s: From and To are disabled and hidden", (range) => {
    render(<PeriodFields range={range} />);
    const { period, from, to } = parts();
    expect(period.value).toBe(range);
    for (const el of [from, to]) {
      expect(el.disabled).toBe(true);
      expect(hidden(el)).toBe(true);
    }
  });
  it("Custom: From and To are enabled and shown, with the days given", () => {
    render(<PeriodFields range="custom" fromDay="2026-11-01" toDay="2026-11-30" />);
    const { period, from, to } = parts();
    expect(period.value).toBe("custom");
    for (const el of [from, to]) {
      expect(el.disabled).toBe(false);
      expect(hidden(el)).toBe(false);
    }
    expect(from.value).toBe("2026-11-01");
    expect(to.value).toBe("2026-11-30");
  });
  it("choosing Custom enables them, choosing a preset disables them again", () => {
    render(<PeriodFields range="7d" />);
    const { period, from, to } = parts();
    fireEvent.change(period, { target: { value: "custom" } });
    expect(from.disabled).toBe(false);
    expect(to.disabled).toBe(false);
    expect(hidden(from)).toBe(false);
    fireEvent.change(period, { target: { value: "30d" } });
    expect(from.disabled).toBe(true);
    expect(to.disabled).toBe(true);
    expect(hidden(to)).toBe(true);
  });
  it("changing From sets the min of To to the same value", () => {
    render(<PeriodFields range="custom" />);
    const { from, to } = parts();
    fireEvent.change(from, { target: { value: "2026-11-10" } });
    expect(to.min).toBe("2026-11-10");
    fireEvent.change(from, { target: { value: "2026-11-20" } });
    expect(to.min).toBe("2026-11-20");
  });
});
