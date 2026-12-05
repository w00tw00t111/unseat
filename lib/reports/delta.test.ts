import { describe, expect, it } from "vitest";
import { change, previousPeriod } from "./delta";

describe("previousPeriod", () => {
  it("is the same number of days, just before", () => {
    expect(previousPeriod("2026-03-01", "2026-03-30", "UTC")).toMatchObject({
      days: 30,
      fromDate: "2026-01-30",
      toDate: "2026-02-28",
      from: "2026-01-30T00:00:00.000Z",
      to: "2026-03-01T00:00:00.000Z",
      label: "previous 30 days",
    });
    expect(previousPeriod("2026-03-10", "2026-03-10", "UTC")).toMatchObject({ days: 1, fromDate: "2026-03-09", label: "previous day" });
  });

  it("starts the days in the organisation's time zone", () => {
    // New York is UTC-5 in February.
    expect(previousPeriod("2026-02-08", "2026-02-14", "America/New_York")).toMatchObject({ from: "2026-02-01T05:00:00.000Z", to: "2026-02-08T05:00:00.000Z" });
  });
});

describe("change", () => {
  it("changes counts and times by a percentage of the old value", () => {
    expect(change(12, 10, "count")).toEqual({ text: "20%", direction: "up" });
    expect(change(3600, 7200, "duration")).toEqual({ text: "50%", direction: "down" });
    expect(change(10, 10, "usd")).toEqual({ text: "0%", direction: "same" });
  });

  it("changes rates by percentage points", () => {
    expect(change(0.25, 0.2, "percent")).toEqual({ text: "5 pts", direction: "up" });
    expect(change(0.19, 0.2, "percent")).toEqual({ text: "1 pt", direction: "down" });
  });

  it("has nothing to say without a fair old value", () => {
    expect(change(5, 0, "count")).toEqual({ text: null, direction: "same" });
    expect(change(0, 0, "count")).toEqual({ text: "0%", direction: "same" });
    expect(change(null, 3, "duration").text).toBeNull();
    expect(change(0.5, null, "percent").text).toBeNull();
  });
});
