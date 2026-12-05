import { describe, expect, it } from "vitest";
import { addDays, dayIn, isTimeZone, startOfDay } from "./time";

describe("days in a time zone", () => {
  it("knows which day it is in a zone", () => {
    const instant = Date.parse("2026-12-05T23:30:00Z");
    expect(dayIn("UTC", instant)).toBe("2026-12-05");
    expect(dayIn("Europe/Berlin", instant)).toBe("2026-12-06");
    expect(dayIn("America/Los_Angeles", instant)).toBe("2026-12-05");
  });

  it("finds the instant a day starts, across daylight saving changes", () => {
    expect(startOfDay("2026-12-05", "UTC")).toBe("2026-12-05T00:00:00.000Z");
    expect(startOfDay("2026-12-05", "Europe/Berlin")).toBe("2026-12-04T23:00:00.000Z");
    // Berlin switches to summer time at 02:00 on March 29, 2026: midnight is still UTC+1...
    expect(startOfDay("2026-03-29", "Europe/Berlin")).toBe("2026-03-28T23:00:00.000Z");
    // ...and the next midnight is UTC+2, so that day is only 23 hours long.
    expect(startOfDay("2026-03-30", "Europe/Berlin")).toBe("2026-03-29T22:00:00.000Z");
    expect(startOfDay("2026-07-01", "Asia/Kolkata")).toBe("2026-06-30T18:30:00.000Z");
  });

  it("adds days and checks zone names", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(isTimeZone("Europe/London")).toBe(true);
    expect(isTimeZone("Mars/Olympus")).toBe(false);
  });
});
